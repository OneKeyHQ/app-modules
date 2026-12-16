package com.margelo.nitro.reactnativeprivacychain

import com.facebook.react.BaseReactPackage
import com.facebook.react.bridge.NativeModule
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.module.model.ReactModuleInfoProvider

class ReactNativePrivacyChainPackage : BaseReactPackage() {
  override fun getModule(
    name: String,
    reactContext: ReactApplicationContext,
  ): NativeModule? {
    PrivacyChainPlatformHelper.setApplicationContext(reactContext.applicationContext)
    return null
  }

  override fun getReactModuleInfoProvider(): ReactModuleInfoProvider {
    return ReactModuleInfoProvider { HashMap() }
  }

  companion object {
    init {
      System.loadLibrary("onekey_privacy_chain_ffi")
      System.loadLibrary("reactnativeprivacychain")
    }
  }
}
