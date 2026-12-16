#include <jni.h>
#include "PrivacyChainPlatform.hpp"
#include "privacy_chain_ffi.h"

#include <atomic>
#include <optional>
#include <string>

namespace margelo::nitro::reactnativeprivacychain::platform {

namespace {

JavaVM* g_vm = nullptr;
jclass g_helper_class = nullptr;
jmethodID g_get_default_data_dir_method = nullptr;
jmethodID g_get_system_proxy_url_method = nullptr;
jmethodID g_install_memory_observer_method = nullptr;

class ScopedJniEnv {
public:
  ScopedJniEnv() {
    if (g_vm == nullptr) {
      return;
    }
    const jint status = g_vm->GetEnv(reinterpret_cast<void**>(&_env), JNI_VERSION_1_6);
    if (status == JNI_EDETACHED) {
      if (g_vm->AttachCurrentThread(&_env, nullptr) == JNI_OK) {
        _attached = true;
      } else {
        _env = nullptr;
      }
    } else if (status != JNI_OK) {
      _env = nullptr;
    }
  }

  ~ScopedJniEnv() {
    if (_attached && g_vm != nullptr) {
      g_vm->DetachCurrentThread();
    }
  }

  JNIEnv* get() const { return _env; }

private:
  JNIEnv* _env = nullptr;
  bool _attached = false;
};

std::optional<std::string> jstringToStdString(JNIEnv* env, jstring jstr) {
  if (jstr == nullptr) {
    return std::nullopt;
  }
  const char* chars = env->GetStringUTFChars(jstr, nullptr);
  if (chars == nullptr) {
    env->DeleteLocalRef(jstr);
    return std::nullopt;
  }
  std::string out(chars);
  env->ReleaseStringUTFChars(jstr, chars);
  env->DeleteLocalRef(jstr);
  return out;
}

} // namespace

void initAndroidPlatform(JavaVM* vm) {
  g_vm = vm;
  if (vm == nullptr) {
    return;
  }
  JNIEnv* env = nullptr;
  if (vm->GetEnv(reinterpret_cast<void**>(&env), JNI_VERSION_1_6) != JNI_OK || env == nullptr) {
    return;
  }

  // Cache class and method IDs during JNI_OnLoad while the app PathClassLoader
  // is active, so background Hermes pthreads can call them without FindClass failures.
  jclass localClass = env->FindClass(
      "com/margelo/nitro/reactnativeprivacychain/PrivacyChainPlatformHelper");
  if (localClass == nullptr) {
    env->ExceptionClear();
    return;
  }

  g_helper_class = static_cast<jclass>(env->NewGlobalRef(localClass));
  env->DeleteLocalRef(localClass);
  if (g_helper_class == nullptr) {
    return;
  }

  g_get_default_data_dir_method = env->GetStaticMethodID(
      g_helper_class, "getDefaultDataDir", "()Ljava/lang/String;");
  g_get_system_proxy_url_method = env->GetStaticMethodID(
      g_helper_class, "getSystemProxyUrl", "()Ljava/lang/String;");
  g_install_memory_observer_method = env->GetStaticMethodID(
      g_helper_class, "installMemoryWarningObserver", "()V");

  if (env->ExceptionCheck()) {
    env->ExceptionClear();
  }
}

std::string getDefaultDataDir() {
  ScopedJniEnv scope;
  JNIEnv* env = scope.get();
  if (env == nullptr || g_helper_class == nullptr || g_get_default_data_dir_method == nullptr) {
    return std::string();
  }
  auto jstr = static_cast<jstring>(
      env->CallStaticObjectMethod(g_helper_class, g_get_default_data_dir_method));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    return std::string();
  }
  return jstringToStdString(env, jstr).value_or(std::string());
}

std::optional<std::string> getSystemProxyUrl() {
  ScopedJniEnv scope;
  JNIEnv* env = scope.get();
  if (env == nullptr || g_helper_class == nullptr || g_get_system_proxy_url_method == nullptr) {
    return std::nullopt;
  }
  auto jstr = static_cast<jstring>(
      env->CallStaticObjectMethod(g_helper_class, g_get_system_proxy_url_method));
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
    return std::nullopt;
  }
  auto value = jstringToStdString(env, jstr);
  if (value.has_value() && value->empty()) {
    return std::nullopt;
  }
  return value;
}

void installMemoryWarningObserver() {
  ScopedJniEnv scope;
  JNIEnv* env = scope.get();
  if (env == nullptr || g_helper_class == nullptr || g_install_memory_observer_method == nullptr) {
    return;
  }
  env->CallStaticVoidMethod(g_helper_class, g_install_memory_observer_method);
  if (env->ExceptionCheck()) {
    env->ExceptionClear();
  }
}

} // namespace margelo::nitro::reactnativeprivacychain::platform

extern "C" JNIEXPORT void JNICALL
Java_com_margelo_nitro_reactnativeprivacychain_PrivacyChainPlatformHelper_nativeOnMemoryWarning(
    JNIEnv* /*env*/,
    jclass /*clazz*/) {
  onekey_pc_memory_warning();
}
