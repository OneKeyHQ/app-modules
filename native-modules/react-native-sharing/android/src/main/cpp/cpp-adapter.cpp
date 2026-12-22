#include <jni.h>
#include "reactnativesharingOnLoad.hpp"

extern "C" JNIEXPORT jint JNICALL JNI_OnLoad(JavaVM* vm, void*) {
  return margelo::nitro::reactnativesharing::initialize(vm);
}
