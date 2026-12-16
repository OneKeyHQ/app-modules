//! Shared types, error envelopes, and argument decoding for the unified native runtime.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize, Serialize)]
pub enum Domain {
    #[serde(rename = "zcash-runtime")]
    ZcashRuntime,
    #[serde(rename = "zcash-keys")]
    ZcashKeys,
    #[serde(rename = "monero-runtime")]
    MoneroRuntime,
}

impl Domain {
    pub fn parse(s: &str) -> Result<Self, InvokeResult> {
        match s {
            "zcash-runtime" => Ok(Self::ZcashRuntime),
            "zcash-keys" => Ok(Self::ZcashKeys),
            "monero-runtime" => Ok(Self::MoneroRuntime),
            other => Err(InvokeResult::err(
                "INVALID_DOMAIN",
                json!({ "domain": other }),
                Some(format!("unknown domain: {other}")),
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ResetTarget {
    ZcashRuntime,
    MoneroRuntime,
    All,
}

impl ResetTarget {
    pub fn parse(s: &str) -> Result<Self, InvokeResult> {
        match s {
            "zcash-runtime" => Ok(Self::ZcashRuntime),
            "monero-runtime" => Ok(Self::MoneroRuntime),
            "all" | "zcash-keys" => Ok(Self::All),
            other => Err(InvokeResult::err(
                "INVALID_DOMAIN",
                json!({ "domain": other }),
                Some(format!("unknown reset target: {other}")),
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize, Serialize)]
pub enum Priority {
    #[serde(rename = "background")]
    Background,
    #[serde(rename = "utility")]
    #[default]
    Utility,
    #[serde(rename = "userInitiated")]
    UserInitiated,
}

impl Priority {
    pub fn parse(s: &str) -> Self {
        match s {
            "background" => Self::Background,
            "userInitiated" => Self::UserInitiated,
            _ => Self::Utility,
        }
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConfigureOptions {
    pub proxy_url: Option<String>,
    pub max_proving_threads: Option<usize>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerPolicy {
    pub proxy_url: Option<String>,
    pub max_proving_threads: Option<usize>,
    pub scan_throttle_ms: Option<u64>,
    pub paused: Option<bool>,
}

/// Uniform envelope returned across C-ABI / Nitro / napi-rs.
///
/// Matches the exact structured error contract `{ code, params, detail }` used
/// by WASM so TS error classification (`runtimeError.ts`) needs zero changes.
#[derive(Debug, Clone)]
pub struct InvokeResult {
    pub ok: bool,
    pub json_result: Option<String>,
    pub binary_result: Option<Vec<u8>>,
    pub error_json: Option<String>,
}

impl InvokeResult {
    pub fn ok_void() -> Self {
        Self {
            ok: true,
            json_result: None,
            binary_result: None,
            error_json: None,
        }
    }

    pub fn ok_json(json_str: String) -> Self {
        Self {
            ok: true,
            json_result: Some(json_str),
            binary_result: None,
            error_json: None,
        }
    }

    pub fn ok_value(value: Value) -> Self {
        Self::ok_json(value.to_string())
    }

    pub fn ok_bool(b: bool) -> Self {
        Self::ok_json(if b { "true".to_owned() } else { "false".to_owned() })
    }

    pub fn ok_u32(n: u32) -> Self {
        Self::ok_json(n.to_string())
    }

    pub fn ok_binary(bytes: Vec<u8>) -> Self {
        Self {
            ok: true,
            json_result: None,
            binary_result: Some(bytes),
            error_json: None,
        }
    }

    pub fn err(code: &str, params: Value, detail: Option<String>) -> Self {
        let payload = json!({
            "code": code,
            "params": params,
            "detail": detail,
        });
        Self {
            ok: false,
            json_result: None,
            binary_result: None,
            error_json: Some(payload.to_string()),
        }
    }

    pub fn from_zcash_err(e: onekey_zcash_runtime::RuntimeError) -> Self {
        Self {
            ok: false,
            json_result: None,
            binary_result: None,
            error_json: Some(e.to_json().to_string()),
        }
    }

    pub fn from_monero_err(e: onekey_monero_runtime::RuntimeError) -> Self {
        Self {
            ok: false,
            json_result: None,
            binary_result: None,
            error_json: Some(e.to_json().to_string()),
        }
    }

    pub fn from_keys_err(e: onekey_zcash_keys::KeysError) -> Self {
        let payload = json!({
            "code": e.code.as_str(),
            "params": e.params,
            "detail": e.detail,
        });
        Self {
            ok: false,
            json_result: None,
            binary_result: None,
            error_json: Some(payload.to_string()),
        }
    }

    pub fn cancelled(method: &str) -> Self {
        Self::err(
            "OPERATION_CANCELLED",
            json!({ "method": method }),
            Some("operation cancelled by host".to_owned()),
        )
    }

    pub fn unknown_method(domain: &str, method: &str) -> Self {
        Self::err(
            "METHOD_NOT_SUPPORTED",
            json!({ "domain": domain, "method": method }),
            Some(format!("unknown method {domain}.{method}")),
        )
    }

    pub fn invalid_args(method: &str, detail: impl Into<String>) -> Self {
        Self::err(
            "INVALID_REQUEST",
            json!({ "method": method }),
            Some(detail.into()),
        )
    }
}

/// Positional JSON array argument reader matching JS call tuples.
pub struct Args<'a> {
    method: &'a str,
    values: Vec<Value>,
}

impl<'a> Args<'a> {
    pub fn parse(method: &'a str, args_json: &str) -> Result<Self, InvokeResult> {
        let trimmed = args_json.trim();
        if trimmed.is_empty() {
            return Ok(Self {
                method,
                values: Vec::new(),
            });
        }
        let parsed: Value = serde_json::from_str(trimmed)
            .map_err(|e| InvokeResult::invalid_args(method, format!("argsJson parse error: {e}")))?;
        match parsed {
            Value::Array(values) => Ok(Self { method, values }),
            _ => Err(InvokeResult::invalid_args(
                method,
                "argsJson must be a JSON array",
            )),
        }
    }

    pub fn get(&self, index: usize) -> Option<&Value> {
        self.values.get(index).filter(|v| !v.is_null())
    }

    pub fn req_str(&self, index: usize, name: &str) -> Result<&str, InvokeResult> {
        self.get(index)
            .and_then(Value::as_str)
            .ok_or_else(|| InvokeResult::invalid_args(self.method, format!("missing string arg[{index}] ({name})")))
    }

    pub fn opt_str(&self, index: usize) -> Result<Option<String>, InvokeResult> {
        match self.get(index) {
            None => Ok(None),
            Some(v) => v
                .as_str()
                .map(|s| Some(s.to_owned()))
                .ok_or_else(|| InvokeResult::invalid_args(self.method, format!("arg[{index}] must be string or null"))),
        }
    }

    pub fn req_string(&self, index: usize, name: &str) -> Result<String, InvokeResult> {
        self.req_str(index, name).map(ToOwned::to_owned)
    }

    /// Takes ownership of a string argument (replacing it with `Null`) so secret strings can be zeroized.
    pub fn take_secret_string(&mut self, index: usize, name: &str) -> Result<String, InvokeResult> {
        let slot = self
            .values
            .get_mut(index)
            .ok_or_else(|| InvokeResult::invalid_args(self.method, format!("missing secret arg[{index}] ({name})")))?;
        match std::mem::replace(slot, Value::Null) {
            Value::String(s) => Ok(s),
            _ => Err(InvokeResult::invalid_args(
                self.method,
                format!("secret arg[{index}] ({name}) must be string"),
            )),
        }
    }

    pub fn req_bool(&self, index: usize, name: &str) -> Result<bool, InvokeResult> {
        self.get(index)
            .and_then(Value::as_bool)
            .ok_or_else(|| InvokeResult::invalid_args(self.method, format!("missing bool arg[{index}] ({name})")))
    }

    pub fn opt_bool(&self, index: usize) -> Result<Option<bool>, InvokeResult> {
        match self.get(index) {
            None => Ok(None),
            Some(v) => v
                .as_bool()
                .map(Some)
                .ok_or_else(|| InvokeResult::invalid_args(self.method, format!("arg[{index}] must be bool or null"))),
        }
    }

    pub fn req_u32(&self, index: usize, name: &str) -> Result<u32, InvokeResult> {
        let n = self
            .get(index)
            .and_then(Value::as_u64)
            .ok_or_else(|| InvokeResult::invalid_args(self.method, format!("missing u32 arg[{index}] ({name})")))?;
        u32::try_from(n).map_err(|_| {
            InvokeResult::invalid_args(self.method, format!("arg[{index}] ({name}) out of u32 range"))
        })
    }

    pub fn opt_u32(&self, index: usize) -> Result<Option<u32>, InvokeResult> {
        match self.get(index) {
            None => Ok(None),
            Some(v) => {
                let n = v.as_u64().ok_or_else(|| {
                    InvokeResult::invalid_args(self.method, format!("arg[{index}] must be u32 or null"))
                })?;
                u32::try_from(n).map(Some).map_err(|_| {
                    InvokeResult::invalid_args(self.method, format!("arg[{index}] out of u32 range"))
                })
            }
        }
    }

    pub fn req_i64(&self, index: usize, name: &str) -> Result<i64, InvokeResult> {
        match self.get(index) {
            Some(Value::Number(n)) => n.as_i64().ok_or_else(|| {
                InvokeResult::invalid_args(self.method, format!("arg[{index}] ({name}) out of i64 range"))
            }),
            Some(Value::String(s)) => s.parse::<i64>().map_err(|_| {
                InvokeResult::invalid_args(self.method, format!("arg[{index}] ({name}) invalid i64 string"))
            }),
            _ => Err(InvokeResult::invalid_args(
                self.method,
                format!("missing i64 arg[{index}] ({name})"),
            )),
        }
    }

    /// Accepts either a JSON integer or decimal string (for JS u64 safety across JSON bridges).
    pub fn req_u64(&self, index: usize, name: &str) -> Result<u64, InvokeResult> {
        match self.get(index) {
            Some(Value::Number(n)) => n.as_u64().ok_or_else(|| {
                InvokeResult::invalid_args(self.method, format!("arg[{index}] ({name}) out of u64 range"))
            }),
            Some(Value::String(s)) => s.parse::<u64>().map_err(|_| {
                InvokeResult::invalid_args(self.method, format!("arg[{index}] ({name}) invalid u64 string"))
            }),
            _ => Err(InvokeResult::invalid_args(
                self.method,
                format!("missing u64 arg[{index}] ({name})"),
            )),
        }
    }

    pub fn opt_u64(&self, index: usize) -> Result<Option<u64>, InvokeResult> {
        match self.get(index) {
            None => Ok(None),
            Some(Value::Number(n)) => n.as_u64().map(Some).ok_or_else(|| {
                InvokeResult::invalid_args(self.method, format!("arg[{index}] out of u64 range"))
            }),
            Some(Value::String(s)) => s.parse::<u64>().map(Some).map_err(|_| {
                InvokeResult::invalid_args(self.method, format!("arg[{index}] invalid u64 string"))
            }),
            _ => Err(InvokeResult::invalid_args(
                self.method,
                format!("arg[{index}] must be u64, decimal string, or null"),
            )),
        }
    }
}

pub fn take_binary(
    method: &str,
    bins: &mut [Vec<u8>],
    index: usize,
    name: &str,
) -> Result<Vec<u8>, InvokeResult> {
    bins.get_mut(index)
        .map(std::mem::take)
        .ok_or_else(|| InvokeResult::invalid_args(method, format!("missing binary input[{index}] ({name})")))
}
