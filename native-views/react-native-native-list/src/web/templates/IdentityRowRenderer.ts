import { applyTextWeight, fontWeight } from './RowText';
import { applyTabularNumbers, hasExplicitRowHeight } from './RowElements';
import type {
  IdentityRow,
  NativeListTextStyle,
  RowBoxStyle,
  TrailingAccessory,
  TextTone,
} from '../../models';
import {
  createElement,
  setData,
  tagSlot,
  markActionAnchorSource,
  createTextColumn,
  createBadge,
} from './RowElements';
import {
  applyTextLayout,
  applyTextStyleToSlot,
  applyValueSegments,
} from './RowText';
import { RowVisualStyle, type RowPrimitives } from './RowVisual';
function toneColor(
  tone: TextTone | undefined,
  fallback: 'primary' | 'secondary'
): string {
  if (tone === 'positive') return 'var(--nl-positive)';
  if (tone === 'negative') return 'var(--nl-negative)';
  if (tone === 'secondary') return 'var(--nl-secondary)';
  return fallback === 'secondary' ? 'var(--nl-secondary)' : 'var(--nl-primary)';
}
// Hidden from sight, still read: the runs themselves are hidden from
// assistive technology in favor of `title`.
const VISUALLY_HIDDEN: Partial<CSSStyleDeclaration> = {
  position: 'absolute',
  width: '1px',
  height: '1px',
  overflow: 'hidden',
  clip: 'rect(0 0 0 0)',
  whiteSpace: 'nowrap',
};
function appendTitleRuns(
  document: Document,
  target: HTMLElement,
  row: IdentityRow
): void {
  const runs = createElement(
    document,
    'span',
    'ok-native-list-identity-title-runs'
  );
  runs.setAttribute('aria-hidden', 'true');
  Object.assign(runs.style, {
    display: 'flex',
    flex: '1 1 auto',
    minWidth: '0',
    maxWidth: '100%',
    overflow: 'hidden',
  });
  row.titleSegments?.forEach((segment) => {
    const run = createElement(
      document,
      'span',
      'ok-native-list-identity-title-run',
      // A run is one line on every platform: `white-space: pre` would turn a
      // hard break into a second line here.
      segment.text.replace(/\r\n|[\r\n]/g, ' ')
    );
    // Only the shrinking run gives up width; a cap is a share of the line.
    Object.assign(run.style, {
      flex: segment.shrink ? '0 1 auto' : '0 0 auto',
      minWidth: segment.shrink ? '0' : '',
      maxWidth:
        segment.maxWidthRatio === undefined
          ? ''
          : `${segment.maxWidthRatio * 100}%`,
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      whiteSpace: 'pre',
    });
    if (segment.tone)
      run.style.color =
        segment.tone === 'secondary'
          ? 'var(--nl-secondary)'
          : 'var(--nl-primary)';
    if (segment.fontWeight === 'medium') {
      run.style.fontWeight = '500';
      run.style.fontFamily = 'var(--nl-font-medium)';
    } else if (segment.fontWeight === 'regular') {
      run.style.fontWeight = '400';
      run.style.fontFamily = 'var(--nl-font-regular)';
    }
    setData(run, 'tone', segment.tone);
    runs.appendChild(run);
  });
  const spoken = createElement(
    document,
    'span',
    'ok-native-list-identity-title-spoken',
    row.title
  );
  Object.assign(spoken.style, VISUALLY_HIDDEN);
  target.replaceChildren(runs, spoken);
  target.style.display = 'flex';
  target.style.minWidth = '0';
}
function appendAccessories(
  parent: HTMLElement,
  document: Document,
  primitives: RowPrimitives,
  row: IdentityRow,
  accessories: readonly TrailingAccessory[] | undefined
) {
  if (!accessories?.length) return;
  const container = createElement(
    document,
    'span',
    'ok-native-list-accessories'
  );

  const direction = row.style?.trailingDirection;
  if (direction === 'horizontal') {
    container.style.flexDirection = 'row';
    container.style.alignItems = 'center';
  } else if (direction === 'vertical') {
    container.style.flexDirection = 'column';
    container.style.alignItems = 'flex-end';
    container.style.gap = '2px';
  } else if (
    accessories.length === 2 &&
    accessories[0].kind === 'icon' &&
    accessories[0].name === 'PencilOutline' &&
    accessories[1].kind === 'drag'
  ) {
    // ListItem's legacy rename and drag spacing.
    container.style.gap = '24px';
  }

  if (
    direction !== 'horizontal' &&
    direction !== 'vertical' &&
    hasExplicitRowHeight(row) &&
    'presentation' in row &&
    row.presentation === 'networkSelector'
  ) {
    container.style.gap = accessories.some(
      (accessory) => accessory.kind === 'checkbox'
    )
      ? '12px'
      : '20px';
  }
  if (
    row &&
    hasExplicitRowHeight(row) &&
    'presentation' in row &&
    row.presentation === 'accountSelector' &&
    accessories.length === 1 &&
    accessories[0]?.kind === 'icon' &&
    accessories[0].name === 'PlusSmallOutline'
  ) {
    setData(container, 'nativeListAccountControl', 'createAddress');
  }
  let valueIndex = 0;
  accessories.forEach((accessory, slot) => {
    const element = primitives.accessory(row.key, accessory, slot);
    if (
      direction === 'vertical' &&
      element.classList.contains('ok-native-list-icon-button')
    ) {
      // Keep the icon hit targets from overlapping along the stack.
      element.style.marginBlock = '0px';
    }
    if (accessory.kind === 'value' || accessory.kind === 'valuePair') {
      tagSlot(element, valueIndex++ === 0 ? 'value' : 'valueSecondary');
    }
    container.appendChild(element);
  });
  parent.appendChild(container);
}
function createIdentityRow(
  document: Document,
  primitives: RowPrimitives,
  row: IdentityRow
): HTMLElement {
  const presentation = row.presentation;
  const body = createElement(
    document,
    'div',
    [
      'ok-native-list-row',
      'ok-native-list-standard',
      !presentation ? 'ok-native-list-identity-row' : '',
      presentation === 'networkSelector' ? 'ok-native-list-network-row' : '',
      presentation === 'walletSidebar' ? 'ok-native-list-wallet-row' : '',
      presentation === 'accountSelector' ? 'ok-native-list-account-row' : '',
    ]
      .filter(Boolean)
      .join(' ')
  );
  setData(
    body,
    'nativeListSelector',
    hasExplicitRowHeight(row) ? presentation : undefined
  );
  if (row.titleActionKey && row.titleActionOnHover) {
    setData(body, 'nativeListHoverAction', row.titleActionKey);
    markActionAnchorSource(body, 'leadingAction');
  }
  if (row.leadingAction) {
    const action = primitives.iconAction(
      row.leadingAction.name,
      row.leadingAction.actionKey,
      row.leadingAction.disabled,
      row.leadingAction.tintColor,
      row.leadingAction.accessibilityLabel
    );
    markActionAnchorSource(action, 'leadingAction');
    // ListItem.IconButton geometry, as on iOS and Android: the medium tertiary
    // frame overhangs its 24-point slot by 7 on each side.
    action.classList.add('ok-native-list-tertiary-icon');
    const glyph = createElement(
      document,
      'span',
      'ok-native-list-action-glyph'
    );
    glyph.dataset.nativeListAnchorGlyph = '';
    glyph.append(...action.childNodes);
    action.append(glyph);
    body.appendChild(action);
  }
  const visual = primitives.visual(
    row.leading,
    hasExplicitRowHeight(row) ? presentation : undefined
  );
  if (
    visual &&
    true &&
    hasExplicitRowHeight(row) &&
    row.presentation === 'walletSidebar' &&
    'fallbackIcon' in row.leading &&
    row.leading.fallbackIcon?.name === 'LockSolid'
  ) {
    // OneKey patch: hidden-wallet locks use WalletAvatar's full 40-point icon.
    const icon = visual.querySelector<SVGElement>(
      '.ok-native-list-visual-fallback svg'
    );
    if (icon) {
      icon.style.width = '40px';
      icon.style.height = '40px';
    }
    const fallback = visual.querySelector<HTMLElement>(
      '.ok-native-list-visual-fallback'
    );
    if (fallback) {
      fallback.style.borderRadius = '0';
      fallback.style.overflow = 'visible';
    }
  }
  if (
    visual &&
    true &&
    hasExplicitRowHeight(row) &&
    row.presentation === 'walletSidebar' &&
    'borderStyle' in row.leading &&
    row.leading.borderStyle === 'dashed'
  )
    visual.style.borderWidth = '1px';
  if (visual) body.appendChild(visual);
  const title = row.title;
  const subtitle = row.subtitle;
  const column = createTextColumn(
    document,
    title,
    subtitle,
    row.tertiary,
    row.tertiaryTone,
    presentation !== 'walletSidebar' ? row.badges : undefined,
    {
      title: 'title',
      subtitle: 'subtitle',
      tertiary: 'tertiary',
    }
  );
  {
    const titleElement = column.firstElementChild as HTMLElement;
    if (row.titleMatch?.length) {
      const textTarget =
        titleElement.querySelector<HTMLElement>('[data-nl-slot="title"]') ??
        titleElement;
      const firstText = textTarget.firstChild;
      if (firstText) firstText.remove();
      const fragment = document.createDocumentFragment();
      let offset = 0;
      row.titleMatch.forEach(({ start, end }) => {
        fragment.appendChild(
          document.createTextNode(row.title.slice(offset, start))
        );
        const match = createElement(
          document,
          'span',
          'ok-native-list-info',
          row.title.slice(start, end)
        );
        fragment.appendChild(match);
        offset = end;
      });
      fragment.appendChild(document.createTextNode(row.title.slice(offset)));
      textTarget.prepend(fragment);
    }
    // The runs replace the plain title, except where `title` itself is
    // highlighted or shown in the wallet sidebar.
    const hasTitleRuns =
      !!row.titleSegments?.length &&
      presentation !== 'walletSidebar' &&
      !row.titleMatch?.length;
    if (hasTitleRuns) {
      const textTarget =
        titleElement.querySelector<HTMLElement>('[data-nl-slot="title"]') ??
        titleElement;
      appendTitleRuns(document, textTarget, row);
    }
    if (row.subtitleSegments?.length) {
      column.querySelector('.ok-native-list-secondary')?.remove();
      const segments = createElement(
        document,
        'span',
        'ok-native-list-subtitle-segments'
      );
      row.subtitleSegments.forEach((segment) => {
        if (segment.separatorBefore)
          segments.appendChild(
            createElement(document, 'span', 'ok-native-list-subtitle-dot')
          );
        const text = createElement(
          document,
          'span',
          'ok-native-list-secondary',
          segment.text
        );
        tagSlot(text, 'subtitle');
        applyValueSegments(text, segment.textSegments, 14, 20, 400);
        setData(text, 'tone', segment.tone);
        text.style.color =
          segment.tone === 'disabled'
            ? 'var(--nl-disabled)'
            : segment.tone === 'caution'
            ? 'var(--nl-caution)'
            : toneColor(segment.tone, 'secondary');
        segments.appendChild(text);
      });
      column.insertBefore(segments, titleElement.nextSibling);
    }
    // Web-only. While the row is under the pointer its subtitle
    // gives way to a line of the row's own, as a Market table row's does.
    const hoverSubtitle = row.hoverSubtitle;
    const restingSubtitle = column.querySelector<HTMLElement>(
      ':scope > .ok-native-list-secondary'
    );
    if (hoverSubtitle && restingSubtitle) {
      const height = `${row.style?.subtitle?.lineHeight ?? 20}px`;
      const clip = createElement(
        document,
        'span',
        'ok-native-list-table-secondary ok-native-list-identity-hover-subtitle'
      );
      clip.style.height = height;
      const track = createElement(
        document,
        'span',
        'ok-native-list-table-secondary-track'
      );
      track.style.setProperty('--nl-table-secondary-height', height);
      restingSubtitle.replaceWith(clip);
      const line = createElement(document, 'span');
      Object.assign(line.style, {
        display: 'flex',
        alignItems: 'center',
        gap: '4px',
        height,
        minWidth: '0',
      });
      line.appendChild(
        tagSlot(
          createElement(
            document,
            'span',
            'ok-native-list-secondary',
            hoverSubtitle.text
          ),
          'subtitle'
        )
      );
      const images = hoverSubtitle.images ?? [];
      // The line's gap stands between the text and the logos, not
      // between one logo and the next.
      const logos = createElement(document, 'span');
      Object.assign(logos.style, {
        display: 'flex',
        alignItems: 'center',
        flexShrink: '0',
      });
      images.forEach((image, index) => {
        // Plain images: the row keeps one leading visual per body, which
        // these must not take the place of.
        const logo = document.createElement('img');
        logo.src = image.uri;
        logo.alt = '';
        logo.draggable = false;
        logo.onerror = () => {
          logo.style.visibility = 'hidden';
        };
        // The logos overlap and are ringed in the row's color, as Market's.
        Object.assign(logo.style, {
          width: '16px',
          height: '16px',
          flex: '0 0 16px',
          borderRadius: '50%',
          border: '1px solid var(--nl-row)',
          boxSizing: 'border-box',
          objectFit: 'cover',
          marginInlineEnd: index === images.length - 1 ? '0' : '-4px',
          zIndex: String(images.length - index),
        });
        logos.appendChild(logo);
      });
      if (images.length) line.appendChild(logos);
      track.append(restingSubtitle, line);
      clip.appendChild(track);
    }
    if (row.titleIcon || row.secondaryTitleIcon || row.titleImage) {
      const badgeLine = titleElement.querySelector<HTMLElement>(
        ':scope > .ok-native-list-badges'
      );
      const titleText = createElement(
        document,
        'span',
        'ok-native-list-identity-title-text'
      );
      while (titleElement.firstChild && titleElement.firstChild !== badgeLine)
        titleText.appendChild(titleElement.firstChild);
      titleElement.prepend(titleText);
      // The title slot tag moves with the text. `applyTextLayout` writes the
      // single-line clamp (`display: block`, nowrap, ellipsis) onto the slot
      // element; left on this container it would undo the flex row below and
      // leave the inline-flex glyph baseline-aligned above the title (OK-66402).
      if (titleElement.hasAttribute('data-nl-slot')) {
        titleElement.removeAttribute('data-nl-slot');
        tagSlot(titleText, 'title');
      }
      const icons = [row.titleIcon, row.secondaryTitleIcon]
        .filter((icon): icon is NonNullable<typeof icon> => icon !== undefined)
        .map((descriptor) => {
          const icon = primitives.iconAction(
            descriptor.name,
            undefined,
            undefined,
            descriptor.tintColor
          );
          icon.className = 'ok-native-list-identity-title-icon';
          if (descriptor.hoverActionKey) {
            setData(icon, 'nativeListHoverAction', descriptor.hoverActionKey);
            setData(icon, 'nativeListIconHelp', true);
            markActionAnchorSource(icon, 'leadingAction');
          }
          if (descriptor.accessibilityLabel)
            icon.setAttribute('aria-label', descriptor.accessibilityLabel);
          else icon.setAttribute('aria-hidden', 'true');
          return icon;
        });
      if (row.titleImage) {
        const descriptor = row.titleImage;
        const holder = createElement(
          document,
          'span',
          'ok-native-list-identity-title-image'
        );
        Object.assign(holder.style, {
          flex: `0 0 ${descriptor.image.width}px`,
          width: `${descriptor.image.width}px`,
          height: `${descriptor.image.height}px`,
          borderRadius: '50%',
          overflow: 'hidden',
        });
        const image = primitives.thumbnail(descriptor.image);
        if (image) {
          Object.assign(image.style, {
            width: '100%',
            height: '100%',
            borderRadius: 'inherit',
            objectFit:
              descriptor.image.contentFit === 'center'
                ? 'none'
                : descriptor.image.contentFit ?? 'cover',
          });
          image.setAttribute('alt', '');
          holder.appendChild(image);
        }
        if (descriptor.hoverActionKey) {
          setData(holder, 'nativeListHoverAction', descriptor.hoverActionKey);
          setData(holder, 'nativeListIconHelp', true);
          markActionAnchorSource(holder, 'leadingAction');
        }
        if (descriptor.accessibilityLabel) {
          holder.setAttribute('role', 'img');
          holder.setAttribute('aria-label', descriptor.accessibilityLabel);
        } else holder.setAttribute('aria-hidden', 'true');
        icons.push(holder);
      }
      titleText.after(...icons);
      titleElement.style.display = 'flex';
      titleElement.style.alignItems = 'center';
      titleElement.style.gap = '4px';
    }
    if (row.titleSuffixes?.length) {
      const badges = titleElement.querySelector(
        ':scope > .ok-native-list-badges'
      );
      let titleText = titleElement.querySelector<HTMLElement>(
        ':scope > .ok-native-list-identity-title-text, :scope > [data-nl-slot="title"]'
      );
      if (!titleText) {
        titleText = tagSlot(
          createElement(document, 'span', 'ok-native-list-identity-title-text'),
          'title'
        );
        while (titleElement.firstChild && titleElement.firstChild !== badges)
          titleText.appendChild(titleElement.firstChild);
        titleElement.prepend(titleText);
        titleElement.removeAttribute('data-nl-slot');
      } else if (titleElement.hasAttribute('data-nl-slot')) {
        titleElement.removeAttribute('data-nl-slot');
        tagSlot(titleText, 'title');
      }
      titleElement.style.display = 'flex';
      titleElement.style.alignItems = 'center';
      titleText.style.flex = '0 1 auto';
      titleText.style.minWidth = 'min(80px, 100%)';
      titleText.style.overflow = 'hidden';
      titleText.style.textOverflow = 'ellipsis';
      titleText.style.whiteSpace = 'nowrap';
      row.titleSuffixes.forEach((suffix) => {
        const label = createElement(
          document,
          'span',
          'ok-native-list-identity-title-suffix',
          suffix.text
        );
        label.style.flex = '0 1 auto';
        label.style.minWidth = '0';
        label.style.marginInlineStart =
          row.titleIcon || row.secondaryTitleIcon || row.titleImage
            ? '4px'
            : '8px';
        label.style.maxWidth =
          suffix.maxWidth === undefined ? '' : `${suffix.maxWidth}px`;
        label.style.overflow = 'hidden';
        label.style.textOverflow = 'ellipsis';
        label.style.whiteSpace = 'nowrap';
        label.style.fontSize = '12px';
        label.style.lineHeight = '16px';
        label.style.fontWeight = '400';
        label.style.fontFamily = 'var(--nl-font-regular)';
        label.style.color =
          suffix.tone === 'disabled'
            ? 'var(--nl-disabled)'
            : 'var(--nl-secondary)';
        titleElement.insertBefore(label, badges);
      });
    }
    if (
      row.badges?.length &&
      !row.titleIcon &&
      !row.secondaryTitleIcon &&
      !row.titleImage
    ) {
      const titleText = titleElement.querySelector<HTMLElement>(
        ':scope > [data-nl-slot="title"]'
      );
      const badges = titleElement.querySelector<HTMLElement>(
        ':scope > .ok-native-list-badges'
      );
      titleElement.style.display = 'flex';
      titleElement.style.alignItems = 'center';
      if (titleText) {
        titleText.style.flex = '0 1 auto';
        titleText.style.minWidth = row.titleSuffixes?.length
          ? 'min(80px, 100%)'
          : '0';
      }
      if (badges) {
        badges.style.flex = '0 1 auto';
        badges.style.minWidth = '0';
      }
    }
    if (hasTitleRuns) {
      // The runs fill what the title line leaves, so a ratio is a share of
      // that width and title accessories sit at the line's end.
      const runs = titleElement.querySelector<HTMLElement>(
        '.ok-native-list-identity-title-runs'
      );
      for (
        let node = runs?.parentElement;
        node && node !== titleElement;
        node = node.parentElement
      ) {
        node.style.display = 'flex';
        node.style.flex = '1 1 auto';
        node.style.minWidth = '0';
      }
      titleElement.style.display = 'flex';
      titleElement.style.alignItems = 'center';
    }
    if (row.titleLeadingIcon && presentation !== 'walletSidebar') {
      const descriptor = row.titleLeadingIcon;
      if (titleElement.hasAttribute('data-nl-slot')) {
        // Keep the glyph out of the title slot that text styles apply to.
        const titleText = tagSlot(
          createElement(document, 'span', 'ok-native-list-identity-title-text'),
          'title'
        );
        while (titleElement.firstChild)
          titleText.appendChild(titleElement.firstChild);
        if (hasTitleRuns) {
          titleText.style.display = 'flex';
          // Created after the loop above gave the runs' ancestors their share:
          // without it a ratio would be a share of the text's own width.
          titleText.style.flex = '1 1 auto';
          titleText.style.minWidth = '0';
        }
        titleElement.removeAttribute('data-nl-slot');
        titleElement.appendChild(titleText);
      }
      // A label makes the passive glyph an image with that name.
      const icon = primitives.iconAction(
        descriptor.name,
        undefined,
        undefined,
        descriptor.tintColor,
        descriptor.accessibilityLabel
      );
      icon.className = 'ok-native-list-identity-title-leading-icon';
      if (!descriptor.accessibilityLabel)
        icon.setAttribute('aria-hidden', 'true');
      // The slot is 16px. Host artwork comes at 24px, and a name without
      // artwork leaves the slot empty rather than a text glyph.
      const artwork = icon.querySelector('svg');
      if (artwork) {
        artwork.setAttribute('width', '16');
        artwork.setAttribute('height', '16');
      } else icon.textContent = '';
      titleElement.style.display = 'flex';
      titleElement.style.alignItems = 'center';
      // 6px to the title, whatever gap the title line already has.
      const lineGap = Number.parseFloat(titleElement.style.gap || '0') || 0;
      icon.style.marginInlineEnd = `${Math.max(0, 6 - lineGap)}px`;
      titleElement.prepend(icon);
    }
    if (presentation === 'walletSidebar' && row.badges?.length) {
      const badges = createElement(
        document,
        'span',
        'ok-native-list-wallet-badges'
      );
      row.badges.forEach((badge) =>
        badges.appendChild(createBadge(document, badge))
      );
      column.appendChild(badges);
    }
    for (const key of ['title', 'subtitle'] as const) {
      if (key === 'title' && hasTitleRuns) continue;
      const lines = row.style?.[key]?.lines ?? row[`${key}Lines`];
      if (lines !== undefined)
        column
          .querySelectorAll<HTMLElement>(`[data-nl-slot="${key}"]`)
          .forEach((text) => {
            applyTextLayout(
              text,
              lines === 0 ? {} : { lines },
              lines === 0 ? 0 : undefined
            );
            if (key === 'subtitle')
              text.style.overflowWrap = lines === 1 ? '' : 'anywhere';
          });
    }
  }
  body.appendChild(column);
  appendAccessories(body, document, primitives, row, row.trailing);
  return body;
}
const ROW_BOX_STYLE_KEYS: ReadonlySet<string> = new Set([
  'container',
  'horizontalPadding',
  'verticalPadding',
  'leadingGap',
  'lineGap',
  'titleBadgeGap',
  'trailingGap',
  'trailingDirection',
  'leadingInset',
  'leadingActionSize',
  'image',
]);
function applyIdentityStyle(body: HTMLElement, row: IdentityRow) {
  const style = (row as { style?: Record<string, unknown> }).style;
  if (!style) return;
  const box = style as RowBoxStyle;
  if (box.horizontalPadding !== undefined)
    body.style.paddingInline = String(box.horizontalPadding) + 'px';
  if (box.verticalPadding !== undefined)
    body.style.paddingBlock = String(box.verticalPadding) + 'px';
  const vertical =
    row.type === 'identity' && row.presentation === 'walletSidebar';
  const leading = body.querySelector<HTMLElement>(
    ':scope > .ok-native-list-visual, :scope > .ok-native-list-stacked'
  );
  if (row.style?.leadingContentMaxWidthRatio !== undefined && !vertical) {
    const column = body.querySelector<HTMLElement>(
      ':scope > .ok-native-list-flex'
    );
    const trailing = body.querySelector<HTMLElement>(
      ':scope > .ok-native-list-accessories'
    );
    const visualWidth = leading
      ? row.style.image?.width ??
        (row.presentation === 'accountSelector' ||
        row.presentation === 'networkSelector'
          ? 32
          : 40)
      : 0;
    const gap = leading ? row.style.leadingGap ?? 12 : 0;
    if (column) {
      column.style.flex = '0 1 auto';
      column.style.maxWidth = `calc(${
        row.style.leadingContentMaxWidthRatio * 100
      }% - ${visualWidth + gap}px)`;
    }
    if (trailing) trailing.style.marginInlineStart = 'auto';
  }
  const defaultGap =
    body.style.gap ||
    (row.type === 'identity' && row.presentation === 'walletSidebar'
      ? '4px'
      : row.type === 'identity' && row.presentation === 'accountSelector'
      ? '8px'
      : '12px');
  // The tertiary frame overhangs the glyph by 7 on each side, as it does
  // at the list's own icon size.
  const leadingActionSize = style.leadingActionSize;
  const leadingAction = body.querySelector<HTMLElement>(
    ':scope > [data-native-list-anchor-source="leadingAction"]'
  );
  if (typeof leadingActionSize === 'number' && leadingAction) {
    const frame = String(leadingActionSize + 14) + 'px';
    const glyph = String(leadingActionSize) + 'px';
    leadingAction.style.flex = '0 0 ' + frame;
    leadingAction.style.width = frame;
    leadingAction.style.height = frame;
    leadingAction
      .querySelectorAll<HTMLElement | SVGElement>(
        '.ok-native-list-action-glyph, svg'
      )
      .forEach((part) => {
        part.style.width = glyph;
        part.style.height = glyph;
      });
  }
  const leadingInset = style.leadingInset;
  if (typeof leadingInset === 'number' && leadingInset > 0 && !vertical) {
    const inset = body.ownerDocument.createElement('span');
    inset.setAttribute('aria-hidden', 'true');
    inset.style.flex = '0 0 ' + String(leadingInset) + 'px';
    inset.style.marginInlineEnd = 'calc(0px - ' + defaultGap + ')';
    body.prepend(inset);
  }
  if (box.lineGap !== undefined) {
    const targets = body.querySelectorAll<HTMLElement>(
      ':scope > .ok-native-list-flex'
    );
    targets.forEach((column) => {
      column.style.rowGap = String(box.lineGap) + 'px';
    });
  }
  if (leading && box.leadingGap !== undefined) {
    const gap = 'calc(' + String(box.leadingGap) + 'px - ' + defaultGap + ')';
    if (vertical) leading.style.marginBottom = gap;
    else leading.style.marginInlineEnd = gap;
  }
  if (box.titleBadgeGap !== undefined) {
    const gap = String(box.titleBadgeGap) + 'px';
    body
      .querySelectorAll<HTMLElement>(
        '.ok-native-list-badges, .ok-native-list-wallet-badges'
      )
      .forEach((badges) => {
        if (badges.classList.contains('ok-native-list-wallet-badges'))
          badges.style.marginTop =
            box.lineGap === undefined
              ? gap
              : 'calc(' + gap + ' - ' + String(box.lineGap) + 'px)';
        else badges.style.marginInlineStart = gap;
      });
  }
  if (box.trailingGap !== undefined) {
    const gap = String(box.trailingGap) + 'px';
    // The accessory row only. A value pair is one accessory whose two lines
    // are a flex column, so a gap there would push the lines apart.
    body
      .querySelectorAll<HTMLElement>('.ok-native-list-accessories')
      .forEach((trailing) => {
        trailing.style.gap = gap;
      });
  }
  if (leading && box.image) {
    const image = box.image;
    if (image.width !== undefined) {
      leading.style.width = String(image.width) + 'px';
      if (!vertical) leading.style.flexBasis = String(image.width) + 'px';
    }
    if (image.height !== undefined)
      leading.style.height = String(image.height) + 'px';
    const radius =
      image.cornerRadius !== undefined
        ? String(image.cornerRadius) + 'px'
        : image.shape === 'circle'
        ? '50%'
        : image.shape === 'square'
        ? '0px'
        : image.shape === 'rounded'
        ? '10px'
        : undefined;
    if (radius !== undefined) {
      leading.style.setProperty('border-radius', radius, 'important');
      // Clip the bitmap itself; decorations may extend beyond the visual slot.
      leading.style.overflow = leading.matches('img') ? 'hidden' : 'visible';
    }
    const images = leading.matches('img')
      ? [leading]
      : leading.querySelectorAll<HTMLElement>(
          ':scope > img:not(.ok-native-list-visual-corner), :scope > .ok-native-list-visual-fallback:not(.ok-native-list-visual-corner)'
        );
    images.forEach((bitmap) => {
      if (bitmap !== leading) {
        if (image.width !== undefined) bitmap.style.width = '100%';
        if (image.height !== undefined) bitmap.style.height = '100%';
      }
      if (radius !== undefined) bitmap.style.borderRadius = radius;
      if (image.contentFit !== undefined)
        bitmap.style.objectFit =
          image.contentFit === 'center' ? 'none' : image.contentFit;
    });
  }
  Object.keys(style).forEach((key) => {
    if (ROW_BOX_STYLE_KEYS.has(key)) return;
    const slotStyle = style[key] as NativeListTextStyle | undefined;
    if (!slotStyle) return;
    body
      .querySelectorAll<HTMLElement>('[data-nl-slot="' + key + '"]')
      .forEach((element) => {
        if (
          key === 'title' &&
          element.querySelector('.ok-native-list-identity-title-runs')
        )
          applyTitleStyleToRuns(element, slotStyle);
        else applyTextStyleToSlot(element, slotStyle);
      });
  });
}
// With runs, `style.title` only sets what a run inherits: a run that names its
// tone or weight keeps it, and the runs stay on one line whatever `lines` says.
function applyTitleStyleToRuns(
  slot: HTMLElement,
  style: NativeListTextStyle
): void {
  if (style.fontSize !== undefined)
    slot.style.fontSize = String(style.fontSize) + 'px';
  if (style.lineHeight !== undefined)
    slot.style.lineHeight = String(style.lineHeight) + 'px';
  if (style.fontWeight !== undefined)
    applyTextWeight(slot, String(fontWeight(style.fontWeight, 400)));
  if (style.color !== undefined) slot.style.color = style.color;
  if (style.tabularNumbers !== undefined)
    slot.style.fontVariantNumeric = style.tabularNumbers
      ? 'tabular-nums'
      : 'proportional-nums';
  if (style.letterSpacing !== undefined)
    slot.style.letterSpacing = String(style.letterSpacing) + 'px';
  // Paint only, as for a plain title: the line keeps its place in the layout.
  if (style.offsetY !== undefined) {
    const runs = slot.querySelector<HTMLElement>(
      '.ok-native-list-identity-title-runs'
    );
    if (runs) runs.style.transform = `translateY(${style.offsetY}px)`;
  }
}
type Views = {
  visual?: {
    key: string;
    node: HTMLElement;
    defaults: RowVisualStyle;
  };
  titleImage?: { key: string; node: HTMLElement };
  primitives: RowPrimitives;
};
const views = new WeakMap<HTMLElement, Views>();
function bind(body: HTMLElement, row: IdentityRow, primitives: RowPrimitives) {
  const v = views.get(body)!;
  v.primitives = primitives;
  let used = false;
  let usedTitleImage = false;
  const next = createIdentityRow(
    body.ownerDocument,
    {
      ...primitives,
      thumbnail: (source) => {
        usedTitleImage = true;
        const key = JSON.stringify([row.key, source]);
        if (v.titleImage?.key !== key) {
          if (v.titleImage) primitives.dispose(v.titleImage.node);
          const node = primitives.thumbnail(source);
          v.titleImage = node ? { key, node } : undefined;
        }
        return v.titleImage?.node;
      },
      visual: (source, presentation) => {
        used = true;
        const key = JSON.stringify([row.key, source, presentation]);
        if (v.visual?.key !== key) {
          if (v.visual) primitives.dispose(v.visual.node);
          const node = primitives.visual(source, presentation);
          if (!node) {
            v.visual = undefined;
            return;
          }
          v.visual = {
            key,
            node,
            defaults: new RowVisualStyle(node),
          };
        }
        v.visual.defaults.restore();
        return v.visual.node;
      },
    },
    row
  );
  if (!used && v.visual) {
    primitives.dispose(v.visual.node);
    v.visual = undefined;
  }
  if (!usedTitleImage && v.titleImage) {
    primitives.dispose(v.titleImage.node);
    v.titleImage = undefined;
  }
  body.replaceChildren(...Array.from(next.childNodes));
  body.className = next.className;
  body.style.cssText = next.style.cssText;
  if (
    row.presentation &&
    ['accountSelector', 'networkSelector', 'walletSidebar'].includes(
      row.presentation
    )
  )
    applyTabularNumbers(body);
  for (const name of body.getAttributeNames())
    if (name.startsWith('data-') && name !== 'data-nl-renderer')
      body.removeAttribute(name);
  for (const name of next.getAttributeNames())
    if (name.startsWith('data-'))
      body.setAttribute(name, next.getAttribute(name)!);
  if (row.type === 'identity' && hasExplicitRowHeight(row)) {
    const title = body.querySelector<HTMLElement>('.ok-native-list-title');
    if (row.presentation === 'accountSelector') {
      body.style.gap = '12px';
      body.style.borderRadius = '12px';
      if ('shape' in row.leading && row.leading.shape === 'rounded') {
        const visual = body.querySelector<HTMLElement>(
          '.ok-native-list-visual'
        );
        if (visual) visual.style.borderRadius = '8px';
      }
      if (title) title.style.lineHeight = '24px';
    }
    if (row.presentation === 'networkSelector') {
      body.style.borderRadius = '12px';
      const visual = body.querySelector<HTMLElement>('.ok-native-list-visual');
      if (visual) {
        visual.style.width = '32px';
        visual.style.height = '32px';
        visual.style.flexBasis = '32px';
      }
      if (
        row.leading.kind === 'network' &&
        !row.leading.image &&
        !row.leading.fallbackIcon &&
        row.leading.fallbackText
      ) {
        const fallback = visual?.querySelector<HTMLElement>(
          '.ok-native-list-visual-fallback'
        );
        if (fallback) {
          fallback.style.fontSize = '19px';
          fallback.style.lineHeight = '27px';
          applyTextWeight(fallback, '600');
          fallback.style.color = 'var(--nl-inverse-text)';
        }
      }
      visual
        ?.querySelectorAll<HTMLElement>('.ok-native-list-visual-main')
        .forEach((image) => {
          image.style.width = '32px';
          image.style.height = '32px';
        });
      if (title) {
        title.style.fontSize = '16px';
        title.style.lineHeight = '24px';
        applyTextWeight(title, '500');
      }
      body
        .querySelectorAll<HTMLElement>('.ok-native-list-accessory')
        .forEach((value) => {
          value.style.fontSize = '16px';
          value.style.lineHeight = '24px';
          applyTextWeight(value, '500');
        });
    }
  }

  applyIdentityStyle(body, row);
  body.style.height =
    row.contentHeight === 'auto' && !hasExplicitRowHeight(row)
      ? 'auto'
      : '100%';
}
function create(
  document: Document,
  row: IdentityRow,
  primitives: RowPrimitives
) {
  const body = document.createElement('div');
  body.dataset.nlRenderer = 'identity';
  views.set(body, { primitives });
  bind(body, row, primitives);
  return body;
}
function recycle(body: HTMLElement) {
  const v = views.get(body);
  if (v?.visual) v.primitives.dispose(v.visual.node);
  if (v?.titleImage) v.primitives.dispose(v.titleImage.node);
  if (v) {
    v.visual = undefined;
    v.titleImage = undefined;
  }
  body.replaceChildren();
}
export const identityRowRenderer = {
  key: 'identity' as const,
  create,
  bind,
  recycle,
  appliesSizePreset: (row: IdentityRow) => !row.presentation,
  measure: (row: IdentityRow, _width: number) =>
    row.presentation === 'walletSidebar'
      ? 68 + (row.badges?.length ? 24 : 0)
      : row.presentation === 'networkSelector'
      ? 47
      : row.presentation === 'accountSelector'
      ? 58
      : row.tertiary
      ? 72
      : row.subtitle
      ? 60
      : 56,
  measureRendered: (
    body: HTMLElement,
    row: IdentityRow
  ): number | undefined => {
    if (row.contentHeight !== 'auto' || hasExplicitRowHeight(row))
      return undefined;
    const height = body.offsetHeight;
    return height > 0 ? height : undefined;
  },
};
