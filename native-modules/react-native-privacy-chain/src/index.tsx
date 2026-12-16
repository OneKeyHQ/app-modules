import { NitroModules } from 'react-native-nitro-modules';
import type { ReactNativePrivacyChain as ReactNativePrivacyChainType } from './ReactNativePrivacyChain.nitro';

let cachedInstance: ReactNativePrivacyChainType | null = null;

export function getReactNativePrivacyChain(): ReactNativePrivacyChainType {
  if (!cachedInstance) {
    cachedInstance =
      NitroModules.createHybridObject<ReactNativePrivacyChainType>(
        'ReactNativePrivacyChain'
      );
  }
  return cachedInstance;
}

export function isPrivacyChainNativeAvailable(): boolean {
  try {
    return getReactNativePrivacyChain() != null;
  } catch {
    return false;
  }
}

export type {
  PrivacyChainResult,
  ReactNativePrivacyChain,
} from './ReactNativePrivacyChain.nitro';
