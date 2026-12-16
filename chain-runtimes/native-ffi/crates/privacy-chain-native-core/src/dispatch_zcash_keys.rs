//! Dispatch table for `onekey-zcash-keys` (19 stateless cryptographic methods).

use onekey_zcash_keys::{account_keys, keys, review, sign, transparent_prevouts, transparent_send};
use serde_json::json;
use zeroize::Zeroizing;

use crate::types::{take_binary, Args, InvokeResult};

/// Exhaustive method list checked against `zcash-keys-runtime/src/bindgen.rs` by tests.
pub const ZCASH_KEYS_METHODS: &[&str] = &[
    "setZip2009MainnetHeight",
    "transactionPolicy",
    "inspectTransaction",
    "validateAddress",
    "unifiedAddress",
    "ufvkFromAccountKeys",
    "pcztSignWithAccountKeys",
    "pcztRedactForHardwareSigner",
    "pcztVerifyReview",
    "transparentAddressFromUfvk",
    "transparentAccountPubKeyFromUfvk",
    "parseTransparentTransactions",
    "transparentTxQuote",
    "transparentTxBuildWithAccountXprv",
    "keysCapabilities",
    "transparentTxCreateWithAccountXpub",
    "transparentTxCombineHardwareSigned",
    "keysDependencyVersions",
    "transparentShieldCreateWithAccountXprv",
    "transparentShieldSignWithAccountXprv",
];

/// Fast pure-CPU methods safe to invoke synchronously (<2 ms).
pub fn is_fast_sync_method(method: &str) -> bool {
    matches!(
        method,
        "setZip2009MainnetHeight"
            | "transactionPolicy"
            | "validateAddress"
            | "keysCapabilities"
            | "keysDependencyVersions"
    )
}

pub fn dispatch(method: &str, args_json: &str, mut bins: Vec<Vec<u8>>) -> InvokeResult {
    let mut args = match Args::parse(method, args_json) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match method {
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
        "transactionPolicy" => {
            let target_height = match args.req_u32(0, "targetHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let policy = onekey_zcash_send_policy::transaction_policy(
                &zcash_protocol::consensus::MAIN_NETWORK,
                zcash_protocol::consensus::BlockHeight::from_u32(target_height),
            );
            match serde_json::to_string(&policy) {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::err("SERIALIZE_ERROR", json!({}), Some(e.to_string())),
            }
        }
        "inspectTransaction" => {
            let req = match args.req_str(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match onekey_zcash_keys::transaction_history::inspect_json(req) {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "validateAddress" => {
            let network = match args.req_str(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let address = match args.req_str(1, "address") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match keys::validate_address(network, address) {
                Ok(valid) => InvokeResult::ok_bool(valid),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "unifiedAddress" => {
            let network = match args.req_str(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let ufvk = match args.req_str(1, "ufvk") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let policy = match args.req_str(2, "receiverPolicy") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match keys::unified_address_with(network, ufvk, policy) {
                Ok(addr) => InvokeResult::ok_value(json!(addr)),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "ufvkFromAccountKeys" => {
            let network = match args.req_str(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xpub = match args.req_str(1, "accountXpub") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_index = match args.req_u32(2, "accountIndex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let orchard_sk = match take_binary(method, &mut bins, 0, "orchardSk") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            match account_keys::ufvk_from_account_keys(
                network,
                &orchard_sk,
                account_xpub,
                account_index,
            ) {
                Ok(ufvk) => InvokeResult::ok_value(json!(ufvk)),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "pcztSignWithAccountKeys" => {
            let network = match args.req_string(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xprv = match args.take_secret_string(1, "accountXprv") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let account_index = match args.req_u32(2, "accountIndex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let review_json = match args.req_string(3, "reviewJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let orchard_sk = match take_binary(method, &mut bins, 0, "orchardSk") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let pczt_bytes = match take_binary(method, &mut bins, 1, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match account_keys::sign_reviewed_pczt(
                &network,
                &orchard_sk,
                &account_xprv,
                account_index,
                &pczt_bytes,
                &review_json,
            ) {
                Ok(signed) => InvokeResult::ok_binary(signed),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "pcztRedactForHardwareSigner" => {
            let pczt_bytes = match take_binary(method, &mut bins, 0, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match sign::redact_for_hardware_signer(&pczt_bytes) {
                Ok(redacted) => InvokeResult::ok_binary(redacted),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "pcztVerifyReview" => {
            let review_json = match args.req_str(0, "reviewJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pczt_bytes = match take_binary(method, &mut bins, 0, "pcztBytes") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match review::verify_json(&pczt_bytes, review_json) {
                Ok(()) => InvokeResult::ok_void(),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "transparentAddressFromUfvk" => {
            let network = match args.req_str(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let ufvk = match args.req_str(1, "ufvk") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match keys::transparent_address(network, ufvk) {
                Ok(addr) => InvokeResult::ok_value(json!(addr)),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "transparentAccountPubKeyFromUfvk" => {
            let network = match args.req_str(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let ufvk = match args.req_str(1, "ufvk") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match keys::transparent_account_pubkey(network, ufvk) {
                Ok(pk) => InvokeResult::ok_value(json!(pk)),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "parseTransparentTransactions" => {
            let req = match args.req_str(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match transparent_prevouts::parse_json(req) {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "transparentTxQuote" => {
            let req = match args.req_str(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match transparent_send::quote_json(req) {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "transparentTxBuildWithAccountXprv" => {
            let req = match args.req_string(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xprv = match args.take_secret_string(1, "accountXprv") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            match transparent_send::build_with_account_xprv_json(&req, &account_xprv) {
                Ok(s) => InvokeResult::ok_json(s),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "keysCapabilities" => InvokeResult::ok_value(json!({
            "sign": {
                "orchard": sign::SIGN_ORCHARD,
                "sapling": sign::SIGN_SAPLING,
                "transparent": sign::SIGN_TRANSPARENT,
                "ironwood": sign::SIGN_IRONWOOD,
            },
            "accountKeys": {
                "network": "main",
                "ufvk": true,
                "pcztSign": true,
            },
            "transparentTx": {
                "network": "main",
                "version": 6,
                "quote": true,
                "buildWithAccountXprv": true,
                "createWithAccountXpub": true,
                "combineHardwareSigned": true,
            },
            "transparentShield": {
                "createWithAccountXprv": transparent_send::shielding::SHIELD_CREATE_WITH_ACCOUNT_XPRV,
                "signWithAccountXprv": transparent_send::shielding::SHIELD_SIGN_WITH_ACCOUNT_XPRV,
            },
        })),
        "transparentTxCreateWithAccountXpub" => {
            let req = match args.req_str(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xpub = match args.req_str(1, "accountXpub") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let seed_fp = match args.req_str(2, "seedFingerprintHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let ufvk = match args.opt_str(3) {
                Ok(v) => v,
                Err(e) => return e,
            };
            match transparent_send::shielding::create_with_account_xpub(
                req,
                account_xpub,
                seed_fp,
                ufvk.as_deref(),
            ) {
                Ok(bytes) => InvokeResult::ok_binary(bytes),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "transparentTxCombineHardwareSigned" => {
            let req = match args.req_str(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xpub = match args.req_str(1, "accountXpub") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let ufvk = match args.opt_str(2) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let original = match take_binary(method, &mut bins, 0, "original") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let signed = match take_binary(method, &mut bins, 1, "signed") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match transparent_send::shielding::combine_hardware_signed(
                req,
                account_xpub,
                &original,
                &signed,
                ufvk.as_deref(),
            ) {
                Ok(bytes) => InvokeResult::ok_binary(bytes),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "keysDependencyVersions" => InvokeResult::ok_value(onekey_zcash_keys::dependency_versions()),
        "transparentShieldCreateWithAccountXprv" => {
            let req = match args.req_string(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xprv = match args.take_secret_string(1, "accountXprv") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let ufvk = match args.opt_str(2) {
                Ok(v) => v,
                Err(e) => return e,
            };
            match transparent_send::shielding::create_with_account_xprv(
                &req,
                &account_xprv,
                ufvk.as_deref(),
            ) {
                Ok(bytes) => InvokeResult::ok_binary(bytes),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        "transparentShieldSignWithAccountXprv" => {
            let req = match args.req_string(0, "requestJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let account_xprv = match args.take_secret_string(1, "accountXprv") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let ufvk = match args.opt_str(2) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let original = match take_binary(method, &mut bins, 0, "original") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let pczt = match take_binary(method, &mut bins, 1, "pczt") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match transparent_send::shielding::sign_with_account_xprv(
                &req,
                &account_xprv,
                &original,
                &pczt,
                ufvk.as_deref(),
            ) {
                Ok(bytes) => InvokeResult::ok_binary(bytes),
                Err(e) => InvokeResult::from_keys_err(e),
            }
        }
        _ => InvokeResult::unknown_method("zcash-keys", method),
    }
}
