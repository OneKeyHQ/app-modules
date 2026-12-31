import type { ScrollEdgeEffect } from './ScrollEdgeEffect';
import type { ElementRef, ReactNode, RefObject } from 'react';
import type { View, ViewProps } from 'react-native';
import type {
  ActionAnchorInvalidatedEvent,
  EndReachedEvent,
  NativeListSnapshot,
  ReorderEvent,
  RowActionEvent,
  RowModel,
  RowPatch,
  SelectionDeltaEvent,
  VisibleRangeChangedEvent,
} from './models';

export type ActionAnchorState = Readonly<{
  token: string;
  open: boolean;
  restoreFocus?: boolean;
}>;

export type ScrollAlignment = 'start' | 'center' | 'end' | 'nearest';

export type NativeListKeyboardDismissMode = 'none' | 'on-drag' | 'interactive';

export type NativeListKeyboardShouldPersistTaps =
  | 'never'
  | 'always'
  | 'handled';

export type ScrollPositionOptions = Readonly<{
  animated?: boolean;
  alignment?: ScrollAlignment;
  viewPosition?: number;
  viewOffset?: number;
}>;

export type ScrollToIndexParams = ScrollPositionOptions &
  Readonly<{ index: number }>;

export type ScrollToKeyParams = ScrollPositionOptions &
  Readonly<{ key: string }>;

export type ScrollToItemParams = ScrollPositionOptions &
  Readonly<{ item: RowModel }>;

export type ScrollToOffsetParams = Readonly<{
  offset: number;
  animated?: boolean;
}>;

export type ScrollToEndParams = Readonly<{
  animated?: boolean;
}>;

export type ScrollToLocationParams = ScrollPositionOptions &
  Readonly<{
    sectionIndex: number;
    itemIndex: number;
  }>;

export type ScrollToIndexFailedInfo = Readonly<{
  index: number;
  itemCount: number;
  highestMeasuredFrameIndex: number;
  averageItemLength: number;
  reason:
    | 'index-out-of-range'
    | 'section-out-of-range'
    | 'item-out-of-range'
    | 'item-not-found';
}>;

/** Minimal DOM-free structural surface for an explicit Web scroll element. */
export type NativeListWebScrollHost = Readonly<{
  clientWidth: number;
  clientHeight: number;
  scrollTop: number;
}>;

export type NativeListSidecarLayout = Readonly<{
  width: number;
  gap: number;
  maxContentWidth: number;
}>;

export type StructuralTransitionSettledEvent = Readonly<{
  transitionId: string;
  status: 'completed' | 'interrupted';
  settledExpanded: boolean;
}>;

type InitialScrollProps =
  | Readonly<{
      initialScrollIndex?: never;
      initialScrollKey?: never;
      initialScrollViewPosition?: never;
      initialScrollViewOffset?: never;
    }>
  | Readonly<{
      initialScrollIndex: number;
      initialScrollKey?: never;
      initialScrollViewPosition?: number;
      initialScrollViewOffset?: number;
    }>
  | Readonly<{
      initialScrollIndex?: never;
      initialScrollKey: string;
      initialScrollViewPosition?: number;
      initialScrollViewOffset?: number;
    }>;

type ScrollToIndex = (
  paramsOrIndex: ScrollToIndexParams | number,
  animated?: boolean,
  alignment?: ScrollAlignment
) => void;

type ScrollToKey = (
  paramsOrKey: ScrollToKeyParams | string,
  animated?: boolean,
  alignment?: ScrollAlignment
) => void;

export type NativeListRef = Readonly<{
  applySnapshot(snapshot: NativeListSnapshot): void;
  applyPatches(patches: readonly RowPatch[]): void;
  reconcileSelection(selectedKeys: readonly string[]): void;
  scrollToKey: ScrollToKey;
  scrollToIndex: ScrollToIndex;
  scrollToItem(params: ScrollToItemParams): void;
  scrollToOffset(params: ScrollToOffsetParams): void;
  scrollToEnd(params?: ScrollToEndParams): void;
  scrollToLocation(params: ScrollToLocationParams): void;
  setActionAnchorState(state: ActionAnchorState): void;
  setRefreshing(refreshing: boolean): void;
}>;

export type NativeListProps = Omit<ViewProps, 'children'> &
  Readonly<{
    snapshot: NativeListSnapshot;
    /** Enables user scrolling when the list owns its viewport. Defaults to true. */
    scrollEnabled?: boolean;
    /** Container-owned scroll content. Never rendered as a data row. */
    listHeader?: ReactNode;
    listFooter?: ReactNode;
    listEmpty?: ReactNode;
    /** Native disclosure content, retained until its transition settles. */
    listExpandedContent?: ReactNode;
    /** Stable native disclosure toggle after expanded content. */
    listStructureToggle?: ReactNode;
    /** Scrolling right column for a vertical linear list. Requires sidecarLayout. */
    listSidecar?: ReactNode;
    sidecarLayout?: NativeListSidecarLayout;
    /** Fixed overlay above scrolling rows on iOS 26 and newer. */
    topOverlay?: ReactNode;
    /** Selects UIKit's top scroll-edge effect on iOS 26 and newer. */
    topScrollEdgeEffect?: `${ScrollEdgeEffect}`;
    /** Web only. Defaults to true and is ignored by the native host. */
    webVirtualizationEnabled?: boolean;
    /** Web only: undefined owns scrolling, null waits for a host element. */
    webScrollHost?: NativeListWebScrollHost | null;
    /** Web only: visible sticky chrome above the parent's list viewport. */
    webStickyInset?: number;
    /** Web only. Hosts the section index inside this container. */
    webSectionIndexContainerRef?: RefObject<ElementRef<typeof View> | null>;
    /** Defaults to `none`. `interactive` behaves as `none` on Android. */
    keyboardDismissMode?: NativeListKeyboardDismissMode;
    /**
     * Defaults to `never`. Boolean values are deprecated compatibility aliases:
     * `true` maps to `always` and `false` maps to `never`.
     */
    keyboardShouldPersistTaps?: NativeListKeyboardShouldPersistTaps | boolean;
    onRowAction?: (event: RowActionEvent) => void;
    onActionAnchorInvalidated?: (event: ActionAnchorInvalidatedEvent) => void;
    onSelectionDelta?: (event: SelectionDeltaEvent) => void;
    onReorder?: (event: ReorderEvent) => void;
    onEndReached?: (event: EndReachedEvent) => void;
    onVisibleRangeChanged?: (event: VisibleRangeChangedEvent) => void;
    /** Native only. Covers touch down through release, cancellation and momentum. */
    onScrollInteractionChange?: (active: boolean) => void;
    onStructuralTransitionSettled?: (
      event: StructuralTransitionSettledEvent
    ) => void;
    /** Native only. Emits initial state and hysteresis transitions, not scroll frames. */
    scrollPositionThresholds?: Readonly<{
      start: number;
      end: number;
      enabled?: boolean;
    }>;
    onScrollPositionThresholdChange?: (
      event: Readonly<{ isBeyondThreshold: boolean }>
    ) => void;
    onRefresh?: () => void;
    onScrollToIndexFailed?: (info: ScrollToIndexFailedInfo) => void;
  }> &
  InitialScrollProps;
