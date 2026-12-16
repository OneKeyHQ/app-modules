"use strict";

const fs = require("node:fs");
const path = require("node:path");

const SUPPORTED_TARGETS = new Set([
  "darwin-arm64",
  "darwin-x64",
  "win32-x64",
  "win32-arm64",
  "linux-x64",
  "linux-arm64",
]);

let nativeBinding;

function errorWithCode(code, message) {
  return Object.assign(new Error(message), { code });
}

function targetKey() {
  return `${process.platform}-${process.arch}`;
}

function isSupportedPlatform() {
  return SUPPORTED_TARGETS.has(targetKey());
}

function resolveBinaryPath() {
  return path.join(
    __dirname,
    "prebuilds",
    targetKey(),
    "electron-privacy-chain.node",
  );
}

function loadBinding() {
  if (nativeBinding) {
    return nativeBinding;
  }
  if (!isSupportedPlatform()) {
    throw errorWithCode(
      "ERR_PRIVACY_CHAIN_PLATFORM",
      `Unsupported desktop platform for native privacy chain runtime: ${targetKey()}`,
    );
  }
  const binaryPath = resolveBinaryPath();
  if (!fs.existsSync(binaryPath)) {
    throw errorWithCode(
      "ERR_PRIVACY_CHAIN_BINARY_MISSING",
      `Native privacy chain binary not found at ${binaryPath}`,
    );
  }
  nativeBinding = require(binaryPath);
  return nativeBinding;
}

exports.isSupportedPlatform = isSupportedPlatform;
exports.resolveBinaryPath = resolveBinaryPath;

exports.configure = function configure(dataDir, optionsJson = "{}") {
  return loadBinding().configure(String(dataDir ?? ""), String(optionsJson ?? "{}"));
};

exports.invokeSync = function invokeSync(
  domain,
  method,
  argsJson = "[]",
  binaryInputs = [],
) {
  return loadBinding().invokeSync(
    String(domain),
    String(method),
    String(argsJson ?? "[]"),
    Array.isArray(binaryInputs) ? binaryInputs : [],
  );
};

exports.invokeAsync = function invokeAsync(
  domain,
  method,
  argsJson = "[]",
  binaryInputs = [],
  priority = "utility",
) {
  return loadBinding().invokeAsync(
    String(domain),
    String(method),
    String(argsJson ?? "[]"),
    Array.isArray(binaryInputs) ? binaryInputs : [],
    priority ?? "utility",
  );
};

exports.cancelAll = function cancelAll(target = "all") {
  return loadBinding().cancelAll(String(target ?? "all"));
};

exports.resetRuntime = function resetRuntime(target = "all") {
  return loadBinding().resetRuntime(String(target ?? "all"));
};

exports.setPowerPolicy = function setPowerPolicy(policyJson = "{}") {
  return loadBinding().setPowerPolicy(String(policyJson ?? "{}"));
};

exports.handleMemoryWarning = function handleMemoryWarning() {
  return loadBinding().handleMemoryWarning();
};
