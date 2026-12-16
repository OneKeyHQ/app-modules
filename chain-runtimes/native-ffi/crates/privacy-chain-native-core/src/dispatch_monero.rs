//! Dispatch table for `onekey-monero-runtime` (34 methods, 100% parity with `bindgen.rs`).

use onekey_monero_runtime::{
    device_key_images, device_sign,
    error::{db_err, ErrorCode, Result, RuntimeError},
    keys, query, runtime, spend, storage, sync, wallet,
};
use serde_json::json;
use zeroize::Zeroizing;

use crate::types::{Args, InvokeResult};

/// Exhaustive method list verified against `monero-runtime/src/bindgen.rs` by tests.
pub const MONERO_RUNTIME_METHODS: &[&str] = &[
    "init",
    "storageRequiresWorkerRestart",
    "dependencyVersions",
    "openWallet",
    "closeWallet",
    "setNodeUrl",
    "chainTip",
    "addAccount",
    "listAccounts",
    "removeAccount",
    "deleteWallet",
    "registerSubaddress",
    "updateChainTip",
    "syncStep",
    "syncPeek",
    "rewindTo",
    "balance",
    "history",
    "transactionDetails",
    "importKeyImagesWithBip32Key",
    "exportKeyImageSyncData",
    "importDeviceKeyImages",
    "deriveAccount",
    "deriveSubaddress",
    "validateAddress",
    "setRequestHandler",
    "diagDatabase",
    "prepareTransaction",
    "prepareDeviceTransaction",
    "assembleDeviceTransaction",
    "signTransactionWithBip32Key",
    "verifyTransaction",
    "verifySignedTransaction",
    "broadcastTransaction",
];

/// Fast pure-CPU methods safe for `invoke_sync` (<2 ms, no DB/network).
pub fn is_fast_sync_method(method: &str) -> bool {
    matches!(
        method,
        "storageRequiresWorkerRestart" | "dependencyVersions" | "validateAddress" | "setRequestHandler"
    )
}

/// Pure-CPU stateless methods that can run on the high-priority compute pool without holding the DB actor.
pub fn is_stateless_compute_method(method: &str) -> bool {
    matches!(
        method,
        "deriveAccount"
            | "deriveSubaddress"
            | "assembleDeviceTransaction"
            | "signTransactionWithBip32Key"
            | "verifyTransaction"
            | "verifySignedTransaction"
    )
}

pub fn dispatch_stateless(method: &str, args_json: &str) -> InvokeResult {
    let mut args = match Args::parse(method, args_json) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match method {
        "storageRequiresWorkerRestart" => InvokeResult::ok_bool(storage::requires_worker_restart()),
        "dependencyVersions" => InvokeResult::ok_value(onekey_monero_runtime::dependency_versions()),
        "setRequestHandler" => InvokeResult::ok_void(), // Native uses built-in reqwest transport.
        "validateAddress" => {
            let network = match args.req_str(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let address = match args.req_str(1, "address") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match keys::parse_network(network) {
                Ok(net) => InvokeResult::ok_bool(keys::validate_address(net, address)),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "deriveAccount" => {
            let network = match args.req_string(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let bip32_hex = match args.take_secret_string(1, "bip32PrivateKeyHex") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            wrap_monero(|| {
                let net = keys::parse_network(&network)?;
                let raw = decode_secret_hex(&bip32_hex, "bip32PrivateKeyHex")?;
                let derived = keys::derive_from_bip32_key(net, &raw)?;
                Ok(InvokeResult::ok_value(json!({
                    "primaryAddress": derived.primary_address,
                    "spendPublicKeyHex": hex::encode(derived.spend_public_key),
                    "viewPrivateKeyHex": hex::encode(derived.view_private_key),
                })))
            })
        }
        "deriveSubaddress" => {
            let network = match args.req_string(0, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let spend_hex = match args.req_string(1, "spendPublicKeyHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let view_hex = match args.take_secret_string(2, "viewPrivateKeyHex") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let major = match args.req_u32(3, "major") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let minor = match args.req_u32(4, "minor") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let net = keys::parse_network(&network)?;
                let spend = decode_hex(&spend_hex, "spendPublicKeyHex")?;
                let view = decode_secret_hex(&view_hex, "viewPrivateKeyHex")?;
                let pair = keys::view_pair_from_bytes(&spend, &view)?;
                let address = keys::subaddress(&pair, net, major, minor)?;
                Ok(InvokeResult::ok_value(json!({
                    "address": address,
                    "major": major,
                    "minor": minor,
                })))
            })
        }
        "assembleDeviceTransaction" => {
            let plan = match args.req_str(0, "devicePlanJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let signed = match args.req_str(1, "signedJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| Ok(InvokeResult::ok_value(device_sign::assemble(plan, signed)?)))
        }
        "signTransactionWithBip32Key" => {
            let signable_hex = match args.req_string(0, "signableHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let bip32_hex = match args.take_secret_string(1, "bip32PrivateKeyHex") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let review_json = match args.req_string(2, "reviewJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let raw = decode_secret_hex(&bip32_hex, "bip32PrivateKeyHex")?;
                let val = spend::sign_for_host_with_bip32_key(&signable_hex, &raw, &review_json)?;
                Ok(InvokeResult::ok_value(val))
            })
        }
        "verifyTransaction" => {
            let signable_hex = match args.req_str(0, "signableHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let review_json = match args.req_str(1, "reviewJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let req = onekey_monero_runtime::review::parse_request(review_json)?;
                onekey_monero_runtime::review::verify_unsigned(signable_hex, &req)?;
                Ok(InvokeResult::ok_void())
            })
        }
        "verifySignedTransaction" => {
            let signable_hex = match args.req_str(0, "signableHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let review_json = match args.req_str(1, "reviewJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let raw_hex = match args.req_str(2, "rawHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let req = onekey_monero_runtime::review::parse_request(review_json)?;
                let tx = onekey_monero_runtime::review::verify_signed(signable_hex, &req, raw_hex)?;
                Ok(InvokeResult::ok_value(json!(hex::encode(tx.hash()))))
            })
        }
        _ => InvokeResult::unknown_method("monero-runtime", method),
    }
}

/// Runs stateful/async Monero commands on the dedicated `monero-actor` thread.
pub async fn dispatch_actor(method: &str, args_json: &str) -> InvokeResult {
    if is_fast_sync_method(method) || is_stateless_compute_method(method) {
        return dispatch_stateless(method, args_json);
    }

    let mut args = match Args::parse(method, args_json) {
        Ok(a) => a,
        Err(e) => return e,
    };

    match method {
        "init" => InvokeResult::ok_void(),
        "openWallet" => {
            let db_name = match args.req_str(0, "dbName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let network = match args.req_str(1, "network") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let net = keys::parse_network(network)?;
                let db = wallet::Db::open(db_name, net)?;
                runtime::set_db(db, db_name)?;
                Ok(InvokeResult::ok_value(json!({
                    "dbName": db_name,
                    "network": network,
                })))
            })
        }
        "closeWallet" => wrap_monero(|| {
            runtime::close()?;
            Ok(InvokeResult::ok_void())
        }),
        "setNodeUrl" => {
            let url = match args.req_string(0, "url") {
                Ok(v) => v,
                Err(e) => return e,
            };
            match runtime::select_node(&url).await {
                Ok(()) => InvokeResult::ok_void(),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "chainTip" => {
            let r = runtime::with_daemon(|daemon, network| async move {
                let r = sync::chain_tip(&daemon).await.map(|tip| (tip, network));
                (daemon, r)
            })
            .await;
            match r {
                Ok((tip, network)) => InvokeResult::ok_value(json!({
                    "height": tip,
                    "network": network.map(keys::network_name),
                })),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "addAccount" => {
            let uuid = match args.req_string(0, "uuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let spend_hex = match args.req_string(1, "spendPublicKeyHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let view_hex = match args.take_secret_string(2, "viewPrivateKeyHex") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            let birthday_height = match args.req_u64(3, "birthdayHeight") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let force_rescan = match args.opt_bool(4) {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let spend = decode_hex(&spend_hex, "spendPublicKeyHex")?;
                let view = decode_secret_hex(&view_hex, "viewPrivateKeyHex")?;
                let result = runtime::with_db(|db| {
                    let identity = db.add_identity_with_rescan(
                        &uuid,
                        &spend,
                        &view,
                        birthday_height,
                        force_rescan.unwrap_or(false),
                    )?;
                    Ok(json!({
                        "accountId": identity.id,
                        "uuid": identity.uuid,
                        "primaryAddress": identity.primary_address,
                        "birthdayHeight": identity.birthday_height,
                    }))
                })?;
                Ok(InvokeResult::ok_value(result))
            })
        }
        "listAccounts" => wrap_monero(|| {
            let rows = runtime::with_db_read(|db| db.list_identities())?;
            let items: Vec<_> = rows
                .into_iter()
                .map(|(id, uuid, address)| {
                    json!({ "accountId": id, "uuid": uuid, "primaryAddress": address })
                })
                .collect();
            Ok(InvokeResult::ok_value(json!({ "items": items })))
        }),
        "removeAccount" => {
            let uuid = match args.req_str(0, "uuid") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let removed = runtime::with_db(|db| {
                    let removed = db.remove_identity(uuid)?;
                    db.reclaim_storage(storage::RECLAIM_PAGES_AFTER_DELETE);
                    storage::checkpoint_truncate(db.conn());
                    Ok(removed)
                })?;
                Ok(InvokeResult::ok_value(json!({ "removed": removed })))
            })
        }
        "deleteWallet" => {
            let db_name = match args.req_string(0, "dbName") {
                Ok(v) => v,
                Err(e) => return e,
            };
            if runtime::open_db_name().as_deref() == Some(db_name.as_str()) {
                if let Err(e) = runtime::close() {
                    return InvokeResult::from_monero_err(e);
                }
            }
            match storage::delete_database(&db_name).await {
                Ok(deleted) => InvokeResult::ok_value(json!({ "deleted": deleted })),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "registerSubaddress" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let major = match args.req_u32(1, "major") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let minor = match args.req_u32(2, "minor") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let label = match args.opt_str(3) {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let address = runtime::with_db(|db| {
                    db.register_subaddress(account_id, major, minor, label.as_deref())
                })?;
                Ok(InvokeResult::ok_value(json!({
                    "address": address,
                    "major": major,
                    "minor": minor,
                })))
            })
        }
        "updateChainTip" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let tip = match args.req_u64(1, "tip") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                runtime::with_db(|db| sync::update_chain_tip(db, account_id, tip))?;
                let progress = runtime::with_db_read(|db| sync::peek(db, account_id))?;
                Ok(InvokeResult::ok_value(progress))
            })
        }
        "syncStep" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let max_blocks = match args.req_u64(1, "maxBlocks") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let r = runtime::with_db_and_daemon(move |mut db, daemon| async move {
                let r = sync::step(&mut db, &daemon, account_id, max_blocks).await;
                if r.is_ok() {
                    db.reclaim_storage(storage::RECLAIM_PAGES_PER_STEP);
                }
                (db, daemon, r)
            })
            .await;
            match r {
                Ok(progress) => InvokeResult::ok_value(progress),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "syncPeek" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let v = runtime::with_db_read(|db| sync::peek(db, account_id))?;
                Ok(InvokeResult::ok_value(v))
            })
        }
        "rewindTo" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let height = match args.req_u64(1, "height") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let tip = match args.req_u64(2, "tip") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let v = runtime::with_db(|db| {
                    let v = sync::rewind_and_requeue(db, account_id, height, tip)?;
                    db.reclaim_storage(storage::RECLAIM_PAGES_AFTER_DELETE);
                    storage::checkpoint_truncate(db.conn());
                    Ok(v)
                })?;
                Ok(InvokeResult::ok_value(v))
            })
        }
        "balance" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let chain_tip = match args.opt_u64(1) {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let b = runtime::with_db_read(|db| query::balance(db, account_id, chain_tip))?;
                Ok(InvokeResult::ok_value(b.to_json()))
            })
        }
        "history" => {
            let account_id = match args.req_i64(0, "accountId") {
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
            wrap_monero(|| {
                let v = runtime::with_db_read(|db| query::history(db, account_id, limit, offset))?;
                Ok(InvokeResult::ok_value(v))
            })
        }
        "transactionDetails" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let txid_hex = match args.req_str(1, "txidHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let v =
                    runtime::with_db_read(|db| query::transaction_details(db, account_id, txid_hex))?;
                Ok(InvokeResult::ok_value(v))
            })
        }
        "importKeyImagesWithBip32Key" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let bip32_hex = match args.take_secret_string(1, "bip32PrivateKeyHex") {
                Ok(v) => Zeroizing::new(v),
                Err(e) => return e,
            };
            wrap_monero(|| {
                let raw = decode_secret_hex(&bip32_hex, "bip32PrivateKeyHex")?;
                let result = runtime::with_db(|db| {
                    spend::import_key_images_with_bip32_key(db, account_id, &raw)
                })?;
                Ok(InvokeResult::ok_value(json!({
                    "imported": result.imported,
                    "spendsFound": result.spends_found,
                })))
            })
        }
        "exportKeyImageSyncData" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let v = runtime::with_db_read(|db| device_key_images::export_sync_data(db, account_id))?;
                Ok(InvokeResult::ok_value(v))
            })
        }
        "importDeviceKeyImages" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let items_json = match args.req_str(1, "itemsJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            wrap_monero(|| {
                let result = runtime::with_db(|db| {
                    device_key_images::import_verified(db, account_id, items_json)
                })?;
                Ok(InvokeResult::ok_value(json!({
                    "imported": result.imported,
                    "spendsFound": result.spends_found,
                })))
            })
        }
        "diagDatabase" => wrap_monero(|| {
            let v = runtime::with_db_read(|db| {
                let mut counts = serde_json::Map::new();
                for table in [
                    "identities",
                    "subaddresses",
                    "outputs",
                    "transactions",
                    "blocks",
                    "scan_ranges",
                    "possible_spends",
                ] {
                    let n: i64 = db
                        .conn()
                        .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                        .map_err(|e| db_err("diagCount", e))?;
                    counts.insert(table.to_owned(), json!(n));
                }
                let pragma = |name: &str| -> Result<i64> {
                    db.conn()
                        .query_row(&format!("PRAGMA {name}"), [], |r| r.get(0))
                        .map_err(|e| db_err("diagPragma", e))
                };
                let page_size = pragma("page_size")?;
                let page_count = pragma("page_count")?;
                Ok(json!({
                    "dbName": runtime::open_db_name(),
                    "counts": counts,
                    "pageSize": page_size,
                    "pageCount": page_count,
                    "logicalBytes": page_size * page_count,
                }))
            })?;
            Ok(InvokeResult::ok_value(v))
        }),
        "prepareTransaction" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let recipients_json = match args.req_string(1, "recipientsJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let max_send = match args.req_bool(2, "maxSend") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let chain_tip = match args.req_u64(3, "chainTip") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let priority = match args.req_string(4, "priority") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let recipients = match parse_recipients(&recipients_json) {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_monero_err(e),
            };
            let fee_priority = match spend::parse_priority(&priority) {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_monero_err(e),
            };
            let r = runtime::with_db_and_daemon(move |db, daemon| async move {
                let refs: Vec<(&str, &str)> = recipients
                    .iter()
                    .map(|r| (r.address.as_str(), r.amount_atomic.as_str()))
                    .collect();
                let r = spend::prepare_for_host(
                    &db,
                    &daemon,
                    account_id,
                    &refs,
                    max_send,
                    chain_tip,
                    fee_priority,
                )
                .await;
                (db, daemon, r)
            })
            .await;
            match r {
                Ok(v) => InvokeResult::ok_value(v),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "prepareDeviceTransaction" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let recipients_json = match args.req_string(1, "recipientsJson") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let max_send = match args.req_bool(2, "maxSend") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let chain_tip = match args.req_u64(3, "chainTip") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let priority = match args.req_string(4, "priority") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let recipients = match parse_recipients(&recipients_json) {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_monero_err(e),
            };
            let fee_priority = match spend::parse_priority(&priority) {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_monero_err(e),
            };
            let r = runtime::with_db_and_daemon(move |db, daemon| async move {
                let refs: Vec<(&str, &str)> = recipients
                    .iter()
                    .map(|r| (r.address.as_str(), r.amount_atomic.as_str()))
                    .collect();
                let r = device_sign::prepare_for_host(
                    &db,
                    &daemon,
                    account_id,
                    &refs,
                    max_send,
                    chain_tip,
                    fee_priority,
                )
                .await;
                (db, daemon, r)
            })
            .await;
            match r {
                Ok(v) => InvokeResult::ok_value(v),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        "broadcastTransaction" => {
            let account_id = match args.req_i64(0, "accountId") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let raw = match args.req_string(1, "rawHex") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let chain_tip = match args.req_u64(2, "chainTip") {
                Ok(v) => v,
                Err(e) => return e,
            };
            let outgoing_atomic = match args.opt_str(3) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let change_atomic = match args.opt_str(4) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let signable_hex = match args.opt_str(5) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let review_json = match args.opt_str(6) {
                Ok(v) => v,
                Err(e) => return e,
            };
            let required = |value: Option<String>, field: &str| -> Result<String> {
                value.ok_or_else(|| {
                    RuntimeError::with(
                        ErrorCode::InvalidRequest,
                        json!({"field": field, "reason": "reviewRequired"}),
                    )
                })
            };
            let (request, amounts) = match (|| -> Result<_> {
                let req = onekey_monero_runtime::review::parse_request(&required(
                    review_json,
                    "reviewJson",
                )?)?;
                let amounts = spend::reviewed_broadcast_amounts(
                    &required(signable_hex, "signableHex")?,
                    &req,
                    &raw,
                    outgoing_atomic.as_deref(),
                    change_atomic.as_deref(),
                )?;
                Ok((req, amounts))
            })() {
                Ok(v) => v,
                Err(e) => return InvokeResult::from_monero_err(e),
            };
            let r = runtime::with_db_and_daemon(move |db, daemon| async move {
                let r = async {
                    let identity = db.identity_by_id(account_id)?;
                    onekey_monero_runtime::review::verify_sender(
                        &request,
                        &identity.view_pair,
                        db.network(),
                    )?;
                    spend::broadcast_signed(&db, &daemon, account_id, &raw, chain_tip, amounts)
                        .await
                }
                .await;
                (db, daemon, r)
            })
            .await;
            match r {
                Ok(v) => InvokeResult::ok_value(v),
                Err(e) => InvokeResult::from_monero_err(e),
            }
        }
        _ => InvokeResult::unknown_method("monero-runtime", method),
    }
}

fn wrap_monero(f: impl FnOnce() -> Result<InvokeResult>) -> InvokeResult {
    match f() {
        Ok(res) => res,
        Err(e) => InvokeResult::from_monero_err(e),
    }
}

fn decode_hex(value: &str, field: &str) -> Result<Vec<u8>> {
    hex::decode(value).map_err(|_| {
        RuntimeError::with(
            ErrorCode::InvalidKeyMaterial,
            json!({ "field": field, "reason": "notHex" }),
        )
    })
}

fn decode_secret_hex(value: &str, field: &str) -> Result<Zeroizing<Vec<u8>>> {
    let mut out = Zeroizing::new(vec![0u8; value.len() / 2]);
    hex::decode_to_slice(value, out.as_mut_slice()).map_err(|_| {
        RuntimeError::with(
            ErrorCode::InvalidKeyMaterial,
            json!({ "field": field, "reason": "notHex" }),
        )
    })?;
    Ok(out)
}

#[derive(serde::Deserialize)]
struct RecipientJson {
    address: String,
    #[serde(rename = "amountAtomic")]
    amount_atomic: String,
}

fn parse_recipients(recipients_json: &str) -> Result<Vec<RecipientJson>> {
    let recipients: Vec<RecipientJson> = serde_json::from_str(recipients_json).map_err(|e| {
        RuntimeError::with(
            ErrorCode::InvalidRequest,
            json!({ "field": "recipientsJson" }),
        )
        .detail(e)
    })?;
    if recipients.is_empty() {
        return Err(RuntimeError::with(
            ErrorCode::InvalidRequest,
            json!({ "field": "recipientsJson", "reason": "empty" }),
        ));
    }
    Ok(recipients)
}
