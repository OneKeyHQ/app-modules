#pragma once

#include <optional>
#include <string>

namespace margelo::nitro::reactnativeprivacychain::platform {

/**
 * Returns the OS-managed writable directory for privacy chain SQLite files
 * (Application Support with NSURLIsExcludedFromBackupKey on iOS, filesDir on Android).
 */
std::string getDefaultDataDir();

/**
 * Returns the active OS HTTP/SOCKS proxy URL if configured, otherwise std::nullopt.
 */
std::optional<std::string> getSystemProxyUrl();

/**
 * Installs an OS memory-pressure observer that triggers onekey_pc_memory_warning().
 * Safe to invoke multiple times; implementations should be idempotent.
 */
void installMemoryWarningObserver();

} // namespace margelo::nitro::reactnativeprivacychain::platform
