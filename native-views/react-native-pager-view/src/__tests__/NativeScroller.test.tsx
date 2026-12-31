import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import {
  Keyboard,
  StyleSheet,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { NativeScroller, type NativeScrollerRef } from "../NativeScroller";
import { CollapsiblePagerView } from "../CollapsiblePagerView";
import CollapsiblePagerViewHost, {
  Commands as CollapsibleCommands,
} from "../CollapsiblePagerViewNativeComponent";
import NativeScrollerHost, { Commands } from "../NativeScrollerNativeComponent";
import { ScrollEdgeEffect } from "../ScrollEdgeEffect";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mockFocusedInput = { input: "focused" };
const mockOtherInput = { input: "other" };
const mockView = { view: true };
jest.mock("react-native", () => ({
  View: "View",
  Platform: { OS: "ios", Version: 26 },
  I18nManager: { isRTL: false },
  StyleSheet: {
    create: (styles: object) => styles,
    flatten: (style: object | object[]) =>
      Object.assign({}, ...[style].flat(Infinity).filter(Boolean)),
  },
  findNodeHandle: () => 42,
  Keyboard: {
    isVisible: jest.fn(() => true),
    metrics: () => ({ height: 250 }),
    dismiss: jest.fn(),
  },
  TextInput: {
    State: {
      currentlyFocusedInput: () => mockFocusedInput,
    },
  },
}));
jest.mock("react-native/Libraries/Components/TextInput/TextInputState", () => ({
  __esModule: true,
  default: {
    isTextInput: (target: object) =>
      target === mockFocusedInput || target === mockOtherInput,
  },
}));
jest.mock("../NativeScrollerNativeComponent", () => {
  const ReactMock = jest.requireActual<typeof React>("react");
  return {
    __esModule: true,
    default: ReactMock.forwardRef((props: object, ref) =>
      ReactMock.createElement("NativeHost", { ...props, ref })
    ),
    Commands: {
      scrollTo: jest.fn(),
      scrollToEnd: jest.fn(),
      flashScrollIndicators: jest.fn(),
      setRefreshState: jest.fn(),
    },
  };
});
jest.mock("../CollapsiblePagerViewNativeComponent", () => {
  const ReactMock = jest.requireActual<typeof React>("react");
  return {
    __esModule: true,
    default: ReactMock.forwardRef((props: object, ref) =>
      ReactMock.createElement("CollapsibleNativeHost", { ...props, ref })
    ),
    Commands: {
      scrollHeaderToOffset: jest.fn(),
      scrollHeaderBy: jest.fn(),
      setPage: jest.fn(),
      setPageWithoutAnimation: jest.fn(),
    },
  };
});

describe("CollapsiblePagerView native tab reservation and press", () => {
  let renderer: ReactTestRenderer;
  const items = [
    { key: "overview", title: "Overview" },
    { key: "ethereum", title: "Ethereum" },
  ];
  const host = () =>
    renderer.root
      .findAllByProps({ testID: "reservation-host" })
      .find((node) => "nativeTabBarTrailingReservedWidth" in node.props)!.props;
  const renderPager = (
    trailingReservedWidth?: number,
    enabled = true,
    onNativeTabPress = jest.fn(),
    tabItems = items
  ) => (
    <CollapsiblePagerView
      header={<View />}
      testID="reservation-host"
      stickyHeader={<View />}
      headerHeight={100}
      stickyHeaderHeight={44}
      pageRetentionDistance={0}
      nativeTabBar={
        enabled
          ? { items: tabItems, style: { trailingReservedWidth } }
          : undefined
      }
      onNativeTabPress={onNativeTabPress}
    >
      <View key="overview" />
      <View key="ethereum" />
    </CollapsiblePagerView>
  );

  afterEach(() => {
    if (renderer) act(() => renderer.unmount());
  });

  it("normalizes reservation when the tab descriptor changes or is disabled", () => {
    act(() => {
      renderer = create(renderPager(64));
    });
    expect(host().nativeTabBarTrailingReservedWidth).toBe(64);
    act(() => renderer.update(renderPager(Number.NaN)));
    expect(host().nativeTabBarTrailingReservedWidth).toBe(0);
    act(() => renderer.update(renderPager(-2)));
    expect(host().nativeTabBarTrailingReservedWidth).toBe(0);
    act(() => renderer.update(renderPager()));
    expect(host().nativeTabBarTrailingReservedWidth).toBe(0);
    act(() => renderer.update(renderPager(64, false)));
    expect(host().nativeTabBarTrailingReservedWidth).toBe(0);
  });

  it("keeps the secondary reservation independent and clears it with the row", () => {
    const render = (width?: number) => (
      <CollapsiblePagerView
        testID="reservation-host"
        header={<View />}
        stickyHeader={<View />}
        headerHeight={0}
        stickyHeaderHeight={100}
        nativeTabBar={{ items, style: { trailingReservedWidth: 60 } }}
        nativeSubHeader={{
          items,
          selectedKey: "overview",
          columns: { leading: "", middle: "", trailing: "" },
          style: { trailingReservedWidth: width },
        }}
      >
        <View key="overview" />
        <View key="ethereum" />
      </CollapsiblePagerView>
    );
    const reservation = () =>
      JSON.parse(host().nativeSubHeaderConfig as string).style
        .trailingReservedWidth;
    act(() => {
      renderer = create(render(44.5));
    });
    expect(reservation()).toBe(44.5);
    for (const width of [undefined, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      act(() => renderer.update(render(width)));
      expect(reservation()).toBe(0);
      expect(host().nativeTabBarTrailingReservedWidth).toBe(60);
    }
    act(() => renderer.update(renderPager(60)));
    expect(host().nativeSubHeaderConfig).toBeUndefined();
  });

  it("forwards the opt-in segmented variant and resets to underline", () => {
    const configured = (variant?: "underline" | "segmented", padding?: number) => (
      <CollapsiblePagerView
        header={<View />}
        stickyHeader={<View />}
        headerHeight={0}
        stickyHeaderHeight={56}
        testID="reservation-host"
        nativeTabBar={{ items, style: { variant, contentPaddingVertical: padding } }}
      >
        <View key="overview" />
        <View key="ethereum" />
      </CollapsiblePagerView>
    );
    act(() => { renderer = create(configured("segmented", 12)); });
    expect(host().nativeTabBarVariant).toBe("segmented");
    expect(host().nativeTabBarContentPaddingVertical).toBe(12);
    act(() => renderer.update(configured(undefined, Number.NaN)));
    expect(host().nativeTabBarVariant).toBe("underline");
    expect(host().nativeTabBarContentPaddingVertical).toBe(0);
    act(() => renderer.update(configured(undefined, -1)));
    expect(host().nativeTabBarContentPaddingVertical).toBe(0);
  });

  it("forwards the item minimum width and label offset in the native config", () => {
    const configured = (style?: { itemMinWidth?: number; labelOffsetY?: number }) => (
      <CollapsiblePagerView
        header={<View />}
        stickyHeader={<View />}
        headerHeight={0}
        stickyHeaderHeight={28}
        testID="reservation-host"
        nativeTabBar={{ items, style }}
      >
        <View key="overview" />
        <View key="ethereum" />
      </CollapsiblePagerView>
    );
    const config = () => JSON.parse(host().nativeTabBarConfig as string);
    act(() => { renderer = create(configured({ itemMinWidth: 0, labelOffsetY: -4 })); });
    expect(config().itemMinWidth).toBe(0);
    expect(config().labelOffsetY).toBe(-4);
    // Omitted options leave native on its defaults (44 and centered).
    act(() => renderer.update(configured()));
    expect(config()).not.toHaveProperty("itemMinWidth");
    expect(config()).not.toHaveProperty("labelOffsetY");
  });

  it("forwards finite partial-header deltas only while mounted", () => {
    jest.mocked(CollapsibleCommands.scrollHeaderBy).mockClear();
    jest.mocked(CollapsibleCommands.scrollHeaderToOffset).mockClear();
    act(() => {
      renderer = create(renderPager(), {
        createNodeMock: () => nativeHandle,
      });
    });
    const pager = renderer.root.findByType(CollapsiblePagerView)
      .instance as CollapsiblePagerView;
    act(() => {
      pager.scrollHeaderBy(42);
      pager.scrollHeaderBy(Number.NaN);
      pager.scrollHeaderBy(Number.POSITIVE_INFINITY);
      pager.scrollHeaderToOffset(64);
      pager.scrollHeaderToOffset(Number.NEGATIVE_INFINITY);
    });
    expect(CollapsibleCommands.scrollHeaderBy).toHaveBeenCalledTimes(1);
    expect(CollapsibleCommands.scrollHeaderBy).toHaveBeenCalledWith(
      nativeHandle,
      42
    );
    expect(CollapsibleCommands.scrollHeaderToOffset).toHaveBeenCalledTimes(1);
    expect(CollapsibleCommands.scrollHeaderToOffset).toHaveBeenCalledWith(
      nativeHandle,
      64
    );
    act(() => renderer.unmount());
    pager.scrollHeaderBy(10);
    pager.scrollHeaderToOffset(10);
    expect(CollapsibleCommands.scrollHeaderBy).toHaveBeenCalledTimes(1);
    expect(CollapsibleCommands.scrollHeaderToOffset).toHaveBeenCalledTimes(1);
  });

  it("rejects a stale native tab key before page commands and callbacks", () => {
    const onNativeTabPress = jest.fn();
    const animationFrame = globalThis.requestAnimationFrame;
    globalThis.requestAnimationFrame = (callback) => {
      callback(0);
      return 1;
    };
    jest.mocked(CollapsibleCommands.setPage).mockClear();
    jest.mocked(CollapsibleCommands.setPageWithoutAnimation).mockClear();
    try {
      act(() => {
        renderer = create(renderPager(64, true, onNativeTabPress), {
          createNodeMock: () => nativeHandle,
        });
      });
      act(() =>
        host().onNativeTabPress({
          nativeEvent: { position: 1, key: "old-ethereum" },
        })
      );
      expect(onNativeTabPress).not.toHaveBeenCalled();
      expect(host().retainedPages).not.toContain("1");
      expect(CollapsibleCommands.setPage).not.toHaveBeenCalled();
      expect(CollapsibleCommands.setPageWithoutAnimation).not.toHaveBeenCalled();
      act(() =>
        renderer.update(
          renderPager(64, true, onNativeTabPress, [...items].reverse())
        )
      );
      act(() =>
        host().onNativeTabPress({
          nativeEvent: { position: 1, key: "ethereum" },
        })
      );
      expect(onNativeTabPress).not.toHaveBeenCalled();
      expect(CollapsibleCommands.setPage).not.toHaveBeenCalled();
      act(() => renderer.update(renderPager(64, true, onNativeTabPress)));
      act(() =>
        host().onNativeTabPress({
          nativeEvent: { position: 1, key: "ethereum" },
        })
      );
      expect(onNativeTabPress).toHaveBeenCalledTimes(1);
      expect(host().retainedPages).toContain("1");
      expect(CollapsibleCommands.setPage).toHaveBeenCalledTimes(1);
      act(() => renderer.update(renderPager(64, false, onNativeTabPress)));
      expect(host().onNativeTabPress).toBeUndefined();
    } finally {
      globalThis.requestAnimationFrame = animationFrame;
    }
  });

  it("drops a queued native tab command when its key moves before the frame", () => {
    const animationFrame = globalThis.requestAnimationFrame;
    const frames: FrameRequestCallback[] = [];
    globalThis.requestAnimationFrame = (callback) => {
      frames.push(callback);
      return frames.length;
    };
    jest.mocked(CollapsibleCommands.setPage).mockClear();
    jest.mocked(CollapsibleCommands.setPageWithoutAnimation).mockClear();
    try {
      act(() => {
        renderer = create(renderPager(64), {
          createNodeMock: () => nativeHandle,
        });
      });
      act(() =>
        host().onNativeTabPress({
          nativeEvent: { position: 1, key: "ethereum" },
        })
      );
      expect(frames).toHaveLength(1);
      act(() =>
        renderer.update(renderPager(64, true, jest.fn(), [...items].reverse()))
      );
      act(() => frames[0](0));
      expect(CollapsibleCommands.setPage).not.toHaveBeenCalled();
      expect(CollapsibleCommands.setPageWithoutAnimation).not.toHaveBeenCalled();
    } finally {
      globalThis.requestAnimationFrame = animationFrame;
    }
  });
});

const nativeHandle = {
  measure: jest.fn(),
  measureInWindow: jest.fn(),
  measureLayout: jest.fn(),
  setNativeProps: jest.fn(),
  focus: jest.fn(),
  blur: jest.fn(),
};
const layout = (width: number, height: number) =>
  ({
    nativeEvent: { layout: { x: 0, y: 0, width, height } },
  } as LayoutChangeEvent);
const touch = (target: object) =>
  ({
    target,
    nativeEvent: { target, touches: [] },
  } as unknown as GestureResponderEvent);

describe("CollapsiblePagerView overlay height handoff", () => {
  let renderer: ReactTestRenderer;
  const overlay = <View testID="home-overlay" />;
  const host = () => renderer.root.findByType(CollapsiblePagerViewHost).props;
  const renderPager = (enabled: boolean, hint: number) => (
    <CollapsiblePagerView
      header={<View />}
      stickyHeader={<View />}
      headerHeight={180}
      stickyHeaderHeight={48}
      topScrollEdgeEffect={enabled ? ScrollEdgeEffect.Hard : undefined}
      topOverlayHeightHint={hint}
      topOverlay={overlay}
    />
  );
  afterEach(() => {
    if (renderer) act(() => renderer.unmount());
  });

  it("reserves a known overlay height before layout, then accepts its measurement", () => {
    act(() => {
      renderer = create(renderPager(false, 162));
    });
    expect(host().topOverlayHeight).toBe(0);
    act(() => renderer.update(renderPager(true, 162)));
    expect(host().topScrollEdgeEffect).toBe("hard");
    expect(host().topOverlayHeight).toBe(162);
    const overlaySlot = renderer.root
      .findAllByType(View)
      .find((view) => view.props.onLayout && view.props.children === overlay)!;
    act(() => overlaySlot.props.onLayout(layout(320, 164)));
    expect(host().topOverlayHeight).toBe(164);
    act(() => renderer.update(renderPager(false, 180)));
    expect(host().topOverlayHeight).toBe(0);
    act(() => renderer.update(renderPager(true, 180)));
    expect(host().topOverlayHeight).toBe(180);
  });
});

describe("NativeScroller bridge", () => {
  let renderer: ReactTestRenderer;
  const host = () => renderer.root.findByType(NativeScrollerHost).props;
  const content = () =>
    renderer.root.findByType(NativeScrollerHost).findByType(View).props;
  const mount = (element: React.ReactElement) =>
    act(() => {
      renderer = create(element, { createNodeMock: () => nativeHandle });
    });
  beforeEach(() => jest.clearAllMocks());
  afterEach(() => {
    if (renderer) act(() => renderer.unmount());
  });

  it("keeps the fixed overlay and its inset when changing edge style", () => {
    const overlay = <View testID="fixed-toolbar" />;
    const renderScroller = (effect?: ScrollEdgeEffect) => (
      <NativeScroller topOverlay={overlay} topScrollEdgeEffect={effect} />
    );
    mount(renderScroller(ScrollEdgeEffect.Hard));
    const overlaySlot = renderer.root
      .findAllByType(View)
      .find((view) => view.props.onLayout && view.props.children === overlay)!;
    act(() => overlaySlot.props.onLayout(layout(320, 64)));
    expect(host().topScrollEdgeEffect).toBe("hard");
    expect(host().topOverlayHeight).toBe(64);
    act(() => renderer.update(renderScroller(ScrollEdgeEffect.Soft)));
    expect(host().topScrollEdgeEffect).toBe("soft");
    expect(host().topOverlayHeight).toBe(64);
    expect(
      renderer.root.findByProps({ testID: "fixed-toolbar" })
    ).toBeDefined();
    act(() => renderer.update(renderScroller()));
    expect(host().topScrollEdgeEffect).toBe("none");
    expect(host().topOverlayHeight).toBe(0);
    expect(
      renderer.root.findAllByProps({ testID: "fixed-toolbar" })
    ).toHaveLength(0);
  });

  it("mounts one Yoga content view and reports changed dimensions without a layout feedback loop", () => {
    const onContentSizeChange = jest.fn();
    const onLayout = jest.fn();
    mount(
      <NativeScroller
        pagerScrollKey="spot"
        onLayout={onLayout}
        onContentSizeChange={onContentSizeChange}
        contentContainerStyle={{
          paddingBottom: 24,
          flexGrow: 1,
          minHeight: 100,
        }}
      >
        <React.Fragment />
      </NativeScroller>
    );
    expect(host().nativeID).toBe("rnc-collapsible-pager-native-scroller:spot");
    expect(host().nestedScrollEnabled).toBe(true);
    expect(content().collapsable).toBe(false);
    act(() => renderer.root.findByType(View).props.onLayout(layout(320, 600)));
    expect(onLayout).toHaveBeenCalledTimes(1);
    expect(StyleSheet.flatten(content().style).minHeight).toBe(100);
    act(() => host().onContentViewportChange({ nativeEvent: { height: 500 } }));
    expect(StyleSheet.flatten(content().style)).toMatchObject({
      paddingBottom: 24,
      minHeight: 500,
      position: "absolute",
    });
    act(() => content().onLayout(layout(320, 900)));
    act(() => content().onLayout(layout(320, 900)));
    expect(host().contentWidth).toBe(320);
    expect(host().contentHeight).toBe(900);
    expect(onContentSizeChange).toHaveBeenCalledTimes(1);
    act(() => content().onLayout(layout(320, 600)));
    expect(onContentSizeChange).toHaveBeenLastCalledWith(320, 600);
  });

  it("fills only the native content viewport after inset changes and long-content shrink", () => {
    const onContentSizeChange = jest.fn();
    mount(
      <NativeScroller
        contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
        onContentSizeChange={onContentSizeChange}
      />
    );
    expect(StyleSheet.flatten(content().style).minHeight).toBe(0);
    act(() => content().onLayout(layout(320, 3000)));
    act(() =>
      host().onContentViewportChange({ nativeEvent: { height: 1577 } })
    );
    act(() =>
      host().onContentViewportChange({ nativeEvent: { height: 1577 } })
    );
    expect(StyleSheet.flatten(content().style)).toMatchObject({
      minHeight: 1577,
      paddingBottom: 24,
    });
    expect(onContentSizeChange).toHaveBeenCalledTimes(1);
    act(() => content().onLayout(layout(320, 1577)));
    expect(host().contentHeight).toBe(1577);
    act(() =>
      host().onContentViewportChange({ nativeEvent: { height: 1500 } })
    );
    expect(StyleSheet.flatten(content().style).minHeight).toBe(1500);
    act(() => host().onContentViewportChange({ nativeEvent: { height: -1 } }));
    expect(StyleSheet.flatten(content().style).minHeight).toBe(1500);
  });

  it("preserves an explicit content minimum above the usable native viewport", () => {
    mount(
      <NativeScroller
        contentContainerStyle={{ flexGrow: 1, minHeight: 2000 }}
      />
    );
    act(() =>
      host().onContentViewportChange({ nativeEvent: { height: 1577 } })
    );
    expect(StyleSheet.flatten(content().style).minHeight).toBe(2000);
  });

  it("maps commands and host measurement through a stable public ref", () => {
    const ref = React.createRef<NativeScrollerRef>();
    mount(<NativeScroller ref={ref} nestedScrollEnabled={false} />);
    const firstRef = ref.current;
    act(() => ref.current?.scrollTo({ y: 60, animated: false }));
    expect(Commands.scrollTo).toHaveBeenLastCalledWith(
      nativeHandle,
      0,
      60,
      false
    );
    act(() => ref.current?.scrollTo(80, 10, true));
    expect(Commands.scrollTo).toHaveBeenLastCalledWith(
      nativeHandle,
      10,
      80,
      true
    );
    act(() => ref.current?.scrollToEnd());
    expect(Commands.scrollToEnd).toHaveBeenLastCalledWith(nativeHandle, true);
    const callback = jest.fn();
    ref.current?.measure(callback);
    expect(nativeHandle.measure).toHaveBeenCalledWith(callback);
    expect(ref.current?.getScrollableNode()).toBe(42);
    expect(host().nestedScrollEnabled).toBe(false);
    act(() => host().onContentViewportChange({ nativeEvent: { height: 600 } }));
    expect(ref.current).toBe(firstRef);
  });

  it("maps refresh props without mounting the RN refresh child and restores an unchanged controlled false", () => {
    const onRefresh = jest.fn();
    const refresh = React.createElement("RefreshControl", {
      refreshing: false,
      onRefresh,
      tintColor: "red",
      colors: ["blue"],
      progressViewOffset: 20,
    });
    mount(<NativeScroller refreshControl={refresh} />);
    expect(
      renderer.root.findAllByType("RefreshControl" as React.ElementType)
    ).toHaveLength(0);
    expect(host()).toMatchObject({
      refreshEnabled: true,
      refreshing: false,
      refreshTintColor: "red",
      refreshColors: ["blue"],
      refreshProgressViewOffset: 20,
    });
    jest.mocked(Commands.setRefreshState).mockClear();
    act(() => host().onRefresh());
    expect(onRefresh).toHaveBeenCalledTimes(1);
    expect(Commands.setRefreshState).toHaveBeenCalledWith(nativeHandle, false);
  });

  it("uses the latest controlled refresh value after the refresh callback updates React state", () => {
    function Controlled() {
      const [refreshing, setRefreshing] = React.useState(false);
      return (
        <NativeScroller
          refreshControl={React.createElement("RefreshControl", {
            refreshing,
            onRefresh: () => setRefreshing(true),
          })}
        />
      );
    }
    mount(<Controlled />);
    act(() => host().onRefresh());
    expect(Commands.setRefreshState).toHaveBeenLastCalledWith(
      nativeHandle,
      true
    );
  });

  it("never captures a different TextInput and handled only claims unhandled bubbled taps", () => {
    mount(<NativeScroller keyboardShouldPersistTaps="never" />);
    expect(host().onStartShouldSetResponderCapture(touch(mockOtherInput))).toBe(
      false
    );
    expect(host().onStartShouldSetResponderCapture(touch(mockView))).toBe(true);
    act(() =>
      renderer.update(<NativeScroller keyboardShouldPersistTaps="handled" />)
    );
    expect(host().onStartShouldSetResponderCapture(touch(mockView))).toBe(
      false
    );
    expect(host().onStartShouldSetResponder(touch(mockView))).toBe(true);
    act(() => host().onResponderGrant(touch(mockView)));
    act(() => host().onResponderRelease(touch(mockView)));
    expect(Keyboard.dismiss).toHaveBeenCalledTimes(1);
  });

  it("forwards native events and does not dismiss keyboard after a scroll or persist-always tap", () => {
    const onScroll = jest.fn();
    mount(
      <NativeScroller onScroll={onScroll} keyboardShouldPersistTaps="handled" />
    );
    const event = { nativeEvent: { contentOffset: { x: 0, y: 5 } } };
    act(() => host().onResponderGrant(touch(mockView)));
    act(() => host().onScroll(event));
    act(() => host().onResponderRelease(touch(mockView)));
    expect(onScroll).toHaveBeenCalledWith(event);
    expect(Keyboard.dismiss).not.toHaveBeenCalled();
    act(() =>
      renderer.update(<NativeScroller keyboardShouldPersistTaps="always" />)
    );
    expect(host().onStartShouldSetResponderCapture(touch(mockView))).toBe(
      false
    );
    expect(host().onStartShouldSetResponder(touch(mockView))).toBe(false);
  });
});
