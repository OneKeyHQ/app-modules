//! Dispatch table for `onekey-zcash-runtime` (38 methods, 100% parity with `bindgen.rs`).

use onekey_zcash_runtime::{
    account,
    error::{ErrorCode, Result, RuntimeError},
    history, network, runtime, send, stats, storage, sync, tx_state, wallet,
};
use serde_json::json;

use crate::actor::ComputePool;
use crate::types::{take_binary, Args, InvokeResult};

/// Exhaustive method list verified against `zcash-runtime/src/bindgen.rs` by tests.
pub const ZCASH_RUNTIME_METHODS: &[&str] = &[
    "setRequestHandler",
    "setZip2009MainnetHeight",
    "init",
    "storageRequiresWorkerRestart",
    "capabilities",
    "dependencyVersions",
    "openWallet",
    "closeWallet",
    "setLightwalletdUrl",
    "chainTip",
    "chainTipAt",
    "importAccountUfvk",
    "removeAccount",
    "accountByUfvk",
    "accountByName",
    "accountSyncStatus",
    "listAccounts",
    "accountBalance",
    "syncPrepare",
    "syncTip",
    "syncPeek",
    "pcztQuote",
    "transactionDetails",
    "transactionOutputs",
    "syncStep",
    "transactionHistory",
    "rewindTo",
    "queueRescanFrom",
    "rescanAccount",
    "pcztCreate",
    "pcztProve",
    "pcztCombine",
    "pcztSubmit",
    "pendingBroadcastTxids",
    "broadcastTransaction",
    "deleteWallet",
    "storageStats",
    "diagDatabaseExists",
    "diagDatabaseHealth",
    "prewarmPczt",
    "pcztProveAtHeight",
    "pcztExtractStateless",
];

/// Fast pure-CPU methods safe for `invoke_sync` (<2 ms, no DB/network).
pub fn is_fast_sync_method(method: &str) -> bool {
    matches!(
        method,
        "setRequestHandler"
            | "setZip2009MainnetHeight"
            | "storageRequiresWorkerRestart"
            | "capabilities"
            | "dependencyVersions"
    )
}

/// Pure-CPU stateless methods that offload directly to the high-priority Rayon compute pool.
pub fn is_stateless_compute_method(method: &str) -> bool {
    matches!(
        method,
        "pcztCombine" | "prewarmPczt" | "pcztProveAtHeight" | "pcztExtractStateless"
    )
}

pub fn dispatch_stateless(method: &str, args_json: &str, mut bins: Vec<Vec<u8>>) -> InvokeResult {
    let args = match Args::parse(method, args_json) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match method {
        "setRequestHandler" => InvokeResult::ok_void(), // Native uses built-in reqwest gRPC-Web transport.
        "setZip2009MainnetHeight" => {
            let json_opt = match args.opt_str(0) {
                Ok(v) => v,
                Err(e) => return e,
            };
            onekey_zcash_send_policy::set_zip2009_switch(
                onekey_zcash_send_policy::Zip2009Switch::from_host_json(json_opt.as_deref()),
            );
            InvokeResult::ok_void()
        }
        "storageRequiresWorkerRestart" => InvokeResult::ok_bool(storage::requires_worker_restart()),
        "capabilities" => InvokeResult::ok_value(json!({
            "prove": {
                "orchard": send::PROVE_ORCHARD,
                "sapling": send::PROVE_SAPLING,
                "ironwood": send::PROVE_IRONWOOD,
            },
            "scan": true,
            "balance": true,
            "history": true,
            "proveShielding": true,
            "notes": {
                "sapling": "Sapling is out of scope: not scanned, shown, received or spent; its ~50MB proving parameters are not shipped",
                "transparent": "Transparent inputs are signed by the keys package; this package only proposes and proves. Shielding needs both packages' flags",
            },
        })),
        "dependencyVersions" => InvokeResult::ok_value(onekey_zcash_runtime::dependency_versions()),
        "pcztCombine" => {
            let original = match take_binary(method, &mut bins, 0, "original") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let signed = match take_binary(method, &mut bins, 1, "signed") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| Ok(InvokeResult::ok_binary(send::combine_pczt(&original, &signed)?)))
        }
        "prewarmPczt" => {
            let network_name = match args.req_str(0, "networkName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let target_height = match args.req_u32(1, "targetHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                send::prewarm_pczt(&wallet::parse_network(network_name)?, target_height.into())?;
                Ok(InvokeResult::ok_void())
            })
        }
        "pcztProveAtHeight" => {
            let target_height = match args.req_u32(0, "targetHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pczt_bytes = match take_binary(method, &mut bins, 0, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let proved = send::prove_pczt_at_height(
                    &zcash_protocol::consensus::Network::MainNetwork,
                    target_height.into(),
                    &pczt_bytes,
                )?;
                Ok(InvokeResult::ok_binary(proved))
            })
        }
        "pcztExtractStateless" => {
            let pczt_bytes = match take_binary(method, &mut bins, 0, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let failure =
                    |error: String| RuntimeError::new(ErrorCode::PcztError).detail(error);
                let parsed = pczt::Pczt::parse(&pczt_bytes)
                    .map_err(|e| failure(format!("{e:?}")))?;
                let tx = send::extract_pczt(parsed)?;
                let mut bytes = Vec::new();
                tx.write(&mut bytes)
                    .map_err(|e| failure(format!("{e:?}")))?;
                Ok(InvokeResult::ok_value(json!({
                    "rawTx": hex::encode(bytes),
                    "txid": tx.txid().to_string(),
                })))
            })
        }
        _ => InvokeResult::unknown_method("zcash-runtime", method),
    }
}

/// Runs stateful/async Zcash commands on the dedicated `zcash-actor` thread.
pub async fn dispatch_actor(method: &str, args_json: &str, mut bins: Vec<Vec<u8>>) -> InvokeResult {
    if is_fast_sync_method(method) || is_stateless_compute_method(method) {
        return dispatch_stateless(method, args_json, bins);
    }

    let args = match Args::parse(method, args_json) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match method {
        "init" => InvokeResult::ok_void(),
        "openWallet" => {
            let network_name = match args.req_str(0, "networkName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let db_name = match args.req_str(1, "dbName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let db = wallet::open_and_migrate(network_name, db_name)?;
                runtime::set_db(db, db_name)?;
                let _ = runtime::with_db(send::settle_interrupted_submissions);
                Ok(InvokeResult::ok_value(json!({
                    "dbName": db_name,
                    "network": network_name,
                })))
            })
        }
        "closeWallet" => wrap_zcash(|| {
            runtime::close()?;
            Ok(InvokeResult::ok_void())
        }),
        "setLightwalletdUrl" => {
            let base_url = match args.req_str(0, "baseUrl") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                runtime::set_client(network::connect(base_url)?);
                Ok(InvokeResult::ok_void())
            })
        }
        "chainTip" => {
            let r = runtime::with_client(|mut client| async move {
                let r = network::chain_tip(&mut client).await;
                (client, r)
            })
            .await;
            match r {
                Ok(tip) => InvokeResult::ok_u32(tip),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "chainTipAt" => {
            let base_url = match args.req_string(0, "baseUrl") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let mut client = match network::connect(&base_url) {
                Ok(c) => c,
                Err(e) => return InvokeResult::from_zcash_err(e),
            };
            match network::chain_tip(&mut client).await {
                Ok(tip) => InvokeResult::ok_u32(tip),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "importAccountUfvk" => {
            let account_name = match args.req_string(0, "accountName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let ufvk = match args.req_string(1, "ufvk") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let birthday_height = match args.req_u32(2, "birthdayHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let seed_fp = match args.opt_str(3) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_index = match args.opt_u32(4) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let r = runtime::with_db_and_client(move |mut db, mut client| async move {
                let r = async {
                    let derivation = account::derivation_pair(seed_fp.as_deref(), account_index)?;
                    account::import_ufvk(
                        &mut db,
                        &mut client,
                        &account_name,
                        &ufvk,
                        birthday_height,
                        derivation,
                    )
                    .await
                }
                .await;
                (db, client, r)
            })
            .await;
            match r {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "removeAccount" => {
            let account_uuid = match args.req_string(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            if let Err(e) = runtime::with_db(|db| account::remove_account(db, &account_uuid)) {
                return InvokeResult::from_zcash_err(e);
            }
            if let Err(e) = storage::durability_barrier().await {
                return InvokeResult::from_zcash_err(e);
            }
            runtime::reclaim_storage(storage::RECLAIM_PAGES_AFTER_DELETE);
            InvokeResult::ok_void()
        }
        "accountByUfvk" => {
            let ufvk = match args.req_str(0, "ufvk") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| Ok(InvokeResult::ok_json(runtime::with_db(|db| account::account_by_ufvk(db, ufvk))?)))
        }
        "accountByName" => {
            let name = match args.req_str(0, "name") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| Ok(InvokeResult::ok_json(runtime::with_db(|db| account::account_by_name(db, name))?)))
        }
        "accountSyncStatus" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                Ok(InvokeResult::ok_json(runtime::with_db(|db| {
                    sync::account_status(db, account_uuid)
                })?))
            })
        }
        "listAccounts" => wrap_zcash(|| {
            Ok(InvokeResult::ok_json(runtime::with_db(|db| {
                account::list_accounts_json(db)
            })?))
        }),
        "accountBalance" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let trusted = match args.req_u32(1, "trusted") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let untrusted = match args.req_u32(2, "untrusted") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let allow_zero_conf = match args.req_bool(3, "allowZeroConfShielding") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let policy = account::confirmations_policy(trusted, untrusted, allow_zero_conf)?;
                Ok(InvokeResult::ok_json(runtime::with_db(|db| {
                    account::balance_json(db, account_uuid, policy)
                })?))
            })
        }
        "syncPrepare" => {
            let r = runtime::with_db_and_client(|mut db, mut client| async move {
                let r = sync::prepare(&mut db, &mut client).await;
                (db, client, r)
            })
            .await;
            match r {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "syncTip" => {
            let r = runtime::with_db_and_client(|mut db, mut client| async move {
                let r = sync::tip(&mut db, &mut client).await;
                (db, client, r)
            })
            .await;
            match r {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "syncPeek" => wrap_zcash(|| {
            Ok(InvokeResult::ok_json(runtime::with_db(|db| sync::peek(db))?))
        }),
        "pcztQuote" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let to_address = match args.req_str(1, "toAddress") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let amount_zat = match args.req_u64(2, "amountZat") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let memo = match args.opt_str(3) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let trusted = match args.req_u32(4, "trusted") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let untrusted = match args.req_u32(5, "untrusted") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let fallback_pool = match args.req_str(6, "fallbackChangePool") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pad_orchard = match args.req_bool(7, "padOrchardBundle") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let allow_zero_conf = match args.opt_bool(8) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let spend_source = match args.opt_str(9) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let memo_hex = match args.opt_str(10) {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let policy = send::parse_send_policy(
                    trusted,
                    untrusted,
                    fallback_pool,
                    pad_orchard,
                    allow_zero_conf,
                    spend_source.as_deref(),
                )?;
                let parsed_memo = send::parse_memo(memo.as_deref(), memo_hex.as_deref())?;
                Ok(InvokeResult::ok_json(runtime::with_db(|db| {
                    send::quote(
                        db,
                        account_uuid,
                        to_address,
                        amount_zat,
                        parsed_memo.as_ref(),
                        policy,
                    )
                })?))
            })
        }
        "transactionDetails" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let txid = match args.req_str(1, "txid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                Ok(InvokeResult::ok_json(runtime::with_read_conn(|conn| {
                    history::details(conn, account_uuid, txid)
                })?))
            })
        }
        "transactionOutputs" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let txid = match args.req_str(1, "txid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                Ok(InvokeResult::ok_json(runtime::with_read_conn(|conn| {
                    history::details_outputs(conn, account_uuid, txid)
                })?))
            })
        }
        "syncStep" => {
            let batch_size = match args.req_u32(0, "batchSize") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let max_batches = match args.req_u32(1, "maxBatches") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let priority = match args.opt_str(2) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let active_ufvks_json = match args.req_string(3, "activeUfvksJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let preferred = match sync::parse_priority(priority.as_deref().unwrap_or("")) {
                Ok(p) => p,
                Err(e) => return InvokeResult::from_zcash_err(e),
            };
            let active_ufvks: Vec<String> = match serde_json::from_str(&active_ufvks_json) {
                Ok(v) => v,
                Err(e) => {
                    return InvokeResult::from_zcash_err(
                        RuntimeError::new(ErrorCode::InvalidUfvk)
                            .detail(format!("activeUfvksJson: {e}")),
                    );
                }
            };
            let r = runtime::with_db_and_client(move |mut db, mut client| async move {
                let r = sync::step(
                    &mut db,
                    &mut client,
                    batch_size,
                    max_batches,
                    preferred,
                    &active_ufvks,
                )
                .await;
                (db, client, r)
            })
            .await;
            match r {
                Ok(progress) => {
                    runtime::reclaim_storage(storage::RECLAIM_PAGES_PER_STEP);
                    InvokeResult::ok_json(progress)
                }
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "transactionHistory" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let limit = match args.req_u32(1, "limit") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let offset = match args.req_u32(2, "offset") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                Ok(InvokeResult::ok_json(runtime::with_read_conn(|conn| {
                    history::list(conn, account_uuid, limit, offset)
                })?))
            })
        }
        "rewindTo" => {
            let height = match args.req_u32(0, "height") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let rewound = runtime::with_db(|db| sync::rewind_to(db, height))?;
                runtime::reclaim_storage(storage::RECLAIM_PAGES_AFTER_DELETE);
                runtime::checkpoint_open_db();
                Ok(InvokeResult::ok_u32(rewound))
            })
        }
        "queueRescanFrom" => {
            let from_height = match args.req_u32(0, "fromHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                Ok(InvokeResult::ok_json(runtime::with_db(|db| {
                    sync::queue_rescan_from(db, from_height)
                })?))
            })
        }
        "rescanAccount" => {
            let account_uuid = match args.req_string(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let from_height = match args.req_u32(1, "fromHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let has_pending_send = match runtime::with_read_conn(|conn| {
                tx_state::pending_txids(conn, &account_uuid)
            }) {
                Ok(v) => !v.is_empty(),
                Err(e) => return InvokeResult::from_zcash_err(e),
            };
            let r = runtime::with_db_and_client(move |mut db, mut client| async move {
                let result = account::rescan_account(
                    &mut db,
                    &mut client,
                    &account_uuid,
                    from_height,
                    has_pending_send,
                )
                .await;
                (db, client, result)
            })
            .await;
            match r {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "pcztCreate" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let to_address = match args.req_str(1, "toAddress") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let amount_zat = match args.req_u64(2, "amountZat") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let memo = match args.opt_str(3) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let trusted = match args.req_u32(4, "trusted") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let untrusted = match args.req_u32(5, "untrusted") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let fallback_pool = match args.req_str(6, "fallbackChangePool") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pad_orchard = match args.req_bool(7, "padOrchardBundle") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let allow_zero_conf = match args.opt_bool(8) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let spend_source = match args.opt_str(9) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let memo_hex = match args.opt_str(10) {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let policy = send::parse_send_policy(
                    trusted,
                    untrusted,
                    fallback_pool,
                    pad_orchard,
                    allow_zero_conf,
                    spend_source.as_deref(),
                )?;
                let parsed_memo = send::parse_memo(memo.as_deref(), memo_hex.as_deref())?;
                Ok(InvokeResult::ok_value(runtime::with_db(|db| {
                    let (bytes, fee_zat) = send::create_pczt(
                        db,
                        account_uuid,
                        to_address,
                        amount_zat,
                        parsed_memo.as_ref(),
                        policy,
                    )?;
                    Ok(json!({
                        "pcztHex": hex::encode(bytes),
                        "feeZat": fee_zat,
                    }))
                })?))
            })
        }
        "pcztProve" => {
            // Read only `(params, chain_height)` on the DB actor, then offload Halo2 proving
            // to the high-priority Rayon compute pool so proving uses performance cores.
            let pczt_bytes = match take_binary(method, &mut bins, 0, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let meta = runtime::with_db(|db| send::proving_context(db));
            let (params, tip) = match meta {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_zcash_err(e),
            };
            let rx = ComputePool::global().spawn_result(move || {
                match send::prove_pczt_at_height(&params, tip, &pczt_bytes) {
                    Ok(proved) => InvokeResult::ok_binary(proved),
                    Err(e) => InvokeResult::from_zcash_err(e),
                }
            });
            rx.await.unwrap_or_else(|_| InvokeResult::cancelled(method))
        }
        "pcztSubmit" => {
            let account_uuid = match args.req_string(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pczt_bytes = match take_binary(method, &mut bins, 0, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let outcome = runtime::with_db_and_client(move |mut db, mut client| async move {
                let r = send::submit_signed_pczt(&mut db, &mut client, &account_uuid, &pczt_bytes)
                    .await;
                (db, client, r)
            })
            .await;
            let outcome = match outcome {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_zcash_err(e),
            };
            let payload = match outcome {
                send::SubmitOutcome::Accepted { txid } => {
                    json!({ "txid": txid, "broadcast": "accepted" })
                }
                send::SubmitOutcome::Rejected { txid, error } => json!({
                    "txid": txid,
                    "broadcast": "rejected",
                    "error": error.to_json(),
                }),
                send::SubmitOutcome::Unknown { txid, error } => json!({
                    "txid": txid,
                    "broadcast": "unknown",
                    "error": error.to_json(),
                }),
            };
            if let Err(error) = storage::durability_barrier().await {
                return InvokeResult::from_zcash_err(
                    RuntimeError::with(ErrorCode::FinalizeOutcomeUnknown, payload).detail(error),
                );
            }
            InvokeResult::ok_value(payload)
        }
        "pendingBroadcastTxids" => {
            let account_uuid = match args.req_str(0, "accountUuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_zcash(|| {
                let txids =
                    runtime::with_read_conn(|conn| tx_state::pending_txids(conn, account_uuid))?;
                Ok(InvokeResult::ok_value(json!(txids)))
            })
        }
        "broadcastTransaction" => {
            let txid = match args.req_string(0, "txid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let result = runtime::with_db_and_client(move |mut db, mut client| async move {
                let r = match tx_state::assert_not_rejected(&mut db, &txid)
                    .and_then(|_| send::raw_transaction(&db, &txid))
                {
                    Ok(raw) => network::broadcast(&mut client, raw)
                        .await
                        .map_err(|e| send::confirm_stored_rejection(&db, &txid, e)),
                    Err(e) => Err(e),
                };
                let r = match r {
                    Err(e) if e.code == ErrorCode::BroadcastRejected => {
                        let recorded =
                            tx_state::account_uuid_for_txid(&mut db, &txid).and_then(|uuid| {
                                tx_state::record_rejection(&mut db, &txid, &uuid, &e)
                            });
                        match recorded {
                            Ok(()) => Err(e),
                            Err(persist_error) => {
                                Err(e.detail(format!("record_rejection failed: {persist_error}")))
                            }
                        }
                    }
                    r => r,
                };
                (db, client, r)
            })
            .await;
            if let Err(rejection) = &result {
                if rejection.code == ErrorCode::BroadcastRejected {
                    if let Err(error) = storage::durability_barrier().await {
                        return InvokeResult::from_zcash_err(
                            RuntimeError::with(
                                ErrorCode::FinalizeOutcomeUnknown,
                                json!({
                                    "operation": "broadcastTransaction",
                                    "outcome": { "broadcast": "rejected", "rejection": rejection.to_json() },
                                }),
                            )
                            .detail(error),
                        );
                    }
                }
            }
            match result {
                Ok(()) => InvokeResult::ok_void(),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "deleteWallet" => {
            let db_name = match args.req_string(0, "dbName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match storage::database_exists(&db_name).await {
                Ok(false) => return InvokeResult::ok_bool(false),
                Ok(true) => {}
                Err(e) => return InvokeResult::from_zcash_err(e),
            }
            if runtime::open_db_name().as_deref() == Some(db_name.as_str()) {
                if let Err(e) = runtime::close() {
                    return InvokeResult::from_zcash_err(e);
                }
            }
            match storage::delete_database(&db_name).await {
                Ok(deleted) => InvokeResult::ok_bool(deleted),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "storageStats" => wrap_zcash(|| {
            let db_name = runtime::open_db_name()
                .ok_or_else(|| RuntimeError::new(ErrorCode::WalletNotOpen))?;
            let conn = storage::open_readonly_connection(&db_name)?;
            Ok(InvokeResult::ok_json(stats::storage_stats(&conn)?))
        }),
        "diagDatabaseExists" => {
            let db_name = match args.req_string(0, "dbName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match storage::database_exists(&db_name).await {
                Ok(exists) => InvokeResult::ok_bool(exists),
                Err(e) => InvokeResult::from_zcash_err(e),
            }
        }
        "diagDatabaseHealth" => wrap_zcash(|| {
            Ok(InvokeResult::ok_json(runtime::with_read_conn(
                stats::database_health,
            )?))
        }),
        _ => InvokeResult::unknown_method("zcash-runtime", method),
    }
}

fn wrap_zcash(f: impl FnOnce() -> Result<InvokeResult>) -> InvokeResult {
    match f() {
        Ok(res) => res,
        Err(e) => InvokeResult::from_zcash_err(e),
    }
}
