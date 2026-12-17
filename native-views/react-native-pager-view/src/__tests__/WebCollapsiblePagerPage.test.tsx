/**
 * @jest-environment jsdom
 */
import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  WebCollapsiblePagerPage,
  useWebCollapsiblePagerPage,
  type WebCollapsiblePagerPageBridge,
} from "../WebCollapsiblePagerPage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function WidthProbe({ onWidth }: { onWidth: (width: number) => void }) {
  const page = useWebCollapsiblePagerPage();
  onWidth(page?.width ?? -1);
  return null;
}

describe("WebCollapsiblePagerPage", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  let rafSpy: jest.SpyInstance | null = null;

  beforeEach(() => {
    Object.assign(globalThis, { ResizeObserver: ResizeObserverStub });
    // Never run a frame: the first measurement must not depend on one.
    rafSpy = jest
      .spyOn(window, "requestAnimationFrame")
      .mockImplementation(() => 1);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    container?.remove();
    rafSpy?.mockRestore();
  });

  // OK-66299: metrics start at width 0; deferring the first measurement to
  // requestAnimationFrame let consumers paint once at width 0.
  it("reports the owner width synchronously once the owner is attached", () => {
    const owner = document.createElement("div");
    Object.defineProperty(owner, "clientWidth", { value: 390 });
    document.body.appendChild(owner);
    const widths: number[] = [];
    let bridge: WebCollapsiblePagerPageBridge | null = null;

    act(() => {
      root?.render(
        <WebCollapsiblePagerPage
          pageKey="page"
          isFocused
          isRouteActive
          headerHeight={0}
          stickyHeaderHeight={0}
          onBridge={(_key, next) => {
            bridge = next;
          }}
          onGeometryChange={() => {}}
          onScroll={() => {}}
          onUserInput={() => {}}
        >
          <WidthProbe onWidth={(width) => widths.push(width)} />
        </WebCollapsiblePagerPage>,
      );
    });
    expect(widths.at(-1)).toBe(0);

    act(() => {
      bridge?.setOwner(owner);
    });

    expect(widths.at(-1)).toBe(390);
    owner.remove();
  });

  it.each<[string, string, string, boolean, boolean]>([
    [
      "button activation",
      "<button><span data-target></span></button>",
      " ",
      false,
      false,
    ],
    ["text input", "<input data-target />", "Home", false, false],
    [
      "range input",
      '<input type="range" data-target />',
      "ArrowDown",
      false,
      false,
    ],
    ...["button", "submit", "reset", "image"].flatMap<
      [string, string, string, boolean, boolean]
    >((type) => {
      const markup = `<input type="${type}" data-target />`;
      return [
        [`scroll key on input type ${type}`, markup, "PageDown", false, true],
        [`activation on input type ${type}`, markup, " ", false, false],
        [`canceled key on input type ${type}`, markup, "PageDown", true, false],
      ];
    }),
    [
      "editable descendant",
      "<div contenteditable><span data-target></span></div>",
      " ",
      false,
      false,
    ],
    [
      "plaintext editor",
      '<div contenteditable="plaintext-only" data-target></div>',
      "End",
      false,
      false,
    ],
    ["canceled key", "<div data-target></div>", "PageDown", true, false],
    ["ordinary scroll key", "<div data-target></div>", "PageDown", false, true],
    [
      "scroll key on a button",
      "<button data-target></button>",
      "PageDown",
      false,
      true,
    ],
    [
      "noneditable island",
      '<div contenteditable><div contenteditable="false" data-target></div></div>',
      "PageDown",
      false,
      true,
    ],
  ])(
    "filters %s before notifying route restoration",
    (_name, markup, key, canceled, takesOver) => {
      const owner = document.createElement("div");
      owner.innerHTML = markup;
      const onUserInput = jest.fn();
      let bridge: WebCollapsiblePagerPageBridge | null = null;
      act(() => {
        root?.render(
          <WebCollapsiblePagerPage
            pageKey="page"
            isFocused
            isRouteActive
            headerHeight={0}
            stickyHeaderHeight={0}
            onBridge={(_key, next) => {
              bridge = next;
            }}
            onGeometryChange={() => {}}
            onScroll={() => {}}
            onUserInput={onUserInput}
          />,
        );
      });
      container?.appendChild(owner);
      act(() => bridge?.setOwner(owner));

      const target = owner.querySelector("[data-target]")!;
      if (canceled)
        target.addEventListener("keydown", (event) => event.preventDefault());
      const keyDown = new window.KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
      });
      target.dispatchEvent(keyDown);
      expect(keyDown.defaultPrevented).toBe(canceled);
      expect(onUserInput.mock.calls).toEqual(takesOver ? [["page"]] : []);
    },
  );
});
