import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { PagerView } from '../../../native-views/react-native-pager-view/src/PagerView.web';

const mockKeyboardDismiss = jest.fn();

jest.mock('react-native', () => {
  const react = require('react') as typeof React;
  return {
    Platform: { OS: 'web' },
    I18nManager: { isRTL: false },
    Keyboard: {
      dismiss: (...args: unknown[]) => mockKeyboardDismiss(...args),
    },
    StyleSheet: { create: (styles: unknown) => styles },
    View: react.forwardRef(function MockView(
      {
        children,
        style,
        testID,
        pointerEvents,
        accessibilityElementsHidden,
        onTouchStart,
        onTouchEnd,
        onTouchCancel,
        onTransitionEnd,
        ...props
      }: React.PropsWithChildren<{
        style?: unknown;
        testID?: string;
        pointerEvents?: string;
        accessibilityElementsHidden?: boolean;
        onTouchStart?: (event: unknown) => void;
        onTouchEnd?: (event: unknown) => void;
        onTouchCancel?: () => void;
        onTransitionEnd?: (event: unknown) => void;
      }>,
      ref: React.Ref<HTMLDivElement>,
    ) {
      const merged = Object.assign(
        {},
        ...(Array.isArray(style) ? style : [style]).filter(
          (value) => value && typeof value === 'object',
        ),
      ) as Record<string, unknown>;
      const domStyle: Record<string, string | number> = {};
      if (typeof merged.width === 'string' || typeof merged.width === 'number') {
        domStyle.width = merged.width;
      }
      if (typeof merged.height === 'string' || typeof merged.height === 'number') {
        domStyle.height = merged.height;
      }
      if (typeof merged.transitionDuration === 'string') {
        domStyle.transitionDuration = merged.transitionDuration;
      }
      if (typeof merged.transitionTimingFunction === 'string') {
        domStyle.transitionTimingFunction = merged.transitionTimingFunction;
      }
      return (
        <div
          {...props}
          ref={ref}
          style={domStyle}
          data-testid={testID}
          data-pointer-events={pointerEvents}
          data-accessibility-hidden={
            accessibilityElementsHidden === undefined
              ? undefined
              : String(accessibilityElementsHidden)
          }
          onTouchStart={onTouchStart as unknown as React.TouchEventHandler<HTMLDivElement>}
          onTouchEnd={onTouchEnd as unknown as React.TouchEventHandler<HTMLDivElement>}
          onTouchCancel={onTouchCancel}
          onTransitionEnd={onTransitionEnd as unknown as React.TransitionEventHandler<HTMLDivElement>}
        >
          {children}
        </div>
      );
    }),
  };
});

const { JSDOM } = require('jsdom') as {
  JSDOM: new (html: string, options: { url: string }) => {
    window: Window & typeof globalThis;
  };
};

const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const originalHTMLElement = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
const originalActEnvironment = (
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT;

let domWindow: Window & typeof globalThis;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

function installMatchMedia(matches: boolean) {
  Object.defineProperty(domWindow, 'matchMedia', {
    configurable: true,
    writable: true,
    value: jest.fn().mockImplementation((query: string) => ({
      matches,
      media: query,
      onchange: null,
      addListener: jest.fn(),
      removeListener: jest.fn(),
      addEventListener: jest.fn(),
      removeEventListener: jest.fn(),
      dispatchEvent: jest.fn(),
    })),
  });
}

function dispatchTouch(
  element: Element,
  type: 'touchstart' | 'touchend' | 'touchcancel',
  coords?: { pageX: number; pageY: number },
) {
  const event = new domWindow.Event(type, { bubbles: true, cancelable: true });
  if (coords) {
    Object.defineProperty(event, 'pageX', { value: coords.pageX });
    Object.defineProperty(event, 'pageY', { value: coords.pageY });
  }
  element.dispatchEvent(event);
}

describe('PagerView.web parity', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockKeyboardDismiss.mockClear();
    const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      url: 'https://example.test/',
    });
    domWindow = dom.window;
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: domWindow,
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: domWindow.document,
    });
    Object.defineProperty(globalThis, 'HTMLElement', {
      configurable: true,
      value: domWindow.HTMLElement,
    });
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    installMatchMedia(false);
    container = domWindow.document.getElementById('root') as HTMLDivElement;
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    jest.useRealTimers();
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    if (originalHTMLElement) Object.defineProperty(globalThis, 'HTMLElement', originalHTMLElement);
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
      originalActEnvironment;
  });

  it('isolates inactive pages with inert/aria-hidden/pointerEvents, fills cross-axis extent, and blurs departing focus', () => {
    const pagerRef = React.createRef<PagerView>();
    act(() => {
      root.render(
        <PagerView ref={pagerRef} initialPage={0}>
          <div key="p0">
            <button type="button" data-testid="btn-0">
              Page 0
            </button>
          </div>
          <div key="p1">
            <button type="button" data-testid="btn-1">
              Page 1
            </button>
          </div>
        </PagerView>,
      );
    });

    const btn0 = container.querySelector('[data-testid="btn-0"]') as HTMLButtonElement;
    const btn1 = container.querySelector('[data-testid="btn-1"]') as HTMLButtonElement;
    const page0Wrapper = btn0.parentElement!.parentElement as HTMLDivElement;
    const page1Wrapper = btn1.parentElement!.parentElement as HTMLDivElement;

    expect(page0Wrapper.hasAttribute('inert')).toBe(false);
    expect(page0Wrapper.getAttribute('aria-hidden')).toBe('false');
    expect(page0Wrapper.getAttribute('data-pointer-events')).toBe('auto');
    expect(page0Wrapper.style.height).toBe('100%');

    expect(page1Wrapper.hasAttribute('inert')).toBe(true);
    expect(page1Wrapper.getAttribute('aria-hidden')).toBe('true');
    expect(page1Wrapper.getAttribute('data-pointer-events')).toBe('none');
    expect(page1Wrapper.style.height).toBe('100%');

    btn0.focus();
    expect(domWindow.document.activeElement).toBe(btn0);

    act(() => {
      pagerRef.current?.setPage(1);
    });

    expect(domWindow.document.activeElement).not.toBe(btn0);
    expect(page0Wrapper.hasAttribute('inert')).toBe(true);
    expect(page0Wrapper.getAttribute('aria-hidden')).toBe('true');
    expect(page0Wrapper.getAttribute('data-pointer-events')).toBe('none');
    expect(page1Wrapper.hasAttribute('inert')).toBe(false);
    expect(page1Wrapper.getAttribute('aria-hidden')).toBe('false');
    expect(page1Wrapper.getAttribute('data-pointer-events')).toBe('auto');
  });

  it('locks touch swipes to the dominant axis, handles touchcancel, and only dismisses keyboard on actual swipe', () => {
    const onPageSelected = jest.fn();
    const scrollStates: string[] = [];

    act(() => {
      root.render(
        <PagerView
          initialPage={0}
          keyboardDismissMode="on-drag"
          onPageSelected={onPageSelected}
          onPageScrollStateChanged={(e) => scrollStates.push(e.nativeEvent.pageScrollState)}
        >
          <div key="p0">Page 0</div>
          <div key="p1">Page 1</div>
        </PagerView>,
      );
    });

    const track = container.firstElementChild!.firstElementChild as HTMLDivElement;

    // Diagonal vertical scroll (|dy| > |dx| even though |dx| >= 40) must NOT switch pages or dismiss keyboard.
    act(() => {
      dispatchTouch(track, 'touchstart', { pageX: 200, pageY: 100 });
    });
    expect(mockKeyboardDismiss).not.toHaveBeenCalled();

    act(() => {
      dispatchTouch(track, 'touchend', { pageX: 140, pageY: 300 });
    });
    expect(onPageSelected).not.toHaveBeenCalled();
    expect(mockKeyboardDismiss).not.toHaveBeenCalled();
    expect(scrollStates).toEqual(['dragging', 'idle']);

    // touchcancel must reset state to idle cleanly.
    scrollStates.length = 0;
    act(() => {
      dispatchTouch(track, 'touchstart', { pageX: 200, pageY: 100 });
      dispatchTouch(track, 'touchcancel');
    });
    expect(scrollStates).toEqual(['dragging', 'idle']);

    // Dominant horizontal swipe must dismiss keyboard and switch pages.
    scrollStates.length = 0;
    act(() => {
      dispatchTouch(track, 'touchstart', { pageX: 200, pageY: 100 });
      dispatchTouch(track, 'touchend', { pageX: 120, pageY: 110 });
    });
    expect(mockKeyboardDismiss).toHaveBeenCalledTimes(1);
    expect(onPageSelected).toHaveBeenCalledWith(
      expect.objectContaining({ nativeEvent: { position: 1 } }),
    );
  });

  it('settles animated transitions on transitionend or fallback timer and honors prefers-reduced-motion', () => {
    const scrollStates: string[] = [];
    const pagerRef = React.createRef<PagerView>();

    act(() => {
      root.render(
        <PagerView
          ref={pagerRef}
          initialPage={0}
          onPageScrollStateChanged={(e) => scrollStates.push(e.nativeEvent.pageScrollState)}
        >
          <div key="p0">Page 0</div>
          <div key="p1">Page 1</div>
        </PagerView>,
      );
    });

    const track = container.firstElementChild!.firstElementChild as HTMLDivElement;
    expect(track.style.transitionTimingFunction).toBe('cubic-bezier(0.2, 0, 0, 1)');

    act(() => {
      pagerRef.current?.setPage(1);
    });
    // Still settling until transitionend or fallback timeout.
    expect(scrollStates).toEqual(['settling']);

    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(scrollStates).toEqual(['settling', 'idle']);

    // Settling completes immediately on transform transitionend without duplicate idle on fallback timer.
    scrollStates.length = 0;
    act(() => {
      pagerRef.current?.setPage(0);
    });
    expect(scrollStates).toEqual(['settling']);
    act(() => {
      const transitionEvent = new domWindow.Event('transitionend', { bubbles: true });
      Object.defineProperty(transitionEvent, 'propertyName', { value: 'transform' });
      track.dispatchEvent(transitionEvent);
    });
    expect(scrollStates).toEqual(['settling', 'idle']);
    act(() => {
      jest.advanceTimersByTime(400);
    });
    expect(scrollStates).toEqual(['settling', 'idle']);

    // With prefers-reduced-motion: reduce, setPage settles immediately without animation.
    installMatchMedia(true);
    scrollStates.length = 0;
    act(() => {
      pagerRef.current?.setPage(1);
    });
    expect(track.style.transitionDuration).toBe('0ms');
    expect(scrollStates).toEqual(['idle']);
  });
});
