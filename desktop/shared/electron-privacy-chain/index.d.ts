export type PrivacyChainDomain =
  | "zcash-runtime"
  | "zcash-keys"
  | "monero-runtime";

export type PrivacyChainResetTarget =
  | "zcash-runtime"
  | "monero-runtime"
  | "all";

export type PrivacyChainPriority = "background" | "utility" | "userInitiated";

export interface PrivacyChainInvokeResult {
  ok: boolean;
  jsonResult?: string;
  binaryResult?: Buffer;
  errorJson?: string;
}

export function isSupportedPlatform(): boolean;
export function resolveBinaryPath(): string;

export function configure(
  dataDir: string,
  optionsJson?: string,
): PrivacyChainInvokeResult;

export function invokeSync(
  domain: PrivacyChainDomain | string,
  method: string,
  argsJson?: string,
  binaryInputs?: Uint8Array[],
): PrivacyChainInvokeResult;

export function invokeAsync(
  domain: PrivacyChainDomain | string,
  method: string,
  argsJson?: string,
  binaryInputs?: Uint8Array[],
  priority?: PrivacyChainPriority | string,
): Promise<PrivacyChainInvokeResult>;

export function cancelAll(target?: PrivacyChainResetTarget | string): Promise<void>;

export function resetRuntime(target?: PrivacyChainResetTarget | string): Promise<void>;

export function setPowerPolicy(policyJson?: string): PrivacyChainInvokeResult;

export function handleMemoryWarning(): void;
