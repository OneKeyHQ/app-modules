//! Per-chain dedicated OS actor threads (Tokio `current_thread` + `LocalSet`)
//! and a shared high-priority Rayon compute pool.
//!
//! Why dedicated single-threaded actors?
//! - Both `onekey-zcash-runtime::runtime` and `onekey-monero-runtime::runtime`
//!   keep their `!Send` `rusqlite::Connection` and client state in `thread_local!`.
//!   Running one dedicated OS thread per chain reuses both state machines verbatim
//!   with zero `unsafe`, while giving Zcash and Monero true 100% parallelism.
//! - Each actor thread sets low-power QoS (`QOS_CLASS_UTILITY` on Apple,
//!   `THREAD_PRIORITY_BACKGROUND` on Android/Linux) so background scanning runs
//!   on efficiency cores, while proving/signing offloads to the `USER_INITIATED`
//!   compute pool for Race-to-Sleep battery efficiency.

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock, RwLock};

use tokio::sync::{mpsc, oneshot};
use tokio_util::sync::CancellationToken;

use crate::types::InvokeResult;

#[derive(Debug, Clone, Copy)]
pub enum ThreadQos {
    Utility,
    UserInitiated,
}

/// Applies platform-appropriate QoS / niceness to the current OS thread.
pub fn apply_current_thread_qos(qos: ThreadQos) {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        // Apple qos_class_t values from <sys/qos.h>:
        // QOS_CLASS_USER_INITIATED = 0x19, QOS_CLASS_UTILITY = 0x11.
        extern "C" {
            fn pthread_set_qos_class_self_np(qos_class: u32, relative_priority: i32) -> i32;
        }
        let class = match qos {
            ThreadQos::Utility => 0x11,
            ThreadQos::UserInitiated => 0x19,
        };
        // SAFETY: `pthread_set_qos_class_self_np` operates only on the calling thread.
        unsafe {
            let _ = pthread_set_qos_class_self_np(class, 0);
        }
    }

    #[cfg(any(target_os = "android", target_os = "linux"))]
    {
        let niceness = match qos {
            ThreadQos::Utility => 10, // Matches Android THREAD_PRIORITY_BACKGROUND
            ThreadQos::UserInitiated => 0,
        };
        // SAFETY: `setpriority(PRIO_PROCESS, 0, niceness)` adjusts only the calling thread on Linux/Android.
        unsafe {
            let _ = libc::setpriority(libc::PRIO_PROCESS, 0, niceness);
        }
    }

    #[cfg(not(any(
        target_os = "ios",
        target_os = "macos",
        target_os = "android",
        target_os = "linux"
    )))]
    {
        let _ = qos;
    }
}

type BoxLocalFuture = Pin<Box<dyn Future<Output = InvokeResult> + 'static>>;
type JobFactory = Box<dyn FnOnce() -> BoxLocalFuture + Send + 'static>;

enum ActorCommand {
    Run {
        method: String,
        cancellable: bool,
        factory: JobFactory,
        reply: oneshot::Sender<InvokeResult>,
    },
    CancelAll {
        reply: oneshot::Sender<()>,
    },
    Reset {
        on_reset: Box<dyn FnOnce() + Send + 'static>,
        reply: oneshot::Sender<()>,
    },
}

pub struct ChainActor {
    tx: mpsc::UnboundedSender<ActorCommand>,
    cancel_token: Arc<RwLock<CancellationToken>>,
    paused: Arc<AtomicBool>,
    scan_throttle_ms: Arc<AtomicU64>,
}

impl ChainActor {
    pub fn spawn(
        name: &'static str,
        on_cancel_cleanup: impl Fn() + Send + 'static,
    ) -> Self {
        let (tx, mut rx) = mpsc::unbounded_channel::<ActorCommand>();
        let cancel_token = Arc::new(RwLock::new(CancellationToken::new()));
        let cancel_token_thread = Arc::clone(&cancel_token);
        let paused = Arc::new(AtomicBool::new(false));
        let scan_throttle_ms = Arc::new(AtomicU64::new(0));

        std::thread::Builder::new()
            .name(name.to_owned())
            .spawn(move || {
                apply_current_thread_qos(ThreadQos::Utility);
                let rt = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                    .expect("privacy-chain actor tokio runtime");
                let local = tokio::task::LocalSet::new();

                rt.block_on(local.run_until(async move {
                    while let Some(cmd) = rx.recv().await {
                        match cmd {
                            ActorCommand::Run {
                                method,
                                cancellable,
                                factory,
                                reply,
                            } => {
                                let fut = factory();
                                let res = if cancellable {
                                    let token = cancel_token_thread
                                        .read()
                                        .map(|g| g.clone())
                                        .unwrap_or_else(|_| CancellationToken::new());
                                    tokio::select! {
                                        biased;
                                        _ = token.cancelled() => {
                                            // Dropping an in-flight `with_db_and_*` future discards its
                                            // taken DB/client handles; reset thread-local state so DB_NAME
                                            // stays consistent and the host cleanly reopens on next call.
                                            on_cancel_cleanup();
                                            InvokeResult::cancelled(&method)
                                        }
                                        out = fut => out,
                                    }
                                } else {
                                    // Critical mutations (broadcasts, wallet open/close/delete, imports)
                                    // must run to completion so DB durability and tx state stay intact.
                                    fut.await
                                };
                                let _ = reply.send(res);
                            }
                            ActorCommand::CancelAll { reply } => {
                                swap_cancel_token(&cancel_token_thread);
                                let _ = reply.send(());
                            }
                            ActorCommand::Reset { on_reset, reply } => {
                                swap_cancel_token(&cancel_token_thread);
                                on_reset();
                                let _ = reply.send(());
                            }
                        }
                    }
                }));
            })
            .expect("spawn privacy-chain actor thread");

        Self {
            tx,
            cancel_token,
            paused,
            scan_throttle_ms,
        }
    }

    pub fn set_paused(&self, paused: bool) {
        self.paused.store(paused, Ordering::SeqCst);
    }

    pub fn set_scan_throttle_ms(&self, ms: u64) {
        self.scan_throttle_ms.store(ms, Ordering::SeqCst);
    }

    pub fn is_paused(&self) -> bool {
        self.paused.load(Ordering::SeqCst)
    }

    pub fn scan_throttle_ms(&self) -> u64 {
        self.scan_throttle_ms.load(Ordering::SeqCst)
    }

    /// Immediately cancels all currently running operations on this actor without waiting in queue.
    pub fn trigger_cancel_now(&self) {
        swap_cancel_token(&self.cancel_token);
    }

    pub fn submit<F, Fut>(
        &self,
        method: impl Into<String>,
        cancellable: bool,
        f: F,
    ) -> oneshot::Receiver<InvokeResult>
    where
        F: FnOnce() -> Fut + Send + 'static,
        Fut: Future<Output = InvokeResult> + 'static,
    {
        let (reply, rx) = oneshot::channel();
        let method = method.into();
        let factory: JobFactory = Box::new(move || Box::pin(f()));
        if self
            .tx
            .send(ActorCommand::Run {
                method: method.clone(),
                cancellable,
                factory,
                reply,
            })
            .is_err()
        {
            let (err_tx, err_rx) = oneshot::channel();
            let _ = err_tx.send(InvokeResult::err(
                "RUNTIME_UNAVAILABLE",
                serde_json::json!({ "method": method }),
                Some("privacy-chain actor thread terminated".to_owned()),
            ));
            return err_rx;
        }
        rx
    }

    pub fn cancel_all(&self) -> oneshot::Receiver<()> {
        self.trigger_cancel_now();
        let (reply, rx) = oneshot::channel();
        let _ = self.tx.send(ActorCommand::CancelAll { reply });
        rx
    }

    pub fn reset(&self, on_reset: impl FnOnce() + Send + 'static) -> oneshot::Receiver<()> {
        self.trigger_cancel_now();
        let (reply, rx) = oneshot::channel();
        let _ = self.tx.send(ActorCommand::Reset {
            on_reset: Box::new(on_reset),
            reply,
        });
        rx
    }
}

fn swap_cancel_token(slot: &Arc<RwLock<CancellationToken>>) {
    if let Ok(mut guard) = slot.write() {
        guard.cancel();
        *guard = CancellationToken::new();
    }
}

/// Shared high-priority compute pool for Halo2 proving, key derivation, and signing.
pub struct ComputePool {
    pool: RwLock<Arc<rayon::ThreadPool>>,
}

impl ComputePool {
    pub fn global() -> &'static Self {
        static POOL: OnceLock<ComputePool> = OnceLock::new();
        POOL.get_or_init(|| {
            let default_threads = default_compute_threads();
            Self {
                pool: RwLock::new(Arc::new(build_rayon_pool(default_threads))),
            }
        })
    }

    pub fn set_max_threads(&self, max_threads: usize) {
        let clamped = max_threads.clamp(1, 8);
        if let Ok(mut guard) = self.pool.write() {
            *guard = Arc::new(build_rayon_pool(clamped));
        }
    }

    pub fn spawn_result<F>(&self, work: F) -> oneshot::Receiver<InvokeResult>
    where
        F: FnOnce() -> InvokeResult + Send + 'static,
    {
        let (tx, rx) = oneshot::channel();
        let pool = self
            .pool
            .read()
            .map(|g| Arc::clone(&g))
            .unwrap_or_else(|_| Arc::new(build_rayon_pool(default_compute_threads())));
        pool.spawn(move || {
            let res = match std::panic::catch_unwind(std::panic::AssertUnwindSafe(work)) {
                Ok(r) => r,
                Err(_) => InvokeResult::err(
                    "NATIVE_PANIC",
                    serde_json::json!({}),
                    Some("panic inside privacy-chain compute pool".to_owned()),
                ),
            };
            let _ = tx.send(res);
        });
        rx
    }
}

fn default_compute_threads() -> usize {
    let cpus = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(2);
    (cpus / 2).clamp(2, 4)
}

fn build_rayon_pool(num_threads: usize) -> rayon::ThreadPool {
    rayon::ThreadPoolBuilder::new()
        .num_threads(num_threads)
        .thread_name(|i| format!("privacy-compute-{i}"))
        .start_handler(|_| apply_current_thread_qos(ThreadQos::UserInitiated))
        .build()
        .expect("build privacy-chain rayon compute pool")
}
