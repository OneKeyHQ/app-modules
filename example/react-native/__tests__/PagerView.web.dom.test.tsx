import React, { act } from 'react';
import { createRoot } from 'react-dom/client';

import { PagerView } from '../../../native-views/react-native-pager-view/src/PagerView.web';

const mockKeyboardDismiss = jest.fn();

jest.mock('react-native', () => ({
  ...jest.requireActual('react-native-web'),
  Keyboard: { dismiss: () => mockKeyboardDismiss() },
}));

const { TextInput } = jest.requireActual<typeof import('react-native')>('react-native-web');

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
  ...contacts: { pageX: number; pageY: number }[]
) {
  const touches = contacts.map((coords, identifier) => ({ identifier, target: element, ...coords }));
  element.dispatchEvent(
    new domWindow.TouchEvent(type, {
      bubbles: true,
      cancelable: true,
      touches: type === 'touchstart' ? touches : [],
      changedTouches: touches,
    } as TouchEventInit),
  );
}

function dispatchTransitionEnd(element: Element, propertyName: string) {
  const event = new domWindow.Event('transitionend', { bubbles: true });
  Object.defineProperty(event, 'propertyName', { value: propertyName });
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
    expect(page0Wrapper.getAttribute('aria-hidden')).toBeNull();
    expect(page0Wrapper.style.pointerEvents).toBe('auto');
    expect(page0Wrapper.style.height).toBe('100%');

    expect(page1Wrapper.hasAttribute('inert')).toBe(true);
    expect(page1Wrapper.getAttribute('aria-hidden')).toBe('true');
    expect(page1Wrapper.style.pointerEvents).toBe('none');
    expect(page1Wrapper.style.height).toBe('100%');

    btn0.focus();
    expect(domWindow.document.activeElement).toBe(btn0);

    act(() => {
      pagerRef.current?.setPage(1);
    });

    expect(domWindow.document.activeElement).not.toBe(btn0);
    expect(page0Wrapper.hasAttribute('inert')).toBe(true);
    expect(page0Wrapper.getAttribute('aria-hidden')).toBe('true');
    expect(page0Wrapper.style.pointerEvents).toBe('none');
    expect(page1Wrapper.hasAttribute('inert')).toBe(false);
    expect(page1Wrapper.getAttribute('aria-hidden')).toBeNull();
    expect(page1Wrapper.style.pointerEvents).toBe('auto');
  });

  it('marks inactive pages inert before React Native Web TextInput autofocus runs', () => {
    const focus = jest.spyOn(domWindow.HTMLElement.prototype, 'focus').mockImplementation(function (
      this: HTMLElement,
    ) {
      autofocusAttempts.push(this.closest('[inert]') !== null);
    });
    const autofocusAttempts: boolean[] = [];
    try {
      act(() => {
        root.render(
          <PagerView>
            <TextInput key="p0" autoFocus />
            <TextInput key="p1" autoFocus />
          </PagerView>,
        );
      });
      expect(autofocusAttempts).toEqual([false, true]);
    } finally {
      focus.mockRestore();
    }
  });

  it.each(['horizontal', 'vertical'] as const)(
    'locks %s swipes to the dominant axis and only dismisses the keyboard on a page change',
    (orientation) => {
      const point = (primary: number, cross: number) =>
        orientation === 'horizontal'
          ? { pageX: primary, pageY: cross }
          : { pageX: cross, pageY: primary };
      const onPageSelected = jest.fn();
      const scrollStates: string[] = [];

      act(() => {
        root.render(
          <PagerView
            initialPage={0}
            orientation={orientation}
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

      // A diagonal swipe dominated by the cross-axis cannot change pages.
      act(() => {
        dispatchTouch(track, 'touchstart', point(200, 100));
      });
      expect(mockKeyboardDismiss).not.toHaveBeenCalled();

      act(() => {
        dispatchTouch(track, 'touchend', point(140, 300));
      });
      expect(onPageSelected).not.toHaveBeenCalled();
      expect(mockKeyboardDismiss).not.toHaveBeenCalled();
      expect(scrollStates).toEqual(['dragging', 'idle']);

      // touchcancel must reset state to idle cleanly.
      scrollStates.length = 0;
      act(() => {
        dispatchTouch(track, 'touchstart', point(200, 100));
        dispatchTouch(track, 'touchcancel');
      });
      expect(scrollStates).toEqual(['dragging', 'idle']);

      // A swipe along the primary axis switches pages and dismisses the keyboard.
      scrollStates.length = 0;
      act(() => {
        dispatchTouch(track, 'touchstart', point(200, 100));
        dispatchTouch(track, 'touchend', point(120, 110));
      });
      expect(mockKeyboardDismiss).toHaveBeenCalledTimes(1);
      expect(onPageSelected).toHaveBeenCalledWith(
        expect.objectContaining({ nativeEvent: { position: 1 } }),
      );
    },
  );

  it('cancels the active drag when a second touch starts or scrolling is disabled', () => {
    const pagerRef = React.createRef<PagerView>();
    const onPageSelected = jest.fn();
    const scrollStates: string[] = [];
    act(() => root.render(
      <PagerView
        ref={pagerRef}
        onPageSelected={onPageSelected}
        onPageScrollStateChanged={(e) => scrollStates.push(e.nativeEvent.pageScrollState)}
      >
        <div key="p0">Page 0</div>
        <div key="p1">Page 1</div>
      </PagerView>,
    ));

    const track = container.firstElementChild!.firstElementChild!;
    const start = { pageX: 200, pageY: 100 };
    const end = { pageX: 120, pageY: 100 };
    act(() => {
      dispatchTouch(track, 'touchstart', start);
      dispatchTouch(track, 'touchstart', start, { pageX: 150, pageY: 100 });
      dispatchTouch(track, 'touchend', end);

      dispatchTouch(track, 'touchstart', start);
      pagerRef.current?.setScrollEnabled(false);
      pagerRef.current?.setScrollEnabled(true);
      dispatchTouch(track, 'touchend', end);
    });

    expect(onPageSelected).not.toHaveBeenCalled();
    expect(scrollStates).toEqual(['dragging', 'idle', 'dragging', 'idle']);
  });

  it.each([true, false])('only lets one nested pager own a swipe (inner enabled: %s)', (innerEnabled) => {
    const outerSelected = jest.fn();
    const innerSelected = jest.fn();
    const outerStateChanged = jest.fn();
    const innerStateChanged = jest.fn();
    act(() => root.render(
      <PagerView onPageSelected={outerSelected} onPageScrollStateChanged={outerStateChanged}>
        <PagerView
          key="outer-0"
          scrollEnabled={innerEnabled}
          onPageSelected={innerSelected}
          onPageScrollStateChanged={innerStateChanged}
        >
          <div key="inner-0" id="inner-0">Inner 0</div>
          <div key="inner-1" id="inner-1">Inner 1</div>
        </PagerView>
        <div key="outer-1">Outer 1</div>
      </PagerView>,
    ));

    const swipeLeft = (target: Element) => {
      act(() => {
        dispatchTouch(target, 'touchstart', { pageX: 200, pageY: 100 });
        dispatchTouch(target, 'touchend', { pageX: 120, pageY: 100 });
      });
    };
    swipeLeft(container.querySelector('#inner-0')!);

    const ownerSelected = innerEnabled ? innerSelected : outerSelected;
    const otherSelected = innerEnabled ? outerSelected : innerSelected;
    const otherStateChanged = innerEnabled ? outerStateChanged : innerStateChanged;
    expect(ownerSelected).toHaveBeenCalledTimes(1);
    expect(ownerSelected).toHaveBeenCalledWith({ nativeEvent: { position: 1 } });
    if (innerEnabled) {
      swipeLeft(container.querySelector('#inner-1')!);
      expect(innerSelected).toHaveBeenCalledTimes(1);
    }
    expect(otherSelected).not.toHaveBeenCalled();
    expect(otherStateChanged).not.toHaveBeenCalled();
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
      dispatchTransitionEnd(track.firstElementChild!, 'transform');
      dispatchTransitionEnd(track, 'opacity');
    });
    expect(scrollStates).toEqual(['settling']);
    act(() => {
      dispatchTransitionEnd(track, 'transform');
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

  it.each([0, 1])('emits one idle when the destination is removed and %i pages remain', (count) => {
    const scrollStates: string[] = [];
    const pagerRef = React.createRef<PagerView>();
    const pages = [<div key="p0">Page 0</div>, <div key="p1">Page 1</div>];
    const render = (children: React.ReactNode) => (
      <PagerView
        ref={pagerRef}
        onPageScrollStateChanged={(e) => scrollStates.push(e.nativeEvent.pageScrollState)}
      >
        {children}
      </PagerView>
    );

    act(() => root.render(render(pages)));
    act(() => pagerRef.current?.setPage(1));
    expect(scrollStates).toEqual(['settling']);
    act(() => root.render(render(pages.slice(0, count))));
    expect(scrollStates).toEqual(['settling', 'idle']);

    const track = container.firstElementChild!.firstElementChild!;
    act(() => {
      dispatchTransitionEnd(track, 'transform');
      jest.runOnlyPendingTimers();
    });
    expect(scrollStates).toEqual(['settling', 'idle']);

    act(() => root.render(render(pages)));
    expect(track.firstElementChild!.hasAttribute('inert')).toBe(false);
    expect(track.lastElementChild!.hasAttribute('inert')).toBe(true);
  });

  it.each([0, 1])('reports the valid selection once after shrinking to %i pages', (count) => {
    const pagerRef = React.createRef<PagerView>();
    const pageEvents: (string | number)[][] = [];
    const pages = [<div key="p0">Page 0</div>, <div key="p1">Page 1</div>];
    const render = (children: React.ReactNode) => (
      <PagerView
        ref={pagerRef}
        onPageScroll={({ nativeEvent: { position, offset } }) => pageEvents.push(['scroll', position, offset])}
        onPageSelected={({ nativeEvent: { position } }) => pageEvents.push(['selected', position])}
      >
        {children}
      </PagerView>
    );

    act(() => root.render(render(pages)));
    expect(pageEvents).toEqual([]);
    act(() => pagerRef.current?.setPageWithoutAnimation(1));
    expect(pageEvents).toEqual([['scroll', 1, 0], ['selected', 1]]);
    pageEvents.length = 0;

    act(() => root.render(render(pages.slice(0, count))));
    expect(pageEvents).toEqual(count === 0 ? [] : [['scroll', 0, 0], ['selected', 0]]);
    act(() => root.render(render(pages)));
    const activePage = container.firstElementChild!.firstElementChild!.firstElementChild!;
    expect(activePage.textContent).toBe('Page 0');
    expect(activePage.hasAttribute('inert')).toBe(false);
    expect(pageEvents).toEqual([['scroll', 0, 0], ['selected', 0]]);

    // Removing and restoring page zero leaves the reported selection unchanged.
    act(() => root.render(render([])));
    act(() => root.render(render(pages)));
    expect(pageEvents).toEqual([['scroll', 0, 0], ['selected', 0]]);
  });
});
