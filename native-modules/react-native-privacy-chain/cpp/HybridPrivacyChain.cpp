#include "HybridPrivacyChain.hpp"
#include "PrivacyChainPlatform.hpp"
#include "privacy_chain_ffi.h"

#include <NitroModules/ArrayBuffer.hpp>
#include <NitroModules/Promise.hpp>
#include <mutex>

namespace margelo::nitro::reactnativeprivacychain {

namespace {

// Monotonic session epoch bumped whenever a new HybridPrivacyChain instance is
// constructed (for example across iOS `restart('all')` in-process soft reloads).
std::atomic<uint64_t> g_session_epoch{0};
std::once_flag g_memory_observer_once;

constexpr const char* kNullResultErrorJson =
    R"({"code":"INTERNAL_ERROR","params":{},"detail":"native FFI returned null result"})";
constexpr const char* kSessionReplacedErrorJson =
    R"({"code":"OPERATION_CANCELLED","params":{},"detail":"native runtime session replaced"})";

void noopVoidCallback(void* /*user_data*/) {}

PrivacyChainResult consumeFfiResult(OneKeyPcResult* raw) {
  if (raw == nullptr) {
    return PrivacyChainResult(
        false,
        std::nullopt,
        std::nullopt,
        std::string(kNullResultErrorJson));
  }

  PrivacyChainResult out;
  out.ok = raw->ok;
  if (raw->json_result != nullptr) {
    out.jsonResult = std::string(raw->json_result);
  }
  if (raw->binary_ptr != nullptr) {
    if (raw->binary_len > 0) {
      out.binaryResult = ArrayBuffer::copy(raw->binary_ptr, raw->binary_len);
    } else {
      out.binaryResult = ArrayBuffer::allocate(0);
    }
  }
  if (raw->error_json != nullptr) {
    out.errorJson = std::string(raw->error_json);
  }

  onekey_pc_free_result(raw);
  return out;
}

std::vector<OneKeyPcBytes> extractRawBytes(
    const std::vector<std::shared_ptr<ArrayBuffer>>& buffers) {
  std::vector<OneKeyPcBytes> raw;
  raw.reserve(buffers.size());
  for (const auto& buf : buffers) {
    if (buf == nullptr) {
      raw.push_back(OneKeyPcBytes{nullptr, 0});
    } else {
      raw.push_back(OneKeyPcBytes{buf->data(), buf->size()});
    }
  }
  return raw;
}

struct AsyncResultContext {
  std::shared_ptr<Promise<PrivacyChainResult>> promise;
  std::shared_ptr<std::atomic<bool>> alive;
  uint64_t epoch;
};

struct AsyncVoidContext {
  std::shared_ptr<Promise<void>> promise;
  std::shared_ptr<std::atomic<bool>> alive;
  uint64_t epoch;
};

void onAsyncResult(void* userData, OneKeyPcResult* raw) {
  std::unique_ptr<AsyncResultContext> ctx(
      static_cast<AsyncResultContext*>(userData));
  PrivacyChainResult result = consumeFfiResult(raw);

  if (!ctx || !ctx->promise) {
    return;
  }

  const bool isCurrent =
      ctx->alive && ctx->alive->load(std::memory_order_acquire) &&
      ctx->epoch == g_session_epoch.load(std::memory_order_acquire);

  if (!isCurrent) {
    // Always resolve rather than dropping a pending Nitro Promise, because
    // ~Promise() rejects with a C++ exception if still pending.
    ctx->promise->resolve(PrivacyChainResult(
        false,
        std::nullopt,
        std::nullopt,
        std::string(kSessionReplacedErrorJson)));
    return;
  }

  ctx->promise->resolve(std::move(result));
}

void onAsyncVoid(void* userData) {
  std::unique_ptr<AsyncVoidContext> ctx(
      static_cast<AsyncVoidContext*>(userData));
  if (!ctx || !ctx->promise) {
    return;
  }
  ctx->promise->resolve();
}

} // namespace

HybridPrivacyChain::HybridPrivacyChain()
    : HybridObject(TAG),
      _alive(std::make_shared<std::atomic<bool>>(true)),
      _epoch(g_session_epoch.fetch_add(1, std::memory_order_acq_rel) + 1) {
  std::call_once(g_memory_observer_once, []() {
    platform::installMemoryWarningObserver();
  });
}

HybridPrivacyChain::~HybridPrivacyChain() {
  cancelIfCurrentSession();
}

void HybridPrivacyChain::dispose() {
  cancelIfCurrentSession();
}

void HybridPrivacyChain::cancelIfCurrentSession() {
  const bool wasAlive = _alive->exchange(false, std::memory_order_acq_rel);
  if (wasAlive &&
      _epoch == g_session_epoch.load(std::memory_order_acquire)) {
    onekey_pc_cancel_all("all", nullptr, &noopVoidCallback);
  }
}

PrivacyChainResult HybridPrivacyChain::configure(
    const std::string& dataDir,
    const std::string& optionsJson) {
  const std::string effectiveDataDir =
      dataDir.empty() ? platform::getDefaultDataDir() : dataDir;
  const std::string effectiveOptions =
      optionsJson.empty() ? std::string("{}") : optionsJson;

  OneKeyPcResult* raw =
      onekey_pc_configure(effectiveDataDir.c_str(), effectiveOptions.c_str());
  return consumeFfiResult(raw);
}

PrivacyChainResult HybridPrivacyChain::invokeSync(
    const std::string& domain,
    const std::string& method,
    const std::string& argsJson,
    const std::vector<std::shared_ptr<ArrayBuffer>>& binaryInputs) {
  const std::vector<OneKeyPcBytes> rawInputs = extractRawBytes(binaryInputs);
  OneKeyPcResult* raw = onekey_pc_invoke_sync(
      domain.c_str(),
      method.c_str(),
      argsJson.c_str(),
      rawInputs.empty() ? nullptr : rawInputs.data(),
      rawInputs.size());
  return consumeFfiResult(raw);
}

std::shared_ptr<Promise<PrivacyChainResult>> HybridPrivacyChain::invokeAsync(
    const std::string& domain,
    const std::string& method,
    const std::string& argsJson,
    const std::vector<std::shared_ptr<ArrayBuffer>>& binaryInputs,
    const std::string& priority) {
  auto promise = Promise<PrivacyChainResult>::create();
  // Safe on the JS thread: Rust synchronously copies rawInputs before returning.
  const std::vector<OneKeyPcBytes> rawInputs = extractRawBytes(binaryInputs);

  auto* ctx = new AsyncResultContext{promise, _alive, _epoch};
  onekey_pc_invoke_async(
      domain.c_str(),
      method.c_str(),
      argsJson.c_str(),
      rawInputs.empty() ? nullptr : rawInputs.data(),
      rawInputs.size(),
      priority.c_str(),
      ctx,
      &onAsyncResult);
  return promise;
}

std::shared_ptr<Promise<void>> HybridPrivacyChain::cancelAll(
    const std::string& target) {
  auto promise = Promise<void>::create();
  auto* ctx = new AsyncVoidContext{promise, _alive, _epoch};
  onekey_pc_cancel_all(target.c_str(), ctx, &onAsyncVoid);
  return promise;
}

std::shared_ptr<Promise<void>> HybridPrivacyChain::resetRuntime(
    const std::string& target) {
  auto promise = Promise<void>::create();
  auto* ctx = new AsyncVoidContext{promise, _alive, _epoch};
  onekey_pc_reset_runtime(target.c_str(), ctx, &onAsyncVoid);
  return promise;
}

PrivacyChainResult HybridPrivacyChain::setPowerPolicy(
    const std::string& policyJson) {
  OneKeyPcResult* raw = onekey_pc_set_power_policy(policyJson.c_str());
  return consumeFfiResult(raw);
}

std::string HybridPrivacyChain::getDefaultDataDir() {
  return platform::getDefaultDataDir();
}

std::optional<std::string> HybridPrivacyChain::getSystemProxyUrl() {
  return platform::getSystemProxyUrl();
}

} // namespace margelo::nitro::reactnativeprivacychain
