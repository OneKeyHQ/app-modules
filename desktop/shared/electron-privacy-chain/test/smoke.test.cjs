"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const privacyChain = require("../index.cjs");

test("configure, invokeSync, invokeAsync, WAL persistence, resetRuntime, and deleteWallet", async () => {
  assert.equal(privacyChain.isSupportedPlatform(), true);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "onekey-pc-napi-"));
  try {
    const cfg = privacyChain.configure(tmpDir, JSON.stringify({ maxProvingThreads: 2 }));
    assert.equal(cfg.ok, true, `configure failed: ${cfg.errorJson}`);

    // Fast sync methods across all 3 domains
    const zCaps = privacyChain.invokeSync("zcash-runtime", "capabilities", "[]", []);
    assert.equal(zCaps.ok, true, zCaps.errorJson);
    const parsedZCaps = JSON.parse(zCaps.jsonResult);
    assert.equal(parsedZCaps.prove.orchard, true);
    assert.equal(parsedZCaps.scan, true);

    const kCaps = privacyChain.invokeSync("zcash-keys", "keysCapabilities", "[]", []);
    assert.equal(kCaps.ok, true, kCaps.errorJson);
    const parsedKCaps = JSON.parse(kCaps.jsonResult);
    assert.equal(parsedKCaps.sign.orchard, true);
    assert.equal(parsedKCaps.sign.transparent, true);

    const xmrValid = privacyChain.invokeSync(
      "monero-runtime",
      "validateAddress",
      JSON.stringify(["mainnet", "not-an-address"]),
      [],
    );
    assert.equal(xmrValid.ok, true, xmrValid.errorJson);
    assert.equal(JSON.parse(xmrValid.jsonResult), false);

    // Heavy call must be rejected on invokeSync
    const blocked = privacyChain.invokeSync("zcash-runtime", "pcztProve", "[]", []);
    assert.equal(blocked.ok, false);
    assert.equal(JSON.parse(blocked.errorJson).code, "SYNC_NOT_ALLOWED");

    // Power policy update
    const policyRes = privacyChain.setPowerPolicy(
      JSON.stringify({ scanThrottleMs: 0, paused: false }),
    );
    assert.equal(policyRes.ok, true, policyRes.errorJson);

    // Open both Zcash and Monero SQLite WAL wallets concurrently on separate actors
    const [zOpen, mOpen] = await Promise.all([
      privacyChain.invokeAsync(
        "zcash-runtime",
        "openWallet",
        JSON.stringify(["main", "desktop-zcash.db"]),
        [],
        "utility",
      ),
      privacyChain.invokeAsync(
        "monero-runtime",
        "openWallet",
        JSON.stringify(["desktop-xmr.db", "mainnet"]),
        [],
        "utility",
      ),
    ]);
    assert.equal(zOpen.ok, true, `zcash openWallet failed: ${zOpen.errorJson}`);
    assert.equal(mOpen.ok, true, `monero openWallet failed: ${mOpen.errorJson}`);
    assert.equal(fs.existsSync(path.join(tmpDir, "desktop-zcash.db")), true);
    assert.equal(fs.existsSync(path.join(tmpDir, "desktop-xmr.db")), true);

    // Reset both runtimes and verify deleteWallet cleans up DB + WAL sidecars
    await privacyChain.cancelAll("all");
    await privacyChain.resetRuntime("all");

    const [zDel, mDel] = await Promise.all([
      privacyChain.invokeAsync(
        "zcash-runtime",
        "deleteWallet",
        JSON.stringify(["desktop-zcash.db"]),
        [],
        "utility",
      ),
      privacyChain.invokeAsync(
        "monero-runtime",
        "deleteWallet",
        JSON.stringify(["desktop-xmr.db"]),
        [],
        "utility",
      ),
    ]);
    assert.equal(zDel.ok, true, zDel.errorJson);
    assert.equal(mDel.ok, true, mDel.errorJson);
    assert.equal(fs.existsSync(path.join(tmpDir, "desktop-zcash.db")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "desktop-zcash.db-wal")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "desktop-xmr.db")), false);
    assert.equal(fs.existsSync(path.join(tmpDir, "desktop-xmr.db-wal")), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
