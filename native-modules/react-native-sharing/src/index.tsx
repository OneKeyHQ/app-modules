import { NitroModules } from 'react-native-nitro-modules';

import type {
  ReactNativeSharing,
  SharingOptions,
} from './ReactNativeSharing.nitro';

export type {
  AndroidLaunchMode,
  SharingAnchor,
  SharingOptions,
} from './ReactNativeSharing.nitro';

let hybridObject: ReactNativeSharing | undefined;

function native(): ReactNativeSharing {
  if (!hybridObject) {
    hybridObject =
      NitroModules.createHybridObject<ReactNativeSharing>('ReactNativeSharing');
  }
  return hybridObject;
}

export async function shareAsync(
  filePath: string,
  options: SharingOptions = {}
): Promise<void> {
  try {
    await native().shareAsync(filePath, options);
  } catch {
    throw new Error('Unable to share file');
  }
}

export async function isAvailableAsync(): Promise<boolean> {
  try {
    return await native().isAvailableAsync();
  } catch {
    return false;
  }
}
