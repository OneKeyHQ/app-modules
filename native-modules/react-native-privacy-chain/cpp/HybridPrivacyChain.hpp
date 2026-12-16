#pragma once

#include "HybridReactNativePrivacyChainSpec.hpp"
#include <atomic>
#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <vector>

namespace margelo::nitro::reactnativeprivacychain {

using namespace margelo::nitro;

/**
 * Pure C++ Nitro HybridObject bridging JSI directly to the unified Rust
 * privacy-chain runtime (`onekey_pc_*` C-ABI) on both iOS and Android.
 */
class HybridPrivacyChain final : public HybridReactNativePrivacyChainSpec {
public:
  HybridPrivacyChain();
  ~HybridPrivacyChain() override;

  void dispose() override;

  PrivacyChainResult configure(
      const std::string& dataDir,
      const std::string& optionsJson) override;

  PrivacyChainResult invokeSync(
      const std::string& domain,
      const std::string& method,
      const std::string& argsJson,
      const std::vector<std::shared_ptr<ArrayBuffer>>& binaryInputs) override;

  std::shared_ptr<Promise<PrivacyChainResult>> invokeAsync(
      const std::string& domain,
      const std::string& method,
      const std::string& argsJson,
      const std::vector<std::shared_ptr<ArrayBuffer>>& binaryInputs,
      const std::string& priority) override;

  std::shared_ptr<Promise<void>> cancelAll(const std::string& target) override;

  std::shared_ptr<Promise<void>> resetRuntime(const std::string& target) override;

  PrivacyChainResult setPowerPolicy(const std::string& policyJson) override;

  std::string getDefaultDataDir() override;

  std::optional<std::string> getSystemProxyUrl() override;

private:
  void cancelIfCurrentSession();

  std::shared_ptr<std::atomic<bool>> _alive;
  uint64_t _epoch;
};

} // namespace margelo::nitro::reactnativeprivacychain
