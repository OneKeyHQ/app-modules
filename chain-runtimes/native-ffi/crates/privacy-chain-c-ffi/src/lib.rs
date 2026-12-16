//! C-ABI FFI surface for `@onekeyfe/react-native-privacy-chain` (iOS & Android Nitro C++).
//!
//! Only the 8 `onekey_pc_*` symbols in this file are exported from the final
//! iOS static archive / Android `.so` (all internal `sqlite3_*`, `ring`, and
//! Rust symbols are hidden via exported-symbols-list / linker version-script).

use std::ffi::{c_char, c_void, CStr, CString};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::ptr;
use std::sync::OnceLock;

use privacy_chain_native_core::types::{Domain, InvokeResult, Priority, ResetTarget};

/// Single lightweight Tokio worker dedicated to resolving oneshot channels and
/// firing C callbacks without spawning an OS thread per async FFI call.
fn callback_rt() -> &'static tokio::runtime::Runtime {
    static RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
    RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("onekey-pc-cb")
            .build()
            .expect("privacy-chain callback runtime")
    })
}

#[repr(C)]
pub struct OneKeyPcBytes {
    pub ptr: *const u8,
    pub len: usize,
}

#[repr(C)]
pub struct OneKeyPcResult {
    pub ok: bool,
    pub json_result: *mut c_char,
    pub binary_ptr: *mut u8,
    pub binary_len: usize,
    pub error_json: *mut c_char,
}

pub type OneKeyPcResultCallback = extern "C" fn(user_data: *mut c_void, result: *mut OneKeyPcResult);
pub type OneKeyPcVoidCallback = extern "C" fn(user_data: *mut c_void);

struct SendPtr(*mut c_void);
// SAFETY: Callers guarantee `user_data` (a heap-allocated Nitro Promise context)
// is thread-safe to complete from a background Rust thread.
unsafe impl Send for SendPtr {}

fn read_c_str(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    // SAFETY: Caller passes a valid NUL-terminated UTF-8 C string.
    unsafe { CStr::from_ptr(ptr) }.to_string_lossy().into_owned()
}

fn copy_binary_inputs(inputs: *const OneKeyPcBytes, count: usize) -> Vec<Vec<u8>> {
    if inputs.is_null() || count == 0 {
        return Vec::new();
    }
    // SAFETY: Caller passes a valid array of `count` `OneKeyPcBytes` descriptors.
    let descriptors = unsafe { std::slice::from_raw_parts(inputs, count) };
    let mut out = Vec::with_capacity(count);
    for item in descriptors {
        if item.ptr.is_null() || item.len == 0 {
            out.push(Vec::new());
        } else {
            // SAFETY: Caller guarantees `[item.ptr, item.ptr + item.len)` is readable for the call duration.
            let slice = unsafe { std::slice::from_raw_parts(item.ptr, item.len) };
            out.push(slice.to_vec());
        }
    }
    out
}

fn into_c_string(opt: Option<String>) -> *mut c_char {
    match opt {
        None => ptr::null_mut(),
        Some(s) => {
            let sanitized = s.replace('\0', "");
            CString::new(sanitized)
                .map(CString::into_raw)
                .unwrap_or(ptr::null_mut())
        }
    }
}

fn into_c_result(res: InvokeResult) -> *mut OneKeyPcResult {
    let (binary_ptr, binary_len) = match res.binary_result {
        None => (ptr::null_mut(), 0),
        Some(mut bytes) => {
            bytes.shrink_to_fit();
            let len = bytes.len();
            let ptr = if len == 0 {
                ptr::null_mut()
            } else {
                let p = bytes.as_mut_ptr();
                std::mem::forget(bytes);
                p
            };
            (ptr, len)
        }
    };
    Box::into_raw(Box::new(OneKeyPcResult {
        ok: res.ok,
        json_result: into_c_string(res.json_result),
        binary_ptr,
        binary_len,
        error_json: into_c_string(res.error_json),
    }))
}

fn panic_result(context: &str) -> *mut OneKeyPcResult {
    into_c_result(InvokeResult::err(
        "NATIVE_PANIC",
        serde_json::json!({ "context": context }),
        Some(format!("panic inside {context}")),
    ))
}

#[no_mangle]
pub extern "C" fn onekey_pc_configure(
    data_dir: *const c_char,
    options_json: *const c_char,
) -> *mut OneKeyPcResult {
    catch_unwind(AssertUnwindSafe(|| {
        let dir = read_c_str(data_dir);
        let opts = read_c_str(options_json);
        into_c_result(privacy_chain_native_core::configure(&dir, &opts))
    }))
    .unwrap_or_else(|_| panic_result("onekey_pc_configure"))
}

#[no_mangle]
pub extern "C" fn onekey_pc_invoke_sync(
    domain: *const c_char,
    method: *const c_char,
    args_json: *const c_char,
    binary_inputs: *const OneKeyPcBytes,
    binary_count: usize,
) -> *mut OneKeyPcResult {
    catch_unwind(AssertUnwindSafe(|| {
        let domain_str = read_c_str(domain);
        let method_str = read_c_str(method);
        let args_str = read_c_str(args_json);
        let bins = copy_binary_inputs(binary_inputs, binary_count);
        let res = match Domain::parse(&domain_str) {
            Ok(d) => privacy_chain_native_core::invoke_sync(d, &method_str, &args_str, bins),
            Err(e) => e,
        };
        into_c_result(res)
    }))
    .unwrap_or_else(|_| panic_result("onekey_pc_invoke_sync"))
}

#[no_mangle]
pub extern "C" fn onekey_pc_invoke_async(
    domain: *const c_char,
    method: *const c_char,
    args_json: *const c_char,
    binary_inputs: *const OneKeyPcBytes,
    binary_count: usize,
    priority: *const c_char,
    user_data: *mut c_void,
    callback: OneKeyPcResultCallback,
) {
    let ud = SendPtr(user_data);
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let domain_str = read_c_str(domain);
        let method_str = read_c_str(method);
        let args_str = read_c_str(args_json);
        let priority_str = read_c_str(priority);
        let bins = copy_binary_inputs(binary_inputs, binary_count);

        let parsed_domain = match Domain::parse(&domain_str) {
            Ok(d) => d,
            Err(e) => {
                callback(ud.0, into_c_result(e));
                return;
            }
        };
        let rx = privacy_chain_native_core::invoke_async(
            parsed_domain,
            method_str.clone(),
            args_str,
            bins,
            Priority::parse(&priority_str),
        );
        callback_rt().spawn(async move {
            let ud = ud;
            let res = rx
                .await
                .unwrap_or_else(|_| InvokeResult::cancelled(&method_str));
            callback(ud.0, into_c_result(res));
        });
    }));

    if outcome.is_err() {
        callback(user_data, panic_result("onekey_pc_invoke_async"));
    }
}

#[no_mangle]
pub extern "C" fn onekey_pc_cancel_all(
    target: *const c_char,
    user_data: *mut c_void,
    callback: OneKeyPcVoidCallback,
) {
    let ud = SendPtr(user_data);
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let target_str = read_c_str(target);
        let parsed = ResetTarget::parse(&target_str).unwrap_or(ResetTarget::All);
        let rx = privacy_chain_native_core::cancel_all(parsed);
        callback_rt().spawn(async move {
            let ud = ud;
            let _ = rx.await;
            callback(ud.0);
        });
    }));
    if outcome.is_err() {
        callback(user_data);
    }
}

#[no_mangle]
pub extern "C" fn onekey_pc_reset_runtime(
    target: *const c_char,
    user_data: *mut c_void,
    callback: OneKeyPcVoidCallback,
) {
    let ud = SendPtr(user_data);
    let outcome = catch_unwind(AssertUnwindSafe(|| {
        let target_str = read_c_str(target);
        let parsed = ResetTarget::parse(&target_str).unwrap_or(ResetTarget::All);
        let rx = privacy_chain_native_core::reset_runtime(parsed);
        callback_rt().spawn(async move {
            let ud = ud;
            let _ = rx.await;
            callback(ud.0);
        });
    }));
    if outcome.is_err() {
        callback(user_data);
    }
}

#[no_mangle]
pub extern "C" fn onekey_pc_set_power_policy(policy_json: *const c_char) -> *mut OneKeyPcResult {
    catch_unwind(AssertUnwindSafe(|| {
        let policy = read_c_str(policy_json);
        into_c_result(privacy_chain_native_core::set_power_policy(&policy))
    }))
    .unwrap_or_else(|_| panic_result("onekey_pc_set_power_policy"))
}

#[no_mangle]
pub extern "C" fn onekey_pc_memory_warning() {
    let _ = catch_unwind(AssertUnwindSafe(|| {
        privacy_chain_native_core::handle_memory_warning();
    }));
}

#[no_mangle]
pub extern "C" fn onekey_pc_free_result(result: *mut OneKeyPcResult) {
    if result.is_null() {
        return;
    }
    // SAFETY: `result` was allocated by `into_c_result` and freed at most once.
    unsafe {
        let boxed = Box::from_raw(result);
        if !boxed.json_result.is_null() {
            let _ = CString::from_raw(boxed.json_result);
        }
        if !boxed.error_json.is_null() {
            let _ = CString::from_raw(boxed.error_json);
        }
        if !boxed.binary_ptr.is_null() && boxed.binary_len > 0 {
            let _ = Vec::from_raw_parts(boxed.binary_ptr, boxed.binary_len, boxed.binary_len);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Condvar, Mutex};

    struct CallbackState {
        done: Mutex<Option<(bool, Option<String>)>>,
        cv: Condvar,
    }

    extern "C" fn on_result(user_data: *mut c_void, result: *mut OneKeyPcResult) {
        let state = unsafe { Arc::from_raw(user_data as *const CallbackState) };
        let (ok, json) = unsafe {
            let r = &*result;
            let json = if r.json_result.is_null() {
                None
            } else {
                Some(CStr::from_ptr(r.json_result).to_string_lossy().into_owned())
            };
            (r.ok, json)
        };
        onekey_pc_free_result(result);
        let mut guard = state.done.lock().unwrap();
        *guard = Some((ok, json));
        state.cv.notify_one();
    }

    #[test]
    fn c_abi_sync_and_async_roundtrip() {
        let domain = CString::new("zcash-keys").unwrap();
        let method = CString::new("keysCapabilities").unwrap();
        let args = CString::new("[]").unwrap();

        let sync_res = onekey_pc_invoke_sync(
            domain.as_ptr(),
            method.as_ptr(),
            args.as_ptr(),
            ptr::null(),
            0,
        );
        unsafe {
            assert!((*sync_res).ok);
            let s = CStr::from_ptr((*sync_res).json_result).to_str().unwrap();
            assert!(s.contains("\"pcztSign\":true"));
        }
        onekey_pc_free_result(sync_res);

        let state = Arc::new(CallbackState {
            done: Mutex::new(None),
            cv: Condvar::new(),
        });
        let raw_state = Arc::into_raw(Arc::clone(&state)) as *mut c_void;
        let priority = CString::new("userInitiated").unwrap();
        onekey_pc_invoke_async(
            domain.as_ptr(),
            method.as_ptr(),
            args.as_ptr(),
            ptr::null(),
            0,
            priority.as_ptr(),
            raw_state,
            on_result,
        );

        let mut guard = state.done.lock().unwrap();
        while guard.is_none() {
            guard = state.cv.wait(guard).unwrap();
        }
        let (ok, json) = guard.take().unwrap();
        assert!(ok);
        assert!(json.unwrap().contains("\"orchard\":true"));
    }
}
