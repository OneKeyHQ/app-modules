use napi::bindgen_prelude::{Buffer, Uint8Array};
use napi_derive::napi;
use privacy_chain_native_core::types::{Domain, InvokeResult, Priority, ResetTarget};
use serde_json::json;

#[napi(object)]
pub struct NapiInvokeResult {
    pub ok: bool,
    pub json_result: Option<String>,
    pub binary_result: Option<Buffer>,
    pub error_json: Option<String>,
}

impl From<InvokeResult> for NapiInvokeResult {
    fn from(res: InvokeResult) -> Self {
        Self {
            ok: res.ok,
            json_result: res.json_result,
            binary_result: res.binary_result.map(Buffer::from),
            error_json: res.error_json,
        }
    }
}

fn collect_binaries(binary_inputs: Option<Vec<Uint8Array>>) -> Vec<Vec<u8>> {
    match binary_inputs {
        None => Vec::new(),
        Some(inputs) => inputs.into_iter().map(|buf| buf.as_ref().to_vec()).collect(),
    }
}

#[napi]
pub fn configure(data_dir: String, options_json: String) -> NapiInvokeResult {
    privacy_chain_native_core::configure(&data_dir, &options_json).into()
}

#[napi]
pub fn invoke_sync(
    domain: String,
    method: String,
    args_json: String,
    binary_inputs: Option<Vec<Uint8Array>>,
) -> NapiInvokeResult {
    let parsed_domain = match Domain::parse(&domain) {
        Ok(d) => d,
        Err(err) => return err.into(),
    };
    let bins = collect_binaries(binary_inputs);
    privacy_chain_native_core::invoke_sync(parsed_domain, &method, &args_json, bins).into()
}

#[napi]
pub async fn invoke_async(
    domain: String,
    method: String,
    args_json: String,
    binary_inputs: Option<Vec<Uint8Array>>,
    priority: Option<String>,
) -> NapiInvokeResult {
    let parsed_domain = match Domain::parse(&domain) {
        Ok(d) => d,
        Err(err) => return err.into(),
    };
    let parsed_priority = priority
        .as_deref()
        .map(Priority::parse)
        .unwrap_or(Priority::Utility);
    let bins = collect_binaries(binary_inputs);

    let rx = privacy_chain_native_core::invoke_async(
        parsed_domain,
        method,
        args_json,
        bins,
        parsed_priority,
    );
    match rx.await {
        Ok(res) => res.into(),
        Err(_) => InvokeResult::err(
            "INTERNAL_ERROR",
            json!({}),
            Some("native actor channel closed".to_owned()),
        )
        .into(),
    }
}

#[napi]
pub async fn cancel_all(target: String) -> napi::Result<()> {
    let parsed_target = match ResetTarget::parse(&target) {
        Ok(t) => t,
        Err(err) => {
            return Err(napi::Error::from_reason(
                err.error_json
                    .unwrap_or_else(|| "invalid cancelAll target".to_owned()),
            ));
        }
    };
    let _ = privacy_chain_native_core::cancel_all(parsed_target).await;
    Ok(())
}

#[napi]
pub async fn reset_runtime(target: String) -> napi::Result<()> {
    let parsed_target = match ResetTarget::parse(&target) {
        Ok(t) => t,
        Err(err) => {
            return Err(napi::Error::from_reason(
                err.error_json
                    .unwrap_or_else(|| "invalid resetRuntime target".to_owned()),
            ));
        }
    };
    let _ = privacy_chain_native_core::reset_runtime(parsed_target).await;
    Ok(())
}

#[napi]
pub fn set_power_policy(policy_json: String) -> NapiInvokeResult {
    privacy_chain_native_core::set_power_policy(&policy_json).into()
}

#[napi]
pub fn handle_memory_warning() {
    privacy_chain_native_core::handle_memory_warning();
}
