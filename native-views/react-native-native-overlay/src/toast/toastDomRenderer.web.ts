/* cspell:ignore dasharray dashoffset */
import { getOverlayLayerRoot, syncOverlayInert } from '../web/overlayLayers';

import { buildToastContent, layoutMessageAction } from './toastDomContent.web';
import { TOAST_GEOMETRY, TOAST_MOTION } from './toastMotion';
import { stopStatusTile } from './toastStatusTile.web';
import { ensureOverlayToastStyles } from './toastStyles.web';

import type {
  IOverlayToastDismissReason,
  IOverlayToastEvent,
  IOverlayToastItem,
  IOverlayToastPosition,
  IOverlayToastRenderer,
  IOverlayToastSpec,
  IOverlayToasterConfig,
} from './types';

const VISIBLE_TOASTS = 3;
const VIEWPORT_OFFSET = 32;
const TOAST_WIDTH = 356;
const GAP = TOAST_GEOMETRY.stackGap;
const SWIPE_DISTANCE = 64;
/** A collapsed touch stack pushed this far toward its edge leaves (Sonner's 45). */
const STACK_DISMISS_DISTANCE = 45;
const SWIPE_FLICK_DISTANCE = 20;
const SWIPE_FLICK_VELOCITY = 0.5; // px per ms (500 px/s)
const SWIPE_VELOCITY_WINDOW_MS = 80;
const SWIPE_OPACITY_RANGE = 260;
const SWIPE_MIN_OPACITY = 0.35;
/** Pull away from the anchored edge that expands a collapsed touch stack. */
const EXPAND_PULL_DISTANCE = 40;
/** Push toward the anchored edge that collapses an expanded touch stack. */
const COLLAPSE_PUSH_DISTANCE = 50;
const RUBBER_DIMENSION = 30;
const EXPAND_RUBBER_DIMENSION = 70;
/** Extra pull per depth while expanding, so back cards fan out under the finger. */
const EXPAND_SPREAD_STEP = 0.35;
const SWIPE_EXIT_MARGIN = 48;
const TOUCH_START_THRESHOLD = 10;
const POINTER_START_THRESHOLD = 2;
const TIME_BEFORE_UNMOUNT = TOAST_MOTION.cardExitMs;
const DEFAULT_POSITION: IOverlayToastPosition = 'bottom-right';
const DEFAULT_OBSTRUCTION_GAP = 8;
const DEFAULT_OBSTRUCTION_ROOM = 88;
const OBSTRUCTION_SHIFT_MS = 220;
const SVG_NS = 'http://www.w3.org/2000/svg';

interface IToastNode {
  id: string;
  spec: IOverlayToastSpec;
  revision: number;
  generation: number;
  position: IOverlayToastPosition;
  li: HTMLLIElement;
  shell: HTMLElement;
  surface: HTMLElement;
  body: HTMLElement;
  content: HTMLElement;
  mounted: boolean;
  removed: boolean;
  swiping: boolean;
  swipeOut: boolean;
  exitReason?: IOverlayToastDismissReason;
  exitLayout?: {
    index: number;
    offset: number;
    expanded: boolean;
    paneScale: number;
  };
  initialHeight: number;
  closeTimer?: ReturnType<typeof setTimeout>;
  unmountTimer?: ReturnType<typeof setTimeout>;
  swipePointerId?: number;
  suppressNotificationClick?: boolean;
  suppressClickTimer?: ReturnType<typeof setTimeout>;
}

interface IToastPress {
  node: IToastNode;
  x: number;
  y: number;
  moved: boolean;
  samples: { x: number; y: number; t: number }[];
}

type IStackDragMode = 'stack' | 'expand' | 'collapse' | 'rubber';

/** A touch drag on the vertical axis, which moves the whole stack. */
interface IStackDrag {
  pointerId: number;
  mode: IStackDragMode;
  owner: IToastNode;
  group: IToastGroup;
  /** Newest first. */
  participants: IToastNode[];
  /** -1 when the lane is anchored to the top edge, 1 for the bottom edge. */
  edgeSign: number;
}

interface IToastGroup {
  position: IOverlayToastPosition;
  ol: HTMLOListElement;
  /** Newest first, leaving cards included until they unmount. */
  toasts: IToastNode[];
  /** Newest first, without leaving cards. */
  heights: { id: string; height: number }[];
  paneScale: number;
}

/** Damped displacement past a limit, as a scroll view's edge bounce. */
function rubberBand(offset: number, dimension: number): number {
  const magnitude =
    dimension * (1 - 1 / ((Math.abs(offset) * 0.55) / dimension + 1));
  return offset < 0 ? -magnitude : magnitude;
}

function getDocumentDirection(): 'ltr' | 'rtl' {
  const root = document.documentElement;
  const direction = globalThis.getComputedStyle(root).direction;
  if (direction === 'rtl' || direction === 'ltr') {
    return direction;
  }
  return root.dir === 'rtl' ? 'rtl' : 'ltr';
}

function createCloseButton(label: string): HTMLButtonElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.setAttribute('data-close-button', '');
  const svg = document.createElementNS(SVG_NS, 'svg');
  const attributes: Record<string, string> = {
    'width': '10',
    'height': '10',
    'viewBox': '0 0 24 24',
    'fill': 'none',
    'stroke': 'currentColor',
    'stroke-width': '3',
    'stroke-linecap': 'round',
    'aria-hidden': 'true',
  };
  Object.entries(attributes).forEach(([name, value]) =>
    svg.setAttribute(name, value)
  );
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', 'M7 7l10 10M17 7L7 17');
  svg.append(path);
  button.append(svg);
  return button;
}

/**
 * Draws message toasts with plain DOM in the `toast` overlay layer. No React:
 * the cards, their ring/shadow chrome, stacking, timers, swipe and spring
 * transitions live here.
 */
export function createToastDomRenderer(
  report: (event: IOverlayToastEvent) => void
): IOverlayToastRenderer {
  ensureOverlayToastStyles();

  let syncing = false;
  const pendingEvents: IOverlayToastEvent[] = [];
  const onEvent = (event: IOverlayToastEvent) => {
    if (syncing) {
      pendingEvents.push(event);
      return;
    }
    report(event);
  };

  const nodes = new Map<string, IToastNode>();
  const groups = new Map<IOverlayToastPosition, IToastGroup>();
  const presses = new Map<number, IToastPress>();
  const hoveredGroups = new Map<number, IToastGroup>();
  let config: IOverlayToasterConfig = {};
  let section: HTMLElement | null = null;
  let keyboardExpanded = false;
  let touchExpandedGroup: IToastGroup | undefined;
  let stackDrag: IStackDrag | undefined;
  /** Toasts first shown during a drag, oldest first; they mount when it ends. */
  let deferredItems: IOverlayToastItem[] = [];
  let destroyed = false;
  let documentDirection = getDocumentDirection();
  let itemOrder = new Map<string, number>();
  const groupResizeObserver =
    typeof ResizeObserver === 'function'
      ? new ResizeObserver(onResize)
      : undefined;

  const isExpanded = (): boolean =>
    nodes.size > 1 &&
    (keyboardExpanded || !!touchExpandedGroup || hoveredGroups.size > 0);

  const narrowViewport = globalThis.matchMedia?.('(max-width: 600px)');
  const splitColumns = globalThis.matchMedia?.(
    '(horizontal-viewport-segments: 2)'
  );
  const splitRows = globalThis.matchMedia?.('(vertical-viewport-segments: 2)');

  function positionOf(spec: IOverlayToastSpec): IOverlayToastPosition {
    const position = spec.position ?? config.position ?? DEFAULT_POSITION;
    const [vertical, horizontal] = position.split('-');
    if (splitColumns?.matches) {
      const lane =
        horizontal === 'center'
          ? documentDirection === 'rtl'
            ? 'right'
            : 'left'
          : horizontal;
      return `${vertical}-${lane}` as IOverlayToastPosition;
    }
    return narrowViewport?.matches
      ? (`${vertical}-center` as IOverlayToastPosition)
      : position;
  }

  const motionPreference = globalThis.matchMedia?.(
    '(prefers-reduced-motion: reduce)'
  );
  const reduceMotion = () =>
    config.respectReducedMotion !== false && motionPreference?.matches;

  function ensureSection(): HTMLElement {
    const root = getOverlayLayerRoot('toast');
    if (!section) {
      section = document.createElement('section');
      section.setAttribute('aria-label', 'Notifications alt+T');
      section.setAttribute('data-onekey-toast-section', '');
      section.tabIndex = -1;
    }
    if (config.testID) {
      section.setAttribute('data-testid', config.testID);
    }
    if (section.parentElement !== root) {
      root.prepend(section);
      syncOverlayInert();
    }
    return section;
  }

  function groupContaining(target: Node | null): IToastGroup | undefined {
    return [...groups.values()].find((group) => group.ol.contains(target));
  }

  function pointerHit(event: PointerEvent): Node | null {
    return typeof document.elementFromPoint === 'function'
      ? document.elementFromPoint(event.clientX, event.clientY)
      : (event.target as Node | null);
  }

  function ensureGroup(position: IOverlayToastPosition): IToastGroup {
    let group = groups.get(position);
    if (!group) {
      const ol = document.createElement('ol');
      ol.tabIndex = -1;
      ol.setAttribute('data-onekey-toast-toaster', '');
      const nextGroup: IToastGroup = {
        position,
        ol,
        toasts: [],
        heights: [],
        paneScale: 1,
      };
      const hover = (event: PointerEvent) => {
        if (
          event.pointerType !== 'touch' &&
          !presses.has(event.pointerId) &&
          hoveredGroups.get(event.pointerId) !== nextGroup
        ) {
          hoveredGroups.set(event.pointerId, nextGroup);
          update();
        }
      };
      ol.addEventListener('pointerenter', hover);
      ol.addEventListener('pointermove', hover);
      ol.addEventListener('pointerleave', (event) => {
        if (
          !presses.has(event.pointerId) &&
          hoveredGroups.get(event.pointerId) === nextGroup
        ) {
          hoveredGroups.delete(event.pointerId);
          update();
        }
      });
      ol.addEventListener('transitionend', (event) => {
        if (event.target === ol && event.propertyName === 'top') {
          update();
        }
      });
      group = nextGroup;
      groups.set(position, group);
      groupResizeObserver?.observe(ol);
    }
    if (group.ol.parentElement !== ensureSection()) {
      ensureSection().append(group.ol);
    }
    return group;
  }

  function offsetOf(group: IToastGroup, node: IToastNode): number {
    const heightIndex = Math.max(
      group.heights.findIndex((height) => height.id === node.id),
      0
    );
    const heightsBefore = group.heights
      .slice(0, heightIndex)
      .reduce((sum, height) => sum + height.height, 0);
    return heightIndex * GAP + heightsBefore;
  }

  function focusAfterLayout(
    target: HTMLElement,
    expectedFocus: Element | null,
    isStillEligible?: () => boolean
  ) {
    // A focusin listener can synchronously change the toast store.
    queueMicrotask(() => {
      if (
        !destroyed &&
        target.isConnected &&
        !target.closest('[inert]') &&
        document.activeElement === expectedFocus &&
        isStillEligible?.() !== false
      ) {
        target.focus({ preventScroll: true });
      }
    });
  }

  function measure(node: IToastNode) {
    const group = groups.get(node.position);
    if (!group || node.removed) {
      return;
    }
    const { style } = node.li;
    const originalHeight = style.height;
    style.height = 'auto';
    const actionToFocus = layoutMessageAction(node.content);
    if (actionToFocus) {
      focusAfterLayout(actionToFocus, document.body);
    }
    const { offsetHeight: height } = node.li;
    style.height = originalHeight;
    node.initialHeight = height;
    const existing = group.heights.find((entry) => entry.id === node.id);
    if (existing) {
      existing.height = height;
    } else {
      group.heights.unshift({ id: node.id, height });
    }
  }

  function clearCloseTimer(node: IToastNode) {
    if (node.closeTimer !== undefined) {
      clearTimeout(node.closeTimer);
      node.closeTimer = undefined;
    }
  }

  function syncTimers() {
    const paused = isExpanded() || hoveredGroups.size > 0 || presses.size > 0;
    nodes.forEach((node) => {
      if (node.removed || !Number.isFinite(node.spec.duration)) {
        clearCloseTimer(node);
        return;
      }
      if (paused) {
        clearCloseTimer(node);
        return;
      }
      if (node.closeTimer === undefined) {
        node.closeTimer = setTimeout(() => {
          node.closeTimer = undefined;
          deleteToast(node, 'timeout', true);
        }, node.spec.duration);
      }
    });
  }

  function unmount(node: IToastNode, reason: IOverlayToastDismissReason) {
    clearNodePresses(node);
    if (node.suppressClickTimer !== undefined) {
      clearTimeout(node.suppressClickTimer);
      node.suppressClickTimer = undefined;
    }
    node.suppressNotificationClick = false;
    if (node.unmountTimer !== undefined) {
      clearTimeout(node.unmountTimer);
      node.unmountTimer = undefined;
    }
    clearCloseTimer(node);
    node.li.remove();
    const group = groups.get(node.position);
    if (group) {
      group.toasts = group.toasts.filter((entry) => entry !== node);
      group.heights = group.heights.filter((entry) => entry.id !== node.id);
    }
    if (nodes.get(node.id) === node) {
      nodes.delete(node.id);
    }
    onEvent({
      id: node.id,
      generation: node.generation,
      type: 'close',
      reason,
    });
  }

  function deleteToast(
    node: IToastNode,
    reason: IOverlayToastDismissReason,
    notify: boolean,
    exitLayout?: IToastNode['exitLayout']
  ) {
    if (node.removed) {
      return;
    }
    clearNodePresses(node);
    const group = groups.get(node.position);
    node.removed = true;
    node.exitReason = reason;
    const statusTile = node.content.querySelector<HTMLElement>(
      ':scope > [data-okt-row] > [data-okt-icon-box] > [data-okt-status-tile]'
    );
    if (statusTile) {
      stopStatusTile(statusTile);
    }
    if (stackDrag?.owner === node) {
      abandonStackDrag();
    } else if (!node.swipeOut && stackDrag?.participants.includes(node)) {
      releaseStackParticipant(stackDrag, node);
    }
    if (group) {
      node.exitLayout = exitLayout ?? {
        index: Math.max(
          0,
          group.heights.findIndex((entry) => entry.id === node.id)
        ),
        offset: offsetOf(group, node) * group.paneScale,
        expanded: isExpanded(),
        paneScale: group.paneScale,
      };
      group.heights = group.heights.filter((entry) => entry.id !== node.id);
    }
    clearCloseTimer(node);
    if (notify) {
      onEvent({
        id: node.id,
        generation: node.generation,
        type: 'dismiss',
        reason,
      });
    }
    if (nodes.get(node.id) !== node) {
      return;
    }
    if (reduceMotion()) {
      unmount(node, reason);
    } else {
      node.unmountTimer = setTimeout(() => {
        unmount(node, reason);
        update();
      }, TIME_BEFORE_UNMOUNT);
    }
    update();
  }

  function clearSwipe(node: IToastNode, pointerId: number) {
    if (node.swipePointerId === pointerId) {
      if (node.swiping) {
        // However a sideways swipe ends (release, blur, removal, losing its
        // place), deferred toasts may enter once no drag remains.
        queueMicrotask(flushDeferredItems);
      }
      node.swipePointerId = undefined;
      node.swiping = false;
      node.li.setAttribute('data-swiping', 'false');
      node.li.style.setProperty('--swipe-amount', '0px');
      node.li.style.removeProperty('--swipe-opacity');
      if (node.li.hasPointerCapture?.(pointerId)) {
        node.li.releasePointerCapture(pointerId);
      }
    }
  }

  function clearPress(pointerId: number, { node }: IToastPress) {
    presses.delete(pointerId);
    if (stackDrag?.pointerId === pointerId) {
      abandonStackDrag();
    }
    clearSwipe(node, pointerId);
  }

  function clearNodePresses(node: IToastNode) {
    presses.forEach((press, pointerId) => {
      if (press.node === node) {
        clearPress(pointerId, press);
        hoveredGroups.delete(pointerId);
      }
    });
  }

  function swipeOpacityFor(deltaX: number): number {
    return Math.max(
      SWIPE_MIN_OPACITY,
      1 - Math.abs(deltaX) / SWIPE_OPACITY_RANGE
    );
  }

  function canSwipeNode(node: IToastNode): boolean {
    if (node.removed) {
      return false;
    }
    const group = groups.get(node.position);
    if (!group || group.paneScale === 0) {
      return false;
    }
    const active = group.toasts.filter((entry) => !entry.removed);
    const index = active.indexOf(node);
    if (index < 0 || index >= VISIBLE_TOASTS) {
      return false;
    }
    return isExpanded() || index === 0;
  }

  function recordSwipeSample(
    press: IToastPress,
    x: number,
    y: number,
    now: number
  ) {
    press.samples.push({ x, y, t: now });
    while (
      press.samples.length > 1 &&
      now - press.samples[0]!.t > SWIPE_VELOCITY_WINDOW_MS
    ) {
      press.samples.shift();
    }
  }

  function swipeVelocity(
    press: IToastPress,
    axis: 'x' | 'y',
    value: number,
    now: number
  ): number {
    const oldest = press.samples.find(
      (sample) => now - sample.t <= SWIPE_VELOCITY_WINDOW_MS
    );
    if (!oldest) {
      return 0;
    }
    const dt = Math.max(1, now - oldest.t);
    return (value - oldest[axis]) / dt;
  }

  /** Whether a drag owned by another pointer is under way. One drag at a time. */
  function isDraggingElsewhere(pointerId: number): boolean {
    return (
      (stackDrag !== undefined && stackDrag.pointerId !== pointerId) ||
      [...nodes.values()].some(
        (entry) => entry.swiping && entry.swipePointerId !== pointerId
      )
    );
  }

  function isDragging(): boolean {
    return (
      stackDrag !== undefined ||
      [...nodes.values()].some((node) => node.swiping)
    );
  }

  function deferItem(item: IOverlayToastItem) {
    const index = deferredItems.findIndex(
      (entry) => entry.spec.id === item.spec.id
    );
    if (index >= 0) {
      deferredItems[index] = item;
    } else {
      deferredItems.push(item);
    }
  }

  /** Mounts the toasts that arrived while a card was being dragged. */
  function flushDeferredItems() {
    if (destroyed || isDragging() || deferredItems.length === 0) {
      return;
    }
    const pending = deferredItems;
    deferredItems = [];
    pending.forEach((item) => {
      if (!nodes.has(item.spec.id)) {
        mountNode(createNode(item));
      }
    });
  }

  function setStackDragOffset(node: IToastNode, offset: number) {
    if (node.removed) {
      return;
    }
    node.li.setAttribute('data-stack-drag', 'true');
    node.li.style.setProperty('--drag-y', `${offset}px`);
  }

  function settleStackDrag(node: IToastNode) {
    if (node.removed) {
      return;
    }
    node.li.removeAttribute('data-stack-drag');
    node.li.style.removeProperty('--drag-y');
  }

  /**
   * Lets a card leave a stack drag it no longer belongs to (closed in code or
   * moved to another lane), so it animates from where the finger left it.
   */
  function releaseStackParticipant(drag: IStackDrag, node: IToastNode) {
    drag.participants = drag.participants.filter((entry) => entry !== node);
    node.li.removeAttribute('data-stack-drag');
    node.li.style.removeProperty('--drag-y');
  }

  function beginStackDrag(
    node: IToastNode,
    pointerId: number,
    dy: number
  ): IStackDrag | undefined {
    const group = groups.get(node.position);
    if (!group || stackDrag) {
      return undefined;
    }
    const edgeSign = group.position.startsWith('top') ? -1 : 1;
    const active = group.toasts.filter((entry) => !entry.removed);
    const expanded = isExpanded();
    let mode: IStackDragMode;
    let participants: IToastNode[];
    if (dy * edgeSign > 0) {
      mode = expanded ? 'collapse' : 'stack';
      participants = active;
    } else if (!expanded && active.length > 1) {
      mode = 'expand';
      participants = active;
    } else {
      mode = 'rubber';
      participants = [node];
    }
    node.li.setPointerCapture?.(pointerId);
    stackDrag = { pointerId, mode, owner: node, group, participants, edgeSign };
    return stackDrag;
  }

  function applyStackDrag(drag: IStackDrag, dy: number) {
    const toward = dy * drag.edgeSign > 0;
    switch (drag.mode) {
      case 'stack': {
        const offset = toward ? dy : rubberBand(dy, RUBBER_DIMENSION);
        drag.participants.forEach((node) => setStackDragOffset(node, offset));
        break;
      }
      case 'expand': {
        const offset = rubberBand(
          dy,
          toward ? RUBBER_DIMENSION : EXPAND_RUBBER_DIMENSION
        );
        drag.participants.forEach((node, index) =>
          setStackDragOffset(
            node,
            offset * (1 + Math.min(index, 2) * EXPAND_SPREAD_STEP)
          )
        );
        break;
      }
      case 'collapse': {
        const offset = toward ? dy * 0.5 : rubberBand(dy, RUBBER_DIMENSION);
        drag.participants.forEach((node) => setStackDragOffset(node, offset));
        break;
      }
      default:
        setStackDragOffset(drag.owner, rubberBand(dy, RUBBER_DIMENSION));
    }
  }

  /** Ends a stack drag whose owner left before the pointer was released. */
  function abandonStackDrag() {
    const drag = stackDrag;
    if (!drag) {
      return;
    }
    stackDrag = undefined;
    drag.participants
      .filter((node) => !node.swipeOut)
      .forEach((node) => releaseStackParticipant(drag, node));
    queueMicrotask(flushDeferredItems);
  }

  function dismissStack(drag: IStackDrag) {
    const { group, edgeSign } = drag;
    const leaving = drag.participants.filter(
      (node) => !node.removed && node.position === group.position
    );
    const expanded = isExpanded();
    // Capture every card's place first so back cards keep their depth while
    // the cards in front of them are removed.
    const layouts = leaving.map((node) => ({
      node,
      layout: {
        index: Math.max(
          0,
          group.heights.findIndex((entry) => entry.id === node.id)
        ),
        offset: offsetOf(group, node) * group.paneScale,
        expanded,
        paneScale: group.paneScale,
      },
    }));
    leaving.forEach((node) => {
      const rect = node.li.getBoundingClientRect();
      const current =
        Number.parseFloat(node.li.style.getPropertyValue('--drag-y')) || 0;
      // Freeze what the stack showed at release: cards past the visible three
      // stay hidden, and back cards keep their height while the front leaves.
      node.li.style.setProperty(
        '--stack-exit-opacity',
        node.li.getAttribute('data-visible') === 'false' ? '0' : '1'
      );
      node.li.style.height = `${node.li.offsetHeight}px`;
      const travel =
        edgeSign < 0
          ? rect.bottom + SWIPE_EXIT_MARGIN
          : globalThis.innerHeight - rect.top + SWIPE_EXIT_MARGIN;
      node.li.style.setProperty(
        '--stack-exit-y',
        `${current + edgeSign * travel}px`
      );
      node.li.setAttribute('data-swipe-axis', 'y');
      node.swipeOut = true;
    });
    const generations = new Map(leaving.map((node) => [node, node.generation]));
    layouts.forEach(({ node, layout }) => {
      if (node.generation === generations.get(node)) {
        deleteToast(node, 'swipe', true, layout);
        return;
      }
      // An earlier card's callback showed this id again: the new toast stays.
      node.swipeOut = false;
      node.li.removeAttribute('data-swipe-axis');
      node.li.removeAttribute('data-stack-drag');
      ['--drag-y', '--stack-exit-y', '--stack-exit-opacity', 'height'].forEach(
        (property) => node.li.style.removeProperty(property)
      );
      update();
    });
  }

  function finishStackDrag(
    drag: IStackDrag,
    dy: number,
    velocityY: number,
    cancelled: boolean
  ) {
    const toward = dy * drag.edgeSign;
    const towardSpeed = velocityY * drag.edgeSign;
    const remaining = drag.participants.filter((node) => !node.removed);
    if (
      !cancelled &&
      drag.mode === 'stack' &&
      (toward >= STACK_DISMISS_DISTANCE ||
        (toward >= SWIPE_FLICK_DISTANCE && towardSpeed >= SWIPE_FLICK_VELOCITY))
    ) {
      dismissStack(drag);
      return;
    }
    remaining.forEach(settleStackDrag);
    if (cancelled) {
      update();
      return;
    }
    if (
      drag.mode === 'expand' &&
      (-toward >= EXPAND_PULL_DISTANCE ||
        -towardSpeed >= SWIPE_FLICK_VELOCITY) &&
      remaining.length > 1
    ) {
      touchExpandedGroup = drag.group;
    } else if (
      drag.mode === 'collapse' &&
      (toward >= COLLAPSE_PUSH_DISTANCE || towardSpeed >= SWIPE_FLICK_VELOCITY)
    ) {
      touchExpandedGroup = undefined;
      keyboardExpanded = false;
      // A parked mouse would keep the stack open; its next move expands again.
      hoveredGroups.clear();
    }
    update();
  }

  function onGlobalPointerMove(event: PointerEvent) {
    const press = presses.get(event.pointerId);
    if (!press) {
      return;
    }
    const { node } = press;
    const dx = event.clientX - press.x;
    const absDx = Math.abs(dx);
    const absDy = Math.abs(event.clientY - press.y);
    const threshold =
      event.pointerType === 'touch'
        ? TOUCH_START_THRESHOLD
        : POINTER_START_THRESHOLD;
    press.moved ||= Math.max(absDx, absDy) > threshold;
    if (node.swipePointerId !== event.pointerId) {
      return;
    }
    const dy = event.clientY - press.y;
    if (!canSwipeNode(node)) {
      if (stackDrag?.pointerId === event.pointerId) {
        abandonStackDrag();
      }
      clearSwipe(node, event.pointerId);
      return;
    }
    recordSwipeSample(press, event.clientX, event.clientY, event.timeStamp);
    if (stackDrag?.pointerId === event.pointerId) {
      applyStackDrag(stackDrag, dy);
      return;
    }
    if (!node.swiping) {
      if (isDraggingElsewhere(event.pointerId)) {
        // Refused: this press stays a press until it is released.
        node.swipePointerId = undefined;
        return;
      }
      // Touch follows the stack gestures once the vertical axis wins; mouse
      // and pen keep the horizontal swipe only.
      if (
        event.pointerType === 'touch' &&
        absDy > threshold &&
        absDy >= absDx
      ) {
        const drag = beginStackDrag(node, event.pointerId, dy);
        if (drag) {
          applyStackDrag(drag, dy);
        }
        return;
      }
      if (absDx <= threshold || absDx <= absDy) {
        return;
      }
      node.li.setPointerCapture?.(event.pointerId);
      node.swiping = true;
      node.li.setAttribute('data-swiping', 'true');
    }
    node.li.style.setProperty('--swipe-amount', `${dx}px`);
    node.li.style.setProperty('--swipe-opacity', String(swipeOpacityFor(dx)));
  }

  function onGlobalPointerEnd(event: PointerEvent) {
    const { pointerId, pointerType } = event;
    const press = presses.get(pointerId);
    if (!press) {
      return;
    }
    const { node } = press;
    const released = event.type === 'pointerup';
    const threshold =
      pointerType === 'touch' ? TOUCH_START_THRESHOLD : POINTER_START_THRESHOLD;
    const moved =
      press.moved ||
      Math.max(
        Math.abs(event.clientX - press.x),
        Math.abs(event.clientY - press.y)
      ) > threshold;
    const stack = stackDrag?.pointerId === pointerId ? stackDrag : undefined;
    if (stack) {
      stackDrag = undefined;
      const dy = event.clientY - press.y;
      const velocityY = released
        ? swipeVelocity(press, 'y', event.clientY, event.timeStamp)
        : 0;
      clearPress(pointerId, press);
      if (released) {
        node.suppressNotificationClick = true;
        if (node.suppressClickTimer !== undefined) {
          clearTimeout(node.suppressClickTimer);
        }
        node.suppressClickTimer = setTimeout(() => {
          node.suppressClickTimer = undefined;
          node.suppressNotificationClick = false;
        }, 0);
      }
      finishStackDrag(stack, released ? dy : 0, velocityY, !released);
      flushDeferredItems();
      return;
    }
    const rawDx = event.clientX - press.x;
    const swiped =
      released && node.swipePointerId === pointerId && node.swiping;
    const amount = swiped ? rawDx : 0;
    const absAmount = Math.abs(amount);
    const velocity = swiped
      ? swipeVelocity(press, 'x', event.clientX, event.timeStamp) *
        Math.sign(amount)
      : 0;
    const dismissed =
      swiped &&
      (absAmount >= SWIPE_DISTANCE ||
        (absAmount >= SWIPE_FLICK_DISTANCE &&
          velocity >= SWIPE_FLICK_VELOCITY));
    clearPress(pointerId, press);
    if (released && moved && !dismissed) {
      node.suppressNotificationClick = true;
      if (node.suppressClickTimer !== undefined) {
        clearTimeout(node.suppressClickTimer);
      }
      node.suppressClickTimer = setTimeout(() => {
        node.suppressClickTimer = undefined;
        node.suppressNotificationClick = false;
      }, 0);
    }

    const hit = released ? groupContaining(pointerHit(event)) : undefined;
    if (pointerType === 'touch') {
      if (
        hit &&
        nodes.size > 1 &&
        hit === groups.get(node.position) &&
        !press.moved &&
        Math.max(
          Math.abs(event.clientX - press.x),
          Math.abs(event.clientY - press.y)
        ) <= TOUCH_START_THRESHOLD
      ) {
        touchExpandedGroup = hit;
      }
    } else if (hit) {
      hoveredGroups.set(pointerId, hit);
    } else {
      hoveredGroups.delete(pointerId);
    }

    if (dismissed) {
      node.swipeOut = true;
      node.li.style.setProperty('--swipe-amount', `${amount}px`);
      node.li.style.setProperty(
        '--swipe-opacity',
        String(swipeOpacityFor(amount))
      );
      const { left, right } = node.li.getBoundingClientRect();
      const exitX =
        amount >= 0
          ? amount + Math.max(0, globalThis.innerWidth - left) + 48
          : amount - Math.max(0, right) - 48;
      node.li.style.setProperty('--swipe-exit-x', `${exitX}px`);
      deleteToast(node, 'swipe', true);
    } else {
      update();
    }
    flushDeferredItems();
  }

  function attachPointerHandlers(node: IToastNode) {
    const { li } = node;
    li.addEventListener('dragstart', (event) => {
      event.preventDefault();
    });
    li.addEventListener(
      'click',
      (event) => {
        if (!node.suppressNotificationClick) {
          return;
        }
        node.suppressNotificationClick = false;
        if (node.suppressClickTimer !== undefined) {
          clearTimeout(node.suppressClickTimer);
          node.suppressClickTimer = undefined;
        }
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('button, [data-okt-link]')) {
          return;
        }
        if (target?.closest?.('[data-okt-pressable]')) {
          event.stopPropagation();
          event.preventDefault();
        }
      },
      true
    );
    li.addEventListener('pointerdown', (event) => {
      if (li.inert || event.button !== 0) {
        return;
      }
      node.suppressNotificationClick = false;
      if (node.suppressClickTimer !== undefined) {
        clearTimeout(node.suppressClickTimer);
        node.suppressClickTimer = undefined;
      }
      const target = event.target as HTMLElement | null;
      const selectableMousePress =
        event.pointerType === 'mouse' &&
        Boolean(target?.closest?.('[data-okt-selectable]'));
      if (
        node.swipePointerId === undefined &&
        canSwipeNode(node) &&
        !selectableMousePress &&
        !target?.closest?.('button, [data-okt-link]')
      ) {
        node.swipePointerId = event.pointerId;
      }
      presses.set(event.pointerId, {
        node,
        x: event.clientX,
        y: event.clientY,
        moved: false,
        samples: [{ x: event.clientX, y: event.clientY, t: event.timeStamp }],
      });
      update();
    });
    li.addEventListener('lostpointercapture', (event) => {
      if (
        event.target === li &&
        node.swipePointerId === event.pointerId &&
        !li.hasPointerCapture?.(event.pointerId)
      ) {
        onGlobalPointerEnd(event);
      }
    });
  }

  function renderContent(node: IToastNode, statusMotion?: 'enter' | 'settle') {
    const next = buildToastContent(
      node.spec,
      (event) => {
        if (!node.removed) {
          onEvent({
            ...event,
            id: node.id,
            generation: node.generation,
          } as IOverlayToastEvent);
        }
      },
      node.content,
      reduceMotion() ? undefined : statusMotion
    );
    if (node.content !== next) {
      if (node.content.parentElement === node.body) {
        node.content.replaceWith(next);
      } else {
        node.body.append(next);
      }
      node.content = next;
    }
    // A loading card has no close control; it waits for its result.
    // The icon the card shows decides it, as the content builder resolves it.
    const { spec } = node;
    const shownIcon =
      spec.layout === 'message' ? spec.statusIcon ?? spec.icon : undefined;
    node.li.toggleAttribute(
      'data-okt-loading',
      shownIcon?.kind === 'spinner' ||
        (shownIcon?.kind === 'status' && shownIcon.status === 'loading')
    );
    if (node.spec.testID) {
      node.li.setAttribute('data-testid', node.spec.testID);
    } else {
      node.li.removeAttribute('data-testid');
    }
  }

  function createNode(item: IOverlayToastItem): IToastNode {
    const li = document.createElement('li');
    li.setAttribute('aria-live', 'polite');
    li.setAttribute('aria-atomic', 'true');
    li.setAttribute('role', 'status');
    li.tabIndex = 0;
    li.setAttribute('data-onekey-toast', '');
    li.setAttribute('data-styled', 'true');
    li.setAttribute('data-dismissible', 'true');
    li.setAttribute('data-invert', 'false');

    const shell = document.createElement('div');
    shell.setAttribute('data-okt-shell', '');
    const surface = document.createElement('div');
    surface.setAttribute('data-okt-surface', '');
    const body = document.createElement('div');
    body.setAttribute('data-okt-body', '');
    surface.append(body);

    const closeButton = createCloseButton(
      config.closeButtonLabel ?? 'Close toast'
    );
    shell.append(surface, closeButton);
    li.append(shell);

    const node: IToastNode = {
      id: item.spec.id,
      spec: item.spec,
      revision: item.revision,
      generation: item.generation,
      position: positionOf(item.spec),
      li,
      shell,
      surface,
      body,
      content: document.createElement('div'),
      mounted: false,
      removed: false,
      swiping: false,
      swipeOut: false,
      initialHeight: 0,
    };
    const revealClose = (event: PointerEvent) => {
      if (
        event.buttons === 0 &&
        (event.pointerType === 'mouse' || event.pointerType === 'pen')
      ) {
        li.setAttribute('data-okt-close-hover', '');
      }
    };
    li.addEventListener('pointerenter', revealClose);
    li.addEventListener('pointermove', revealClose);
    li.addEventListener('pointerleave', () =>
      li.removeAttribute('data-okt-close-hover')
    );
    closeButton.addEventListener('click', () =>
      deleteToast(node, 'close', true)
    );
    li.addEventListener('keydown', (event) => {
      if (
        !node.removed &&
        !node.body.inert &&
        node.spec.layout === 'notification' &&
        node.spec.pressable &&
        event.target === li &&
        (event.key === 'Enter' || event.key === ' ')
      ) {
        event.preventDefault();
        onEvent({
          id: node.id,
          generation: node.generation,
          type: 'press',
        });
      }
    });
    renderContent(node, 'enter');
    attachPointerHandlers(node);
    return node;
  }

  function mountNode(node: IToastNode) {
    const group = ensureGroup(node.position);
    group.toasts.unshift(node);
    group.ol.prepend(node.li);
    nodes.set(node.id, node);
    applyGroup(group);
    measure(node);
    node.mounted = true;
    update();
  }

  function obstructionTop(): number {
    const bottom = config.topObstruction ?? 0;
    if (bottom <= 0) {
      return 0;
    }
    const gap = config.topObstructionGap ?? DEFAULT_OBSTRUCTION_GAP;
    const room = config.topObstructionRoom ?? DEFAULT_OBSTRUCTION_ROOM;
    return Math.max(0, Math.min(bottom + gap, globalThis.innerHeight - room));
  }

  function getPaneScale(group: IToastGroup, expanded: boolean): number {
    if (!splitRows?.matches || group.heights.length === 0) {
      return 1;
    }
    const { ol } = group;
    const styles = globalThis.getComputedStyle(ol);
    const top = group.position.startsWith('top');
    const hinge = Number.parseFloat(
      styles.getPropertyValue(
        top ? '--toast-segment-bottom' : '--toast-segment-top'
      )
    );
    if (!Number.isFinite(hinge)) {
      return 1;
    }
    const currentAnchor = ol.getBoundingClientRect().top;
    const room = config.topObstructionRoom ?? DEFAULT_OBSTRUCTION_ROOM;
    const anchor = top
      ? Math.max(currentAnchor, Math.min(obstructionTop(), hinge - room))
      : currentAnchor;
    const visible = group.heights.slice(0, VISIBLE_TOASTS);
    const naturalHeight = expanded
      ? visible.reduce((sum, { height }) => sum + height, 0)
      : visible[0]?.height ?? 0;
    const stackHeight = naturalHeight + (visible.length - 1) * GAP;
    return stackHeight > 0
      ? Math.min(
          1,
          Math.max(
            0,
            ((top ? hinge - anchor : anchor - hinge) - GAP) / stackHeight
          )
        )
      : 1;
  }

  function applyGroup(group: IToastGroup) {
    const { ol } = group;
    const [yPosition, xPosition] = group.position.split('-');
    ol.dir = documentDirection;
    ol.setAttribute('data-theme', config.theme ?? 'light');
    ol.setAttribute('data-y-position', yPosition ?? 'bottom');
    ol.setAttribute('data-x-position', xPosition ?? 'right');
    ol.style.setProperty(
      '--front-toast-height',
      `${group.heights[0]?.height ?? 0}px`
    );
    ol.style.setProperty('--offset', `${VIEWPORT_OFFSET}px`);
    ol.style.setProperty('--width', `${TOAST_WIDTH}px`);
    ol.style.setProperty('--gap', `${GAP}px`);
    if (config.cardColor) {
      ol.style.setProperty('--okt-card-bg', config.cardColor);
    } else {
      ol.style.removeProperty('--okt-card-bg');
    }
    if (config.cardBorderColor) {
      ol.style.setProperty('--okt-card-border', config.cardBorderColor);
    } else {
      ol.style.removeProperty('--okt-card-border');
    }
    if (config.webContentMaxHeight !== undefined) {
      ol.style.setProperty(
        '--okt-max-height',
        `${config.webContentMaxHeight}px`
      );
    } else {
      ol.style.removeProperty('--okt-max-height');
    }
    const top = yPosition === 'top' ? obstructionTop() : 0;
    ol.setAttribute(
      'data-okt-respect-reduced-motion',
      String(config.respectReducedMotion !== false)
    );
    ol.style.transition = reduceMotion()
      ? ''
      : `top ${OBSTRUCTION_SHIFT_MS}ms ease`;
    ol.style.setProperty('--toast-obstruction-top', top > 0 ? `${top}px` : '');
    ol.style.setProperty(
      '--toast-obstruction-room',
      `${config.topObstructionRoom ?? DEFAULT_OBSTRUCTION_ROOM}px`
    );

    const expanded = isExpanded();
    group.paneScale = getPaneScale(group, expanded);
    let activeIndex = 0;
    group.toasts.forEach((node, stackIndex) => {
      const { li, body, exitLayout } = node;
      const index = exitLayout?.index ?? activeIndex++;
      const cardExpanded = exitLayout?.expanded ?? expanded;
      const paneScale = exitLayout?.paneScale ?? group.paneScale;
      const visible = index < VISIBLE_TOASTS && paneScale > 0;
      const front = index === 0;
      const bodyHidden = !front && !cardExpanded;
      if (paneScale === 0) {
        clearNodePresses(node);
      }
      li.inert = !visible || node.removed;
      const lastFocus = document.activeElement;
      const needsFocusHandoff =
        bodyHidden && !body.inert && !li.inert && body.contains(lastFocus);
      body.inert = bodyHidden;
      if (needsFocusHandoff) {
        const currentFocus = document.activeElement;
        if (currentFocus === lastFocus || currentFocus === document.body) {
          focusAfterLayout(li, currentFocus, () => body.inert);
        }
      }
      li.setAttribute('data-mounted', String(node.mounted));
      li.setAttribute('data-removed', String(node.removed));
      li.setAttribute('data-visible', String(visible));
      li.setAttribute('data-y-position', yPosition ?? 'bottom');
      li.setAttribute('data-x-position', xPosition ?? 'right');
      li.setAttribute('data-index', String(index));
      li.setAttribute('data-front', String(front));
      li.setAttribute('data-swiping', String(node.swiping));
      li.setAttribute('data-swipe-out', String(node.swipeOut));
      li.setAttribute('data-expanded', String(cardExpanded));
      li.style.setProperty('--index', String(index));
      li.style.setProperty('--toasts-before', String(index));
      li.style.setProperty(
        '--z-index',
        String(group.toasts.length - stackIndex)
      );
      li.style.setProperty(
        '--offset',
        `${exitLayout?.offset ?? offsetOf(group, node) * paneScale}px`
      );
      li.style.setProperty('--toast-pane-scale', String(paneScale));
      li.toggleAttribute('data-pane-constrained', paneScale < 1);
      li.style.setProperty('--initial-height', `${node.initialHeight}px`);
    });
  }

  function update() {
    if (destroyed) {
      return;
    }
    const nextDirection = getDocumentDirection();
    if (nextDirection !== documentDirection) {
      documentDirection = nextDirection;
      reconcilePositions();
    }
    groups.forEach((group, position) => {
      if (group.toasts.length === 0) {
        hoveredGroups.forEach((hoveredGroup, pointerId) => {
          if (hoveredGroup === group) {
            hoveredGroups.delete(pointerId);
          }
        });
        if (touchExpandedGroup === group) {
          touchExpandedGroup = undefined;
        }
        groupResizeObserver?.unobserve(group.ol);
        group.ol.remove();
        groups.delete(position);
      }
    });
    if (nodes.size <= 1) {
      keyboardExpanded = false;
      touchExpandedGroup = undefined;
    }
    presses.forEach(({ node }, pointerId) => {
      if (node.swiping && !canSwipeNode(node)) {
        clearSwipe(node, pointerId);
      }
    });
    groups.forEach((group) => {
      applyGroup(group);
    });
    if (nodes.size === 0) {
      section?.remove();
    }
    syncTimers();
  }

  function moveNode(
    node: IToastNode,
    position: IOverlayToastPosition
  ): IToastGroup {
    clearNodePresses(node);
    if (stackDrag?.participants.includes(node)) {
      releaseStackParticipant(stackDrag, node);
    }
    const previous = groups.get(node.position);
    if (previous) {
      previous.toasts = previous.toasts.filter((entry) => entry !== node);
      previous.heights = previous.heights.filter(
        (entry) => entry.id !== node.id
      );
    }
    node.position = position;
    const group = ensureGroup(position);
    group.toasts.push(node);
    const focused = document.activeElement;
    const restoreFocus =
      focused instanceof HTMLElement && node.li.contains(focused);
    group.ol.append(node.li);
    if (
      touchExpandedGroup === previous &&
      previous &&
      previous.toasts.length === 0
    ) {
      touchExpandedGroup = group;
    }
    if (restoreFocus && document.activeElement === document.body) {
      focusAfterLayout(focused, document.body);
    }
    if (previous && focused === previous.ol && previous.heights.length === 0) {
      focusAfterLayout(
        group.ol,
        previous.toasts.length > 0 ? previous.ol : document.body,
        () => previous.heights.length === 0
      );
    }
    applyGroup(group);
    measure(node);
    return group;
  }

  function reconcileGroupOrder(
    group: IToastGroup,
    order: ReadonlyMap<string, number>
  ) {
    group.toasts.sort(
      (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
    );
    group.toasts.forEach((node, index) => {
      const child = group.ol.children.item(index);
      if (node.li !== child) {
        group.ol.insertBefore(node.li, child);
      }
    });
    group.heights.sort(
      (a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0)
    );
  }

  function onKeyDown(event: KeyboardEvent) {
    if (nodes.size === 0 || section?.inert || section?.parentElement?.inert) {
      return;
    }
    const lists = [...groups.values()].map((group) => group.ol);
    if (event.altKey && event.code === 'KeyT') {
      keyboardExpanded = true;
      update();
      lists[0]?.focus();
    }
    if (
      event.code === 'Escape' &&
      lists.some(
        (list) =>
          document.activeElement === list ||
          list.contains(document.activeElement)
      )
    ) {
      keyboardExpanded = false;
      touchExpandedGroup = undefined;
      update();
    }
  }

  function reconcilePositions() {
    const moved = new Set<IToastGroup>();
    nodes.forEach((node) => {
      if (!node.removed) {
        const position = positionOf(node.spec);
        if (position !== node.position) {
          moved.add(moveNode(node, position));
        } else {
          measure(node);
        }
      }
    });
    moved.forEach((group) => reconcileGroupOrder(group, itemOrder));
  }

  function onResize() {
    documentDirection = getDocumentDirection();
    reconcilePositions();
    update();
  }

  function onGlobalPointerDown(event: PointerEvent) {
    if (event.pointerType === 'touch') {
      nodes.forEach(({ li }) => li.removeAttribute('data-okt-close-hover'));
    }
    if (
      (touchExpandedGroup || keyboardExpanded) &&
      !groupContaining(event.target as Node | null)
    ) {
      touchExpandedGroup = undefined;
      keyboardExpanded = false;
      update();
    }
  }

  function onWindowBlur() {
    presses.forEach((press, pointerId) => clearPress(pointerId, press));
    hoveredGroups.clear();
    keyboardExpanded = false;
    touchExpandedGroup = undefined;
    update();
  }

  function finalizeReducedMotion() {
    if (!reduceMotion()) {
      return;
    }
    for (const node of [...nodes.values()]) {
      if (nodes.get(node.id) !== node) {
        continue;
      }
      if (node.exitReason !== undefined) {
        unmount(node, node.exitReason);
        continue;
      }
      const { content } = node;
      content
        .querySelectorAll<HTMLElement>('[data-okt-status-motion]')
        .forEach(stopStatusTile);
      content
        .querySelector('[data-okt-content-swap]')
        ?.removeAttribute('data-okt-content-swap');
      content
        .querySelector('[data-okt-icon-settle]')
        ?.removeAttribute('data-okt-icon-settle');
    }
  }

  function onMotionPreferenceChange() {
    finalizeReducedMotion();
    update();
  }

  motionPreference?.addEventListener?.('change', onMotionPreferenceChange);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('pointerdown', onGlobalPointerDown, true);
  document.addEventListener('pointermove', onGlobalPointerMove, true);
  document.addEventListener('pointerup', onGlobalPointerEnd, true);
  document.addEventListener('pointercancel', onGlobalPointerEnd, true);
  const layoutQueries = [narrowViewport, splitColumns, splitRows];
  const directionObserver = new MutationObserver(() => {
    if (getDocumentDirection() !== documentDirection) {
      update();
    }
  });
  directionObserver.observe(document.documentElement, {
    attributes: true,
  });
  layoutQueries.forEach((query) =>
    query?.addEventListener?.('change', onResize)
  );
  globalThis.addEventListener('resize', onResize);
  globalThis.addEventListener('blur', onWindowBlur);

  return {
    sync(items, nextConfig) {
      if (destroyed) {
        return;
      }
      syncing = true;
      const shouldReduceBeforeSync = reduceMotion();
      const heightCapChanged =
        config.webContentMaxHeight !== nextConfig.webContentMaxHeight;
      config = nextConfig;
      documentDirection = getDocumentDirection();
      if (heightCapChanged) {
        groups.forEach(applyGroup);
      }
      itemOrder = new Map(items.map((item, index) => [item.spec.id, index]));
      const present = new Set(items.map((item) => item.spec.id));
      deferredItems = deferredItems.filter((item) => present.has(item.spec.id));
      [...nodes.values()].forEach((node) => {
        if (!present.has(node.id)) {
          unmount(node, 'programmatic');
        }
      });
      const movedGroups = new Set<IToastGroup>();
      [...items].reverse().forEach((item) => {
        let node = nodes.get(item.spec.id);
        if (node?.removed && item.visible) {
          unmount(node, 'programmatic');
          node = undefined;
        }
        if (!node) {
          if (item.visible && isDragging()) {
            deferItem(item);
          } else if (item.visible) {
            mountNode(createNode(item));
          } else {
            deferredItems = deferredItems.filter(
              (entry) => entry.spec.id !== item.spec.id
            );
            onEvent({
              id: item.spec.id,
              generation: item.generation,
              type: 'close',
              reason: 'programmatic',
            });
          }
          return;
        }
        const needsRedraw = node.revision !== item.revision;
        if (needsRedraw) {
          const iconOf = (spec: IOverlayToastSpec) =>
            spec.layout === 'message'
              ? spec.statusIcon ?? spec.icon
              : undefined;
          const previousIcon = iconOf(node.spec);
          const nextIcon = iconOf(item.spec);
          const isLoading = (icon: typeof nextIcon) =>
            icon?.kind === 'spinner' ||
            (icon?.kind === 'status' && icon.status === 'loading');
          const settling =
            item.visible &&
            node.generation !== item.generation &&
            !!nextIcon &&
            !isLoading(nextIcon) &&
            (nextIcon.kind === 'status' || isLoading(previousIcon));
          node.revision = item.revision;
          node.spec = item.spec;
          renderContent(node, settling ? 'settle' : undefined);
        }
        if (node.generation !== item.generation) {
          clearNodePresses(node);
          node.generation = item.generation;
          clearCloseTimer(node);
        }
        const position = positionOf(node.spec);
        if (!node.removed && position !== node.position) {
          movedGroups.add(moveNode(node, position));
        } else if (needsRedraw || heightCapChanged) {
          measure(node);
        }
        if (!item.visible) {
          deleteToast(node, 'programmatic', false);
        }
      });
      movedGroups.forEach((group) => reconcileGroupOrder(group, itemOrder));
      if (!shouldReduceBeforeSync && reduceMotion()) {
        finalizeReducedMotion();
      }
      update();
      syncing = false;
      pendingEvents.splice(0).forEach(report);
    },
    destroy() {
      destroyed = true;
      groupResizeObserver?.disconnect();
      directionObserver.disconnect();
      motionPreference?.removeEventListener?.(
        'change',
        onMotionPreferenceChange
      );
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onGlobalPointerDown, true);
      document.removeEventListener('pointermove', onGlobalPointerMove, true);
      document.removeEventListener('pointerup', onGlobalPointerEnd, true);
      document.removeEventListener('pointercancel', onGlobalPointerEnd, true);
      layoutQueries.forEach((query) =>
        query?.removeEventListener?.('change', onResize)
      );
      globalThis.removeEventListener('resize', onResize);
      globalThis.removeEventListener('blur', onWindowBlur);
      presses.forEach((press, pointerId) => clearPress(pointerId, press));
      stackDrag = undefined;
      deferredItems = [];
      hoveredGroups.clear();
      nodes.forEach((node) => {
        clearCloseTimer(node);
        if (node.unmountTimer !== undefined) {
          clearTimeout(node.unmountTimer);
        }
      });
      nodes.clear();
      groups.clear();
      section?.remove();
      section = null;
    },
  };
}
