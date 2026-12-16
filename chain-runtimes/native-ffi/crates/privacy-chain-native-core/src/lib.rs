//! Unified platform-agnostic native runtime engine for OneKey Zcash and Monero.
//!
//! Shared identically by:
//! - Mobile (`@onekeyfe/react-native-privacy-chain` via `privacy-chain-c-ffi` -> Nitro C++)
//! - Desktop (`@onekeyfe/electron-privacy-chain` via `napi-rs` -> Electron `utilityProcess`)

pub mod actor;
pub mod dispatch_monero;
pub mod dispatch_zcash;
pub mod dispatch_zcash_keys;
pub mod types;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use serde_json::json;
use tokio::sync::oneshot;

use crate::actor::{ChainActor, ComputePool};
use crate::types::{ConfigureOptions, Domain, InvokeResult, PowerPolicy, Priority, ResetTarget};

static DATA_DIR_CONFIGURED: AtomicBool = AtomicBool::new(false);

fn requires_configured_data_dir(method: &str) -> bool {
    matches!(method, "openWallet" | "deleteWallet" | "diagDatabaseExists")
}

/// Only non-destructive scan/network probe operations may be cancelled mid-await.
/// Critical mutations (`pcztSubmit`, `broadcastTransaction`, `openWallet`, `removeAccount`,
/// `deleteWallet`, `importAccountUfvk`) must always run to completion.
fn is_cancellable_method(method: &str) -> bool {
    matches!(
        method,
        "syncStep" | "syncPrepare" | "syncTip" | "chainTip" | "chainTipAt"
    )
}

struct Engine {
    zcash_actor: ChainActor,
    monero_actor: ChainActor,
}

impl Engine {
    fn global() -> &'static Self {
        static ENGINE: OnceLock<Engine> = OnceLock::new();
        ENGINE.get_or_init(|| Self {
            zcash_actor: ChainActor::spawn("onekey-zcash-actor", || {
                onekey_zcash_runtime::runtime::force_reset();
            }),
            monero_actor: ChainActor::spawn("onekey-monero-actor", || {
                onekey_monero_runtime::runtime::force_reset();
            }),
        })
    }
}

/// Configures writable storage directory, optional OS proxy, and compute pool size.
///
/// Safe to call multiple times (including on iOS `restart('all')` soft reload).
pub fn configure(data_dir: &str, options_json: &str) -> InvokeResult {
    let options: ConfigureOptions = if options_json.trim().is_empty() {
        ConfigureOptions::default()
    } else {
        match serde_json::from_str(options_json) {
            Ok(v) => v,
            Err(e) => {
                return InvokeResult::invalid_args(
                    "configure",
                    format!("invalid optionsJson: {e}"),
                );
            }
        }
    };

    if !data_dir.trim().is_empty() {
        let root = PathBuf::from(data_dir);
        if let Err(e) = onekey_zcash_runtime::storage::set_data_dir(root.clone()) {
            return InvokeResult::from_zcash_err(e);
        }
        if let Err(e) = onekey_monero_runtime::storage::set_data_dir(root) {
            return InvokeResult::from_monero_err(e);
        }
        DATA_DIR_CONFIGURED.store(true, Ordering::Release);
    }

    if options.proxy_url.is_some() {
        onekey_zcash_runtime::network::set_proxy_url(options.proxy_url.clone());
        onekey_monero_runtime::network::set_proxy_url(options.proxy_url);
    }

    if let Some(max_threads) = options.max_proving_threads {
        ComputePool::global().set_max_threads(max_threads);
    }

    // Eagerly spin up actors so thread_local state is ready.
    let _ = Engine::global();
    InvokeResult::ok_void()
}

/// Updates dynamic power, throttling, or proxy settings without restarting actors.
pub fn set_power_policy(policy_json: &str) -> InvokeResult {
    let policy: PowerPolicy = match serde_json::from_str(policy_json) {
        Ok(v) => v,
        Err(e) => {
            return InvokeResult::invalid_args(
                "setPowerPolicy",
                format!("invalid policyJson: {e}"),
            );
        }
    };

    let engine = Engine::global();
    if let Some(paused) = policy.paused {
        engine.zcash_actor.set_paused(paused);
        engine.monero_actor.set_paused(paused);
        if paused {
            // Stop any in-flight cancellable scan batches immediately on background/suspend.
            engine.zcash_actor.trigger_cancel_now();
            engine.monero_actor.trigger_cancel_now();
        }
    }
    if let Some(ms) = policy.scan_throttle_ms {
        engine.zcash_actor.set_scan_throttle_ms(ms);
        engine.monero_actor.set_scan_throttle_ms(ms);
    }
    if let Some(max_threads) = policy.max_proving_threads {
        ComputePool::global().set_max_threads(max_threads);
    }
    if let Some(proxy_url) = policy.proxy_url {
        let normalized = if proxy_url.trim().is_empty() {
            None
        } else {
            Some(proxy_url)
        };
        onekey_zcash_runtime::network::set_proxy_url(normalized.clone());
        onekey_monero_runtime::network::set_proxy_url(normalized);
    }

    InvokeResult::ok_void()
}

/// Best-effort hook for iOS `didReceiveMemoryWarning` / Android `onTrimMemory`.
pub fn handle_memory_warning() {
    // Cancel speculative background work on memory pressure.
    let engine = Engine::global();
    engine.zcash_actor.trigger_cancel_now();
    engine.monero_actor.trigger_cancel_now();
}

/// Fast synchronous invocation — strictly restricted to <2 ms pure stateless methods
/// so calling from JS never blocks mobile `bg` Hermes or Desktop renderer.
pub fn invoke_sync(
    domain: Domain,
    method: &str,
    args_json: &str,
    bins: Vec<Vec<u8>>,
) -> InvokeResult {
    match domain {
        Domain::ZcashKeys if dispatch_zcash_keys::is_fast_sync_method(method) => {
            dispatch_zcash_keys::dispatch(method, args_json, bins)
        }
        Domain::ZcashRuntime if dispatch_zcash::is_fast_sync_method(method) => {
            dispatch_zcash::dispatch_stateless(method, args_json, bins)
        }
        Domain::MoneroRuntime if dispatch_monero::is_fast_sync_method(method) => {
            dispatch_monero::dispatch_stateless(method, args_json)
        }
        _ => InvokeResult::err(
            "SYNC_NOT_ALLOWED",
            json!({ "domain": domain, "method": method }),
            Some("method must be called via invokeAsync to avoid blocking the JS thread".to_owned()),
        ),
    }
}

/// Primary asynchronous invocation. Dispatches onto the chain's dedicated actor thread
/// or the shared high-priority Rayon compute pool, returning a `oneshot::Receiver`.
pub fn invoke_async(
    domain: Domain,
    method: String,
    args_json: String,
    bins: Vec<Vec<u8>>,
    _priority: Priority,
) -> oneshot::Receiver<InvokeResult> {
    let engine = Engine::global();

    match domain {
        Domain::ZcashKeys => ComputePool::global()
            .spawn_result(move || dispatch_zcash_keys::dispatch(&method, &args_json, bins)),

        Domain::ZcashRuntime => {
            if requires_configured_data_dir(&method) && !DATA_DIR_CONFIGURED.load(Ordering::Acquire) {
                return immediate_result(InvokeResult::err(
                    "NOT_INITIALIZED",
                    json!({ "reason": "dataDirNotConfigured", "method": method }),
                    Some("privacy-chain native storage directory is not configured".to_owned()),
                ));
            }
            if method == "syncStep" && engine.zcash_actor.is_paused() {
                return immediate_result(InvokeResult::cancelled(&method));
            }
            if dispatch_zcash::is_fast_sync_method(&method)
                || dispatch_zcash::is_stateless_compute_method(&method)
            {
                ComputePool::global().spawn_result(move || {
                    dispatch_zcash::dispatch_stateless(&method, &args_json, bins)
                })
            } else {
                let cancellable = is_cancellable_method(&method);
                let throttle_ms = if method == "syncStep" {
                    engine.zcash_actor.scan_throttle_ms()
                } else {
                    0
                };
                let m = method.clone();
                engine.zcash_actor.submit(method, cancellable, move || async move {
                    if throttle_ms > 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(throttle_ms)).await;
                    }
                    dispatch_zcash::dispatch_actor(&m, &args_json, bins).await
                })
            }
        }

        Domain::MoneroRuntime => {
            if requires_configured_data_dir(&method) && !DATA_DIR_CONFIGURED.load(Ordering::Acquire) {
                return immediate_result(InvokeResult::err(
                    "NOT_INITIALIZED",
                    json!({ "reason": "dataDirNotConfigured", "method": method }),
                    Some("privacy-chain native storage directory is not configured".to_owned()),
                ));
            }
            if method == "syncStep" && engine.monero_actor.is_paused() {
                return immediate_result(InvokeResult::cancelled(&method));
            }
            if dispatch_monero::is_fast_sync_method(&method)
                || dispatch_monero::is_stateless_compute_method(&method)
            {
                ComputePool::global()
                    .spawn_result(move || dispatch_monero::dispatch_stateless(&method, &args_json))
            } else {
                let cancellable = is_cancellable_method(&method);
                let throttle_ms = if method == "syncStep" {
                    engine.monero_actor.scan_throttle_ms()
                } else {
                    0
                };
                let m = method.clone();
                engine.monero_actor.submit(method, cancellable, move || async move {
                    if throttle_ms > 0 {
                        tokio::time::sleep(std::time::Duration::from_millis(throttle_ms)).await;
                    }
                    dispatch_monero::dispatch_actor(&m, &args_json).await
                })
            }
        }
    }
}

/// Cancels in-flight async operations on the target chain actor(s).
pub fn cancel_all(target: ResetTarget) -> oneshot::Receiver<()> {
    let engine = Engine::global();
    let rxs: Vec<oneshot::Receiver<()>> = match target {
        ResetTarget::ZcashRuntime => vec![engine.zcash_actor.cancel_all()],
        ResetTarget::MoneroRuntime => vec![engine.monero_actor.cancel_all()],
        ResetTarget::All => vec![
            engine.zcash_actor.cancel_all(),
            engine.monero_actor.cancel_all(),
        ],
    };
    join_unit_receivers(rxs)
}

/// Cancels in-flight tasks, closes DB handles, and wipes thread-local session state.
///
/// Replaces mobile WebView remount on timeout recovery and cleans up state across
/// iOS `restart('all')` in-process soft reloads.
pub fn reset_runtime(target: ResetTarget) -> oneshot::Receiver<()> {
    let engine = Engine::global();
    let rxs: Vec<oneshot::Receiver<()>> = match target {
        ResetTarget::ZcashRuntime => vec![engine.zcash_actor.reset(|| {
            onekey_zcash_runtime::runtime::force_reset();
        })],
        ResetTarget::MoneroRuntime => vec![engine.monero_actor.reset(|| {
            onekey_monero_runtime::runtime::force_reset();
        })],
        ResetTarget::All => vec![
            engine.zcash_actor.reset(|| {
                onekey_zcash_runtime::runtime::force_reset();
            }),
            engine.monero_actor.reset(|| {
                onekey_monero_runtime::runtime::force_reset();
            }),
        ],
    };
    join_unit_receivers(rxs)
}

fn immediate_result(res: InvokeResult) -> oneshot::Receiver<InvokeResult> {
    let (tx, rx) = oneshot::channel();
    let _ = tx.send(res);
    rx
}

fn join_unit_receivers(rxs: Vec<oneshot::Receiver<()>>) -> oneshot::Receiver<()> {
    let (tx, rx) = oneshot::channel();
    std::thread::spawn(move || {
        for r in rxs {
            let _ = r.blocking_recv();
        }
        let _ = tx.send(());
    });
    rx
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    fn extract_bindgen_js_names(src: &str) -> BTreeSet<String> {
        let mut names = BTreeSet::new();
        for line in src.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("#[wasm_bindgen(js_name = ") {
                if let Some(name) = rest.strip_suffix(")]") {
                    names.insert(name.trim().to_owned());
                }
            }
        }
        names
    }

    /// Hard parity gate: every WASM export in all three crates MUST exist in `native-core`.
    #[test]
    fn method_lists_match_wasm_bindgen_exports_100_percent() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));

        let zcash_bindgen = std::fs::read_to_string(
            manifest_dir.join("../../../zcash/crates/zcash-runtime/src/bindgen.rs"),
        )
        .expect("read zcash bindgen.rs");
        let zcash_wasm = extract_bindgen_js_names(&zcash_bindgen);
        let zcash_native: BTreeSet<String> = dispatch_zcash::ZCASH_RUNTIME_METHODS
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        assert_eq!(zcash_native, zcash_wasm, "zcash-runtime method parity mismatch");

        let keys_bindgen = std::fs::read_to_string(
            manifest_dir.join("../../../zcash/crates/zcash-keys-runtime/src/bindgen.rs"),
        )
        .expect("read zcash-keys bindgen.rs");
        let keys_wasm = extract_bindgen_js_names(&keys_bindgen);
        let keys_native: BTreeSet<String> = dispatch_zcash_keys::ZCASH_KEYS_METHODS
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        assert_eq!(keys_native, keys_wasm, "zcash-keys method parity mismatch");

        let monero_bindgen = std::fs::read_to_string(
            manifest_dir.join("../../../monero/crates/monero-runtime/src/bindgen.rs"),
        )
        .expect("read monero bindgen.rs");
        let monero_wasm = extract_bindgen_js_names(&monero_bindgen);
        let monero_native: BTreeSet<String> = dispatch_monero::MONERO_RUNTIME_METHODS
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        assert_eq!(monero_native, monero_wasm, "monero-runtime method parity mismatch");
    }

    #[test]
    fn sync_and_async_smoke_across_all_three_domains() {
        let tmp = std::env::temp_dir().join(format!(
            "onekey-privacy-native-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let cfg = configure(tmp.to_str().unwrap(), "{}");
        assert!(cfg.ok, "configure failed: {:?}", cfg.error_json);

        // Fast sync stateless calls
        let caps = invoke_sync(Domain::ZcashRuntime, "capabilities", "[]", vec![]);
        assert!(caps.ok);
        assert!(caps.json_result.unwrap().contains("\"orchard\":true"));

        let kcaps = invoke_sync(Domain::ZcashKeys, "keysCapabilities", "[]", vec![]);
        assert!(kcaps.ok);
        assert!(kcaps.json_result.unwrap().contains("\"pcztSign\":true"));

        let xmr_valid = invoke_sync(
            Domain::MoneroRuntime,
            "validateAddress",
            r#"["mainnet","not-an-address"]"#,
            vec![],
        );
        assert!(xmr_valid.ok);
        assert_eq!(xmr_valid.json_result.as_deref(), Some("false"));

        // Heavy call refused on invoke_sync
        let blocked = invoke_sync(Domain::ZcashRuntime, "pcztProve", "[]", vec![]);
        assert!(!blocked.ok);
        assert!(blocked.error_json.unwrap().contains("SYNC_NOT_ALLOWED"));

        // Async wallet open/close on both actors concurrently
        let z_rx = invoke_async(
            Domain::ZcashRuntime,
            "openWallet".to_owned(),
            r#"["main","zcash-main.db"]"#.to_owned(),
            vec![],
            Priority::Utility,
        );
        let m_rx = invoke_async(
            Domain::MoneroRuntime,
            "openWallet".to_owned(),
            r#"["xmr-main.db","mainnet"]"#.to_owned(),
            vec![],
            Priority::Utility,
        );

        let z_res = z_rx.blocking_recv().unwrap();
        assert!(z_res.ok, "zcash openWallet failed: {:?}", z_res.error_json);
        let m_res = m_rx.blocking_recv().unwrap();
        assert!(m_res.ok, "monero openWallet failed: {:?}", m_res.error_json);

        // Verify WAL SQLite files were created inside tmp data_dir
        assert!(tmp.join("zcash-main.db").exists());
        assert!(tmp.join("xmr-main.db").exists());

        // Reset both runtimes cleanly
        reset_runtime(ResetTarget::All).blocking_recv().unwrap();

        // Delete wallets cleanly (including WAL sidecars)
        let z_del = invoke_async(
            Domain::ZcashRuntime,
            "deleteWallet".to_owned(),
            r#"["zcash-main.db"]"#.to_owned(),
            vec![],
            Priority::Utility,
        )
        .blocking_recv()
        .unwrap();
        assert!(z_del.ok);
        assert_eq!(z_del.json_result.as_deref(), Some("true"));
        assert!(!tmp.join("zcash-main.db").exists());
        assert!(!tmp.join("zcash-main.db-wal").exists());

        let m_del = invoke_async(
            Domain::MoneroRuntime,
            "deleteWallet".to_owned(),
            r#"["xmr-main.db"]"#.to_owned(),
            vec![],
            Priority::Utility,
        )
        .blocking_recv()
        .unwrap();
        assert!(m_del.ok);
        assert!(!tmp.join("xmr-main.db").exists());
        assert!(!tmp.join("xmr-main.db-wal").exists());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn power_policy_pause_blocks_sync_step_and_protects_critical_mutations() {
        assert!(is_cancellable_method("syncStep"));
        assert!(is_cancellable_method("syncPrepare"));
        assert!(is_cancellable_method("chainTip"));
        assert!(!is_cancellable_method("pcztSubmit"));
        assert!(!is_cancellable_method("broadcastTransaction"));
        assert!(!is_cancellable_method("removeAccount"));
        assert!(!is_cancellable_method("deleteWallet"));
        assert!(!is_cancellable_method("openWallet"));

        let paused = set_power_policy(r#"{"paused":true}"#);
        assert!(paused.ok);

        let z_sync = invoke_async(
            Domain::ZcashRuntime,
            "syncStep".to_owned(),
            r#"[10,1,"chainTip","[]"]"#.to_owned(),
            vec![],
            Priority::Background,
        )
        .blocking_recv()
        .unwrap();
        assert!(!z_sync.ok);
        assert!(z_sync.error_json.unwrap().contains("OPERATION_CANCELLED"));

        let m_sync = invoke_async(
            Domain::MoneroRuntime,
            "syncStep".to_owned(),
            r#"[1,10]"#.to_owned(),
            vec![],
            Priority::Background,
        )
        .blocking_recv()
        .unwrap();
        assert!(!m_sync.ok);
        assert!(m_sync.error_json.unwrap().contains("OPERATION_CANCELLED"));

        // Resume cleanly so other tests in the process stay unpaused.
        let resumed = set_power_policy(r#"{"paused":false}"#);
        assert!(resumed.ok);
    }

    #[test]
    fn zip2009_switch_propagates_across_caller_compute_and_actor_threads() {
        // Setting via sync on the caller thread must be visible to Rayon compute threads
        // and the dedicated Zcash actor thread.
        let disable = invoke_sync(
            Domain::ZcashRuntime,
            "setZip2009MainnetHeight",
            r#"["null"]"#,
            vec![],
        );
        assert!(disable.ok);

        let policy_disabled = invoke_async(
            Domain::ZcashKeys,
            "transactionPolicy".to_owned(),
            r#"[3590100]"#.to_owned(),
            vec![],
            Priority::UserInitiated,
        )
        .blocking_recv()
        .unwrap();
        assert!(policy_disabled.ok);
        let disabled_val: serde_json::Value =
            serde_json::from_str(policy_disabled.json_result.as_deref().unwrap()).unwrap();
        assert_eq!(disabled_val["marginalFeeZat"], "5000");

        // Restore default via async on the compute pool and verify immediately on sync caller thread.
        let restore = invoke_async(
            Domain::ZcashKeys,
            "setZip2009MainnetHeight".to_owned(),
            r#"[null]"#.to_owned(),
            vec![],
            Priority::UserInitiated,
        )
        .blocking_recv()
        .unwrap();
        assert!(restore.ok);

        let policy_default = invoke_sync(
            Domain::ZcashKeys,
            "transactionPolicy",
            r#"[3590100]"#,
            vec![],
        );
        assert!(policy_default.ok);
        let default_val: serde_json::Value =
            serde_json::from_str(policy_default.json_result.as_deref().unwrap()).unwrap();
        assert_eq!(default_val["marginalFeeZat"], "1000");
    }

    /// Live-network integration smoke test against OneKey's built-in mainnet nodes.
    /// Run manually with: `cargo test -- --ignored live_mainnet_node_chain_tips`
    #[test]
    #[ignore]
    fn live_mainnet_node_chain_tips() {
        let z_tip = invoke_async(
            Domain::ZcashRuntime,
            "chainTipAt".to_owned(),
            r#"["https://zcash-mainnet.chainsafe.dev"]"#.to_owned(),
            vec![],
            Priority::Utility,
        )
        .blocking_recv()
        .unwrap();
        assert!(z_tip.ok, "zcash chainTipAt failed: {:?}", z_tip.error_json);
        let z_height: u32 = z_tip.json_result.as_deref().unwrap().parse().unwrap();
        assert!(z_height > 2_500_000, "unexpected zcash height: {z_height}");
        println!("Live Zcash gRPC-Web tip = {z_height}");

        let set_xmr = invoke_async(
            Domain::MoneroRuntime,
            "setNodeUrl".to_owned(),
            r#"["https://xmr-node.cakewallet.com:18081"]"#.to_owned(),
            vec![],
            Priority::Utility,
        )
        .blocking_recv()
        .unwrap();
        assert!(set_xmr.ok, "xmr setNodeUrl failed: {:?}", set_xmr.error_json);

        let xmr_tip = invoke_async(
            Domain::MoneroRuntime,
            "chainTip".to_owned(),
            "[]".to_owned(),
            vec![],
            Priority::Utility,
        )
        .blocking_recv()
        .unwrap();
        assert!(xmr_tip.ok, "xmr chainTip failed: {:?}", xmr_tip.error_json);
        println!("Live Monero rustls tip = {}", xmr_tip.json_result.unwrap());
    }
}
