#ifndef ONEKEY_PRIVACY_CHAIN_FFI_H
#define ONEKEY_PRIVACY_CHAIN_FFI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct OneKeyPcBytes {
  const uint8_t* ptr;
  size_t len;
} OneKeyPcBytes;

typedef struct OneKeyPcResult {
  bool ok;
  /** UTF-8 NUL-terminated JSON string when present, otherwise NULL. */
  char* json_result;
  /** Binary payload when present, otherwise NULL. */
  uint8_t* binary_ptr;
  size_t binary_len;
  /** UTF-8 NUL-terminated structured error JSON when ok == false, otherwise NULL. */
  char* error_json;
} OneKeyPcResult;

typedef void (*OneKeyPcResultCallback)(void* user_data, OneKeyPcResult* result);
typedef void (*OneKeyPcVoidCallback)(void* user_data);

OneKeyPcResult* onekey_pc_configure(
    const char* data_dir,
    const char* options_json);

OneKeyPcResult* onekey_pc_invoke_sync(
    const char* domain,
    const char* method,
    const char* args_json,
    const OneKeyPcBytes* binary_inputs,
    size_t binary_count);

void onekey_pc_invoke_async(
    const char* domain,
    const char* method,
    const char* args_json,
    const OneKeyPcBytes* binary_inputs,
    size_t binary_count,
    const char* priority,
    void* user_data,
    OneKeyPcResultCallback callback);

void onekey_pc_cancel_all(
    const char* target,
    void* user_data,
    OneKeyPcVoidCallback callback);

void onekey_pc_reset_runtime(
    const char* target,
    void* user_data,
    OneKeyPcVoidCallback callback);

OneKeyPcResult* onekey_pc_set_power_policy(const char* policy_json);

void onekey_pc_memory_warning(void);

void onekey_pc_free_result(OneKeyPcResult* result);

#ifdef __cplusplus
}
#endif

#endif /* ONEKEY_PRIVACY_CHAIN_FFI_H */
