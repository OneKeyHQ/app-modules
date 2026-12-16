project(reactnativeprivacychain)
cmake_minimum_required(VERSION 3.18.0)

set(PACKAGE_NAME reactnativeprivacychain)
set(CMAKE_VERBOSE_MAKEFILE ON)
set(CMAKE_CXX_STANDARD 20)

# Prebuilt unified Rust privacy-chain FFI shared library
add_library(onekey_privacy_chain_ffi SHARED IMPORTED)
set_target_properties(
  onekey_privacy_chain_ffi
  PROPERTIES
  IMPORTED_LOCATION "${CMAKE_SOURCE_DIR}/src/main/jniLibs/${ANDROID_ABI}/libonekey_privacy_chain_ffi.so"
  IMPORTED_SONAME "libonekey_privacy_chain_ffi.so"
)

# Define C++ Nitro library and add all sources
add_library(
  ${PACKAGE_NAME}
  SHARED
  src/main/cpp/cpp-adapter.cpp
  src/main/cpp/PrivacyChainPlatformAndroid.cpp
  ../cpp/HybridPrivacyChain.cpp
)

# Add Nitrogen specs
include(${CMAKE_SOURCE_DIR}/../nitrogen/generated/android/reactnativeprivacychain+autolinking.cmake)

# Set up local includes
include_directories("src/main/cpp" "../cpp")

find_library(LOG_LIB log)

# Enforce 16 KB page alignment on Android 15+ devices
target_link_options(${PACKAGE_NAME} PRIVATE "-Wl,-z,max-page-size=16384")

# Link all libraries together
target_link_libraries(
  ${PACKAGE_NAME}
  onekey_privacy_chain_ffi
  ${LOG_LIB}
  android
)
