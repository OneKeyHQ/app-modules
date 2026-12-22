import type { HybridObject } from 'react-native-nitro-modules';

export interface SharingAnchor {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

export type AndroidLaunchMode = 'newTask' | 'currentTask';

export interface SharingOptions {
  mimeType?: string;
  UTI?: string;
  dialogTitle?: string;
  androidLaunchMode?: AndroidLaunchMode;
  anchor?: SharingAnchor;
}

export interface ReactNativeSharing
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  shareAsync(filePath: string, options: SharingOptions): Promise<void>;
  isAvailableAsync(): Promise<boolean>;
}
