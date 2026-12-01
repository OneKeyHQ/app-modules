/* cspell:ignore dasharray dashoffset */
import { TOAST_GEOMETRY } from './toastMotion';
import { createStatusTile, updateStatusTile } from './toastStatusTile.web';

import type {
  IOverlayMessageToast,
  IOverlayToastAction,
  IOverlayToastIcon,
  IOverlayToastSpec,
  IOverlayToastText,
  IOverlayToastTextRun,
} from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

const MESSAGE_ICON_GAP = TOAST_GEOMETRY.contentGap;
const MESSAGE_TEXT_GAP = TOAST_GEOMETRY.textGap;
const NOTIFICATION_GAP = TOAST_GEOMETRY.contentGap;
const NOTIFICATION_TEXT_GAP = TOAST_GEOMETRY.textGap;
// With the column gap, the action row sits 12 below the text.
const ACTIONS_PADDING_TOP = 12 - TOAST_GEOMETRY.textGap;

export type IToastContentEvent =
  | { type: 'action'; actionId: string }
  | { type: 'link'; link: string }
  | { type: 'press' };

type IEmit = (event: IToastContentEvent) => void;

function element(tag: string, marker: string): HTMLElement {
  const node = document.createElement(tag);
  node.setAttribute(marker, '');
  return node;
}

/** Whether the single action may try the title row; layout decides whether it fits. */
function shouldUseInlineAction(spec: IOverlayMessageToast): boolean {
  if (spec.actions?.length !== 1) {
    return false;
  }
  if ((spec.actionsAlign ?? 'right') !== 'right') {
    return false;
  }
  const [action] = spec.actions;
  return !!action && !action.marginHorizontal && !action.marginVertical;
}

function createIcon(icon: IOverlayToastIcon): Element {
  if (icon.kind === 'status') {
    return createStatusTile(icon);
  }
  if (icon.kind === 'image') {
    const image = document.createElement('img');
    image.setAttribute('data-okt-image', '');
    image.src = icon.uri;
    image.alt = '';
    image.draggable = false;
    image.width = icon.size;
    image.height = icon.size;
    image.style.width = `${icon.size}px`;
    image.style.height = `${icon.size}px`;
    if (icon.borderRadius) {
      image.style.borderRadius = `${icon.borderRadius}px`;
    }
    return image;
  }
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(icon.size));
  svg.setAttribute('height', String(icon.size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.style.color = icon.color;
  if (icon.kind === 'spinner') {
    svg.setAttribute('data-okt-spinner', '');
    svg.style.color = '';
    svg.setAttribute('viewBox', '0 0 32 32');
    const track = document.createElementNS(SVG_NS, 'circle');
    const arc = document.createElementNS(SVG_NS, 'circle');
    [track, arc].forEach((circle) => {
      circle.setAttribute('cx', '16');
      circle.setAttribute('cy', '16');
      circle.setAttribute('r', '14');
      circle.setAttribute('fill', 'none');
      circle.setAttribute('stroke-width', '4');
      circle.style.stroke = icon.color;
    });
    track.style.opacity = '0.2';
    arc.style.strokeDasharray = '80';
    arc.style.strokeDashoffset = '60';
    svg.append(track, arc);
    return svg;
  }
  svg.setAttribute('data-okt-icon', '');
  if (icon.href) {
    const use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', icon.href);
    svg.append(use);
  }
  return svg;
}

function applyRunStyle(node: HTMLElement, run: IOverlayToastTextRun) {
  if (run.color) {
    node.style.color = run.color;
  }
  if (run.fontWeight) {
    node.style.fontWeight = run.fontWeight;
  }
  if (run.fontSize !== undefined) {
    node.style.fontSize = `${run.fontSize}px`;
  }
  if (run.underline) {
    node.style.textDecorationLine = 'underline';
  }
}

function isPlainRun(run: IOverlayToastTextRun): boolean {
  return (
    !run.color &&
    !run.fontWeight &&
    run.fontSize === undefined &&
    !run.underline &&
    run.link === undefined
  );
}

function createParagraph(
  text: IOverlayToastText,
  runs: IOverlayToastTextRun[],
  emit: IEmit
): HTMLElement {
  const paragraph = element('span', 'data-okt-text');
  paragraph.style.color = text.color;
  paragraph.style.fontSize = `${text.fontSize}px`;
  paragraph.style.lineHeight = `${text.lineHeight}px`;
  paragraph.style.fontWeight = text.fontWeight;
  if (text.fontFamily) {
    paragraph.style.fontFamily = text.fontFamily;
  }
  if (text.letterSpacing !== undefined) {
    paragraph.style.letterSpacing = `${text.letterSpacing}px`;
  }
  if (text.selectable) {
    paragraph.setAttribute('data-okt-selectable', '');
  }
  if (text.tabularNumbers) {
    paragraph.style.fontVariantNumeric = 'tabular-nums';
  }
  if (text.linkHoverColor) {
    paragraph.style.setProperty('--okt-link-hover', text.linkHoverColor);
  }
  if (text.linkPressedColor) {
    paragraph.style.setProperty('--okt-link-active', text.linkPressedColor);
  }
  if (text.numberOfLines) {
    paragraph.setAttribute('data-okt-clamp', '');
    paragraph.style.setProperty(
      '-webkit-line-clamp',
      String(text.numberOfLines)
    );
  }
  runs.forEach((run) => {
    if (isPlainRun(run)) {
      paragraph.append(document.createTextNode(run.text));
      return;
    }
    const span = element('span', 'data-okt-text');
    span.textContent = run.text;
    applyRunStyle(span, run);
    const { link } = run;
    if (link !== undefined) {
      span.setAttribute('data-okt-link', '');
      span.setAttribute('role', 'link');
      span.tabIndex = 0;
      const open = (event: Event) => {
        event.stopPropagation();
        emit({ type: 'link', link });
      };
      span.addEventListener('click', open);
      span.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          open(event);
        }
      });
    }
    paragraph.append(span);
  });
  return paragraph;
}

function createParagraphs(
  text: IOverlayToastText,
  emit: IEmit,
  role?: 'data-okt-title' | 'data-okt-message'
): HTMLElement {
  const container = element('div', 'data-okt-paragraphs');
  if (role) {
    container.setAttribute(role, '');
    container.setAttribute('data-okt-line-height', String(text.lineHeight));
  }
  text.paragraphs.forEach((runs) =>
    container.append(createParagraph(text, runs, emit))
  );
  return container;
}

function createAction(action: IOverlayToastAction, emit: IEmit): HTMLElement {
  const button = document.createElement('button');
  button.type = 'button';
  button.setAttribute('data-okt-action', '');
  if (action.testID) {
    button.setAttribute('data-testid', action.testID);
  }
  if (action.icon) {
    const icon = createIcon(action.icon) as SVGElement | HTMLElement;
    icon.style.marginRight = `${action.iconGap ?? 0}px`;
    button.append(icon);
  }
  button.append(document.createTextNode(action.label));
  button.disabled = !!action.disabled;
  const { style } = button;
  style.setProperty('--okt-action-bg', action.backgroundColor);
  if (action.hoverBackgroundColor) {
    style.setProperty('--okt-action-hover', action.hoverBackgroundColor);
  }
  if (action.pressedBackgroundColor) {
    style.setProperty('--okt-action-active', action.pressedBackgroundColor);
  }
  if (action.focusRingColor) {
    style.setProperty('--okt-action-ring', action.focusRingColor);
  }
  style.color = action.color;
  style.fontSize = `${action.fontSize}px`;
  style.lineHeight = `${action.lineHeight}px`;
  style.fontWeight = action.fontWeight;
  if (action.fontFamily) {
    style.fontFamily = action.fontFamily;
  }
  style.setProperty(
    '--okt-action-padding',
    `${action.paddingVertical}px ${action.paddingHorizontal}px`
  );
  style.setProperty('--okt-action-radius', `${action.borderRadius}px`);
  style.borderWidth = `${action.borderWidth ?? 0}px`;
  if (action.marginHorizontal || action.marginVertical) {
    style.margin = `${action.marginVertical ?? 0}px ${
      action.marginHorizontal ?? 0
    }px`;
  }
  if (action.disabled && action.disabledOpacity !== undefined) {
    style.opacity = String(action.disabledOpacity);
  }
  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (!action.disabled) {
      emit({ type: 'action', actionId: action.id });
    }
  });
  return button;
}

function createActions(
  actions: IOverlayToastAction[],
  align: 'left' | 'right',
  emit: IEmit
): HTMLElement {
  const row = element('div', 'data-okt-actions');
  row.style.justifyContent = align === 'left' ? 'flex-start' : 'flex-end';
  row.style.paddingTop = `${ACTIONS_PADDING_TOP}px`;
  actions.forEach((action) => row.append(createAction(action, emit)));
  return row;
}

/** Builds the body of one card. The caller owns the card element. */
export function buildToastContent(
  spec: IOverlayToastSpec,
  emit: IEmit,
  previous?: HTMLElement,
  statusMotion?: 'enter' | 'settle'
): HTMLElement {
  if (spec.layout === 'notification') {
    const row = element('div', 'data-okt-row');
    row.setAttribute('data-okt-layout', 'notification');
    row.style.flex = '1 1 auto';
    row.style.gap = `${NOTIFICATION_GAP}px`;
    if (spec.pressable) {
      row.setAttribute('data-okt-pressable', '');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('button, [data-okt-link]')) {
          return;
        }
        emit({ type: 'press' });
      });
      row.addEventListener('keydown', (event) => {
        const target = event.target as HTMLElement | null;
        if (
          target &&
          target !== row &&
          target.closest?.('button, [data-okt-link]')
        ) {
          return;
        }
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          emit({ type: 'press' });
        }
      });
    }
    const badge = element('div', 'data-okt-badge');
    badge.style.width = `${spec.badgeSize}px`;
    badge.style.height = `${spec.badgeSize}px`;
    // A badge taller than the title line reaches into the padding, so the
    // title keeps its distance from the top edge.
    const titleLine = spec.title?.lineHeight ?? spec.badgeSize;
    if (spec.badgeSize > titleLine) {
      badge.style.marginTop = `${(titleLine - spec.badgeSize) / 2}px`;
    }
    badge.style.backgroundColor = spec.badgeColor;
    badge.append(createIcon(spec.icon));
    const column = element('div', 'data-okt-col');
    column.style.gap = `${NOTIFICATION_TEXT_GAP}px`;
    [spec.title, spec.message].forEach((text) => {
      if (text) {
        text.paragraphs.forEach((runs) =>
          column.append(createParagraph(text, runs, emit))
        );
      }
    });
    if (spec.actions?.length) {
      column.append(
        createActions(spec.actions, spec.actionsAlign ?? 'right', emit)
      );
    }
    row.append(badge, column);
    if (spec.image) {
      row.append(
        createIcon({
          kind: 'image',
          uri: spec.image.uri,
          size: spec.image.size,
          borderRadius: spec.image.borderRadius,
        })
      );
    }
    return row;
  }

  const icon = spec.statusIcon ?? spec.icon;
  const column = element('div', 'data-okt-col');
  column.setAttribute('data-okt-message-col', '');
  column.style.gap = `${MESSAGE_TEXT_GAP}px`;
  if (!icon) {
    column.setAttribute('data-okt-no-icon', '');
  }
  if (spec.title) {
    column.append(createParagraphs(spec.title, emit, 'data-okt-title'));
  }
  if (spec.message) {
    column.append(createParagraphs(spec.message, emit, 'data-okt-message'));
  }
  if (spec.actions?.length) {
    const actions = createActions(
      spec.actions,
      spec.actionsAlign ?? 'right',
      emit
    );
    const button = actions.firstElementChild;
    if (shouldUseInlineAction(spec) && button instanceof HTMLElement) {
      button.setAttribute('data-okt-inline-candidate', '');
    }
    column.append(actions);
  }

  if (icon?.kind === 'status' && previous?.hasAttribute('data-okt-root')) {
    const row = previous.querySelector<HTMLElement>(':scope > [data-okt-row]');
    const tile = row?.querySelector<HTMLElement>(
      ':scope > [data-okt-icon-box] > [data-okt-status-tile]'
    );
    const iconBox = tile?.parentElement;
    if (row && tile && iconBox) {
      updateStatusTile(tile, icon, statusMotion === 'settle');
      if (statusMotion === 'settle') {
        column.setAttribute('data-okt-content-swap', '');
      }
      while (iconBox.nextSibling) {
        iconBox.nextSibling.remove();
      }
      row.style.gap = `${MESSAGE_ICON_GAP}px`;
      row.append(column);
      return previous;
    }
  }
  const root = element('div', 'data-okt-root');
  const row = element('div', 'data-okt-row');
  row.style.gap = `${MESSAGE_ICON_GAP}px`;
  if (icon) {
    const box = element('div', 'data-okt-icon-box');
    box.append(
      icon.kind === 'status'
        ? createStatusTile(icon, statusMotion === 'enter')
        : createIcon(icon)
    );
    if (statusMotion === 'settle' && icon.kind !== 'status') {
      // A loading card reaching its result: the icon pops in, the text fades.
      box.setAttribute('data-okt-icon-settle', '');
      column.setAttribute('data-okt-content-swap', '');
    }
    row.append(box);
  }
  row.append(column);
  root.append(row);
  return root;
}

/**
 * Puts a single action in the title row when it only takes room the text
 * leaves empty: at most `inlineActionMaxWidth` wide, the title still on one
 * line beside it, and the message wrapping exactly as it does without it.
 * Otherwise the action stays in the row under the text. Returns the action
 * when moving it dropped its keyboard focus.
 */
export function layoutMessageAction(content: HTMLElement) {
  const button = content.querySelector<HTMLElement>(
    '[data-okt-inline-candidate]'
  );
  const row = button?.closest<HTMLElement>('[data-okt-row]');
  const actions = row?.querySelector<HTMLElement>('[data-okt-actions]');
  const column = actions?.parentElement;
  if (!button || !row || !actions || !column) {
    return;
  }
  const title = column.querySelector<HTMLElement>(':scope > [data-okt-title]');
  const message = column.querySelector<HTMLElement>(
    ':scope > [data-okt-message]'
  );
  const first = title ?? message;
  const lineHeight = Number(first?.getAttribute('data-okt-line-height')) || 0;

  const focused = document.activeElement === button;
  const placeInline = (inline: boolean) => {
    button.toggleAttribute('data-okt-inline-action', inline);
    button.style.marginBlock = '';
    const parent = inline ? row : actions;
    if (button.parentElement !== parent) {
      parent.append(button);
    }
    actions.hidden = inline;
  };

  // The copy without the action beside it, then with it, measured without
  // line clamps: a clamped text never looks taller.
  column.setAttribute('data-okt-measuring', '');
  placeInline(false);
  const messageAlone = message?.offsetHeight ?? 0;
  placeInline(true);
  // An action never takes the title row of a card without text.
  const fits =
    first !== null &&
    lineHeight > 0 &&
    button.offsetWidth <= TOAST_GEOMETRY.inlineActionMaxWidth &&
    column.clientWidth >= TOAST_GEOMETRY.inlineTextMinWidth &&
    first.offsetHeight < lineHeight * 1.5 &&
    (!message || message === first || message.offsetHeight <= messageAlone);
  column.removeAttribute('data-okt-measuring');
  if (fits) {
    // Centre the action on the first text line; it reaches into the content
    // inset instead of making the row taller.
    if (lineHeight) {
      button.style.marginBlock = `${(lineHeight - button.offsetHeight) / 2}px`;
    }
  } else {
    placeInline(false);
  }
  return focused && document.activeElement === document.body
    ? button
    : undefined;
}
