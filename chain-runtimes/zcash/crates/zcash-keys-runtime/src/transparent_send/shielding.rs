//! Stateless shielding from an explicit, host-owned transparent UTXO catalog.
use super::*;
use pczt::roles::{
    combiner::Combiner,
    creator::Creator,
    io_finalizer::IoFinalizer,
    signer::Signer,
    spend_finalizer::SpendFinalizer,
    updater::Updater,
    verifier::{OrchardError, TransparentError, Verifier},
};
use zcash_note_encryption::Domain;
use zcash_primitives::transaction::builder::{BuildConfig, Builder, BundlePadding};
use zcash_primitives::transaction::fees::fixed::FeeRule as FixedFeeRule;
use zcash_protocol::memo::MemoBytes;

/// Hosts check these before calling: older wasm builds lack the exports entirely.
pub const SHIELD_CREATE_WITH_ACCOUNT_XPRV: bool = true;
pub const SHIELD_SIGN_WITH_ACCOUNT_XPRV: bool = true;

fn failure(error: impl std::fmt::Debug) -> KeysError {
    KeysError::new(ErrorCode::TransactionBuildFailed).detail(format!("{error:?}"))
}

/// The Orchard external OVK upstream wallets seal outputs to others with; never the transparent OVK, which the xpub reveals.
fn outgoing_viewing_key(
    ufvk: Option<&str>,
    key: &AccountPubKey,
) -> Result<Option<orchard::keys::OutgoingViewingKey>> {
    let Some(ufvk) = ufvk else {
        return Ok(None);
    };
    let ufvk = zcash_keys::keys::UnifiedFullViewingKey::decode(&MAIN_NETWORK, ufvk)
        .map_err(|e| KeysError::new(ErrorCode::InvalidUfvk).detail(e))?;
    if ufvk.p2pkh() != Some(key) {
        return Err(mismatch());
    }
    let fvk = ufvk
        .orchard()
        .ok_or_else(|| KeysError::new(ErrorCode::InvalidUfvk))?;
    Ok(Some(fvk.to_ovk(zip32::Scope::External)))
}

pub fn create_with_account_xprv(
    request_json: &str,
    account_xprv: &str,
    ufvk: Option<&str>,
) -> Result<Vec<u8>> {
    let plan = plan_transaction(parse_request(request_json)?)?;
    let key = parse_account_xprv(account_xprv, u32::from(plan.account_index))?.to_account_pubkey();
    let ovk = outgoing_viewing_key(ufvk, &key)?;
    create_with_public_key(&plan, &key, ovk)
}

fn create_with_public_key(
    plan: &TransactionPlan,
    key: &AccountPubKey,
    ovk: Option<orchard::keys::OutgoingViewingKey>,
) -> Result<Vec<u8>> {
    let mut builder = Builder::new(
        MAIN_NETWORK,
        plan.target_height,
        BuildConfig::Standard {
            sapling_anchor: None,
            orchard_anchor: None,
            // No shielded spends, so the empty anchor needs no commitment tree.
            ironwood_anchor: plan
                .recipients
                .iter()
                .any(|output| matches!(output.address, RecipientAddress::Ironwood(_)))
                .then(orchard::Anchor::empty_tree),
            orchard_padding: BundlePadding::DEFAULT,
            ironwood_padding: BundlePadding::DEFAULT,
        },
    )
    .with_expiry_height(plan.expiry_height);
    for input in &plan.inputs {
        let pubkey = derive_public_key(key, input.path)?;
        let address = TransparentAddress::from_pubkey(&pubkey);
        if address.script().to_bytes() != input.script_pub_key {
            return Err(KeysError::new(ErrorCode::KeyMismatch));
        }
        builder
            .add_transparent_p2pkh_input(
                pubkey,
                OutPoint::new(*input.txid.as_ref(), input.request.vout),
                TxOut::new(input.value, address.script().into()),
            )
            .map_err(failure)?;
    }
    for output in &plan.recipients {
        match output.address {
            RecipientAddress::Transparent(address) => builder
                .add_transparent_output(&address, output.value)
                .map_err(failure)?,
            RecipientAddress::Ironwood(address) => builder
                .add_ironwood_output::<std::convert::Infallible>(
                    ovk.clone(),
                    address,
                    output.value,
                    output.memo.clone(),
                )
                .map_err(failure)?,
        }
    }
    if let Some((_, output, path)) = &plan.change {
        let pubkey = derive_public_key(key, *path)?;
        let address = TransparentAddress::from_pubkey(&pubkey);
        if address != require_transparent(output.address)? {
            return Err(KeysError::new(ErrorCode::KeyMismatch));
        }
        builder
            .add_transparent_output(&address, output.value)
            .map_err(failure)?;
    }
    // Use the plan's fee: sub-dust change was folded into it at quote time, and ZIP-317 would reject that with ChangeRequired.
    let parts = builder
        .build_for_pczt(rand::rng(), &FixedFeeRule::non_standard(plan.fee))
        .map_err(failure)?;
    let pczt = Creator::build_from_parts(parts.pczt_parts).map_err(failure)?;
    let mut transparent_index = 0;
    let mut ironwood_index = 0;
    let mut transparent_addresses = Vec::new();
    let mut ironwood_addresses = Vec::new();
    for output in &plan.recipients {
        match output.address {
            RecipientAddress::Transparent(_) => {
                transparent_addresses.push((transparent_index, output.user_address.clone()));
                transparent_index += 1;
            }
            RecipientAddress::Ironwood(_) => {
                let action_index = parts
                    .ironwood_meta
                    .output_action_index(ironwood_index)
                    .ok_or_else(mismatch)?;
                ironwood_addresses.push((action_index, output.user_address.clone()));
                ironwood_index += 1;
            }
        }
    }
    let pczt = Updater::new(pczt)
        .map_err(failure)?
        .update_transparent_with(|mut bundle| {
            for (index, address) in transparent_addresses {
                bundle.update_output_with(index, |mut output| {
                    output.set_user_address(address);
                    Ok(())
                })?;
            }
            Ok(())
        })
        .map_err(failure)?
        .update_ironwood_with(|mut bundle| {
            for (index, address) in ironwood_addresses {
                bundle.update_action_with(index, |mut action| {
                    action.set_output_user_address(address);
                    Ok(())
                })?;
            }
            Ok(())
        })
        .map_err(failure)?
        .finish();
    IoFinalizer::new(pczt)
        .finalize_io(rand::rng())
        .map_err(failure)?
        .serialize()
        .map_err(failure)
}

/// Unproved PCZT with device derivation metadata on every input and the change output.
pub fn create_with_account_xpub(
    request_json: &str,
    account_xpub: &str,
    seed_fingerprint_hex: &str,
    ufvk: Option<&str>,
) -> Result<Vec<u8>> {
    let plan = plan_transaction(parse_request(request_json)?)?;
    let key = parse_account_xpub(account_xpub, u32::from(plan.account_index))?;
    let fingerprint: [u8; 32] = hex::decode(seed_fingerprint_hex)
        .map_err(|_| KeysError::new(ErrorCode::InvalidTransactionRequest))?
        .try_into()
        .map_err(|_| KeysError::new(ErrorCode::InvalidTransactionRequest))?;
    let ovk = outgoing_viewing_key(ufvk, &key)?;
    let original = create_with_public_key(&plan, &key, ovk)?;
    let pczt = pczt::Pczt::parse(&original).map_err(failure)?;
    let derivation = |path: DerivationPath| {
        transparent::pczt::Bip32Derivation::parse(
            fingerprint,
            vec![
                44 | (1 << 31),
                133 | (1 << 31),
                path.account | (1 << 31),
                path.scope,
                path.index,
            ],
        )
        .map_err(failure)
    };
    let input_keys = plan
        .inputs
        .iter()
        .map(|input| {
            Ok((
                derive_public_key(&key, input.path)?.serialize(),
                derivation(input.path)?,
            ))
        })
        .collect::<Result<Vec<_>>>()?;
    let change_key = plan
        .change
        .as_ref()
        .map(|(_, _, path)| {
            Ok((
                derive_public_key(&key, *path)?.serialize(),
                derivation(*path)?,
            ))
        })
        .transpose()?;
    let change_index = plan
        .recipients
        .iter()
        .filter(|output| matches!(output.address, RecipientAddress::Transparent(_)))
        .count();
    let updated = Updater::new(pczt)
        .map_err(failure)?
        .update_transparent_with(|mut updater| {
            for (index, (public, path)) in input_keys.into_iter().enumerate() {
                updater.update_input_with(index, |mut input| {
                    input.set_bip32_derivation(public, path);
                    Ok(())
                })?;
            }
            if let Some((public, path)) = change_key {
                updater.update_output_with(change_index, |mut output| {
                    output.set_bip32_derivation(public, path);
                    Ok(())
                })?;
            }
            Ok(())
        })
        .map_err(failure)?
        .finish();
    updated.serialize().map_err(failure)
}

/// Verifies the device's signatures against the exact request before finalizing.
pub fn combine_hardware_signed(
    request_json: &str,
    account_xpub: &str,
    original: &[u8],
    signed: &[u8],
    ufvk: Option<&str>,
) -> Result<Vec<u8>> {
    let plan = plan_transaction(parse_request(request_json)?)?;
    let key = parse_account_xpub(account_xpub, u32::from(plan.account_index))?;
    let ovk = outgoing_viewing_key(ufvk, &key)?;
    let original = validate_original(
        &plan,
        &key,
        ovk.as_ref(),
        pczt::Pczt::parse(original).map_err(failure)?,
    )?;
    let original_signer = Signer::new(original.clone(), NetworkType::Main).map_err(failure)?;
    let combined = Combiner::new(vec![original, pczt::Pczt::parse(signed).map_err(failure)?])
        .combine()
        .map_err(failure)?;
    if combined.transparent().inputs().len() != plan.inputs.len() {
        return Err(mismatch());
    }
    let combined_signer = Signer::new(combined.clone(), NetworkType::Main).map_err(failure)?;
    let mut sighashes = Vec::with_capacity(plan.inputs.len());
    for index in 0..plan.inputs.len() {
        let approved = original_signer
            .transparent_sighash(index)
            .map_err(failure)?;
        if combined_signer
            .transparent_sighash(index)
            .map_err(failure)?
            != approved
        {
            return Err(mismatch());
        }
        sighashes.push(approved);
    }
    let combined = Verifier::new(combined)
        .map_err(failure)?
        .with_transparent(|bundle| {
            for (index, input) in bundle.inputs().iter().enumerate() {
                let public = derive_public_key(&key, plan.inputs[index].path)
                    .map_err(TransparentError::Custom)?;
                let signatures = input.partial_signatures();
                let signature = signatures
                    .get(&public.serialize())
                    .ok_or_else(|| TransparentError::Custom(mismatch()))?;
                if signatures.len() != 1
                    || signature.last() != Some(&1)
                    || input.script_sig().is_some()
                    || !crate::sign::is_sighash_all(input)
                {
                    return Err(TransparentError::Custom(mismatch()));
                }
                let signature =
                    secp256k1::ecdsa::Signature::from_der(&signature[..signature.len() - 1])
                        .map_err(|_| TransparentError::Custom(mismatch()))?;
                signature
                    .verify(
                        secp256k1::Message::from_digest(sighashes[index]),
                        &public,
                    )
                    .map_err(|_| TransparentError::Custom(mismatch()))?;
            }
            Ok(())
        })
        .map_err(failure)?
        .finish();
    SpendFinalizer::new(combined)
        .finalize_spends()
        .map_err(failure)?
        .serialize()
        .map_err(failure)
}

fn mismatch() -> KeysError {
    KeysError::new(ErrorCode::KeyMismatch)
}

fn validate_ironwood(
    bundle: &orchard::pczt::Bundle,
    plan: &TransactionPlan,
    ovk: Option<&orchard::keys::OutgoingViewingKey>,
) -> Result<()> {
    let mut expected = plan
        .recipients
        .iter()
        .filter_map(|output| match output.address {
            RecipientAddress::Ironwood(address) => {
                Some((address, u64::from(output.value), output.memo.clone()))
            }
            RecipientAddress::Transparent(_) => None,
        })
        .collect::<Vec<_>>();
    let total = expected.iter().map(|(_, value, _)| value).sum::<u64>();
    let action_count = if expected.is_empty() {
        0
    } else {
        expected.len().max(2)
    };
    if bundle.actions().len() != action_count
        || *bundle.bundle_version() != orchard::bundle::BundleVersion::ironwood_v3()
        || *bundle.anchor() != Some(orchard::Anchor::empty_tree())
        || bundle.value_sum().magnitude_sign().0 != total
        || (total != 0
            && !matches!(
                bundle.value_sum().magnitude_sign().1,
                orchard::value::Sign::Negative
            ))
    {
        return Err(mismatch());
    }
    bundle.verify_cross_address_restriction().map_err(failure)?;
    for action in bundle.actions() {
        let spend = action.spend();
        let output = action.output();
        if *spend.value() != Some(orchard::value::NoteValue::ZERO)
            || spend.dummy_sk().is_some()
            || spend.spend_auth_sig().is_none()
            || *spend.note_version() != orchard::note::NoteVersion::V3
            || *output.note_version() != orchard::note::NoteVersion::V3
        {
            return Err(mismatch());
        }
        action.verify_cv_net().map_err(failure)?;
        spend.verify_nullifier(None).map_err(failure)?;
        spend.verify_rk(None).map_err(failure)?;
        output.verify_note_commitment(spend).map_err(failure)?;
        let recipient = output.recipient().ok_or_else(mismatch)?;
        let value = output.value().ok_or_else(mismatch)?;
        let mut approved_memo = MemoBytes::empty();
        if value.inner() != 0 {
            let index = expected
                .iter()
                .position(|entry| entry.0 == recipient && entry.1 == value.inner())
                .ok_or_else(mismatch)?;
            approved_memo = expected.remove(index).2;
        }
        // A matching commitment does not prove the recipient can decrypt the note; dummy outputs are skipped.
        if value.inner() != 0 {
            let note = orchard::Note::from_parts(
                recipient,
                value,
                orchard::note::Rho::from_bytes(&spend.nullifier().to_bytes())
                    .into_option()
                    .ok_or_else(mismatch)?,
                output.rseed().ok_or_else(mismatch)?,
                *output.note_version(),
            )
            .into_option()
            .ok_or_else(mismatch)?;
            // The OVK seals only `out_ciphertext`, checked below.
            let encryptor = orchard::note_encryption::IronwoodNoteEncryption::new(
                None,
                note,
                *approved_memo.as_array(),
            );
            if encryptor.encrypt_note_plaintext().as_ref()
                != output.encrypted_note().enc_ciphertext.as_ref()
                || orchard::note_encryption::IronwoodDomain::epk_bytes(encryptor.epk()).0
                    != output.encrypted_note().epk_bytes
            {
                return Err(mismatch());
            }
            if let Some(ovk) = ovk {
                zcash_note_encryption::try_output_recovery_with_ovk(
                    &orchard::note_encryption::IronwoodDomain::for_pczt_action(action),
                    ovk,
                    action,
                    action.cv_net(),
                    &output.encrypted_note().out_ciphertext,
                )
                .ok_or_else(mismatch)?;
            }
        }
    }
    if !expected.is_empty() {
        return Err(mismatch());
    }
    Ok(())
}

/// With an OVK, every Ironwood payment must also be recoverable with it.
fn validate_original(
    plan: &TransactionPlan,
    key: &AccountPubKey,
    ovk: Option<&orchard::keys::OutgoingViewingKey>,
    pczt: pczt::Pczt,
) -> Result<pczt::Pczt> {
    let global = pczt.global();
    let has_ironwood = plan
        .recipients
        .iter()
        .any(|output| matches!(output.address, RecipientAddress::Ironwood(_)));
    let expected_anchor = has_ironwood.then(|| orchard::Anchor::empty_tree().to_bytes());
    if *global.tx_version() != zcash_protocol::constants::V6_TX_VERSION
        || *global.version_group_id() != zcash_protocol::constants::V6_VERSION_GROUP_ID
        || *global.consensus_branch_id()
            != u32::from(BranchId::for_height(&MAIN_NETWORK, plan.target_height))
        || *global.expiry_height() != u32::from(plan.expiry_height)
        || pczt::common::determine_lock_time(
            global,
            pczt.transparent().inputs(),
            pczt.transparent().pq_inputs(),
        ) != Some(0)
        || !pczt.sapling().spends().is_empty()
        || !pczt.sapling().outputs().is_empty()
        || !pczt.orchard().actions().is_empty()
        || *pczt.ironwood().anchor() != expected_anchor
        || (!has_ironwood
            && (!pczt.ironwood().actions().is_empty()
                || *pczt.ironwood().value_sum() != (0, false)))
        || pczt.transparent().inputs().len() != plan.inputs.len()
    {
        return Err(mismatch());
    }
    for (input, planned) in pczt.transparent().inputs().iter().zip(&plan.inputs) {
        let public = derive_public_key(key, planned.path)?;
        if input.prevout_txid() != planned.txid.as_ref()
            || *input.prevout_index() != planned.request.vout
            || *input.value() != u64::from(planned.value)
            || input.script_pubkey() != &planned.script_pub_key
            || TransparentAddress::from_pubkey(&public).script().to_bytes()
                != planned.script_pub_key
            || input
                .sequence()
                .is_some_and(|sequence| sequence != u32::MAX)
        {
            return Err(mismatch());
        }
    }
    let mut outputs = plan
        .recipients
        .iter()
        .filter_map(|output| match output.address {
            RecipientAddress::Transparent(address) => Some((address, output.value)),
            RecipientAddress::Ironwood(_) => None,
        })
        .collect::<Vec<_>>();
    if let Some((_, change, path)) = &plan.change {
        let address = require_transparent(change.address)?;
        let public = derive_public_key(key, *path)?;
        if TransparentAddress::from_pubkey(&public) != address {
            return Err(mismatch());
        }
        outputs.push((address, change.value));
    }
    if pczt.transparent().outputs().len() != outputs.len() {
        return Err(mismatch());
    }
    for (output, (address, value)) in pczt.transparent().outputs().iter().zip(outputs) {
        if *output.value() != u64::from(value)
            || *output.script_pubkey() != address.script().to_bytes()
        {
            return Err(mismatch());
        }
    }
    let verified = Verifier::new(pczt)
        .map_err(failure)?
        .with_transparent(|bundle| {
            if bundle.inputs().iter().any(|input| {
                !crate::sign::is_sighash_all(input)
                    || input.redeem_script().is_some()
                    || input.script_sig().is_some()
                    || !input.partial_signatures().is_empty()
                    || input.required_time_lock_time().is_some()
                    || input.required_height_lock_time().is_some()
            }) {
                return Err(TransparentError::Custom(mismatch()));
            }
            Ok(())
        })
        .map_err(failure)?;
    let verified = if has_ironwood {
        verified
            .with_ironwood(|bundle| {
                validate_ironwood(bundle, plan, ovk).map_err(OrchardError::Custom)
            })
            .map_err(failure)?
    } else {
        verified
    };
    Ok(verified.finish())
}

pub fn sign_with_account_xprv(
    request_json: &str,
    account_xprv: &str,
    original: &[u8],
    pczt: &[u8],
    ufvk: Option<&str>,
) -> Result<Vec<u8>> {
    let plan = plan_transaction(parse_request(request_json)?)?;
    let key = parse_account_xprv(account_xprv, u32::from(plan.account_index))?;
    let ovk = outgoing_viewing_key(ufvk, &key.to_account_pubkey())?;
    sign_with_key(&plan, &key, ovk.as_ref(), original, pczt)
}

fn sign_with_key(
    plan: &TransactionPlan,
    key: &AccountPrivKey,
    ovk: Option<&orchard::keys::OutgoingViewingKey>,
    original: &[u8],
    pczt: &[u8],
) -> Result<Vec<u8>> {
    let original = validate_original(
        plan,
        &key.to_account_pubkey(),
        ovk,
        pczt::Pczt::parse(original).map_err(failure)?,
    )?;
    let pczt = pczt::Pczt::parse(pczt).map_err(failure)?;
    // V6 excludes anchors from the effects hash (ZIP 374).
    if pczt.ironwood().anchor() != original.ironwood().anchor()
        || pczt.transparent().inputs().len() != plan.inputs.len()
    {
        return Err(mismatch());
    }
    let pczt = Verifier::new(pczt)
        .map_err(failure)?
        .with_transparent(|bundle| {
            if bundle
                .inputs()
                .iter()
                .any(|input| !crate::sign::is_sighash_all(input))
            {
                return Err(TransparentError::Custom(mismatch()));
            }
            Ok(())
        })
        .map_err(failure)?
        .finish();
    let original_signer = Signer::new(original, NetworkType::Main).map_err(failure)?;
    let mut signer = Signer::new(pczt, NetworkType::Main).map_err(failure)?;
    // After request validation, SIGHASH_ALL pins the prover to the approved effects.
    for index in 0..plan.inputs.len() {
        if original_signer
            .transparent_sighash(index)
            .map_err(failure)?
            != signer.transparent_sighash(index).map_err(failure)?
        {
            return Err(mismatch());
        }
    }
    for (index, input) in plan.inputs.iter().enumerate() {
        signer
            .sign_transparent(index, &derive_secret_key(key, input.path)?)
            .map_err(failure)?;
    }
    SpendFinalizer::new(signer.finish())
        .finalize_spends()
        .map_err(failure)?
        .serialize()
        .map_err(failure)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const SEED: [u8; 64] = [7; 64];

    fn xprv() -> String {
        crate::account_keys::test_keys::account_xprv(&SEED, 0)
    }

    fn create(request_json: &str) -> Result<Vec<u8>> {
        create_with_account_xprv(request_json, &xprv(), None)
    }

    fn sign(request_json: &str, original: &[u8], pczt: &[u8]) -> Result<Vec<u8>> {
        sign_with_account_xprv(request_json, &xprv(), original, pczt, None)
    }

    fn transparent_address(scope: u32, index: u32) -> TransparentAddress {
        let key = crate::account_keys::test_keys::account_priv_key(&SEED, 0);
        let secret = derive_secret_key(
            &key,
            DerivationPath {
                account: 0,
                scope,
                index,
            },
        )
        .unwrap();
        TransparentAddress::from_pubkey(&secp256k1::PublicKey::from_secret_key(&secret))
    }

    fn recipient(index: u32) -> String {
        let sk = orchard::keys::SpendingKey::from_bytes([7; 32]).unwrap();
        let fvk = orchard::keys::FullViewingKey::from(&sk);
        zcash_keys::address::UnifiedAddress::from_receivers(
            Some(fvk.address_at(index, zip32::Scope::External)),
            None,
            None,
            None,
            None,
        )
        .unwrap()
        .encode(&MAIN_NETWORK)
    }

    fn encode_transparent(addr: &TransparentAddress) -> String {
        zcash_keys::encoding::encode_transparent_address_p(&MAIN_NETWORK, addr)
    }

    fn request(send_max: bool) -> Value {
        let txid = format!("{:064x}", 1);
        json!({
            "network": "main", "accountIndex": 0,
            "targetHeight": 3_500_000, "expiryHeight": 3_500_020,
            "utxos": [{ "txid": txid, "vout": 0, "valueZat": "100000",
                "scriptPubKey": hex::encode(transparent_address(0, 0).script().to_bytes()),
                "isCoinbase": false, "confirmations": 1, "derivationPath": "m/44'/133'/0'/0/0" }],
            "selectedOutpoints": [{ "txid": txid, "vout": 0 }],
            "recipients": [{ "address": recipient(0), "amountZat": if send_max { Value::Null } else { "50000".into() } }],
            "sendMax": send_max,
            "change": if send_max { Value::Null } else { json!({
                "address": encode_transparent(&transparent_address(1, 0)),
                "derivationPath": "m/44'/133'/0'/1/0" }) },
        })
    }

    fn account_xpub() -> String {
        let key = crate::account_keys::test_keys::account_priv_key(&SEED, 0);
        let mut payload = vec![0x04, 0x88, 0xb2, 0x1e, 3, 0, 0, 0, 0];
        payload.extend_from_slice(&(1_u32 << 31).to_be_bytes());
        payload.extend_from_slice(&key.to_account_pubkey().serialize());
        bs58::encode(payload).with_check().into_string()
    }

    fn simulated_device_signature(original: &[u8]) -> Vec<u8> {
        simulated_device_signatures(original, 1)
    }

    fn simulated_device_signatures(original: &[u8], input_count: usize) -> Vec<u8> {
        let key = crate::account_keys::test_keys::account_priv_key(&SEED, 0);
        let mut signer =
            Signer::new(pczt::Pczt::parse(original).unwrap(), NetworkType::Main).unwrap();
        for index in 0..input_count {
            signer
                .sign_transparent(
                    index,
                    &derive_secret_key(
                        &key,
                        DerivationPath {
                            account: 0,
                            scope: 0,
                            index: 0,
                        },
                    )
                    .unwrap(),
                )
                .unwrap();
        }
        pczt::roles::redactor::Redactor::new(signer.finish())
            .unwrap()
            .redact_transparent_with(|mut bundle| {
                bundle.redact_inputs(|mut input| input.clear_bip32_derivation());
                bundle.redact_outputs(|mut output| output.clear_bip32_derivation());
            })
            .finish()
            .serialize()
            .unwrap()
    }

    // 100000 in, 83000/88000 out: sub-dust change folds into the fee instead of ChangeRequired.
    #[test]
    fn a_quote_with_sub_dust_change_folded_into_the_fee_still_builds() {
        let fingerprint = "00".repeat(32);
        let cases = [
            (recipient(0), "83000", false),
            (encode_transparent(&transparent_address(0, 9)), "88000", true),
        ];
        for (to, amount, hardware) in cases {
            let mut request = request(false);
            request["recipients"] = json!([{ "address": to, "amountZat": amount }]);
            let request = request.to_string();
            let quote: Value = serde_json::from_str(&quote_json(&request).unwrap()).unwrap();
            let folded = 100_000 - amount.parse::<u64>().unwrap();
            assert_eq!(quote["feeZat"], folded.to_string(), "surplus goes to fee");
            if hardware {
                create_with_account_xpub(&request, &account_xpub(), &fingerprint, None)
                    .expect("hardware path builds with the quoted fee");
            } else {
                create(&request).expect("software path builds with the quoted fee");
            }
        }
    }

    #[test]
    fn hardware_metadata_matches_each_external_output_after_action_randomization() {
        let mut request = request(false);
        request["recipients"] = json!([
            { "address": recipient(0), "amountZat": "10000" },
            { "address": recipient(1), "amountZat": "10000" },
            { "address": recipient(0), "amountZat": "10000" },
            { "address": encode_transparent(&transparent_address(0, 9)), "amountZat": "10000" },
        ]);
        for _ in 0..4 {
            let original = create_with_account_xpub(
                &request.to_string(),
                &account_xpub(),
                &"01".repeat(32),
                None,
            )
            .unwrap();
            let pczt = pczt::Pczt::parse(&original).unwrap();
            Verifier::new(pczt)
                .unwrap()
                .with_transparent::<KeysError, _>(|bundle| {
                    assert_eq!(bundle.inputs()[0].bip32_derivation().len(), 1);
                    let external = &bundle.outputs()[0];
                    let address = require_transparent(
                        parse_recipient_address(external.user_address().as_ref().unwrap()).unwrap(),
                    )
                    .unwrap();
                    assert_eq!(
                        address.script().to_bytes(),
                        external.script_pubkey().to_bytes()
                    );
                    assert!(external.bip32_derivation().is_empty());
                    assert_eq!(bundle.outputs()[1].bip32_derivation().len(), 1);
                    Ok(())
                })
                .unwrap()
                .with_ironwood::<KeysError, _>(|bundle| {
                    let mut displayed = Vec::new();
                    for action in bundle.actions() {
                        let output = action.output();
                        if output.value().unwrap().inner() == 0 {
                            continue;
                        }
                        let address = output.user_address().as_ref().unwrap();
                        let RecipientAddress::Ironwood(receiver) =
                            parse_recipient_address(address).unwrap()
                        else {
                            panic!("expected Ironwood recipient");
                        };
                        assert_eq!(Some(receiver), *output.recipient());
                        displayed.push(address.clone());
                    }
                    displayed.sort();
                    let mut expected = vec![recipient(0), recipient(1), recipient(0)];
                    expected.sort();
                    assert_eq!(displayed, expected);
                    Ok(())
                })
                .unwrap();
        }
    }

    #[test]
    fn hardware_requires_all_selected_inputs_and_rejects_invalid_public_material() {
        let mut request = request(false);
        let mut second = request["utxos"][0].clone();
        second["vout"] = 1.into();
        request["utxos"].as_array_mut().unwrap().push(second);
        let mut outpoint = request["selectedOutpoints"][0].clone();
        outpoint["vout"] = 1.into();
        request["selectedOutpoints"]
            .as_array_mut()
            .unwrap()
            .push(outpoint);
        let request = request.to_string();
        let original =
            create_with_account_xpub(&request, &account_xpub(), &"01".repeat(32), None).unwrap();
        assert!(combine_hardware_signed(
            &request,
            &account_xpub(),
            &original,
            &simulated_device_signatures(&original, 1),
            None
        )
        .is_err());
        let signed = simulated_device_signatures(&original, 2);
        let finalized =
            combine_hardware_signed(&request, &account_xpub(), &original, &signed, None).unwrap();
        assert!(
            combine_hardware_signed(&request, &account_xpub(), &original, &finalized, None)
                .is_err()
        );
        let parsed = pczt::Pczt::parse(&signed).unwrap();
        let mut signature = Vec::new();
        Verifier::new(parsed)
            .unwrap()
            .with_transparent::<KeysError, _>(|bundle| {
                signature = bundle.inputs()[0]
                    .partial_signatures()
                    .values()
                    .next()
                    .unwrap()
                    .clone();
                Ok(())
            })
            .unwrap();
        let position = signed
            .windows(signature.len())
            .position(|bytes| bytes == signature.as_slice())
            .unwrap();
        let mut corrupted = signed.clone();
        corrupted[position + signature.len() - 3] ^= 1;
        assert!(
            combine_hardware_signed(&request, &account_xpub(), &original, &corrupted, None)
                .is_err()
        );
        assert!(create_with_account_xpub(&request, "not-an-xpub", &"01".repeat(32), None).is_err());
        assert!(create_with_account_xpub(&request, &account_xpub(), "01", None).is_err());
    }

    #[test]
    fn hardware_can_return_change_to_the_receive_address() {
        let receive = encode_transparent(&transparent_address(0, 0));
        for (destination, change_zat) in [(recipient(0), 35_000), (receive.clone(), 40_000)] {
            let mut request = request(false);
            request["recipients"][0]["address"] = destination.into();
            request["change"] = json!({
                "address": receive,
                "derivationPath": "m/44'/133'/0'/0/0",
            });
            let request_json = request.to_string();
            let original =
                create_with_account_xpub(&request_json, &account_xpub(), &"01".repeat(32), None)
                    .unwrap();
            let signed = simulated_device_signature(&original);
            let finalized =
                combine_hardware_signed(&request_json, &account_xpub(), &original, &signed, None)
                    .unwrap();
            Verifier::new(pczt::Pczt::parse(&finalized).unwrap())
                .unwrap()
                .with_transparent::<KeysError, _>(|bundle| {
                    let change = bundle.outputs().last().unwrap();
                    assert_eq!(u64::from(*change.value()), change_zat);
                    assert_eq!(
                        change.script_pubkey().to_bytes(),
                        transparent_address(0, 0).script().to_bytes()
                    );
                    assert_eq!(change.bip32_derivation().len(), 1);
                    assert!(bundle.inputs()[0].script_sig().is_some());
                    Ok(())
                })
                .unwrap();

            request["change"]["address"] = encode_transparent(&transparent_address(1, 0)).into();
            assert!(create_with_account_xpub(
                &request.to_string(),
                &account_xpub(),
                &"01".repeat(32),
                None
            )
            .is_err());
        }
    }

    #[test]
    fn hardware_public_construction_and_signature_validation_cover_both_destinations() {
        for transparent_destination in [false, true] {
            for send_max in [false, true] {
                let mut request = request(send_max);
                if transparent_destination {
                    request["recipients"][0]["address"] =
                        encode_transparent(&transparent_address(0, 9)).into();
                }
                let request_json = request.to_string();
                let original = create_with_account_xpub(
                    &request_json,
                    &account_xpub(),
                    &"01".repeat(32),
                    None,
                )
                .unwrap();
                let signed = simulated_device_signature(&original);
                let finalized = combine_hardware_signed(
                    &request_json,
                    &account_xpub(),
                    &original,
                    &signed,
                    None,
                )
                .unwrap();
                Verifier::new(pczt::Pczt::parse(&finalized).unwrap())
                    .unwrap()
                    .with_transparent::<KeysError, _>(|bundle| {
                        assert!(bundle.inputs()[0].script_sig().is_some());
                        Ok(())
                    })
                    .unwrap();
                let mut changed_request = request.clone();
                changed_request["expiryHeight"] = 3_500_021.into();
                let changed =
                    simulated_device_signature(&create(&changed_request.to_string()).unwrap());
                assert!(combine_hardware_signed(
                    &request_json,
                    &account_xpub(),
                    &original,
                    &changed,
                    None
                )
                .is_err());
                assert!(combine_hardware_signed(
                    &request_json,
                    &account_xpub(),
                    &original,
                    &original,
                    None
                )
                .is_err());
            }
        }
    }

    #[test]
    fn hardware_signs_a_copy_without_sapling_or_proving_fields() {
        for transparent_destination in [false, true] {
            let mut request = request(false);
            if transparent_destination {
                request["recipients"][0]["address"] =
                    encode_transparent(&transparent_address(0, 9)).into();
            }
            let request_json = request.to_string();
            let original =
                create_with_account_xpub(&request_json, &account_xpub(), &"01".repeat(32), None)
                    .unwrap();
            let redacted = crate::sign::redact_for_hardware_signer(&original).unwrap();
            assert!(redacted.len() < original.len());
            assert_eq!(
                crate::sign::redact_for_hardware_signer(&redacted).unwrap(),
                redacted
            );

            let from_original = combine_hardware_signed(
                &request_json,
                &account_xpub(),
                &original,
                &simulated_device_signature(&original),
                None,
            )
            .unwrap();
            let from_redacted = combine_hardware_signed(
                &request_json,
                &account_xpub(),
                &original,
                &simulated_device_signature(&redacted),
                None,
            )
            .unwrap();
            assert_eq!(from_redacted, from_original);
        }
    }

    fn mutate(bytes: &[u8], change: impl FnOnce(&mut Value)) -> Vec<u8> {
        let wire = pczt::v2::Pczt::try_from(pczt::Pczt::parse(bytes).unwrap()).unwrap();
        let mut value = serde_json::to_value(wire).unwrap();
        change(&mut value);
        serde_json::from_value::<pczt::v2::Pczt>(value)
            .unwrap()
            .serialize()
    }

    #[test]
    fn shielding_memo_is_bound_to_the_approved_request() {
        for max in [false, true] {
            for prefix in ["e4b8ade6968720f09f9982", "ff000102"] {
                let mut approved = request(max);
                approved["recipients"][0]["memoHex"] =
                    Value::String(format!("{prefix}{}", "00".repeat(512 - prefix.len() / 2)));
                let original = create(&approved.to_string()).unwrap();
                sign(&approved.to_string(), &original, &original).unwrap();
                approved["recipients"][0]["memoHex"] =
                    Value::String(format!("ff99{}", "00".repeat(510)));
                assert!(sign(&approved.to_string(), &original, &original).is_err());
                approved["recipients"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("memoHex");
                assert!(sign(&approved.to_string(), &original, &original).is_err());
            }
        }
    }

    #[test]
    fn signs_fixed_and_max_shielding_with_matching_request() {
        for send_max in [false, true] {
            let request = request(send_max).to_string();
            let original = create(&request).unwrap();
            sign(&request, &original, &original).unwrap();
        }
    }

    #[test]
    fn rejects_substitution_of_a_different_approved_request() {
        let request = request(false);
        let original = create(&request.to_string()).unwrap();
        for field in ["recipient", "amount", "input", "value", "change", "expiry"] {
            let mut changed = request.clone();
            match field {
                "recipient" => changed["recipients"][0]["address"] = recipient(1).into(),
                "amount" => changed["recipients"][0]["amountZat"] = "40000".into(),
                "input" => {
                    changed["utxos"][0]["vout"] = 1.into();
                    changed["selectedOutpoints"][0]["vout"] = 1.into();
                }
                "value" => changed["utxos"][0]["valueZat"] = "110000".into(),
                "change" => {
                    changed["change"]["address"] =
                        encode_transparent(&transparent_address(1, 1)).into();
                    changed["change"]["derivationPath"] = "m/44'/133'/0'/1/1".into();
                }
                "expiry" => changed["expiryHeight"] = 3_500_021.into(),
                _ => unreachable!(),
            }
            assert!(
                sign(&changed.to_string(), &original, &original).is_err(),
                "{field}"
            );
        }
    }

    /// Upstream `Signer` does not check semantics, so the generic signer must enforce `SIGHASH_ALL`.
    #[test]
    fn generic_signer_requires_sighash_all_on_transparent_inputs() {
        let keys = crate::account_keys::test_keys::signing_keys(&SEED, 0);
        let request = request(false).to_string();
        let original = create(&request).unwrap();

        crate::sign::sign_pczt_with_account_keys(&keys, &original)
            .expect("unmodified shielding PCZT must sign");

        let modified = mutate(&original, |value| {
            value["transparent"]["inputs"][0]["sighash_type"] = 2.into();
        });
        let e = crate::sign::sign_pczt_with_account_keys(&keys, &modified)
            .expect_err("non-ALL sighash_type must be rejected");
        assert_eq!(e.code, ErrorCode::PcztSignFailed);
        assert!(
            format!("{:?}", e.detail).contains("transparentInputSighashNotAll"),
            "expected a sighash policy error, got {e:?}"
        );
    }

    fn partial_signatures(pczt: &[u8]) -> Vec<Vec<(Vec<u8>, Vec<u8>)>> {
        let mut all = Vec::new();
        Verifier::new(pczt::Pczt::parse(pczt).unwrap())
            .unwrap()
            .with_transparent::<KeysError, _>(|bundle| {
                for input in bundle.inputs() {
                    all.push(
                        input
                            .partial_signatures()
                            .iter()
                            .map(|(k, v)| (k.to_vec(), v.clone()))
                            .collect(),
                    );
                }
                Ok(())
            })
            .unwrap();
        all
    }

    #[test]
    fn account_keys_and_seed_oracle_sign_the_same_transparent_inputs() {
        use crate::account_keys::test_keys;

        let mut request = request(false);
        let mut second = request["utxos"][0].clone();
        second["vout"] = 1.into();
        request["utxos"].as_array_mut().unwrap().push(second);
        request["selectedOutpoints"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "txid": format!("{:064x}", 1), "vout": 1 }));
        let original = create(&request.to_string()).unwrap();

        let signed =
            crate::sign::sign_pczt_with_account_keys(&test_keys::signing_keys(&SEED, 0), &original)
                .unwrap();

        let oracle = test_keys::usk(&SEED, 0);
        let secret = oracle
            .transparent()
            .unwrap()
            .derive_secret_key(
                TransparentKeyScope::EXTERNAL,
                NonHardenedChildIndex::from_index(0).unwrap(),
            )
            .unwrap();
        let mut signer =
            Signer::new(pczt::Pczt::parse(&original).unwrap(), NetworkType::Main).unwrap();
        for index in 0..2 {
            signer.sign_transparent(index, &secret).unwrap();
        }
        let by_oracle = signer.finish().serialize().unwrap();

        let signatures = partial_signatures(&signed);
        assert_eq!(signatures.len(), 2);
        assert!(signatures.iter().all(|input| input.len() == 1));
        assert_eq!(signatures, partial_signatures(&by_oracle));

        let checker =
            Signer::new(pczt::Pczt::parse(&original).unwrap(), NetworkType::Main).unwrap();
        for (index, input) in signatures.iter().enumerate() {
            let (public, signature) = &input[0];
            assert_eq!(signature.last(), Some(&1), "SIGHASH_ALL");
            secp256k1::ecdsa::Signature::from_der(&signature[..signature.len() - 1])
                .unwrap()
                .verify(
                    secp256k1::Message::from_digest(checker.transparent_sighash(index).unwrap()),
                    &secp256k1::PublicKey::from_slice(public).unwrap(),
                )
                .unwrap();
        }
    }

    #[test]
    fn rejects_modified_transparent_effects_and_sighash_policy() {
        let request = request(false).to_string();
        let original = create(&request).unwrap();
        for field in ["prevout_index", "value", "sighash_type", "sequence"] {
            let modified = mutate(&original, |value| {
                value["transparent"]["inputs"][0][field] = match field {
                    "value" => 110_000.into(),
                    "sighash_type" => 2.into(),
                    "sequence" => 1.into(),
                    _ => 1.into(),
                };
            });
            assert!(sign(&request, &modified, &modified).is_err(), "{field}");
            assert!(
                sign(&request, &original, &modified).is_err(),
                "prover {field}"
            );
        }
        let modified = mutate(&original, |value| {
            value["transparent"]["outputs"][0]["value"] = 1.into()
        });
        assert!(sign(&request, &modified, &modified).is_err());
        assert!(sign(&request, &original, &modified).is_err());
    }

    #[test]
    fn rejects_unreviewed_ironwood_actions_and_ciphertexts() {
        let request = request(false).to_string();
        let original = create(&request).unwrap();
        for field in [
            "anchor",
            "value_sum",
            "extra_action",
            "real_spend",
            "output_value",
            "ciphertext",
            "ephemeral_key",
        ] {
            let modified = mutate(&original, |value| {
                let bundle = &mut value["ironwood"];
                match field {
                    "anchor" => bundle["anchor"] = json!([0; 32].to_vec()),
                    "value_sum" => bundle["value_sum"][0] = 1.into(),
                    "extra_action" => {
                        let action = bundle["actions"][0].clone();
                        bundle["actions"].as_array_mut().unwrap().push(action);
                    }
                    "real_spend" => bundle["actions"][0]["spend"]["value"] = 1.into(),
                    _ => {
                        let output = &mut bundle["actions"]
                            .as_array_mut()
                            .unwrap()
                            .iter_mut()
                            .find(|action| action["output"]["value"].as_u64().unwrap() != 0)
                            .unwrap()["output"];
                        match field {
                            "output_value" => output["value"] = 1.into(),
                            "ciphertext" => {
                                output["enc_ciphertext"] = json!({ "Encrypted": vec![0u8; 580] })
                            }
                            "ephemeral_key" => output["ephemeral_key"] = json!([0; 32].to_vec()),
                            _ => unreachable!(),
                        }
                    }
                }
            });
            assert!(sign(&request, &modified, &modified).is_err(), "{field}");
            if field != "real_spend" && field != "output_value" {
                assert!(
                    sign(&request, &original, &modified).is_err(),
                    "prover {field}"
                );
            }
        }
    }

    #[test]
    fn account_xprv_has_the_same_authorization_checks() {
        let request = request(false).to_string();
        let xprv = xprv();
        let original = create_with_account_xprv(&request, &xprv, None).unwrap();
        sign_with_account_xprv(&request, &xprv, &original, &original, None).unwrap();
        let mut changed: Value = serde_json::from_str(&request).unwrap();
        changed["recipients"][0]["address"] = recipient(1).into();
        assert!(
            sign_with_account_xprv(&changed.to_string(), &xprv, &original, &original, None)
                .is_err()
        );
    }

    #[test]
    fn validates_every_output_in_a_mixed_recipient_transaction() {
        let mut request = request(false);
        request["recipients"] = json!([
            { "address": recipient(0), "amountZat": "10000" },
            { "address": recipient(0), "amountZat": "10000" },
            { "address": recipient(1), "amountZat": "10000" },
            { "address": encode_transparent(&transparent_address(0, 2)), "amountZat": "10000" },
        ]);
        let request = request.to_string();
        let original = create(&request).unwrap();
        sign(&request, &original, &original).unwrap();
        let modified = mutate(&original, |value| {
            let output = value["transparent"]["outputs"][0].clone();
            value["transparent"]["outputs"]
                .as_array_mut()
                .unwrap()
                .push(output);
        });
        assert!(sign(&request, &modified, &modified).is_err());
    }

    fn ufvk(account: u32) -> String {
        crate::account_keys::test_keys::signing_keys(&SEED, account)
            .ufvk()
            .unwrap()
    }

    // Seed oracle: the OVK upstream `decrypt_transaction` tries for an account's Orchard-family outputs.
    fn account_ovk(scope: zip32::Scope) -> orchard::keys::OutgoingViewingKey {
        crate::account_keys::test_keys::usk(&SEED, 0)
            .to_unified_full_viewing_key()
            .orchard()
            .unwrap()
            .to_ovk(scope)
    }

    fn ironwood_receiver(address: &str) -> orchard::Address {
        let RecipientAddress::Ironwood(receiver) = parse_recipient_address(address).unwrap() else {
            panic!("expected an Ironwood recipient");
        };
        receiver
    }

    // The sender-side recovery `decrypt_transaction` runs on each Ironwood action.
    fn recovered_payments(
        pczt: &[u8],
        ovk: &orchard::keys::OutgoingViewingKey,
    ) -> Vec<(orchard::Address, u64, Vec<u8>)> {
        let mut recovered = Vec::new();
        Verifier::new(pczt::Pczt::parse(pczt).unwrap())
            .unwrap()
            .with_ironwood::<KeysError, _>(|bundle| {
                for action in bundle.actions() {
                    if let Some((note, address, memo)) =
                        zcash_note_encryption::try_output_recovery_with_ovk(
                            &orchard::note_encryption::IronwoodDomain::for_pczt_action(action),
                            ovk,
                            action,
                            action.cv_net(),
                            &action.output().encrypted_note().out_ciphertext,
                        )
                    {
                        recovered.push((address, note.value().inner(), memo.to_vec()));
                    }
                }
                Ok(())
            })
            .unwrap();
        recovered
    }

    #[test]
    fn ironwood_payments_are_recoverable_with_the_account_external_ovk() {
        let memo = format!("e4b8ade6968720f09f9982{}", "00".repeat(512 - 11));
        for send_max in [false, true] {
            let mut request = request(send_max);
            request["recipients"][0]["memoHex"] = memo.clone().into();
            let request = request.to_string();
            let quote: Value = serde_json::from_str(&quote_json(&request).unwrap()).unwrap();
            let expected = vec![(
                ironwood_receiver(&recipient(0)),
                quote["sendAmountZat"].as_str().unwrap().parse().unwrap(),
                hex::decode(&memo).unwrap(),
            )];
            let original = create_with_account_xprv(&request, &xprv(), Some(&ufvk(0))).unwrap();
            let signed =
                sign_with_account_xprv(&request, &xprv(), &original, &original, Some(&ufvk(0)))
                    .unwrap();
            assert_eq!(
                recovered_payments(&signed, &account_ovk(zip32::Scope::External)),
                expected
            );
            assert!(recovered_payments(&signed, &account_ovk(zip32::Scope::Internal)).is_empty());
        }
    }

    #[test]
    fn hardware_ironwood_payments_are_recoverable_with_the_account_external_ovk() {
        let request = request(false).to_string();
        let original =
            create_with_account_xpub(&request, &account_xpub(), &"01".repeat(32), Some(&ufvk(0)))
                .unwrap();
        let redacted = crate::sign::redact_for_hardware_signer(&original).unwrap();
        let finalized = combine_hardware_signed(
            &request,
            &account_xpub(),
            &original,
            &simulated_device_signature(&redacted),
            Some(&ufvk(0)),
        )
        .unwrap();
        assert_eq!(
            recovered_payments(&finalized, &account_ovk(zip32::Scope::External)),
            vec![(
                ironwood_receiver(&recipient(0)),
                50_000,
                MemoBytes::empty().as_array().to_vec()
            )]
        );
    }

    #[test]
    fn without_a_ufvk_payments_stay_unrecoverable_and_a_ufvk_signer_refuses_them() {
        let request = request(false).to_string();
        let original = create(&request).unwrap();
        assert!(recovered_payments(&original, &account_ovk(zip32::Scope::External)).is_empty());
        sign(&request, &original, &original).unwrap();
        assert!(
            sign_with_account_xprv(&request, &xprv(), &original, &original, Some(&ufvk(0)))
                .is_err()
        );

        let original =
            create_with_account_xpub(&request, &account_xpub(), &"01".repeat(32), None).unwrap();
        let signed = simulated_device_signature(&original);
        combine_hardware_signed(&request, &account_xpub(), &original, &signed, None).unwrap();
        assert!(combine_hardware_signed(
            &request,
            &account_xpub(),
            &original,
            &signed,
            Some(&ufvk(0))
        )
        .is_err());
    }

    #[test]
    fn a_ufvk_signer_rejects_an_out_ciphertext_it_cannot_recover() {
        let request = request(false).to_string();
        let original = create_with_account_xprv(&request, &xprv(), Some(&ufvk(0))).unwrap();
        let modified = mutate(&original, |value| {
            let output = &mut value["ironwood"]["actions"]
                .as_array_mut()
                .unwrap()
                .iter_mut()
                .find(|action| action["output"]["value"].as_u64().unwrap() != 0)
                .unwrap()["output"];
            output["out_ciphertext"] = json!(vec![0u8; 80]);
        });
        sign(&request, &modified, &modified).unwrap();
        assert!(
            sign_with_account_xprv(&request, &xprv(), &modified, &modified, Some(&ufvk(0)))
                .is_err()
        );
    }

    #[test]
    fn rejects_a_ufvk_that_does_not_name_this_account() {
        let request = request(false).to_string();
        let other = ufvk(1);
        let code = |result: Result<Vec<u8>>| result.unwrap_err().code;
        assert_eq!(
            code(create_with_account_xprv(&request, &xprv(), Some(&other))),
            ErrorCode::KeyMismatch
        );
        assert_eq!(
            code(create_with_account_xpub(
                &request,
                &account_xpub(),
                &"01".repeat(32),
                Some(&other)
            )),
            ErrorCode::KeyMismatch
        );
        assert_eq!(
            code(create_with_account_xprv(&request, &xprv(), Some("uview1"))),
            ErrorCode::InvalidUfvk
        );
        let original = create_with_account_xprv(&request, &xprv(), Some(&ufvk(0))).unwrap();
        assert_eq!(
            code(sign_with_account_xprv(
                &request,
                &xprv(),
                &original,
                &original,
                Some(&other)
            )),
            ErrorCode::KeyMismatch
        );
    }
}
