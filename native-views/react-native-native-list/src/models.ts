export type NativeListLayout = 'linear' | 'sectioned' | 'grid' | 'table';
export type NativeListOrientation = 'vertical' | 'horizontal';
export type RowSize = 'small' | 'medium' | 'large';
export type RowDensity = 'dense' | 'regular';
export type GroupPosition = 'first' | 'middle' | 'last' | 'single';
export type CheckboxState = 'checked' | 'unchecked' | 'indeterminate';
export type SelectionMode = 'none' | 'single' | 'multiple';
export type TextTone = 'primary' | 'secondary' | 'positive' | 'negative';

export type ImageContentFit = 'cover' | 'contain' | 'fill' | 'center';
export type ImageCachePolicy = 'memory-disk' | 'memory' | 'disk' | 'none';
export type ImageLoadingStrategy = 'static' | 'skeleton' | 'none';

export type ImageSource = Readonly<{
  uri: string;
  width: number;
  height: number;
  headers?: Readonly<Record<string, string>>;
  contentFit?: ImageContentFit;
  cachePolicy?: ImageCachePolicy;
  autoplay?: boolean;
  optimizeTos?: boolean;
  overscan?: number;
  /** Defaults to `none` in NativeList; use `static` or `skeleton` to opt into loading UI. */
  loadingStrategy?: ImageLoadingStrategy;
  // OneKey patch: fallbackUri is Web-only; retryTimes opts all platforms into terminal retries.
  fallbackUri?: string;
  /** Web-only ordered continuation; retries each source before advancing. */
  fallbackUris?: readonly string[];
  retryTimes?: number;
}>;

export type BadgeModel = Readonly<{
  key: string;
  text: string;
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
}>;

/**
 * Named typography steps, shared with the application's design scale. Resolved
 * to fontSize/lineHeight/fontWeight in JavaScript before the snapshot is
 * serialized, so no native renderer needs to know the vocabulary.
 * See docs/STYLE_SPEC.md §3.2.
 */
export type NativeListTypographyToken =
  | '$headingXl'
  | '$headingLg'
  | '$headingMd'
  | '$headingSm'
  | '$headingXs'
  | '$bodyLg'
  | '$bodyMd'
  | '$bodySm'
  | '$bodyXs';

export type NativeListTextStyle = Readonly<{
  token?: NativeListTypographyToken;
  fontSize?: number;
  fontWeight?: 'regular' | 'medium' | 'semibold' | 'bold';
  color?: string;
  lineHeight?: number;
  /** Maximum visible lines; does not reserve empty lines or enlarge the row. */
  lines?: 1 | 2 | 3;
  truncate?: 'tail' | 'clip';
  alignment?: 'start' | 'center' | 'end';
  verticalAlignment?: 'top' | 'center' | 'bottom';
  /** Optical translation in logical units; does not affect layout. */
  offsetY?: number;
  /** Extra spacing between glyphs in logical units. An explicit 0 turns off the platform's pair kerning on iOS, matching React Native `letterSpacing: 0`. */
  letterSpacing?: number;
  /** Equal-width (tabular) digits, matching the App's `SizableText` default. Omission keeps each template's current digits. */
  tabularNumbers?: boolean;
}>;

/** Retained alias: Market shipped this name before the style surface was shared. */
export type MarketTextStyle = NativeListTextStyle;

export type NativeListImageStyle = Readonly<{
  width?: number;
  height?: number;
  shape?: 'circle' | 'rounded' | 'square';
  cornerRadius?: number;
  contentFit?: ImageContentFit;
}>;

export type MarketImageStyle = NativeListImageStyle;

export type NativeListRowContainerStyle = Readonly<{
  /** Explicit row height in logical units; overrides RowBase.height. */
  height?: number;
  backgroundColor?: string;
  opacity?: number;
  cornerRadius?: number;
  borderWidth?: number;
  borderColor?: string;
  contentVerticalAlignment?: 'top' | 'center' | 'bottom';
}>;

/** Local box vocabulary. Each template exposes only parameters for its own slots. */
export type RowBoxStyle = Readonly<{
  container?: NativeListRowContainerStyle;
  horizontalPadding?: number;
  verticalPadding?: number;
  leadingGap?: number;
  /** Space between adjacent cells in a bounded table. */
  columnGap?: number;
  /** Gap between the template's text rows. Omission preserves its default. */
  lineGap?: number;
  titleBadgeGap?: number;
  trailingGap?: number;
  image?: NativeListImageStyle;
}>;

/** Template-owned slots determine which local box parameters exist, on every platform. */
export const ROW_BOX_STYLE_KEYS_BY_TYPE = {
  identity: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'titleBadgeGap',
    'trailingGap',
    'image',
  ],
  walletGroup: ['horizontalPadding', 'verticalPadding'],
  rail: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'titleBadgeGap',
    'trailingGap',
    'image',
  ],
  activity: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'titleBadgeGap',
    'trailingGap',
    'image',
  ],
  message: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'image',
  ],
  dataRow: [
    'columnGap',
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'titleBadgeGap',
    'image',
  ],
  market: [
    'columnGap',
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'titleBadgeGap',
    'trailingGap',
    'image',
  ],
  mediaTile: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'image',
  ],
  metricCard: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'lineGap',
    'image',
  ],
  sectionHeader: [
    'horizontalPadding',
    'verticalPadding',
    'lineGap',
    'trailingGap',
  ],
  action: [
    'horizontalPadding',
    'verticalPadding',
    'leadingGap',
    'trailingGap',
    'image',
  ],
  buttonGroup: [],
  system: ['horizontalPadding', 'verticalPadding', 'lineGap'],
} as const;

type TemplateBoxStyle<T extends keyof typeof ROW_BOX_STYLE_KEYS_BY_TYPE> = Pick<
  RowBoxStyle,
  (typeof ROW_BOX_STYLE_KEYS_BY_TYPE)[T][number] | 'container'
>;

/**
 * A style key names the model field it modifies, never the view that carries
 * it. Each template renderer owns its views and maps the key to whichever view
 * renders that field (for example metricCard `value` is its large number), so
 * the same key name keeps one meaning across platforms. See docs/STYLE_SPEC.md §4.
 */
export type IdentityRowStyle = TemplateBoxStyle<'identity'> &
  Readonly<{
    leadingContentMaxWidthRatio?: number;
    trailingDirection?: 'horizontal' | 'vertical';
    /** Web-only inset before the row's first slot, for a row nested under another. */
    leadingInset?: number;
    /** Web-only size of the row's leading action glyph, for one smaller than a list icon. */
    leadingActionSize?: number;
    title?: NativeListTextStyle;
    subtitle?: NativeListTextStyle;
    tertiary?: NativeListTextStyle;
    badge?: NativeListTextStyle;
    value?: NativeListTextStyle;
    valueSecondary?: NativeListTextStyle;
  }>;

export type WalletGroupRowStyle = TemplateBoxStyle<'walletGroup'>;

export type RailRowStyle = TemplateBoxStyle<'rail'> &
  Readonly<{
    title?: NativeListTextStyle;
    badge?: NativeListTextStyle;
    status?: NativeListTextStyle;
  }>;

export type ActivityRowStyle = TemplateBoxStyle<'activity'> &
  Readonly<{
    title?: NativeListTextStyle;
    description?: NativeListTextStyle;
    status?: NativeListTextStyle;
    primaryAmount?: NativeListTextStyle;
    secondaryAmount?: NativeListTextStyle;
  }>;

export type MessageRowStyle = TemplateBoxStyle<'message'> &
  Readonly<{
    title?: NativeListTextStyle;
    body?: NativeListTextStyle;
    time?: NativeListTextStyle;
  }>;

export type DataRowStyle = TemplateBoxStyle<'dataRow'> &
  Readonly<{
    columns?: NativeListTextStyle;
    columnSecondary?: NativeListTextStyle;
    index?: NativeListTextStyle;
  }>;

export type MarketRowStyle = TemplateBoxStyle<'market'> &
  Readonly<{
    /** OneKey patch: keep badges next to the intrinsic title width. */
    titleBadgeLayout?: 'inline';
    /** OneKey patch: preserve separate Market content and subtitle insets. */
    contentTrailingGap?: number;
    subtitleTrailingPadding?: number;
    title?: NativeListTextStyle;
    subtitle?: NativeListTextStyle;
    price?: NativeListTextStyle;
    change?: NativeListTextStyle;
    changeWidth?: number;
    changeHeight?: number;
    changeCornerRadius?: number;
  }>;

export type MediaTileRowStyle = TemplateBoxStyle<'mediaTile'> &
  Readonly<{
    title?: NativeListTextStyle;
    subtitle?: NativeListTextStyle;
    badge?: NativeListTextStyle;
  }>;

export type MetricCardRowStyle = TemplateBoxStyle<'metricCard'> &
  Readonly<{
    /** Standard-card label or composite-card heading. */
    title?: NativeListTextStyle;
    /** Large number in the standard template; absent in composite variants. */
    value?: NativeListTextStyle;
    subtitle?: NativeListTextStyle;
    trend?: NativeListTextStyle;
  }>;

export type SectionHeaderRowStyle = TemplateBoxStyle<'sectionHeader'> &
  Readonly<{
    title?: NativeListTextStyle;
    subtitle?: NativeListTextStyle;
    value?: NativeListTextStyle;
    valuePlacement?: 'afterTitle';
    titleDecoration?: 'none' | 'dashed';
  }>;

export type RowTextHelp = Readonly<{
  actionKey: string;
  presentation: 'tooltip' | 'popover';
  underline?: 'dashed';
}>;

export type ActionRowStyle = TemplateBoxStyle<'action'> &
  Readonly<{
    title?: NativeListTextStyle;
    value?: NativeListTextStyle;
  }>;

export type SystemRowStyle = TemplateBoxStyle<'system'> &
  Readonly<{
    title?: NativeListTextStyle;
    message?: NativeListTextStyle;
    /**
     * Retry button text. Web draws a retry button only for the Market retry;
     * a non-Market Web retry is message-only, so this has no target there.
     */
    actionText?: NativeListTextStyle;
  }>;

export type MarketBadgeModel = Readonly<{
  key: string;
  text?: string;
  /** Icon name from the host icon registry, or the legacy `'verified'` alias. */
  iconName?: string;
  /** Optional tint color (#RRGGBB or #RRGGBBAA) for `iconName`; falls back to `textColor`, then `tone`. */
  tintColor?: string;
  /** Optional square icon size in logical units (1...64) for `iconName`. */
  iconSize?: number;
  icon?: ImageSource;
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  textColor?: string;
  backgroundColor?: string;
  actionKey?: string;
  accessibilityLabel?: string;
  /** OneKey patch: optional Market badge metrics; legacy native defaults remain unchanged. */
  style?: Readonly<{
    fontSize?: number;
    fontWeight?: MarketTextStyle['fontWeight'];
    lineHeight?: number;
    height?: number;
    horizontalPadding?: number;
  }>;
}>;

export type MarketChangeModel = Readonly<{
  text: string;
  textSegments?: readonly ValueTextSegment[];
  tone: 'positive' | 'negative' | 'neutral';
  textColor?: string;
  backgroundColor?: string;
}>;

// OneKey patch: keep selector decoration and text data serializable.
export type SelectorTextSegment = Readonly<{
  text: string;
  textSegments?: readonly ValueTextSegment[];
  tone?: TextTone | 'disabled' | 'caution';
  separatorBefore?: boolean;
}>;
export type VisualOverlay = Readonly<{
  position: 'topLeft' | 'bottomRight';
  size?: number;
  width?: number;
  height?: number;
  padding?: number;
  offset?: number;
  offsetX?: number;
  offsetY?: number;
  image?: ImageSource;
  fallbackIcon?: Readonly<{ name: string; tintColor?: string }>;
  name?: string;
  text?: string;
  fontWeight?: NativeListTextStyle['fontWeight'];
  tintColor?: string;
  backgroundColor?: string;
}>;

type VisualWithImage = Readonly<{
  fallbackIcon?: Readonly<{
    name: string;
    tintColor?: string;
    size?: number;
    backgroundColor?: string;
  }>;
  overlays?: readonly VisualOverlay[];
  borderStyle?: 'dashed';
  borderColor?: string;
  /** Solid border width in logical units (0 < width <= 4); defaults to 1. Use the host's hairline width for a hairline. */
  borderWidth?: number;
  image?: ImageSource;
  fallbackText?: string;
  fallbackTextColor?: string;
  /** font size of a letter fallback (e.g. a token symbol's first letter). */
  fallbackTextSize?: number;
  /** Web-only background behind a letter fallback; defaults to theme.imageFallbackBackground. */
  fallbackTextBackgroundColor?: string;
  backgroundColor?: string;
  shape?: 'circle' | 'rounded' | 'square';
  cornerIcon?: Readonly<{
    name: string;
    tintColor?: string;
    backgroundColor?: string;
  }>;
}>;

export type LeadingVisual =
  | (VisualWithImage & Readonly<{ kind: 'token'; networkImage?: ImageSource }>)
  | (VisualWithImage & Readonly<{ kind: 'account' }>)
  | (VisualWithImage & Readonly<{ kind: 'wallet' }>)
  | (VisualWithImage & Readonly<{ kind: 'network' }>)
  | Readonly<{
      kind: 'image';
      image: ImageSource;
      shape?: 'circle' | 'rounded' | 'square';
    }>
  | Readonly<{
      kind: 'icon';
      name: string;
      tintColor?: string;
      backgroundColor?: string;
    }>
  | Readonly<{
      kind: 'stackedImages';
      images:
        | readonly [ImageSource, ImageSource]
        | readonly [ImageSource, ImageSource, ImageSource];
    }>;

export type SelectionTarget =
  | Readonly<{ scope: 'row' }>
  | Readonly<{ scope: 'section'; sectionKey: string }>
  | Readonly<{ scope: 'list' }>;

// OneKey patch: preserve compact very-small-balance digit runs.
export type ValueTextSegment = Readonly<{ text: string; style?: 'subscript' }>;

export type TrailingAccessory =
  | Readonly<{
      kind: 'value';
      text: string;
      secondary?: boolean;
      textSegments?: readonly ValueTextSegment[];
    }>
  | Readonly<{
      kind: 'valuePair';
      primary: string;
      secondary: string;
      primaryFontWeight?: 'medium';
      primaryHelp?: RowTextHelp;
      primaryTextSegments?: readonly ValueTextSegment[];
      secondaryTextSegments?: readonly ValueTextSegment[];
      primaryTone?: TextTone;
      secondaryTone?: TextTone;
    }>
  | Readonly<{
      kind: 'button';
      label: string;
      actionKey: string;
      disabled?: boolean;
      /** Web-only help anchor; the consumer owns tooltip content. */
      hoverActionKey?: string;
      testID?: string;
      accessibilityLabel?: string;
      textColor?: string;
      backgroundColor?: string;
      pressedBackgroundColor?: string;
      hoverBackgroundColor?: string;
      focusRingColor?: string;
    }>
  | Readonly<{
      kind: 'checkbox';
      state: CheckboxState;
      disabled?: boolean;
      loading?: boolean;
      target?: SelectionTarget;
      actionKey?: string;
    }>
  | Readonly<{
      kind: 'radio';
      checked: boolean;
      disabled?: boolean;
      actionKey?: string;
    }>
  | Readonly<{
      kind: 'switch';
      value: boolean;
      disabled?: boolean;
      actionKey: string;
    }>
  | Readonly<{ kind: 'chevron'; actionKey?: string }>
  | Readonly<{ kind: 'menu'; actionKey: string }>
  | Readonly<{ kind: 'drag'; actionKey?: string }>
  | Readonly<{
      kind: 'icon';
      name: string;
      tintColor?: string;
      buttonStyle?: 'tertiary';
      disabled?: boolean;
      actionKey?: string;
      testID?: string;
      hoverActionKey?: string;
      accessibilityLabel?: string;
    }>
  | Readonly<{ kind: 'spinner' }>
  | Readonly<{ kind: 'progress'; value: number }>
  /** Display-only 12/16 medium chip with 2/8 padding and radius 4; colors default to strongBackground / secondaryText. */
  | Readonly<{
      kind: 'badge';
      text: string;
      textColor?: string;
      backgroundColor?: string;
    }>;

export type FooterAction = Readonly<{
  key: string;
  label: string;
  tone?: 'primary' | 'neutral' | 'danger';
  disabled?: boolean;
}>;

export type RowBase = Readonly<{
  // OneKey patch: preserve measured selector geometry without changing defaults.
  height?: number;
  // OneKey patch: retain the source Android list's measured fractional-DP rounding.
  heightRounding?: 'floor' | 'nearest';
  testID?: string;
  opacity?: number;
  backgroundColor?: string;
  backgroundFullWidth?: boolean;
  pressDisabled?: boolean;
  key: string;
  revision?: number;
  sectionKey?: string;
  groupId?: string;
  groupPosition?: GroupPosition;
  size?: RowSize;
  density?: RowDensity;
  disabled?: boolean;
  selected?: boolean;
  accessibilityLabel?: string;
  separator?: boolean;
}>;

/** One entry of a row's native context menu. */
export type NativeListContextMenuAction = Readonly<{
  /** Emitted as `RowActionEvent.actionKey` when the entry is chosen. */
  actionKey: string;
  /** Localized entry title. */
  title: string;
  /** iOS SF Symbol name; other platforms ignore it. */
  iosSystemImage?: string;
  /** NativeList icon name drawn on Android; iOS uses `iosSystemImage`. */
  icon?: string;
  destructive?: boolean;
  /** Shown but not selectable. */
  disabled?: boolean;
}>;

/**
 * Native long-press menu for a row: the system context menu on iOS 16+ and a
 * themed popup menu on Android; see the SPEC for the platform contract.
 */
export type NativeListContextMenu = Readonly<{
  /** Optional localized menu header. */
  title?: string;
  /** 1...8 ordered entries. */
  actions: readonly NativeListContextMenuAction[];
}>;

/** Content rows, which can open a native long-press menu. */
type ContentRowBase = RowBase &
  Readonly<{
    /**
     * Native long-press menu. Where the platform presents it (iOS 16+ and
     * Android), it replaces the row's `longPressActionKey`; elsewhere it is
     * ignored, as it is on rows nested in a wallet group.
     */
    contextMenu?: NativeListContextMenu;
  }>;

/** One run of an identity title line; see docs/SPEC.md. */
export type IdentityTitleSegment = Readonly<{
  text: string;
  /** Omitted: the title color. */
  tone?: 'primary' | 'secondary';
  /** Omitted: the title weight. */
  fontWeight?: 'regular' | 'medium';
  /** The one run that gives up width when the line is too narrow. */
  shrink?: boolean;
  /** Caps the run at this fraction of the title line, within (0, 1]. */
  maxWidthRatio?: number;
}>;

export type IdentityRow = ContentRowBase &
  Readonly<{
    type: 'identity';
    /** Opt in to content-based height; explicit row/container height still wins. */
    contentHeight?: 'auto';
    /** Emits a row action instead of a press after a successful long press. */
    longPressActionKey?: string;
    // OneKey patch: UTF-16 ranges match Fuse indices and native attributed strings.
    titleMatch?: readonly Readonly<{ start: number; end: number }>[];
    titleActionKey?: string;
    titleActionOnHover?: boolean;
    subtitleSegments?: readonly SelectorTextSegment[];
    presentation?: 'walletSidebar' | 'accountSelector' | 'networkSelector';
    leading: LeadingVisual;
    leadingAction?: Extract<TrailingAccessory, { kind: 'icon' }>;
    title: string;
    /** Plain 12/16 labels beside the title, preserving independent tones. */
    titleSuffixes?: readonly Readonly<{
      text: string;
      tone: 'secondary' | 'disabled';
      maxWidth?: number;
    }>[];
    titleIcon?: Readonly<{
      name: string;
      tintColor?: string;
      accessibilityLabel?: string;
      /** Web-only anchored help from this icon; does not add a click action. */
      hoverActionKey?: string;
    }>;
    /** Web-only additional help icon after titleIcon. */
    secondaryTitleIcon?: IdentityRow['titleIcon'];
    /** Runs drawn in place of `title`, which stays the spoken label. */
    titleSegments?: readonly IdentityTitleSegment[];
    /** 16-point glyph before the title; decorative unless labelled. */
    titleLeadingIcon?: Readonly<{
      name: string;
      tintColor?: string;
      accessibilityLabel?: string;
    }>;
    /** Circular image after title icons; image dimensions must be square, 1...40. */
    titleImage?: Readonly<{
      image: ImageSource;
      accessibilityLabel?: string;
      /** Web-only help anchor; the consumer owns tooltip content. */
      hoverActionKey?: string;
    }>;
    subtitle?: string;
    /** Web-only. Takes the place of `subtitle` while the row is under the pointer; its images follow the text as one overlapping group. */
    hoverSubtitle?: Readonly<{
      text: string;
      images?: readonly ImageSource[];
    }>;
    tertiary?: string;
    tertiaryTone?: 'secondary' | 'info';
    titleLines?: 1 | 2;
    /** Zero displays the complete subtitle. */
    subtitleLines?: 0 | 1 | 2;
    /** Drop the trailing column (and its gap) when the row has no trailing accessories. Omitted keeps the legacy 12-point reservation. */
    collapseEmptyTrailing?: boolean;
    badges?: readonly BadgeModel[];
    trailing?: readonly TrailingAccessory[];
    draggable?: boolean;
    style?: IdentityRowStyle;
  }>;

export type WalletGroupRow = RowBase &
  Readonly<{
    type: 'walletGroup';
    parent: IdentityRow;
    children: readonly IdentityRow[];
    draggable?: boolean;
    style?: WalletGroupRowStyle;
  }>;

export type RailRow = ContentRowBase &
  Readonly<{
    type: 'rail';
    visual: LeadingVisual;
    title: string;
    status?: 'none' | 'online' | 'warning' | 'error';
    badge?: BadgeModel;
    draggable?: boolean;
    style?: RailRowStyle;
  }>;

export type ActivityAmount = Readonly<{
  key: string;
  text: string;
  textSegments?: readonly ValueTextSegment[];
  leading?: LeadingVisual;
  tone?: TextTone;
  secondaryText?: string;
  secondaryTextSegments?: readonly ValueTextSegment[];
}>;

export type ActivityRow = ContentRowBase &
  Readonly<{
    type: 'activity';
    leading: LeadingVisual;
    hideLeading?: boolean;
    secondaryLeading?: LeadingVisual;
    title: string;
    description?: string;
    status?: string;
    primaryAmount?: string;
    secondaryAmount?: string;
    amounts?: readonly ActivityAmount[];
    badges?: readonly BadgeModel[];
    presentation?: 'stacked' | 'table';
    fee?: Readonly<{
      label?: string;
      primary: string;
      primaryTextSegments?: readonly ValueTextSegment[];
      secondary?: string;
      secondaryTextSegments?: readonly ValueTextSegment[];
      hidden?: boolean;
    }>;
    descriptionActionKey?: string;
    /**
     * UTF-16 offset into `description` where the text that opens
     * `descriptionActionKey` starts; the text before it stays plain. An integer
     * in `0...description.length`: `0`, the default, makes the whole
     * description the action and `description.length` leaves no action text.
     * Ignored without `descriptionActionKey`.
     */
    descriptionActionStart?: number;
    footerActions?: readonly FooterAction[];
    style?: ActivityRowStyle;
  }>;

export type MessageRow = ContentRowBase &
  Readonly<{
    type: 'message';
    /** Draws only top and bottom container borders when a border is supplied. */
    presentation?: 'inlineWarning';
    unread?: boolean;
    leading?: LeadingVisual;
    title: string;
    body: string;
    /** Zero displays the complete body. */
    bodyLines?: 0 | 1 | 2 | 3;
    time: string;
    thumbnail?: ImageSource;
    style?: MessageRowStyle;
  }>;

export type DataColumn = Readonly<{
  key: string;
  text: string;
  textSegments?: readonly ValueTextSegment[];
  titleIcon?: IdentityRow['titleIcon'];
  secondaryTitleIcon?: IdentityRow['titleIcon'];
  /**
   * Web-only passive label before the primary column text. The caller supplies
   * both colors as #RRGGBB or #RRGGBBAA; native renderers ignore the field.
   */
  webLeadingBadge?: Readonly<{
    text: string;
    textColor: string;
    backgroundColor: string;
  }>;
  secondaryLeadingText?: string;
  secondaryText?: string;
  secondaryTextSegments?: readonly ValueTextSegment[];
  weight?: 1 | 2 | 3;
  alignment?: 'start' | 'center' | 'end';
  tone?: 'primary' | 'secondary' | 'positive' | 'negative';
  secondaryTone?: TextTone;
}>;

type TableColumnAction = Readonly<{
  name: string;
  actionKey: string;
  accessibilityLabel: string;
}>;

type TableTextStyle = Pick<
  NativeListTextStyle,
  'fontSize' | 'lineHeight' | 'fontWeight'
> &
  Readonly<{ monospace?: boolean }>;

export type NativeListTableColumn = Pick<
  DataColumn,
  | 'key'
  | 'text'
  | 'textSegments'
  | 'secondaryText'
  | 'secondaryTextSegments'
  | 'alignment'
  | 'tone'
  | 'secondaryTone'
> &
  Readonly<{
    width?: number;
    leading?: LeadingVisual;
    /** Native only. Overrides the corresponding line of the row style. */
    textStyle?: TableTextStyle;
    secondaryTextStyle?: TableTextStyle;
    /** Native only. Keep the static line as a fallback for older hosts and Web. */
    relativeTime?: Readonly<{
      timestampMs: number;
      line: 'primary' | 'secondary';
      /** Suffixes for seconds, minutes, hours, days, months and years. */
      units: readonly [string, string, string, string, string, string];
    }>;
  }> &
  (
    | Readonly<{
        actionKey: string;
        accessibilityLabel: string;
        actions?: never;
        actionPlacement?: never;
      }>
    | Readonly<{
        actionKey?: undefined;
        accessibilityLabel?: undefined;
        actions?: readonly TableColumnAction[];
        actionPlacement?: 'inline' | 'below';
      }>
  );

export type DataRow = ContentRowBase &
  Readonly<{
    type: 'dataRow';
    tableColumns?: readonly NativeListTableColumn[];
    leading?: LeadingVisual;
    columns: readonly DataColumn[];
    trailing?: readonly TrailingAccessory[];
    checkbox?: Extract<TrailingAccessory, { kind: 'checkbox' }>;
    index?: number;
    badge?: BadgeModel;
    badges?: readonly BadgeModel[];
    favorite?: boolean;
    favoriteActive?: boolean;
    style?: DataRowStyle;
  }>;

export type WebMarketTableColumn = Readonly<{
  key: string;
  width?: number;
  minWidth?: number;
  flex?: number;
  alignment?: 'start' | 'center' | 'end';
  paddingStart?: number;
  paddingEnd?: number;
}>;

export type WebMarketTableText = Readonly<{
  text: string;
  segments?: readonly ValueTextSegment[];
  tone?: TextTone;
  style?: Pick<
    NativeListTextStyle,
    'fontSize' | 'fontWeight' | 'lineHeight' | 'color'
  >;
}>;

export type WebMarketTableCell = Readonly<{ key: string }> &
  (
    | Readonly<{
        kind: 'favorite';
        active: boolean;
        disabled?: boolean;
        testID?: string;
        hoverActionKey?: string;
        actionKey: string;
        accessibilityLabel: string;
      }>
    | Readonly<{
        kind: 'asset';
        leading: LeadingVisual;
        title: WebMarketTableText;
        secondary?: readonly WebMarketTableText[];
        lineGap?: number;
        secondaryBadges?: readonly Pick<
          MarketBadgeModel,
          'key' | 'text' | 'style'
        >[];
        hoverImages?: readonly (ImageSource | null)[];
        hoverSecondary?: readonly WebMarketTableText[];
        hoverActionKey?: string;
        hoverActionLabel?: string;
        badges?: readonly Pick<
          MarketBadgeModel,
          | 'key'
          | 'text'
          | 'iconName'
          | 'tintColor'
          | 'iconSize'
          | 'icon'
          | 'textColor'
          | 'backgroundColor'
          | 'actionKey'
          | 'accessibilityLabel'
          | 'style'
        >[];
      }>
    | Readonly<{
        kind: 'text';
        primary: readonly WebMarketTableText[];
        partGap?: number;
        secondary?: readonly WebMarketTableText[];
      }>
    | Readonly<{
        kind: 'sparkline';
        points: readonly number[];
        width: number;
        height: number;
        strokeColor: string;
        fillColor: string;
      }>
  );

export type WebMarketTablePresentation = Readonly<{
  draggable?: boolean;
  contextMenuActionKey?: string;
  testID?: string;
  columns: readonly WebMarketTableColumn[];
  cells: readonly WebMarketTableCell[];
}>;

/** Native Market quote row. All values are already localized/formatted strings. */
export type MarketRow = ContentRowBase &
  Readonly<{
    type: 'market';
    tableColumns?: readonly NativeListTableColumn[];
    variant: 'token' | 'stock' | 'perp';
    /** Web-only bounded table presentation; native reads the ordinary Market fields. */
    webTable?: WebMarketTablePresentation;
    /** Two or three ordered native text metrics; omitting them keeps the compact quote. */
    metrics?: readonly Pick<
      DataColumn,
      | 'key'
      | 'text'
      | 'textSegments'
      | 'secondaryText'
      | 'secondaryTextSegments'
      | 'weight'
      | 'alignment'
      | 'tone'
      | 'secondaryTone'
    >[];
    leadingAction?: Extract<TrailingAccessory, { kind: 'icon' }>;
    leading: LeadingVisual;
    title: string;
    subtitle?: string;
    /** OneKey patch: localized name shrinks independently of the volume. */
    subtitlePrefix?: Readonly<{
      text: string;
      /** Web-only anchored help for a truncated name. */
      hoverActionKey?: string;
      gap?: number;
      maxWidth?: number;
      style?: MarketTextStyle;
    }>;
    subtitleSegments?: readonly ValueTextSegment[];
    price: string;
    priceSegments?: readonly ValueTextSegment[];
    change: MarketChangeModel;
    badges?: readonly MarketBadgeModel[];
    pressActionKey?: string;
    pressInActionKey?: string;
    longPressActionKey?: string;
    diagnostics?: Readonly<{ imageBindActionKey?: string }>;
    style?: MarketRowStyle;
  }>;

export type MediaTileRow = ContentRowBase &
  Readonly<{
    type: 'mediaTile';
    variant: 'gallery' | 'browserPreview';
    /** Native preview; video candidates display a silent first frame, never autoplay. */
    media?: Readonly<{
      source: ImageSource;
      probeOrder: readonly ('image' | 'video')[];
    }>;
    image?: ImageSource;
    imageState?: 'empty' | 'error';
    networkImage?: ImageSource;
    title: string;
    subtitle?: string;
    badge?: BadgeModel;
    closeActionKey?: string;
    style?: MediaTileRowStyle;
  }>;

/** Compact KPI card for dashboards and grids. */
export type MetricValue = Readonly<{
  key: string;
  label: string;
  value: string;
  tone?: TextTone;
  visual?: LeadingVisual;
}>;

export type MetricCardRow = ContentRowBase &
  Readonly<{
    type: 'metricCard';
    variant?: 'standard' | 'activity' | 'performance';
    title: string;
    value: string;
    subtitle?: string;
    trend?: string;
    trendTone?: 'positive' | 'negative' | 'neutral';
    visual?: LeadingVisual;
    badge?: BadgeModel;
    metrics?: readonly MetricValue[];
    progress?: number;
    style?: MetricCardRowStyle;
  }>;

export type SectionHeaderRow = RowBase &
  Readonly<{
    type: 'sectionHeader';
    // OneKey patch: title help stays independent of section selection.
    sticky?: boolean;
    valueActionTestID?: string;
    valueSegments?: readonly ValueTextSegment[];
    titleActionKey?: string;
    titleActionOnHover?: boolean;
    sectionKey: string;
    presentation?: 'networkSelector';
    indexTitle?: string;
    variant?: 'summary' | 'gallery' | 'history';
    title: string;
    leadingBadge?: BadgeModel;
    titleLoading?: boolean;
    subtitle?: string;
    value?: string;
    valueHelp?: RowTextHelp;
    valueActionKey?: string;
    titleIcon?: Extract<TrailingAccessory, { kind: 'icon' }>;
    valueIcon?: Extract<TrailingAccessory, { kind: 'icon' }>;
    checkbox?: Extract<TrailingAccessory, { kind: 'checkbox' }>;
    style?: SectionHeaderRowStyle;
  }>;

export type ActionRow = RowBase &
  Readonly<{
    type: 'action';
    presentation?: 'accountSelector';
    title: string;
    actionKey: string;
    tone?: 'primary' | 'neutral' | 'danger';
    icon?: Extract<LeadingVisual, { kind: 'icon' }>;
    checkbox?: Extract<TrailingAccessory, { kind: 'checkbox' }>;
    trailing?: readonly TrailingAccessory[];
    style?: ActionRowStyle;
  }>;

export type ButtonGroupRow = RowBase &
  Readonly<{
    type: 'buttonGroup';
    buttons: readonly Readonly<{
      key: string;
      label: string;
      actionKey: string;
      disabled?: boolean;
      loading?: boolean;
      testID?: string;
      accessibilityLabel?: string;
    }>[];
    style?: TemplateBoxStyle<'buttonGroup'>;
  }>;

export type SystemRow = RowBase &
  Readonly<{ style?: SystemRowStyle }> &
  (
    | Readonly<{
        type: 'system';
        variant: 'loading';
        presentation?: 'market';
        loadingStyle?: 'skeleton' | 'spinner';
        message?: string;
      }>
    | Readonly<{
        type: 'system';
        variant: 'retry';
        presentation?: 'market';
        message: string;
        actionKey: string;
        actionText?: string;
      }>
    | Readonly<{
        type: 'system';
        variant: 'warning';
        title: string;
        message: string;
        borderColor?: string;
      }>
    | Readonly<{
        type: 'system';
        variant: 'noMatch';
        presentation?: 'market';
        message: string;
      }>
    | Readonly<{
        type: 'system';
        variant: 'end';
        presentation?: 'market';
        message?: string;
      }>
    | Readonly<{ type: 'system'; variant: 'spacer'; height: number }>
  );

export type RowModel =
  | IdentityRow
  | WalletGroupRow
  | RailRow
  | ActivityRow
  | MessageRow
  | DataRow
  | MarketRow
  | MediaTileRow
  | MetricCardRow
  | SectionHeaderRow
  | ActionRow
  | ButtonGroupRow
  | SystemRow;

export type NativeListTheme = Readonly<{
  // OneKey patch: explicit selector controls use the original semantic theme tokens.
  checkboxBackground?: string;
  checkboxBorder?: string;
  checkboxIcon?: string;
  cautionBackground?: string;
  background: string;
  rowBackground: string;
  rowSelectedBackground: string;
  rowPressedBackground?: string;
  /** Web-only enabled-row hover color; defaults to rowPressedBackground. */
  rowHoverBackground?: string;
  subduedBackground?: string;
  strongBackground?: string;
  /** Web-only background for a displayed declared image fallback. */
  imageFallbackBackground?: string;
  primaryText: string;
  secondaryText: string;
  disabledText?: string;
  icon?: string;
  iconSubdued?: string;
  separator: string;
  accent: string;
  positive: string;
  /** Optional exact background for the success tone of section leading badges. */
  successBackground?: string;
  negative: string;
  criticalBackground?: string;
  inverseBackground?: string;
  inverseText?: string;
  info?: string;
  // OneKey patch: match the existing account warning address tone.
  caution?: string;
}>;

export type SectionIndexConfig = Readonly<{
  enabled: boolean;
  hapticsEnabled?: boolean;
  centeredInWindow?: boolean;
}>;

export type NativeListSeparatorStyle = Readonly<{
  /**
   * Leading inset in logical pixels. Omitted keeps each platform's own default,
   * which is not the same everywhere — see docs/STYLE_SPEC.md §6.2.
   */
  inset?: number;
  /**
   * Overrides the `separator` theme token for this list only. Must be
   * `#RRGGBB` or `#RRGGBBAA`, like every row style color.
   */
  color?: string;
}>;

/**
 * List chrome that every platform can honour. Pull to refresh, the section index
 * rail and the reorder preview are deliberately absent: the first two are system
 * controls or three independent constant sets, and the third is drawn with
 * platform-specific primitives. See docs/STYLE_SPEC.md §5.
 */
export type NativeListListStyle = Readonly<{
  separator?: NativeListSeparatorStyle;
  /**
   * Corner radius of a `groupId` card, `0…40` logical units. Does not affect
   * rail or media tiles.
   */
  groupCornerRadius?: number;
  /**
   * Outline drawn around each `groupId` card, `0…4` logical units: side edges
   * on every member, the top edge on `first`/`single` and the bottom edge on
   * `last`/`single`. Omitted or `0` draws no outline. A row's own
   * `style.container.borderWidth` takes precedence.
   */
  groupBorderWidth?: number;
  /** Group outline color, `#RRGGBB` or `#RRGGBBAA`; defaults to the `separator` theme token. */
  groupBorderColor?: string;
}>;

export type NativeListSnapshot = Readonly<{
  schemaVersion: 1;
  generation: number;
  /** One-shot animation for a user-initiated row-key insertion or removal. */
  structuralTransition?: Readonly<{
    id: string;
    durationMs?: number;
    anchorKey?: string;
  }>;
  disclosure?: Readonly<{
    expanded: boolean;
    expandedTrailingInset?: number;
  }>;
  layout: Readonly<{
    kind: NativeListLayout;
    orientation?: NativeListOrientation;
    gridColumns?: 2 | 3 | 4 | 5 | 6 | 7;
    stickyHeaders?: boolean;
    contentPadding?: number;
    contentPaddingHorizontal?: number;
    contentPaddingTop?: number;
    contentPaddingBottom?: number;
    itemSpacing?: number;
  }>;
  rows: readonly RowModel[];
  selection?: Readonly<{
    mode: SelectionMode;
    selectedKeys: readonly string[];
    rowPressToggles?: boolean;
  }>;
  capabilities?: Readonly<{
    reorderable?: boolean;
    /**
     * `row` (default) starts a reorder from a long press anywhere on a
     * reorderable row. `handle` starts it only from a long press on the
     * row's trailing `drag` accessory.
     */
    reorderActivation?: 'row' | 'handle';
    pullToRefresh?: boolean;
    refreshing?: boolean;
    refreshTriggerDistance?: number;
    loadMore?: boolean;
    endReachedThreshold?: number;
    sectionIndex?: SectionIndexConfig;
  }>;
  emptyState?: ActionRow | SystemRow;
  fixedFooter?: ActionRow | SystemRow;
  theme?: NativeListTheme;
  listStyle?: NativeListListStyle;
}>;

// OneKey patch: include selector-only mutable presentation fields.
// type CommonPatchFields = 'revision' | 'disabled' | 'selected' | 'separator';
// OneKey patch: balance patches also refresh the existing row's spoken content.
// type CommonPatchFields = 'revision' | 'disabled' | 'selected' | 'separator' | 'height' | 'heightRounding' | 'opacity' | 'pressDisabled';
type CommonPatchFields =
  | 'revision'
  | 'disabled'
  | 'selected'
  | 'separator'
  | 'height'
  | 'heightRounding'
  | 'opacity'
  | 'pressDisabled'
  | 'accessibilityLabel'
  | 'style';
type ContentPatchFields = CommonPatchFields | 'contextMenu';

/** Null removes optional fields; undefined leaves the existing value unchanged. */
export type PatchClearableChanges<Row, Keys extends keyof Row> = Readonly<{
  [K in Keys]?: undefined extends Row[K] ? Row[K] | null : Row[K];
}>;

export type RowPatch =
  | Readonly<{
      type: 'identity';
      key: string;
      changes: PatchClearableChanges<
        IdentityRow,
        | ContentPatchFields
        | 'title'
        | 'titleSuffixes'
        | 'titleIcon'
        | 'secondaryTitleIcon'
        | 'titleImage'
        | 'titleSegments'
        | 'titleLeadingIcon'
        | 'subtitle'
        | 'subtitleLines'
        | 'collapseEmptyTrailing'
        | 'contentHeight'
        | 'longPressActionKey'
        | 'tertiary'
        | 'tertiaryTone'
        | 'badges'
        | 'trailing'
        | 'leading'
        | 'leadingAction'
        | 'titleMatch'
        | 'titleActionKey'
        | 'titleActionOnHover'
        | 'subtitleSegments'
      >;
    }>
  | Readonly<{
      type: 'rail';
      key: string;
      changes: PatchClearableChanges<
        RailRow,
        ContentPatchFields | 'title' | 'status' | 'badge' | 'visual'
      >;
    }>
  | Readonly<{
      type: 'activity';
      key: string;
      changes: PatchClearableChanges<
        ActivityRow,
        | ContentPatchFields
        | 'title'
        | 'description'
        | 'status'
        | 'amounts'
        | 'badges'
        | 'presentation'
        | 'fee'
        | 'descriptionActionKey'
        | 'descriptionActionStart'
        | 'primaryAmount'
        | 'secondaryAmount'
        | 'leading'
        | 'hideLeading'
        | 'secondaryLeading'
        | 'footerActions'
      >;
    }>
  | Readonly<{
      type: 'message';
      key: string;
      changes: PatchClearableChanges<
        MessageRow,
        | ContentPatchFields
        | 'unread'
        | 'title'
        | 'body'
        | 'bodyLines'
        | 'presentation'
        | 'time'
        | 'thumbnail'
      >;
    }>
  | Readonly<{
      type: 'dataRow';
      key: string;
      changes: PatchClearableChanges<
        DataRow,
        | ContentPatchFields
        | 'tableColumns'
        | 'leading'
        | 'columns'
        | 'trailing'
        | 'checkbox'
        | 'index'
        | 'badge'
        | 'badges'
        | 'favorite'
        | 'favoriteActive'
      >;
    }>
  | Readonly<{
      type: 'market';
      key: string;
      changes: PatchClearableChanges<
        MarketRow,
        | ContentPatchFields
        | 'tableColumns'
        | 'leadingAction'
        | 'leading'
        | 'title'
        | 'subtitle'
        | 'subtitleSegments'
        | 'price'
        | 'priceSegments'
        | 'change'
        | 'badges'
        | 'pressActionKey'
        | 'pressInActionKey'
        | 'longPressActionKey'
        | 'diagnostics'
        | 'webTable'
        | 'metrics'
        | 'style'
      >;
    }>
  | Readonly<{
      type: 'mediaTile';
      key: string;
      changes: PatchClearableChanges<
        MediaTileRow,
        | ContentPatchFields
        | 'image'
        | 'imageState'
        | 'media'
        | 'networkImage'
        | 'title'
        | 'subtitle'
        | 'badge'
        | 'closeActionKey'
      >;
    }>
  | Readonly<{
      type: 'metricCard';
      key: string;
      changes: PatchClearableChanges<
        MetricCardRow,
        | ContentPatchFields
        | 'variant'
        | 'title'
        | 'value'
        | 'subtitle'
        | 'trend'
        | 'trendTone'
        | 'visual'
        | 'badge'
        | 'metrics'
        | 'progress'
      >;
    }>
  | Readonly<{
      type: 'sectionHeader';
      key: string;
      changes: PatchClearableChanges<
        SectionHeaderRow,
        | CommonPatchFields
        | 'variant'
        | 'titleLoading'
        | 'title'
        | 'subtitle'
        | 'value'
        | 'valueHelp'
        | 'leadingBadge'
        | 'valueActionKey'
        | 'titleActionKey'
        | 'titleActionOnHover'
        | 'titleIcon'
        | 'valueIcon'
        | 'checkbox'
      >;
    }>
  | Readonly<{
      type: 'action';
      key: string;
      changes: PatchClearableChanges<
        ActionRow,
        CommonPatchFields | 'title' | 'tone' | 'icon' | 'checkbox' | 'trailing'
      >;
    }>
  | Readonly<{
      type: 'buttonGroup';
      key: string;
      changes: PatchClearableChanges<
        ButtonGroupRow,
        CommonPatchFields | 'buttons'
      >;
    }>
  | Readonly<{
      type: 'system';
      key: string;
      changes: Readonly<{
        revision?: number | null;
        disabled?: boolean | null;
        message?: string | null;
      }>;
    }>;

export type NativeListActionSource =
  | 'row'
  | 'marketBadge'
  | 'leadingAction'
  | 'trailingAccessory'
  | 'footerAction'
  | 'buttonGroup'
  | 'description'
  | 'mediaClose';

export type NativeListWindowRect = Readonly<{
  x: number;
  y: number;
  width: number;
  height: number;
}>;

export type NativeListActionAnchor = Readonly<{
  /** Opaque identity for one concrete native/DOM control binding. */
  token: string;
  /** Window-relative logical units: CSS px on Web, points on iOS, dp on Android. */
  windowRect: NativeListWindowRect;
  /** Actual long-press point, in the same logical units as windowRect. */
  windowPoint?: Readonly<{ x: number; y: number }>;
  source: NativeListActionSource;
  slot?: number;
  generation: number;
  layoutDirection: 'ltr' | 'rtl';
}>;

export type RowActionEvent = Readonly<{
  /** Web-only client/window CSS pixel pointer location. */
  windowPoint?: Readonly<{ x: number; y: number }>;
  rowKey?: string;
  actionKey: string;
  sectionKey?: string;
  anchor?: NativeListActionAnchor;
}>;

export type ActionAnchorInvalidationReason =
  // OneKey patch: close web title tooltips when their native list target is left.
  'pointerLeave' | 'scroll' | 'rebind' | 'snapshot' | 'layout' | 'destroy';

export type ActionAnchorInvalidatedEvent = Readonly<{
  token: string;
  reason: ActionAnchorInvalidationReason;
}>;

export type SelectionDeltaEvent = Readonly<{
  addedKeys: readonly string[];
  removedKeys: readonly string[];
  source: 'row' | 'section' | 'list' | 'nativeReorder';
  sourceKey?: string;
}>;

export type ReorderEvent = Readonly<{
  key: string;
  fromIndex: number;
  toIndex: number;
  beforeKey?: string;
  afterKey?: string;
}>;

export type EndReachedEvent = Readonly<{
  generation: number;
  lastKey?: string;
}>;

export type VisibleRangeChangedEvent = Readonly<{
  firstKey?: string;
  lastKey?: string;
  firstIndex: number;
  lastIndex: number;
}>;
