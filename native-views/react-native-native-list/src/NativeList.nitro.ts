import type {
  HybridObject,
  HybridView,
  HybridViewMethods,
  HybridViewProps,
} from 'react-native-nitro-modules';

export interface NativeListCapabilities
  extends HybridObject<{ ios: 'swift'; android: 'kotlin' }> {
  readonly liveTable: boolean;
}

/**
 * Nitro owns only the React Native host boundary. Snapshot diffing, layout,
 * recycling, selection, and scrolling remain native UICollectionView /
 * RecyclerView work.
 */
export interface NativeListNativeProps extends HybridViewProps {
  snapshotJson: string;
  scrollEnabled: boolean;
  fontFamiliesJson: string;
  containerSlotHeightsJson: string;
  sidecarLayoutJson: string;
  topScrollEdgeEffect: NativeListScrollEdgeEffect;
  topOverlayHeight: number;
  scrollPositionThresholdsJson: string;
  onScrollPositionThresholdChange?: (isBeyondThreshold: boolean) => void;
  onScrollInteractionChange?: (active: boolean) => void;
  keyboardDismissMode: NativeListKeyboardDismissMode;
  keyboardShouldPersistTaps: NativeListKeyboardShouldPersistTaps;
  onRowAction?: (payloadJson: string) => void;
  onActionAnchorInvalidated?: (payloadJson: string) => void;
  onSelectionDelta?: (payloadJson: string) => void;
  onReorder?: (payloadJson: string) => void;
  onEndReached?: (payloadJson: string) => void;
  onVisibleRangeChanged?: (payloadJson: string) => void;
  onStructuralTransitionSettled?: (payloadJson: string) => void;
}

export type NativeListKeyboardDismissMode = 'none' | 'on-drag' | 'interactive';

export type NativeListKeyboardShouldPersistTaps =
  | 'never'
  | 'always'
  | 'handled';

export type NativeListScrollAlignment = 'start' | 'center' | 'end' | 'nearest';

export interface NativeListMethods extends HybridViewMethods {
  applySnapshot(snapshotJson: string): void;
  applyPatches(patchesJson: string): void;
  reconcileSelection(selectedKeysJson: string): void;
  scrollToKey(
    key: string,
    animated: boolean,
    alignment: NativeListScrollAlignment,
    viewPosition: number,
    viewOffset: number
  ): void;
  scrollToIndex(
    index: number,
    animated: boolean,
    alignment: NativeListScrollAlignment,
    viewPosition: number,
    viewOffset: number
  ): void;
  scrollToOffset(offset: number, animated: boolean): void;
  scrollToEnd(animated: boolean): void;
  setActionAnchorState(stateJson: string): void;
  setRefreshing(refreshing: boolean): void;
}

export type NativeList = HybridView<NativeListNativeProps, NativeListMethods>;

export type NativeListScrollEdgeEffect = 'none' | 'hard' | 'soft';
