import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from 'react';
import type { KeyboardEvent, ReactNode, SyntheticEvent } from 'react';

import { createPortal } from 'react-dom';
import { StyleSheet, View } from 'react-native';

import { OverlayLevelProvider } from './OverlayLevelContext';
import { OVERLAY_LEVEL_ORDER, isBlockingLevel } from './OverlayLevels';
import { OVERLAY_OWNER_ATTRIBUTE } from './OverlayPageHost.web';
import { overlayStore } from './OverlayStore';
import { useOverlayController } from './useOverlayController';
import { animateBackdrop, animateTransition } from './web/animateTransition';
import {
  ENTRY_ATTRIBUTE,
  focusOverlayEntry,
  getOverlayLayerRoot,
  getOverlayPageHost,
  registerOverlayDismissRequester,
  restoreOverlayEntryFocus,
  scheduleOverlayInertSync,
  subscribeOverlayPageHost,
} from './web/overlayLayers';
import { useKeyboardShift } from './web/useKeyboardShift';
import { useSheetDrag } from './web/useSheetDrag';

import type { IResolvedOverlayAnimation } from './animation/resolveAnimation';
import type {
  IOverlayRequestDismissReason,
  IOverlaySheetOptions,
  IOverlayViewProps,
} from './OverlayViewTypes';

const DEFAULT_BACKDROP_COLOR = 'rgba(0, 0, 0, 0.4)';
const DEFAULT_SHEET_MAX_HEIGHT = '92vh';
const DEFAULT_SHEET_CORNER_RADIUS = 24;

// Portaled content still bubbles React events to the caller's ancestors;
// stop them at the entry so presses cannot reach the page underneath.
// Mouse and touch events must keep bubbling natively: react-native-web's
// responder system (PanResponder, gesture responders) listens for them on
// `document`, and a React stopPropagation also stops the native event.
const stopPropagation = (event: SyntheticEvent) => event.stopPropagation();
const ISOLATED_EVENT_HANDLERS = {
  onClick: stopPropagation,
  onPointerDown: stopPropagation,
  onPointerUp: stopPropagation,
  onKeyDown: stopPropagation,
};

interface IWebOverlayEntryProps {
  entryId: string;
  /** Closed but kept mounted: hidden and inert. */
  parked?: boolean;
  stackOrder: number;
  levelOrder: number;
  presented: boolean;
  animation: IResolvedOverlayAnimation;
  blocking: boolean;
  backdropColor: string | undefined;
  dismissOnBackdropPress: boolean;
  onPresented: () => void;
  onDismissed: () => void;
  onRequestDismiss: (reason: IOverlayRequestDismissReason) => void;
  /** Set for `presentation="sheet"`. */
  sheet: IOverlaySheetOptions | undefined;
  /** Page scope: stacking inside the page host and the owning page. */
  zIndex: number;
  ownerKey: string | undefined;
  testID?: string;
  children?: ReactNode;
}

function WebOverlayEntry({
  entryId,
  parked = false,
  stackOrder,
  levelOrder,
  presented,
  animation,
  blocking,
  backdropColor,
  dismissOnBackdropPress,
  onPresented,
  onDismissed,
  onRequestDismiss,
  sheet,
  zIndex,
  ownerKey,
  testID,
  children,
}: IWebOverlayEntryProps) {
  const sheetRef = useRef<HTMLDivElement>(null);
  // A pan dismissal already moved the sheet off screen; skip the exit run.
  const pannedAwayRef = useRef(false);
  const isSheet = !!sheet;
  const entryRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const keyboardLayerRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const directionRef = useRef<'in' | 'out' | undefined>(undefined);
  const runningAnimationsRef = useRef<Animation[]>([]);
  const callbacksRef = useRef({ onPresented, onDismissed });
  callbacksRef.current = { onPresented, onDismissed };

  useLayoutEffect(() => {
    if (!isSheet && sheetRef.current) {
      // The host now survives a presentation switch; clear any in-flight pan.
      sheetRef.current.style.removeProperty('transform');
      sheetRef.current.style.removeProperty('transition');
      if (backdropRef.current) {
        backdropRef.current.style.opacity = '1';
      }
    }
  }, [isSheet]);

  useLayoutEffect(() => {
    const content = contentRef.current;
    const entryElement = entryRef.current;
    if (!content || !entryElement) {
      return;
    }
    const direction = presented ? 'in' : 'out';
    if (directionRef.current === direction) {
      return;
    }
    const neverEntered = directionRef.current === undefined;
    directionRef.current = direction;
    scheduleOverlayInertSync();
    const interruptedFrames = new Map<HTMLElement, Keyframe>();
    for (const running of runningAnimationsRef.current) {
      const target = (running.effect as KeyframeEffect | null)?.target;
      const view = target?.ownerDocument.defaultView ?? window;
      if (
        running.playState === 'running' &&
        target instanceof view.HTMLElement
      ) {
        const style = view.getComputedStyle(target);
        interruptedFrames.set(target, {
          opacity: style.opacity,
          transform: style.transform,
        });
      }
      running.cancel();
    }
    runningAnimationsRef.current = [];
    if (direction === 'out' && (neverEntered || pannedAwayRef.current)) {
      restoreOverlayEntryFocus(entryElement);
      callbacksRef.current.onDismissed();
      return;
    }
    if (direction === 'in') {
      pannedAwayRef.current = false;
      sheetRef.current?.style.removeProperty('transform');
      sheetRef.current?.style.removeProperty('transition');
      if (backdropRef.current) {
        backdropRef.current.style.opacity = '1';
      }
      if (blocking && overlayStore.getBlockingTop()?.id === entryId) {
        focusOverlayEntry(entryElement);
      }
    }
    // A sheet is measured as a whole; other presentations by the children
    // of the full-window React root.
    const contentRoot = isSheet
      ? content
      : (sheetRef.current?.firstElementChild as HTMLElement | null) ?? content;
    const transition = direction === 'in' ? animation.enter : animation.exit;
    const running = [
      animateTransition(
        content,
        contentRoot,
        transition,
        direction,
        interruptedFrames
      ),
      backdropRef.current
        ? animateBackdrop(
            backdropRef.current,
            animation.backdrop.motion,
            direction,
            interruptedFrames
          )
        : undefined,
    ].filter((item): item is Animation => !!item);
    runningAnimationsRef.current = running;
    void Promise.all(running.map((item) => item.finished))
      .then(() => {
        if (directionRef.current !== direction) {
          return;
        }
        if (direction === 'in') {
          callbacksRef.current.onPresented();
        } else {
          restoreOverlayEntryFocus(entryElement);
          callbacksRef.current.onDismissed();
        }
      })
      .catch(() => {
        // Cancelled by a newer transition; that run reports instead.
      });
  }, [presented, animation, blocking, isSheet, entryId]);

  useLayoutEffect(
    () =>
      registerOverlayDismissRequester(
        entryId,
        onRequestDismiss,
        entryRef.current?.ownerDocument
      ),
    [entryId, onRequestDismiss]
  );

  // A plain DOM listener: the backdrop is a pointer target only; keyboard
  // users dismiss with Escape through the layer manager.
  useEffect(() => {
    const backdropNode = backdropRef.current;
    if (!backdropNode || !dismissOnBackdropPress) {
      return;
    }
    const onBackdropClick = () => onRequestDismiss('backdrop');
    backdropNode.addEventListener('click', onBackdropClick);
    return () => backdropNode.removeEventListener('click', onBackdropClick);
  }, [dismissOnBackdropPress, onRequestDismiss]);

  useKeyboardShift({
    layerRef: keyboardLayerRef,
    sheetRef,
    contentRef,
    isSheet,
    enabled: presented,
  });

  useSheetDrag({
    sheetRef,
    backdropRef,
    enabled: !!sheet && (sheet.dismissOnPanDown ?? true) && presented,
    onDismissByPan: () => {
      pannedAwayRef.current = true;
      onRequestDismiss('pan');
    },
  });

  const showBackdrop = !!backdropColor || blocking;
  const cornerRadius = sheet?.cornerRadius ?? DEFAULT_SHEET_CORNER_RADIUS;

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    const root = entryRef.current;
    if (
      event.key !== 'Tab' ||
      event.defaultPrevented ||
      event.nativeEvent.isComposing ||
      !root ||
      !presented ||
      parked ||
      overlayStore.getBlockingTop()?.id !== entryId
    ) {
      return;
    }
    const tabbable = Array.from(
      root.querySelectorAll<HTMLElement>(
        'a[href], area[href], button, input:not([type="hidden"]), select, textarea, iframe, object, embed, [tabindex], [contenteditable]:not([contenteditable="false"])'
      )
    )
      .filter((node) => {
        if (
          (node.tabIndex < 0 &&
            (node.hasAttribute('tabindex') ||
              !node.hasAttribute('contenteditable'))) ||
          node.matches(':disabled')
        ) {
          return false;
        }
        for (
          let ancestor: HTMLElement | null = node;
          ancestor;
          ancestor = ancestor.parentElement
        ) {
          const style = (
            root.ownerDocument.defaultView ?? window
          ).getComputedStyle(ancestor);
          if (
            ancestor.inert ||
            ancestor.hasAttribute('inert') ||
            ancestor.hidden ||
            ancestor.getAttribute('aria-hidden') === 'true' ||
            style.display === 'none' ||
            style.visibility === 'hidden'
          ) {
            return false;
          }
        }
        return true;
      })
      .sort((a, b) => {
        const aOrder = a.tabIndex > 0 ? a.tabIndex : Infinity;
        const bOrder = b.tabIndex > 0 ? b.tabIndex : Infinity;
        return aOrder === bOrder ? 0 : aOrder - bOrder;
      });
    const active = root.ownerDocument.activeElement;
    const first = tabbable[0];
    const last = tabbable[tabbable.length - 1];
    if (
      !first ||
      active === root ||
      !root.contains(active) ||
      active === (event.shiftKey ? first : last)
    ) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus({ preventScroll: true });
      if (!first) root.focus({ preventScroll: true });
    }
  };

  return (
    <div
      ref={entryRef}
      {...{ [ENTRY_ATTRIBUTE]: entryId }}
      {...(ownerKey ? { [OVERLAY_OWNER_ATTRIBUTE]: ownerKey } : {})}
      data-stack-order={stackOrder}
      data-overlay-level-order={levelOrder}
      data-testid={testID}
      role={blocking ? 'dialog' : undefined}
      aria-modal={blocking || undefined}
      tabIndex={-1}
      inert={parked || undefined}
      aria-hidden={parked || undefined}
      style={{
        position: 'absolute',
        inset: 0,
        zIndex,
        pointerEvents: 'none',
        outline: 'none',
        visibility: parked ? 'hidden' : undefined,
      }}
      {...ISOLATED_EVENT_HANDLERS}
      onKeyDownCapture={onKeyDownCapture}
    >
      {showBackdrop ? (
        <div
          ref={backdropRef}
          aria-hidden
          style={{
            position: 'absolute',
            inset: 0,
            opacity: 0,
            background: backdropColor ?? 'transparent',
            pointerEvents: blocking || dismissOnBackdropPress ? 'auto' : 'none',
          }}
        />
      ) : null}
      {/* The keyboard lift lives on its own layer so it composes with the
          enter / exit animation on the content below. It only carries a
          transform while lifted: a transform would re-anchor fixed children. */}
      <div
        ref={keyboardLayerRef}
        style={{
          position: 'absolute',
          inset: 0,
          pointerEvents: 'none',
          transition: 'transform 250ms ease-out',
        }}
      >
        <div
          ref={contentRef}
          style={{ position: 'absolute', inset: 0, pointerEvents: 'none' }}
        >
          {/* Keep both hosts and the content slot stable across presentations. */}
          <div
            ref={sheetRef}
            style={
              sheet
                ? {
                    position: 'absolute',
                    left: 0,
                    right: 0,
                    bottom: 0,
                    // A max-width sheet is centered; the space beside it is
                    // the backdrop.
                    maxWidth: sheet.maxWidth,
                    marginLeft: 'auto',
                    marginRight: 'auto',
                    height: sheet.height,
                    maxHeight: sheet.maxHeight ?? DEFAULT_SHEET_MAX_HEIGHT,
                    display: 'flex',
                    flexDirection: 'column',
                    overflow: 'hidden',
                    pointerEvents: 'auto',
                    touchAction: 'pan-y',
                    background: sheet.backgroundColor
                      ? String(sheet.backgroundColor)
                      : undefined,
                    borderTopLeftRadius: cornerRadius,
                    borderTopRightRadius: cornerRadius,
                  }
                : {
                    position: 'absolute',
                    inset: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    pointerEvents: 'none',
                  }
            }
          >
            {sheet?.showHandle ? (
              <div
                style={{
                  alignSelf: 'center',
                  width: 36,
                  height: 5,
                  marginTop: 8,
                  borderRadius: 2.5,
                  background: 'rgba(0, 0, 0, 0.2)',
                  flexShrink: 0,
                }}
              />
            ) : null}
            <View
              pointerEvents={sheet ? undefined : 'box-none'}
              style={sheet ? { flexShrink: 1 } : StyleSheet.absoluteFill}
            >
              {children}
            </View>
          </div>
        </div>
      </div>
    </div>
  );
}

export function OverlayView(props: IOverlayViewProps) {
  const {
    level = 'modal',
    presentation = 'center',
    backdrop,
    blocking,
    sheet,
    keepContentMounted = false,
    children,
    testID,
  } = props;
  const parkedId = useId();
  const hostDocument = props.scope === 'page' ? undefined : props.hostDocument;
  // The app document must stay interactive behind a separate window.
  const secondary = hostDocument && hostDocument !== document;
  const {
    entry,
    mounted,
    presented,
    animation,
    onHostPresented,
    onHostDismissed,
    onHostRequestDismiss,
    scope,
    hostKey,
    ownerKey,
  } = useOverlayController(secondary ? { ...props, blocking: false } : props);

  // Closed with `keepContentMounted`: the same entry stays in the layer,
  // hidden and inert, so the content keeps its state and can be measured.
  const parked = !mounted || !entry;
  const subscribePageHost = useCallback(
    (listener: () => void) => subscribeOverlayPageHost(hostKey, listener),
    [hostKey]
  );
  const getPageHost = useCallback(() => getOverlayPageHost(hostKey), [hostKey]);
  const pageHost = useSyncExternalStore(
    subscribePageHost,
    getPageHost,
    () => undefined
  );
  if (parked && !keepContentMounted) {
    return null;
  }
  if (scope === 'page' && !pageHost) {
    return null;
  }
  return createPortal(
    <WebOverlayEntry
      key="entry"
      parked={parked}
      entryId={entry?.id ?? parkedId}
      stackOrder={entry?.seq ?? 0}
      levelOrder={OVERLAY_LEVEL_ORDER[level]}
      presented={!parked && presented}
      animation={animation}
      blocking={blocking ?? isBlockingLevel(level)}
      backdropColor={
        backdrop ? String(backdrop.color ?? DEFAULT_BACKDROP_COLOR) : undefined
      }
      dismissOnBackdropPress={backdrop ? !!backdrop.dismissOnPress : false}
      onPresented={onHostPresented}
      onDismissed={onHostDismissed}
      onRequestDismiss={onHostRequestDismiss}
      sheet={presentation === 'sheet' ? sheet ?? {} : undefined}
      // Inside a page host all levels share one stacking context.
      zIndex={
        scope === 'page'
          ? OVERLAY_LEVEL_ORDER[level] * 1000 + (entry?.seq ?? 0)
          : entry?.seq ?? 0
      }
      ownerKey={scope === 'page' ? ownerKey : undefined}
      testID={testID}
    >
      <OverlayLevelProvider value={level}>{children}</OverlayLevelProvider>
    </WebOverlayEntry>,
    scope === 'page' ? pageHost! : getOverlayLayerRoot(level, hostDocument)
  );
}
