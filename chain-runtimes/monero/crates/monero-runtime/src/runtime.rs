//! Session state across calls.
//!
//! Holds only the database connection and node client; no caches, timers or
//! background tasks.

use std::cell::{Cell, RefCell};

use crate::error::{ErrorCode, Result, RuntimeError};
use crate::network::Daemon;
use crate::wallet::Db;
use monero_wallet::address::Network;

thread_local! {
    static DB: RefCell<Option<Db>> = const { RefCell::new(None) };
    static DAEMON: RefCell<Option<Daemon>> = const { RefCell::new(None) };
    /// Network of the current node, from its genesis block at connect. Set and cleared with DAEMON.
    static DAEMON_NETWORK: Cell<Option<Network>> = const { Cell::new(None) };
    static DB_NAME: RefCell<Option<String>> = const { RefCell::new(None) };

    // Async operations take DB out across awaits, and awaits allow re-entrant
    // host calls: without these guards an openWallet(B) during A's scan would
    // let A put DB(A) back under DB_NAME B.
    static BUSY: Cell<bool> = const { Cell::new(false) };
    static GENERATION: Cell<u64> = const { Cell::new(0) };

    // Separate from GENERATION: switching nodes leaves DB untouched, and an in-flight
    // fetch must not restore the old node.
    static DAEMON_GENERATION: Cell<u64> = const { Cell::new(0) };
}

fn assert_idle(operation: &str) -> Result<()> {
    if BUSY.with(Cell::get) {
        return Err(RuntimeError::with(
            ErrorCode::WalletBusy,
            serde_json::json!({ "operation": operation }),
        ));
    }
    Ok(())
}

/// Sets BUSY while held; Drop **always** clears it, including early returns and panic unwinding.
struct BusyGuard;

impl BusyGuard {
    fn acquire(operation: &str) -> Result<Self> {
        assert_idle(operation)?;
        BUSY.with(|b| b.set(true));
        Ok(Self)
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        BUSY.with(|b| b.set(false));
    }
}

fn bump_generation() {
    GENERATION.with(|g| g.set(g.get().wrapping_add(1)));
}

fn bump_daemon_generation() {
    DAEMON_GENERATION.with(|g| g.set(g.get().wrapping_add(1)));
}

fn daemon_generation() -> u64 {
    DAEMON_GENERATION.with(Cell::get)
}

/// `sampled` is taken before the client is borrowed. A mismatch means the node
/// was replaced or closed meanwhile, so drop the stale client instead.
fn put_daemon_back(daemon: Daemon, sampled: u64) {
    if daemon_generation() == sampled {
        DAEMON.with(|c| *c.borrow_mut() = Some(daemon));
    }
}

fn not_open() -> RuntimeError {
    RuntimeError::new(ErrorCode::WalletNotOpen)
}

fn no_daemon() -> RuntimeError {
    RuntimeError::new(ErrorCode::NodeNotConfigured)
}

/// Opens a wallet. Refused while an async operation is in flight, which would
/// otherwise silently write its results to the wrong database.
pub fn set_db(db: Db, db_name: &str) -> Result<()> {
    assert_idle("openWallet")?;
    DB.with(|c| *c.borrow_mut() = Some(db));
    DB_NAME.with(|c| *c.borrow_mut() = Some(db_name.to_owned()));
    bump_generation();
    Ok(())
}

/// Selects the node; an empty URL disables it.
///
/// The old node is dropped before connecting, so a replaced or disabled node gets
/// no further requests even if the new one fails. Last selection wins, as with
/// wallet2::set_daemon: a slower earlier connect that finishes after a later
/// selection or clear is discarded.
pub async fn select_node(url: &str) -> Result<()> {
    clear_daemon();
    if url.trim().is_empty() {
        return Ok(());
    }
    let selection = daemon_generation();
    let (daemon, network) = crate::network::connect(url).await?;
    if daemon_generation() == selection {
        DAEMON.with(|c| *c.borrow_mut() = Some(daemon));
        DAEMON_NETWORK.with(|n| n.set(Some(network)));
        crate::network::remember_node_url(url);
        bump_daemon_generation();
    }
    Ok(())
}

/// Wallet and node must be on the same network. A testnet wallet on a mainnet
/// node would scan and send real XMR.
fn check_node_network(node: Option<Network>, wallet: Network) -> Result<()> {
    if node == Some(wallet) {
        return Ok(());
    }
    Err(RuntimeError::with(
        ErrorCode::NodeNetworkMismatch,
        serde_json::json!({
            "nodeNetwork": node.map(crate::keys::network_name),
            "walletNetwork": crate::keys::network_name(wallet),
        }),
    ))
}

/// Network of the current node (by genesis block at connect); `None` without a node.
pub fn daemon_network() -> Option<Network> {
    DAEMON_NETWORK.with(Cell::get)
}

/// Disconnects the node. A borrowed client is discarded on return via the generation check.
/// Also invalidates a pending `select_node`.
pub fn clear_daemon() {
    DAEMON.with(|c| *c.borrow_mut() = None);
    DAEMON_NETWORK.with(|n| n.set(None));
    crate::network::forget_node_url();
    bump_daemon_generation();
}

pub fn open_db_name() -> Option<String> {
    DB_NAME.with(|c| c.borrow().clone())
}

/// Closes the wallet, dropping the database and client. Used for account deletion or network switches.
pub fn close() -> Result<()> {
    assert_idle("closeWallet")?;
    DB.with(|c| *c.borrow_mut() = None);
    DB_NAME.with(|c| *c.borrow_mut() = None);
    bump_generation();
    clear_daemon();
    Ok(())
}

/// Unconditionally clears thread-local session state after cancelling in-flight native actor tasks.
#[cfg(not(target_arch = "wasm32"))]
pub fn force_reset() {
    BUSY.with(|b| b.set(false));
    DB.with(|c| *c.borrow_mut() = None);
    DB_NAME.with(|c| *c.borrow_mut() = None);
    bump_generation();
    clear_daemon();
}

/// Runs a WAL truncate checkpoint on the currently open native database so
/// deleted sensitive rows are purged from both `.db` and `-wal`.
#[cfg(not(target_arch = "wasm32"))]
pub fn checkpoint_open_db() {
    DB.with(|c| {
        if let Some(db) = c.borrow().as_ref() {
            crate::storage::checkpoint_truncate(db.conn());
        }
    });
}

/// Borrows the database for a synchronous operation.
pub fn with_db<T>(f: impl FnOnce(&mut Db) -> Result<T>) -> Result<T> {
    let _guard = BusyGuard::acquire("walletOperation")?;
    DB.with(|c| {
        let mut slot = c.borrow_mut();
        let db = slot.as_mut().ok_or_else(not_open)?;
        f(db)
    })
}

/// Read-only borrow.
///
/// While an async operation has the database checked out, reports WALLET_BUSY,
/// not WALLET_NOT_OPEN: the host treats the latter as lost state and reopens.
pub fn with_db_read<T>(f: impl FnOnce(&Db) -> Result<T>) -> Result<T> {
    DB.with(|c| {
        let slot = c.borrow();
        let Some(db) = slot.as_ref() else {
            assert_idle("walletRead")?;
            return Err(not_open());
        };
        f(db)
    })
}

/// Borrows the database and node client for an async operation.
///
/// Take, use, put back: no `RefCell` borrow is held across awaits.
pub async fn with_db_and_daemon<T, F, Fut>(f: F) -> Result<T>
where
    F: FnOnce(Db, Daemon) -> Fut,
    Fut: std::future::Future<Output = (Db, Daemon, Result<T>)>,
{
    let guard = BusyGuard::acquire("walletOperation")?;
    let generation = GENERATION.with(Cell::get);
    let daemon_gen = daemon_generation();

    let db = DB.with(|c| c.borrow_mut().take()).ok_or_else(not_open)?;
    let daemon = match DAEMON.with(|c| c.borrow_mut().take()) {
        Some(d) => d,
        None => {
            DB.with(|cell| *cell.borrow_mut() = Some(db));
            return Err(no_daemon());
        }
    };
    if let Err(e) = check_node_network(DAEMON_NETWORK.with(Cell::get), db.network()) {
        DB.with(|cell| *cell.borrow_mut() = Some(db));
        DAEMON.with(|cell| *cell.borrow_mut() = Some(daemon));
        return Err(e);
    }

    let (db, daemon, out) = f(db, daemon).await;

    // If the wallet was replaced or closed meanwhile, **drop** this one;
    // putting it back would overwrite the current wallet.
    if GENERATION.with(Cell::get) != generation {
        drop(db);
    } else {
        DB.with(|c| *c.borrow_mut() = Some(db));
    }
    put_daemon_back(daemon, daemon_gen);
    drop(guard);
    out
}

/// Borrows only the node client, with its network; **no wallet needs to be open**.
///
/// Account creation needs the chain tip for the birthday before the database exists.
/// The network is read with the client, so a node switch during the call cannot pair
/// one node's answer with another node's network.
pub async fn with_daemon<T, F, Fut>(f: F) -> Result<T>
where
    F: FnOnce(Daemon, Option<Network>) -> Fut,
    Fut: std::future::Future<Output = (Daemon, Result<T>)>,
{
    let daemon_gen = daemon_generation();
    let daemon = DAEMON
        .with(|c| c.borrow_mut().take())
        .ok_or_else(no_daemon)?;
    let (daemon, result) = f(daemon, daemon_network()).await;
    put_daemon_back(daemon, daemon_gen);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use monero_wallet::address::Network;

    // Each test runs on its own thread, so thread_locals are isolated.

    fn open_memory_db() {
        let db = Db::open(":memory:", Network::Mainnet).expect("in-memory db");
        set_db(db, ":memory:").expect("open db");
    }

    #[test]
    fn operations_fail_cleanly_before_a_wallet_is_open() {
        let e = with_db_read(|_| Ok(())).unwrap_err();
        assert_eq!(e.code, ErrorCode::WalletNotOpen);
    }

    #[test]
    fn opening_then_closing_clears_the_name() {
        open_memory_db();
        assert_eq!(open_db_name().as_deref(), Some(":memory:"));
        close().unwrap();
        assert!(open_db_name().is_none());
        assert_eq!(
            with_db_read(|_| Ok(())).unwrap_err().code,
            ErrorCode::WalletNotOpen
        );
    }

    /// The wallet cannot be switched while borrowed, or the operation would
    /// silently write to the wrong database.
    #[test]
    fn switching_the_wallet_is_refused_while_an_operation_holds_it() {
        open_memory_db();
        let result = with_db(|_| {
            // Host opens a wallet while an operation is in progress
            let db2 = Db::open(":memory:", Network::Mainnet).expect("second db");
            Ok(set_db(db2, "other").map(|_| ()).unwrap_err().code)
        })
        .unwrap();
        assert_eq!(result, ErrorCode::WalletBusy);
    }

    /// The guard clears BUSY on the error path too; otherwise one failure
    /// would wedge the runtime in BUSY forever.
    #[test]
    fn the_busy_flag_is_cleared_even_when_the_operation_fails() {
        open_memory_db();
        let _ = with_db(|_| -> Result<()> { Err(RuntimeError::new(ErrorCode::InvalidRequest)) });
        assert!(!BUSY.with(Cell::get), "BUSY must be cleared on failure");
        // Usable again afterwards
        with_db(|_| Ok(())).expect("operations should work after a failure");
    }

    /// Without a node, node operations report NODE_NOT_CONFIGURED rather than a
    /// generic network error; the host handles them differently.
    #[test]
    fn daemon_operations_report_a_missing_node_distinctly() {
        open_memory_db();
        let e = futures_lite::future::block_on(with_db_and_daemon(|db, daemon| async move {
            (db, daemon, Ok(()))
        }))
        .unwrap_err();
        assert_eq!(e.code, ErrorCode::NodeNotConfigured);
        // DB must be put back when no client is available, or the wallet silently closes
        assert!(open_db_name().is_some(), "failure must not drop the db");
        with_db_read(|_| Ok(())).expect("db should still be open");
    }

    #[test]
    fn a_node_on_another_network_is_refused() {
        check_node_network(Some(Network::Mainnet), Network::Mainnet).unwrap();
        for (node, wallet) in [
            (Some(Network::Mainnet), Network::Stagenet),
            (Some(Network::Testnet), Network::Mainnet),
            (None, Network::Mainnet),
        ] {
            let e = check_node_network(node, wallet).unwrap_err();
            assert_eq!(e.code, ErrorCode::NodeNetworkMismatch);
        }
    }

    /// reqwest needs a Tokio reactor; current-thread keeps the thread_locals shared.
    fn block_on<F: std::future::Future>(f: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("Tokio runtime")
            .block_on(f)
    }

    const MAINNET_GENESIS: &str =
        "418015bb9ae982a1975da7d79277c2705727a56894ba0fb246adaabb1f4632e3";
    const TESTNET_GENESIS: &str =
        "48ca7cd3c8de5b6a4d53d2861fbdaedca141553559f9be9520068053cda8430b";

    /// Minimal mainnet node: every JSON-RPC call gets the genesis hash, after `delay`.
    fn fake_node(delay: std::time::Duration) -> String {
        fake_node_with(MAINNET_GENESIS, delay, 1, delay)
    }

    /// Minimal node: JSON-RPC calls get `genesis` after `delay`; `get_height`
    /// reports `height` after `height_delay`.
    fn fake_node_with(
        genesis: &'static str,
        delay: std::time::Duration,
        height: u64,
        height_delay: std::time::Duration,
    ) -> String {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
        let url = format!("http://{}", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut request = Vec::new();
                let mut buf = [0u8; 4096];
                // Read the headers, then the body by Content-Length.
                let body_len = loop {
                    let Ok(n) = stream.read(&mut buf) else {
                        break None;
                    };
                    if n == 0 {
                        break None;
                    }
                    request.extend_from_slice(&buf[..n]);
                    let text = String::from_utf8_lossy(&request).to_lowercase();
                    if let Some(end) = text.find("\r\n\r\n") {
                        let len = text
                            .lines()
                            .find_map(|l| l.strip_prefix("content-length:"))
                            .and_then(|v| v.trim().parse::<usize>().ok())
                            .unwrap_or(0);
                        break Some(end + 4 + len);
                    }
                };
                let Some(total) = body_len else { continue };
                while request.len() < total {
                    match stream.read(&mut buf) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => request.extend_from_slice(&buf[..n]),
                    }
                }
                let body = if request.starts_with(b"POST /get_height") {
                    std::thread::sleep(height_delay);
                    format!(r#"{{"height":{height},"status":"OK"}}"#)
                } else {
                    std::thread::sleep(delay);
                    format!(r#"{{"jsonrpc":"2.0","id":0,"result":"{genesis}"}}"#)
                };
                let _ = write!(
                    stream,
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        url
    }

    /// Last selection wins, as with wallet2::set_daemon: an earlier connect
    /// finishing after a later one must not install its node.
    #[test]
    fn a_slower_earlier_node_selection_does_not_win() {
        let slow = fake_node(std::time::Duration::from_millis(400));
        let fast = fake_node(std::time::Duration::ZERO);
        block_on(async {
            let later = async {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                select_node(&fast).await
            };
            let (a, b) = tokio::join!(select_node(&slow), later);
            a.expect("slow connect");
            b.expect("fast connect");
        });
        assert_eq!(crate::network::current_node_url(), Some(fast));
        assert_eq!(daemon_network(), Some(Network::Mainnet));
        assert!(DAEMON.with(|c| c.borrow().is_some()));
    }

    /// A tip keeps the network of the node that reported it, even when another node
    /// is selected before it arrives.
    #[test]
    fn a_chain_tip_keeps_the_network_of_the_node_that_reported_it() {
        let slow_mainnet = fake_node_with(
            MAINNET_GENESIS,
            std::time::Duration::ZERO,
            3_000_001,
            std::time::Duration::from_millis(400),
        );
        let testnet = fake_node_with(
            TESTNET_GENESIS,
            std::time::Duration::ZERO,
            1_500_001,
            std::time::Duration::ZERO,
        );
        block_on(async {
            select_node(&slow_mainnet).await.expect("connect mainnet");
            let tip = with_daemon(|daemon, network| async move {
                let r = crate::sync::chain_tip(&daemon)
                    .await
                    .map(|tip| (tip, network));
                (daemon, r)
            });
            let switch = async {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                select_node(&testnet).await
            };
            let (tip, switched) = tokio::join!(tip, switch);
            switched.expect("connect testnet");
            assert_eq!(
                daemon_network(),
                Some(Network::Testnet),
                "switch finished first"
            );
            assert_eq!(tip.expect("tip"), (3_000_000, Some(Network::Mainnet)));
        });
    }

    /// Disabling the node while a connect is pending keeps it disabled.
    #[test]
    fn clearing_the_node_cancels_a_pending_selection() {
        let slow = fake_node(std::time::Duration::from_millis(300));
        block_on(async {
            let clear = async {
                tokio::time::sleep(std::time::Duration::from_millis(50)).await;
                clear_daemon();
            };
            let (r, ()) = tokio::join!(select_node(&slow), clear);
            r.expect("connect");
        });
        assert!(crate::network::current_node_url().is_none());
        assert!(daemon_network().is_none());
        assert!(DAEMON.with(|c| c.borrow().is_none()));
    }

    /// A read during an async step is BUSY, not NOT_OPEN; the host reopens on the latter.
    #[test]
    fn reads_during_an_async_operation_report_busy() {
        open_memory_db();
        let node = fake_node(std::time::Duration::ZERO);
        block_on(async {
            select_node(&node).await.expect("connect");
            let code = with_db_and_daemon(|db, daemon| async move {
                let code = with_db_read(|_| Ok(())).unwrap_err().code;
                (db, daemon, Ok(code))
            })
            .await
            .expect("operation");
            assert_eq!(code, ErrorCode::WalletBusy);
        });
        with_db_read(|_| Ok(())).expect("readable after the operation");
    }

    /// Closing invalidates an in-flight client borrow, so it cannot restore
    /// the old node when it finishes.
    #[test]
    fn closing_invalidates_an_in_flight_daemon_borrow() {
        let sampled = daemon_generation();
        assert_eq!(
            daemon_generation(),
            sampled,
            "generation is stable when nothing happens"
        );
        close().expect("close should succeed on empty state");
        assert_ne!(
            daemon_generation(),
            sampled,
            "in-flight borrow must be invalid after close"
        );
    }
}
