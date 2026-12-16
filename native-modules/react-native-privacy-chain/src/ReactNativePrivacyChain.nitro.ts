import type { HybridObject } from 'react-native-nitro-modules';

/**
 * Uniform invocation result envelope returned by the native Rust runtime.
 * Never throws across the C++/JSI boundary so iOS < 18 Swift/C++ interop
 * exception hazards are avoided entirely.
 */
export interface PrivacyChainResult {
  ok: boolean;
  jsonResult?: string;
  binaryResult?: ArrayBuffer;
  errorJson?: string;
}

export interface ReactNativePrivacyChain
  extends HybridObject<{ ios: 'c++'; android: 'c++' }> {
  /**
   * Configure writable storage directory, optional proxy URL, and max proving threads.
   * When `dataDir` is empty, the native layer resolves the OS-appropriate
   * backup-excluded application data directory automatically.
   */
  configure(dataDir: string, optionsJson: string): PrivacyChainResult;

  /**
   * Fast synchronous invocation strictly restricted to <2ms stateless methods.
   */
  invokeSync(
    domain: string,
    method: string,
    argsJson: string,
    binaryInputs: ArrayBuffer[]
  ): PrivacyChainResult;

  /**
   * Primary asynchronous invocation dispatched onto per-chain Tokio actors
   * or the shared Rayon compute pool. Never blocks the JS thread.
   */
  invokeAsync(
    domain: string,
    method: string,
    argsJson: string,
    binaryInputs: ArrayBuffer[],
    priority: string
  ): Promise<PrivacyChainResult>;

  /** Cancel in-flight async operations on the target chain actor(s). */
  cancelAll(target: string): Promise<void>;

  /** Cancel in-flight tasks, close SQLite handles, and clear thread-local session state. */
  resetRuntime(target: string): Promise<void>;

  /** Update dynamic power/throttle/pause/proxy settings without restarting actors. */
  setPowerPolicy(policyJson: string): PrivacyChainResult;

  /** Return the default OS-managed storage directory (backup-excluded on iOS). */
  getDefaultDataDir(): string;

  /** Return the current OS system proxy URL, if configured. */
  getSystemProxyUrl(): string | undefined;
}
