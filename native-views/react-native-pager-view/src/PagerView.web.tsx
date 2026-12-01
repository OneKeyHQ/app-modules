import React from "react";
import { I18nManager, Keyboard, StyleSheet, View } from "react-native";
import type * as ReactNative from "react-native";

export type PagerViewOnPageScrollEventData = Readonly<{
  position: number;
  offset: number;
}>;

export type PagerViewOnPageSelectedEventData = Readonly<{
  position: number;
}>;

export type PageScrollStateChangedNativeEventData = Readonly<{
  pageScrollState: "idle" | "dragging" | "settling";
}>;

export interface PagerViewProps extends ReactNative.ViewProps {
  scrollEnabled?: boolean;
  layoutDirection?: "ltr" | "rtl" | "locale";
  initialPage?: number;
  orientation?: "horizontal" | "vertical";
  offscreenPageLimit?: number;
  pageMargin?: number;
  overScrollMode?: "auto" | "always" | "never";
  overdrag?: boolean;
  keyboardDismissMode?: "none" | "on-drag";
  scrollSensitivity?: number;
  nestedScrollEnabled?: boolean;
  onPageScroll?: (
    event: ReactNative.NativeSyntheticEvent<PagerViewOnPageScrollEventData>
  ) => void;
  onPageSelected?: (
    event: ReactNative.NativeSyntheticEvent<PagerViewOnPageSelectedEventData>
  ) => void;
  onPageScrollStateChanged?: (
    event: ReactNative.NativeSyntheticEvent<PageScrollStateChangedNativeEventData>
  ) => void;
}

type State = Readonly<{
  selectedPage: number;
  animateTransition: boolean;
}>;

const TRANSITION_DURATION_MS = 240;
const TRANSITION_SETTLE_FALLBACK_MS = TRANSITION_DURATION_MS + 32;
const TRANSITION_TIMING_FUNCTION = "cubic-bezier(0.2, 0, 0, 1)";
const SWIPE_THRESHOLD_PX = 40;

const pageIndex = (value: number) => {
  const index = Math.trunc(value);
  return Number.isFinite(index) ? index : null;
};

const clampedPageIndex = (value: number, pageCount: number) =>
  Math.min(
    Math.max(0, pageIndex(value) ?? 0),
    Math.max(0, pageCount - 1)
  );

const asHtmlElement = (node: unknown): HTMLElement | null => {
  if (
    typeof HTMLElement !== "undefined" &&
    node instanceof HTMLElement
  ) {
    return node;
  }
  if (
    node &&
    typeof node === "object" &&
    "setAttribute" in node &&
    "removeAttribute" in node &&
    "contains" in node
  ) {
    return node as HTMLElement;
  }
  return null;
};

const applyPageInert = (element: HTMLElement, isInert: boolean) => {
  if ("inert" in element) {
    (element as HTMLElement & { inert: boolean }).inert = isInert;
  }
  if (isInert) {
    element.setAttribute("inert", "");
  } else {
    element.removeAttribute("inert");
  }
};

const prefersReducedMotion = (): boolean => {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
};

/**
 * Web fallback for the ordinary PagerView API. All pages stay mounted, matching
 * the package's pre-existing PagerView lifetime contract.
 */
export class PagerView extends React.Component<PagerViewProps, State> {
  state: State = {
    selectedPage: clampedPageIndex(
      this.props.initialPage ?? 0,
      React.Children.toArray(this.props.children).length
    ),
    animateTransition: true,
  };

  private pointerStart: Readonly<{ x: number; y: number }> | null = null;
  private scrollEnabled = this.props.scrollEnabled ?? true;
  private pageNodes = new Map<number, HTMLElement>();
  private settleTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingSettle = false;
  private trackNode: HTMLElement | null = null;

  componentDidMount() {
    this.syncPageInert();
  }

  componentDidUpdate(previousProps: PagerViewProps, previousState: State) {
    if (previousProps.scrollEnabled !== this.props.scrollEnabled) {
      this.scrollEnabled = this.props.scrollEnabled ?? true;
    }

    const pageCount = this.pages().length;
    if (pageCount > 0 && this.state.selectedPage >= pageCount) {
      this.clearSettleTimer();
      this.pendingSettle = false;
      this.setState({
        selectedPage: pageCount - 1,
        animateTransition: false,
      });
      return;
    }

    if (
      previousState.selectedPage !== this.state.selectedPage ||
      previousProps.children !== this.props.children
    ) {
      this.syncPageInert();
    }
  }

  componentWillUnmount() {
    this.clearSettleTimer();
    this.pendingSettle = false;
    this.pointerStart = null;
    this.pageNodes.clear();
    this.trackNode = null;
  }

  public setPage = (selectedPage: number) => {
    this.selectPage(selectedPage, true);
  };

  public setPageWithoutAnimation = (selectedPage: number) => {
    this.selectPage(selectedPage, false);
  };

  public setScrollEnabled = (scrollEnabled: boolean) => {
    this.scrollEnabled = scrollEnabled;
  };

  private nativeEvent<T>(nativeEvent: T) {
    return { nativeEvent } as ReactNative.NativeSyntheticEvent<T>;
  }

  private pages() {
    return React.Children.toArray(this.props.children);
  }

  private clearSettleTimer() {
    if (this.settleTimer !== null) {
      clearTimeout(this.settleTimer);
      this.settleTimer = null;
    }
  }

  private finishSettling = () => {
    if (!this.pendingSettle) return;
    this.pendingSettle = false;
    this.clearSettleTimer();
    this.props.onPageScrollStateChanged?.(
      this.nativeEvent<PageScrollStateChangedNativeEventData>({
        pageScrollState: "idle",
      })
    );
  };

  private setTrackNode = (node: unknown) => {
    this.trackNode = asHtmlElement(node);
  };

  private setPageNode = (index: number, node: unknown) => {
    const element = asHtmlElement(node);
    if (element) {
      this.pageNodes.set(index, element);
      applyPageInert(element, index !== this.state.selectedPage);
    } else {
      this.pageNodes.delete(index);
    }
  };

  private syncPageInert() {
    this.pageNodes.forEach((element, index) => {
      applyPageInert(element, index !== this.state.selectedPage);
    });
  }

  private blurDepartingPageFocus(departingIndex: number) {
    if (typeof document === "undefined") return;
    const activeElement = asHtmlElement(document.activeElement);
    if (!activeElement) return;
    const departingNode = this.pageNodes.get(departingIndex);
    if (departingNode?.contains(activeElement)) {
      activeElement.blur();
    }
  }

  private onTrackTransitionEnd = (event: {
    target?: unknown;
    propertyName?: string;
  }) => {
    if (!this.pendingSettle) return;
    if (
      this.trackNode &&
      event.target &&
      event.target !== this.trackNode
    ) {
      return;
    }
    if (event.propertyName && event.propertyName !== "transform") {
      return;
    }
    this.finishSettling();
  };

  private selectPage(selectedPage: number, animated: boolean) {
    const pageCount = this.pages().length;
    const position = pageIndex(selectedPage);
    if (
      position === null ||
      position < 0 ||
      position >= pageCount ||
      position === this.state.selectedPage
    ) {
      return;
    }

    const previousPage = this.state.selectedPage;
    const shouldAnimate = animated && !prefersReducedMotion();
    this.clearSettleTimer();
    this.pendingSettle = shouldAnimate;
    this.blurDepartingPageFocus(previousPage);

    this.props.onPageScrollStateChanged?.(
      this.nativeEvent<PageScrollStateChangedNativeEventData>({
        pageScrollState: shouldAnimate ? "settling" : "idle",
      })
    );
    this.setState(
      { selectedPage: position, animateTransition: shouldAnimate },
      () => {
        this.props.onPageScroll?.(
          this.nativeEvent<PagerViewOnPageScrollEventData>({
            position,
            offset: 0,
          })
        );
        this.props.onPageSelected?.(
          this.nativeEvent<PagerViewOnPageSelectedEventData>({ position })
        );
        if (shouldAnimate) {
          this.clearSettleTimer();
          this.settleTimer = setTimeout(
            this.finishSettling,
            TRANSITION_SETTLE_FALLBACK_MS
          );
        }
      }
    );
  }

  private onTouchStart = (event: ReactNative.GestureResponderEvent) => {
    if (!this.scrollEnabled) return;
    this.pointerStart = {
      x: event.nativeEvent.pageX,
      y: event.nativeEvent.pageY,
    };
    this.props.onPageScrollStateChanged?.(
      this.nativeEvent<PageScrollStateChangedNativeEventData>({
        pageScrollState: "dragging",
      })
    );
  };

  private onTouchCancel = () => {
    if (!this.pointerStart) return;
    this.pointerStart = null;
    this.props.onPageScrollStateChanged?.(
      this.nativeEvent<PageScrollStateChangedNativeEventData>({
        pageScrollState: "idle",
      })
    );
  };

  private onTouchEnd = (event: ReactNative.GestureResponderEvent) => {
    const start = this.pointerStart;
    this.pointerStart = null;
    if (!start || !this.scrollEnabled) return;

    const vertical = this.props.orientation === "vertical";
    const dx = event.nativeEvent.pageX - start.x;
    const dy = event.nativeEvent.pageY - start.y;
    const primaryDelta = vertical ? dy : dx;
    const crossDelta = vertical ? dx : dy;
    const isAxisDominant = Math.abs(primaryDelta) > Math.abs(crossDelta);
    const isRTL =
      !vertical &&
      (this.props.layoutDirection === "rtl" ||
        ((!this.props.layoutDirection ||
          this.props.layoutDirection === "locale") &&
          I18nManager.isRTL));
    const direction =
      isAxisDominant && Math.abs(primaryDelta) >= SWIPE_THRESHOLD_PX
        ? primaryDelta < 0
          ? 1
          : -1
        : 0;
    const next = this.state.selectedPage + (isRTL ? -direction : direction);
    if (
      direction === 0 ||
      next < 0 ||
      next >= this.pages().length
    ) {
      this.props.onPageScrollStateChanged?.(
        this.nativeEvent<PageScrollStateChangedNativeEventData>({
          pageScrollState: "idle",
        })
      );
      return;
    }
    if (this.props.keyboardDismissMode === "on-drag") {
      Keyboard.dismiss();
    }
    this.selectPage(next, true);
  };

  render() {
    const {
      children: _children,
      style,
      orientation = "horizontal",
      pageMargin = 0,
      scrollEnabled: _scrollEnabled,
      initialPage: _initialPage,
      layoutDirection: _layoutDirection,
      offscreenPageLimit: _offscreenPageLimit,
      overScrollMode: _overScrollMode,
      overdrag: _overdrag,
      keyboardDismissMode: _keyboardDismissMode,
      scrollSensitivity: _scrollSensitivity,
      nestedScrollEnabled: _nestedScrollEnabled,
      onPageScroll: _onPageScroll,
      onPageSelected: _onPageSelected,
      onPageScrollStateChanged: _onPageScrollStateChanged,
      ...viewProps
    } = this.props;
    const pages = this.pages();
    const vertical = orientation === "vertical";
    const pageExtent = pages.length > 0 ? `${100 / pages.length}%` : "100%";
    const transform = vertical
      ? [
          {
            translateY: `${
              (-this.state.selectedPage * 100) / Math.max(1, pages.length)
            }%`,
          },
        ]
      : [
          {
            translateX: `${
              (-this.state.selectedPage * 100) / Math.max(1, pages.length)
            }%`,
          },
        ];

    return (
      <View {...viewProps} style={[styles.root, style]}>
        <View
          ref={this.setTrackNode}
          style={[
            styles.track,
            vertical ? styles.verticalTrack : styles.horizontalTrack,
            vertical
              ? { height: `${Math.max(1, pages.length) * 100}%` }
              : { width: `${Math.max(1, pages.length) * 100}%` },
            {
              transform,
              transitionProperty: "transform",
              transitionDuration: this.state.animateTransition
                ? `${TRANSITION_DURATION_MS}ms`
                : "0ms",
              transitionTimingFunction: TRANSITION_TIMING_FUNCTION,
            } as never,
          ]}
          onTouchStart={this.onTouchStart}
          onTouchEnd={this.onTouchEnd}
          onTouchCancel={this.onTouchCancel}
          {...({ onTransitionEnd: this.onTrackTransitionEnd } as Record<
            string,
            unknown
          >)}
        >
          {pages.map((page, index) => {
            const isActive = index === this.state.selectedPage;
            return (
              <View
                key={React.isValidElement(page) ? page.key ?? index : index}
                ref={(node) => this.setPageNode(index, node)}
                pointerEvents={isActive ? "auto" : "none"}
                aria-hidden={!isActive}
                accessibilityElementsHidden={!isActive}
                style={[
                  styles.page,
                  vertical
                    ? {
                        width: "100%",
                        height: pageExtent,
                        paddingVertical: pageMargin / 2,
                      }
                    : {
                        width: pageExtent,
                        height: "100%",
                        paddingHorizontal: pageMargin / 2,
                      },
                ]}
              >
                {page}
              </View>
            );
          })}
        </View>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  root: {
    overflow: "hidden",
  },
  track: {
    flex: 1,
  },
  horizontalTrack: {
    flexDirection: "row",
    height: "100%",
  },
  verticalTrack: {
    flexDirection: "column",
    width: "100%",
  },
  page: {
    flexShrink: 0,
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
  },
});

export type PagerViewOnPageScrollEvent =
  ReactNative.NativeSyntheticEvent<PagerViewOnPageScrollEventData>;
export type PagerViewOnPageSelectedEvent =
  ReactNative.NativeSyntheticEvent<PagerViewOnPageSelectedEventData>;
export type PageScrollStateChangedNativeEvent =
  ReactNative.NativeSyntheticEvent<PageScrollStateChangedNativeEventData>;
