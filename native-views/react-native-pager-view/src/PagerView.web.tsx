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

const PageView: React.ComponentType<
  ReactNative.ViewProps & { inert?: true | "" }
> = View;

// React DOM 18 forwards inert as a string attribute. React DOM 19 treats it as
// a boolean. Set it during render so descendants cannot autofocus first.
const inactivePageInert = Number.parseInt(React.version, 10) < 19 ? "" : true;
const claimedTouchStarts = new WeakSet<ReactNative.NativeTouchEvent>();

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

  private touchStart: Pick<
    ReactNative.NativeTouchEvent,
    "identifier" | "pageX" | "pageY"
  > | null = null;
  private scrollEnabled = this.props.scrollEnabled ?? true;
  private pendingSettle: { timer: ReturnType<typeof setTimeout> | null } | null =
    null;
  private pendingSelectionSync = false;
  private trackNode: HTMLElement | null = null;

  componentDidUpdate(previousProps: PagerViewProps) {
    if (previousProps.scrollEnabled !== this.props.scrollEnabled) {
      this.setScrollEnabled(this.props.scrollEnabled ?? true);
    }

    const pageCount = this.pages().length;
    const selectedPage = clampedPageIndex(this.state.selectedPage, pageCount);
    const selectionClamped = selectedPage !== this.state.selectedPage;
    if (selectionClamped) {
      this.pendingSelectionSync = true;
      this.setState({
        selectedPage,
        animateTransition: false,
      });
    }
    if (selectionClamped || pageCount === 0) {
      this.finishSettling();
      this.onTouchCancel();
    }
    if (pageCount > 0 && !selectionClamped && this.pendingSelectionSync) {
      this.pendingSelectionSync = false;
      this.emitPagePosition(selectedPage);
    }
  }

  componentWillUnmount() {
    this.cancelSettling();
    this.touchStart = null;
    this.setTrackNode(null);
  }

  public setPage = (selectedPage: number) => {
    this.selectPage(selectedPage, true);
  };

  public setPageWithoutAnimation = (selectedPage: number) => {
    this.selectPage(selectedPage, false);
  };

  public setScrollEnabled = (scrollEnabled: boolean) => {
    this.scrollEnabled = scrollEnabled;
    if (!scrollEnabled) this.onTouchCancel();
  };

  private nativeEvent<T>(nativeEvent: T) {
    return { nativeEvent } as ReactNative.NativeSyntheticEvent<T>;
  }

  private pages() {
    return React.Children.toArray(this.props.children);
  }

  private emitScrollState(
    pageScrollState: PageScrollStateChangedNativeEventData["pageScrollState"]
  ) {
    this.props.onPageScrollStateChanged?.(
      this.nativeEvent<PageScrollStateChangedNativeEventData>({ pageScrollState })
    );
  }

  private emitPagePosition(position: number) {
    this.props.onPageScroll?.(
      this.nativeEvent<PagerViewOnPageScrollEventData>({ position, offset: 0 })
    );
    this.props.onPageSelected?.(
      this.nativeEvent<PagerViewOnPageSelectedEventData>({ position })
    );
  }

  private cancelSettling() {
    const timer = this.pendingSettle?.timer;
    if (timer != null) clearTimeout(timer);
    this.pendingSettle = null;
  }

  private finishSettling = () => {
    if (!this.pendingSettle) return;
    this.cancelSettling();
    this.emitScrollState("idle");
  };

  private setTrackNode = (node: unknown) => {
    const track = asHtmlElement(node);
    if (track === this.trackNode) return;
    this.trackNode?.removeEventListener(
      "transitionend",
      this.onTrackTransitionEnd
    );
    this.trackNode = track;
    track?.addEventListener("transitionend", this.onTrackTransitionEnd);
  };

  private blurDepartingPageFocus(departingIndex: number) {
    const track = this.trackNode;
    const activeElement = asHtmlElement(track?.ownerDocument.activeElement);
    const departingPage = track?.children.item(departingIndex);
    if (activeElement && departingPage?.contains(activeElement)) {
      activeElement.blur();
    }
  }

  private onTrackTransitionEnd = (event: TransitionEvent) => {
    if (event.target === this.trackNode && event.propertyName === "transform") {
      this.finishSettling();
    }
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
    this.cancelSettling();
    this.pendingSelectionSync = false;
    this.touchStart = null;
    const settlement: typeof this.pendingSettle = shouldAnimate
      ? { timer: null }
      : null;
    this.pendingSettle = settlement;
    this.blurDepartingPageFocus(previousPage);

    this.emitScrollState(shouldAnimate ? "settling" : "idle");
    this.setState(
      { selectedPage: position, animateTransition: shouldAnimate },
      () => {
        if (settlement && settlement === this.pendingSettle) {
          settlement.timer = setTimeout(
            this.finishSettling,
            TRANSITION_SETTLE_FALLBACK_MS
          );
        }
        this.emitPagePosition(position);
      }
    );
  }

  private onTouchStart = (event: ReactNative.GestureResponderEvent) => {
    if (!this.scrollEnabled) return;
    const { nativeEvent } = event;
    const { touches } = nativeEvent;
    if (touches.length !== 1) {
      this.onTouchCancel();
      return;
    }
    if (
      claimedTouchStarts.has(nativeEvent) ||
      this.touchStart ||
      this.pages().length === 0
    ) {
      return;
    }
    // The innermost enabled track sees this bubbling event first.
    claimedTouchStarts.add(nativeEvent);
    const { identifier, pageX, pageY } = touches[0];
    this.touchStart = { identifier, pageX, pageY };
    this.cancelSettling();
    this.emitScrollState("dragging");
  };

  private onTouchCancel = () => {
    if (!this.touchStart) return;
    this.touchStart = null;
    this.emitScrollState("idle");
  };

  private onTouchEnd = (event: ReactNative.GestureResponderEvent) => {
    const start = this.touchStart;
    if (!start || !this.scrollEnabled) return;
    const touch = Array.from(event.nativeEvent.changedTouches).find(
      (changedTouch) => changedTouch.identifier === start.identifier
    );
    if (!touch) {
      this.onTouchCancel();
      return;
    }
    this.touchStart = null;

    const vertical = this.props.orientation === "vertical";
    const dx = touch.pageX - start.pageX;
    const dy = touch.pageY - start.pageY;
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
      this.emitScrollState("idle");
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
    const selectedPage = clampedPageIndex(this.state.selectedPage, pages.length);
    const animateTransition =
      this.state.animateTransition && this.state.selectedPage === selectedPage;
    const vertical = orientation === "vertical";
    const pageExtent = pages.length > 0 ? `${100 / pages.length}%` : "100%";
    const transform = vertical
      ? [
          {
            translateY: `${
              (-selectedPage * 100) / Math.max(1, pages.length)
            }%`,
          },
        ]
      : [
          {
            translateX: `${
              (-selectedPage * 100) / Math.max(1, pages.length)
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
              transitionDuration: animateTransition
                ? `${TRANSITION_DURATION_MS}ms`
                : "0ms",
              transitionTimingFunction: TRANSITION_TIMING_FUNCTION,
            } as never,
          ]}
          onTouchStart={this.onTouchStart}
          onTouchEnd={this.onTouchEnd}
          onTouchCancel={this.onTouchCancel}
        >
          {pages.map((page, index) => {
            const isActive = index === selectedPage;
            return (
              <PageView
                key={React.isValidElement(page) ? page.key ?? index : index}
                inert={isActive ? undefined : inactivePageInert}
                aria-hidden={!isActive}
                accessibilityElementsHidden={!isActive}
                style={[
                  styles.page,
                  { pointerEvents: isActive ? "auto" : "none" },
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
              </PageView>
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
