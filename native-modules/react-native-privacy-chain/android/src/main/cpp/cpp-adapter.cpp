#include <jni.h>
#include "reactnativeprivacychainOnLoad.hpp"

namespace margelo::nitro::reactnativeprivacychain::platform {
void initAndroidPlatform(JavaVM* vm);
}

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  margelo::nitro::reactnativeprivacychain::platform::initAndroidPlatform(vm);
  return margelo::nitro::reactnativeprivacychain::initialize(vm);
}
