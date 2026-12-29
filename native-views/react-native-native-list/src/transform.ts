import type {
  IdentityRow,
  NativeListSnapshot,
  NativeListTableColumn,
  NativeListTextStyle,
  NativeListTypographyToken,
  RowModel,
  RowPatch,
} from './models';

const TYPOGRAPHY_TOKENS: Readonly<
  Record<
    NativeListTypographyToken,
    Readonly<{
      fontSize: number;
      lineHeight: number;
      fontWeight: NonNullable<NativeListTextStyle['fontWeight']>;
    }>
  >
> = {
  $headingXl: { fontSize: 24, lineHeight: 32, fontWeight: 'semibold' },
  $headingLg: { fontSize: 20, lineHeight: 28, fontWeight: 'semibold' },
  $headingMd: { fontSize: 18, lineHeight: 24, fontWeight: 'semibold' },
  $headingSm: { fontSize: 16, lineHeight: 24, fontWeight: 'medium' },
  $headingXs: { fontSize: 14, lineHeight: 20, fontWeight: 'semibold' },
  $bodyLg: { fontSize: 16, lineHeight: 24, fontWeight: 'regular' },
  $bodyMd: { fontSize: 14, lineHeight: 20, fontWeight: 'regular' },
  $bodySm: { fontSize: 12, lineHeight: 16, fontWeight: 'regular' },
  $bodyXs: { fontSize: 11, lineHeight: 16, fontWeight: 'regular' },
};

const TEXT_STYLE_KEYS_BY_ROW_TYPE: Readonly<
  Record<RowModel['type'], readonly string[]>
> = {
  identity: [
    'title',
    'subtitle',
    'tertiary',
    'badge',
    'value',
    'valueSecondary',
  ],
  walletGroup: [],
  rail: ['title', 'badge', 'status'],
  activity: [
    'title',
    'description',
    'status',
    'primaryAmount',
    'secondaryAmount',
  ],
  message: ['title', 'body', 'time'],
  dataRow: ['columns', 'columnSecondary', 'index'],
  market: ['title', 'subtitle', 'price', 'change'],
  mediaTile: ['title', 'subtitle', 'badge'],
  metricCard: ['title', 'value', 'subtitle', 'trend'],
  sectionHeader: ['title', 'subtitle', 'value'],
  action: ['title', 'value'],
  buttonGroup: [],
  system: ['title', 'message', 'actionText'],
};

const REQUIRED_ROW_FIELDS: Readonly<
  Record<RowModel['type'], readonly string[]>
> = {
  identity: ['title', 'leading'],
  walletGroup: ['parent', 'children'],
  rail: ['title', 'visual'],
  activity: ['title', 'leading'],
  message: ['title', 'body', 'time'],
  dataRow: ['columns'],
  market: ['title', 'leading', 'variant', 'price', 'change'],
  mediaTile: ['title', 'variant'],
  metricCard: ['title', 'value'],
  sectionHeader: ['title', 'sectionKey'],
  action: ['title', 'actionKey'],
  buttonGroup: ['buttons'],
  system: ['variant'],
};

const SNAPSHOT_ONLY_ROW_FIELDS = new Set([
  'key',
  'type',
  'sectionKey',
  'groupId',
  'groupPosition',
  'indexTitle',
]);

const NON_SELECTABLE_ROW_TYPES = new Set<string>([
  'sectionHeader',
  'action',
  'system',
  'buttonGroup',
  'market',
  'walletGroup',
]);

const VISUAL_FALLBACK_FIELDS = [
  'fallbackIcon',
  'fallbackText',
  'fallbackTextColor',
  'fallbackTextSize',
  'fallbackTextBackgroundColor',
] as const;

const MAX_SPARKLINE_POINTS = 256;
const EMPTY_ROW_PATCHES: readonly RowPatch[] = Object.freeze([]);

const ownedNativeSnapshots = new WeakMap<
  NativeListSnapshot,
  ReadonlyMap<string, number>
>();
const snapshotRowIndexes = new WeakMap<
  NativeListSnapshot,
  ReadonlyMap<string, number>
>();

class NativeListInputError extends Error {
  constructor(readonly path: string, readonly reason: string) {
    super(`NativeList ${path}: ${reason}`);
  }
}

function fail(path: string, message: string): never {
  throw new NativeListInputError(path, message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isSupportedRowType(value: unknown): value is RowModel['type'] {
  return (
    typeof value === 'string' &&
    Object.prototype.hasOwnProperty.call(REQUIRED_ROW_FIELDS, value)
  );
}

function assertObject(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) fail(path, 'must be an object');
  return value;
}

function assertKey(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim().length === 0)
    fail(path, 'must be a non-blank string');
  return value;
}

function assertRowType(
  value: unknown,
  path: string
): asserts value is RowModel['type'] {
  if (!isSupportedRowType(value)) fail(`${path}.type`, 'is not supported');
}

function isDescriptionActionStart(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

/** Component boundaries report locations only, never caller-controlled values. */
export function containNativeListInput<T>(operation: () => T): T | undefined {
  try {
    return operation();
  } catch (error) {
    const path = error instanceof NativeListInputError ? error.path : 'input';
    const reason =
      error instanceof NativeListInputError
        ? `: ${error.reason.split('"')[0].trim()}`
        : '';
    console.warn(`NativeList rejected invalid input at ${path}${reason}`);
    return undefined;
  }
}

export function emptyNativeListSnapshot(): NativeListSnapshot {
  return {
    schemaVersion: 1,
    generation: 0,
    layout: { kind: 'linear' },
    rows: [],
  };
}

function capturePlainData<T>(value: T, seen = new Map<object, object>()): T {
  if (value === null || typeof value !== 'object') return value;
  const previous = seen.get(value);
  if (previous) return previous as T;
  const copy: Record<string, unknown> | unknown[] = Array.isArray(value)
    ? new Array(value.length)
    : Object.create(Object.getPrototypeOf(value));
  seen.set(value, copy);
  const captureKey = (key: string) => {
    Object.defineProperty(copy, key, {
      value: capturePlainData((value as Record<string, unknown>)[key], seen),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  };
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      if (index in value) captureKey(String(index));
    }
    Object.keys(value).forEach((key) => {
      const index = Number(key);
      if (
        Number.isInteger(index) &&
        index >= 0 &&
        index < value.length &&
        String(index) === key
      )
        return;
      captureKey(key);
    });
  } else {
    Object.keys(value).forEach(captureKey);
  }
  return copy as T;
}

/** Capture caller data once before transform so getter accessors evaluate once. */
export function captureNativeListInput<T>(value: T): T {
  return capturePlainData(value);
}

/**
 * Single-pass plain-data check and bridge normalization.
 * - Rejects circular references, non-plain objects, unsafe keys, and non-finite numbers.
 * - Normalizes empty image descriptors, titleImage bounds, sparkline sample caps,
 *   invalid table timestamps, empty segment arrays, and malformed descriptionActionStart offsets.
 * - Never strips unknown or style fields; DEV and PROD follow the exact same path.
 */
function transformValue(
  value: unknown,
  path: string,
  field: string,
  seen: Set<object>,
  inPatch: boolean,
  tableTime = false
): unknown {
  if (value === null || value === undefined) return value;
  const valueType = typeof value;
  if (valueType === 'string' || valueType === 'boolean') return value;
  if (valueType === 'number') {
    if (!Number.isFinite(value)) fail(path, 'numbers must be finite');
    return value;
  }
  if (valueType !== 'object')
    fail(path, 'must contain only plain serializable data');

  const objectValue = value as object;
  if (seen.has(objectValue)) fail(path, 'must not contain circular references');
  seen.add(objectValue);

  try {
    if (Array.isArray(value)) {
      let changed = false;
      const result: unknown[] = [];
      for (let index = 0; index < value.length; index += 1) {
        const item = value[index];
        const nextItem = transformValue(
          item,
          `${path}[${index}]`,
          field,
          seen,
          inPatch
        );
        if (nextItem === undefined) {
          changed = true;
          if (field === 'hoverImages') result.push(null);
          continue;
        }
        if (nextItem !== item) changed = true;
        result.push(nextItem);
      }
      return changed ? result : value;
    }

    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null)
      fail(path, 'must contain plain objects only');

    const object = value as Record<string, unknown>;

    // Empty image descriptors normalize to absence before native/Web renderers see them.
    if (
      field !== 'tableColumns' &&
      typeof object.uri === 'string' &&
      !object.uri.trim() &&
      'width' in object &&
      'height' in object
    ) {
      return undefined;
    }

    // Sparkline cells guard Web's Math.min(...points) spread against malformed or oversized arrays.
    if (object.kind === 'sparkline') {
      const rawPoints = object.points;
      const points = Array.isArray(rawPoints)
        ? rawPoints
            .filter(
              (point): point is number =>
                typeof point === 'number' && Number.isFinite(point)
            )
            .slice(0, MAX_SPARKLINE_POINTS)
        : [];
      if (points.length < 2) {
        return { key: object.key, kind: 'text', primary: [] };
      }
      const next: Record<string, unknown> = {};
      let changed = points.length !== (rawPoints as unknown[]).length;
      for (const [key, item] of Object.entries(object)) {
        if (
          key === '__proto__' ||
          (key === 'constructor' && typeof item === 'object' && item !== null)
        )
          fail(`${path}.${key}`, 'unsafe object key');
        if (key === 'points') {
          next.points = points;
          continue;
        }
        if (item === undefined) {
          changed = true;
          continue;
        }
        const normalized = transformValue(
          item,
          `${path}.${key}`,
          key,
          seen,
          inPatch
        );
        if (normalized !== undefined) next[key] = normalized;
        if (normalized !== item) changed = true;
      }
      return changed ? next : value;
    }

    const rowType = isSupportedRowType(object.type) ? object.type : undefined;
    const requiredFields = rowType ? REQUIRED_ROW_FIELDS[rowType] : undefined;
    let changed = false;
    const next: Record<string, unknown> = {};

    for (const [key, item] of Object.entries(object)) {
      if (
        key === '__proto__' ||
        (key === 'constructor' && typeof item === 'object' && item !== null)
      )
        fail(`${path}.${key}`, 'unsafe object key');

      if (item === undefined) {
        changed = true;
        continue;
      }

      // Validate the rest of the descriptor even when the time is unusable.
      if (
        tableTime &&
        key === 'timestampMs' &&
        typeof item === 'number' &&
        !Number.isFinite(item)
      ) {
        continue;
      }

      if (!inPatch) {
        if (
          key === 'accessibilityLabel' &&
          (rowType === 'dataRow' || rowType === 'market') &&
          Array.isArray(object.tableColumns) &&
          typeof item === 'string' &&
          !item.trim()
        ) {
          changed = true;
          continue;
        }
        if (
          item === null &&
          rowType !== undefined &&
          key !== 'key' &&
          key !== 'type' &&
          !requiredFields?.includes(key)
        ) {
          changed = true;
          continue;
        }
        if (
          (key === 'priceSegments' || key === 'subtitleSegments') &&
          Array.isArray(item) &&
          item.length === 0
        ) {
          changed = true;
          continue;
        }
        if (
          rowType === 'activity' &&
          key === 'descriptionActionStart' &&
          (!isDescriptionActionStart(item) ||
            typeof object.description !== 'string')
        ) {
          changed = true;
          continue;
        }
      }

      const normalized =
        field === 'headers'
          ? transformHeaderValue(item, `${path}.${key}`)
          : transformValue(
              item,
              `${path}.${key}`,
              key,
              seen,
              inPatch,
              field === 'tableColumns' && key === 'relativeTime'
            );
      if (normalized !== undefined) next[key] = normalized;
      if (normalized !== item) changed = true;
    }

    if (
      (tableTime && next.timestampMs === undefined) ||
      (field === 'media' &&
        object.source !== undefined &&
        next.source === undefined) ||
      (field === 'titleImage' &&
        object.image !== undefined &&
        next.image === undefined) ||
      (field === 'overlays' && object.image !== undefined && !next.image)
    ) {
      return undefined;
    }

    if (field === 'titleImage' && isRecord(next.image)) {
      const { width, height } = next.image;
      if (typeof width === 'number' && typeof height === 'number') {
        const edge = Math.min(
          40,
          Math.max(1, Math.round(Math.min(width, height)))
        );
        if (width !== edge || height !== edge) {
          next.image = { ...next.image, width: edge, height: edge };
          changed = true;
        }
      }
    }

    if (
      (field === 'leading' ||
        field === 'visual' ||
        field === 'secondaryLeading') &&
      next.kind === 'image' &&
      !next.image
    ) {
      const fallback: Record<string, unknown> = { kind: 'token' };
      for (const fallbackKey of VISUAL_FALLBACK_FIELDS) {
        if (next[fallbackKey] !== undefined)
          fallback[fallbackKey] = next[fallbackKey];
      }
      return fallback;
    }

    return changed ? next : value;
  } finally {
    seen.delete(objectValue);
  }
}

function transformHeaderValue(value: unknown, path: string): unknown {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return undefined;
  fail(path, 'must be a string header value');
}

/** Expand typography tokens ($bodySm, etc.) into numeric metrics for native renderers. */
function resolveTextStyle(
  style: NativeListTextStyle | undefined
): NativeListTextStyle | undefined {
  if (!isRecord(style) || typeof style.token !== 'string') return style;
  const { token, ...overrides } = style;
  if (!Object.prototype.hasOwnProperty.call(TYPOGRAPHY_TOKENS, token)) {
    return overrides as NativeListTextStyle;
  }
  return {
    ...TYPOGRAPHY_TOKENS[token as NativeListTypographyToken],
    ...overrides,
  } as NativeListTextStyle;
}

function resolveStyleTokens(
  style: Record<string, unknown>,
  rowType: RowModel['type']
): Record<string, unknown> {
  const textKeys = TEXT_STYLE_KEYS_BY_ROW_TYPE[rowType];
  if (!textKeys || textKeys.length === 0) return style;
  let changed = false;
  let next: Record<string, unknown> | undefined;
  for (const key of textKeys) {
    const slot = style[key] as NativeListTextStyle | undefined;
    const resolved = resolveTextStyle(slot);
    if (resolved !== slot) {
      if (!next) next = { ...style };
      next[key] = resolved;
      changed = true;
    }
  }
  return changed && next ? next : style;
}

function resolveRowStyles<T extends RowModel>(row: T): T {
  const model: RowModel = row;
  const style = (row as { style?: Record<string, unknown> }).style;
  const nextStyle = isRecord(style)
    ? resolveStyleTokens(style, row.type)
    : style;
  const prefix = model.type === 'market' ? model.subtitlePrefix : undefined;
  const nextPrefixStyle = resolveTextStyle(prefix?.style);
  let nextParent: IdentityRow | undefined;
  let nextChildren: readonly IdentityRow[] | undefined;

  if (model.type === 'walletGroup') {
    const parent = resolveRowStyles(model.parent);
    const children = model.children.map(resolveRowStyles);
    if (
      parent !== model.parent ||
      children.some((child, index) => child !== model.children[index])
    ) {
      nextParent = parent;
      nextChildren = children;
    }
  }

  if (
    nextStyle === style &&
    nextPrefixStyle === prefix?.style &&
    nextParent === undefined
  ) {
    return row;
  }

  const next: Record<string, unknown> = { ...row };
  if (nextStyle !== style) next.style = nextStyle;
  if (prefix && nextPrefixStyle !== prefix.style) {
    next.subtitlePrefix = { ...prefix, style: nextPrefixStyle };
  }
  if (nextParent !== undefined) {
    next.parent = nextParent;
    next.children = nextChildren;
  }
  return next as T;
}

/**
 * Minimal structural invariants required to keep native/Web parsers and layouts
 * from crashing. Display/style fields are passed through without allowlist stripping.
 */
function assertSafeRow(row: RowModel, path: string): void {
  const object = assertObject(row, path);
  assertRowType(object.type, path);
  assertKey(object.key, `${path}.key`);

  if (
    object.height !== undefined &&
    (typeof object.height !== 'number' || object.height < 0)
  ) {
    fail(`${path}.height`, 'must be non-negative');
  }

  for (const field of REQUIRED_ROW_FIELDS[row.type]) {
    const value = object[field];
    if (value === undefined || value === null)
      fail(`${path}.${field}`, 'required field');
  }

  for (const field of ['leading', 'visual', 'secondaryLeading'] as const) {
    const visual = object[field];
    if (visual !== undefined) {
      const visualObj = assertObject(visual, `${path}.${field}`);
      if (
        visualObj.kind === 'stackedImages' &&
        !Array.isArray(visualObj.images)
      )
        fail(`${path}.${field}.images`, 'must be an array');
    }
  }

  if (row.type === 'walletGroup') {
    assertObject(row.parent, `${path}.parent`);
    if (!Array.isArray(row.children))
      fail(`${path}.children`, 'must be an array');
    if (row.parent.key !== row.key)
      fail(`${path}.parent.key`, 'must match its group');
    const members = [row.parent, ...row.children];
    const memberKeys = new Set<string>();
    members.forEach((member, index) => {
      assertSafeRow(member, `${path}.members[${index}]`);
      if (member.type !== 'identity' || memberKeys.has(member.key))
        fail(path, 'invalid wallet member identity');
      memberKeys.add(member.key);
    });
  } else if (row.type === 'dataRow') {
    if (!Array.isArray(row.columns))
      fail(`${path}.columns`, 'must be an array');
    row.columns.forEach((column, index) =>
      assertObject(column, `${path}.columns[${index}]`)
    );
  } else if (row.type === 'buttonGroup') {
    if (!Array.isArray(row.buttons))
      fail(`${path}.buttons`, 'must be an array');
  } else if (row.type === 'sectionHeader') {
    assertKey(row.sectionKey, `${path}.sectionKey`);
  } else if (row.type === 'action') {
    assertKey(row.actionKey, `${path}.actionKey`);
  } else if (row.type === 'mediaTile' && row.media !== undefined) {
    assertObject(row.media, `${path}.media`);
    assertObject(row.media.source, `${path}.media.source`);
    if (
      !Array.isArray(row.media.probeOrder) ||
      row.media.probeOrder.length === 0 ||
      new Set(row.media.probeOrder).size !== row.media.probeOrder.length ||
      row.media.probeOrder.some(
        (entry) => entry !== 'image' && entry !== 'video'
      )
    ) {
      fail(
        `${path}.media.probeOrder`,
        'must be a non-empty unique list of image/video'
      );
    }
  } else if (row.type === 'market') {
    if (typeof row.price !== 'string' || !row.price.trim())
      fail(`${path}.price`, 'must be a non-blank string');
    assertObject(row.change, `${path}.change`);
    if (row.webTable !== undefined) {
      assertObject(row.webTable, `${path}.webTable`);
      const { columns, cells } = row.webTable;
      if (
        !Array.isArray(columns) ||
        !Array.isArray(cells) ||
        columns.length !== cells.length
      ) {
        fail(`${path}.webTable`, 'columns and cells must match');
      }
      const columnKeys = new Set<string>();
      columns.forEach((column, index) => {
        const colKey = assertKey(
          column?.key,
          `${path}.webTable.columns[${index}].key`
        );
        const cell = cells[index];
        if (columnKeys.has(colKey) || !isRecord(cell) || cell.key !== colKey)
          fail(`${path}.webTable`, 'invalid column identity');
        columnKeys.add(colKey);
        if (
          typeof cell.kind !== 'string' ||
          !['favorite', 'asset', 'text', 'sparkline'].includes(cell.kind)
        )
          fail(`${path}.webTable.cells[${index}]`, 'unsupported cell kind');
        if (cell.kind === 'asset')
          assertObject(cell.title, `${path}.webTable.cells[${index}].title`);
        if (cell.kind === 'text' && !Array.isArray(cell.primary))
          fail(`${path}.webTable.cells[${index}].primary`, 'must be an array');
      });
    }
  }
}

function isSelectableRowModel(row: RowModel): boolean {
  return !row.disabled && !NON_SELECTABLE_ROW_TYPES.has(row.type);
}

/**
 * Assemble and normalize a snapshot for the native/Web bridge.
 * Runs identically in development and production.
 */
export function transformSnapshot(
  snapshot: NativeListSnapshot
): NativeListSnapshot {
  assertObject(snapshot, 'snapshot');
  if (snapshot.schemaVersion !== 1) fail('snapshot.schemaVersion', 'must be 1');
  if (!Number.isSafeInteger(snapshot.generation) || snapshot.generation < 0)
    fail('snapshot.generation', 'must be a non-negative safe integer');

  const layout = assertObject(snapshot.layout, 'snapshot.layout');
  if (
    !['linear', 'sectioned', 'grid', 'table'].includes(layout.kind as string)
  ) {
    fail('snapshot.layout.kind', 'is not supported');
  }
  if (
    layout.orientation !== undefined &&
    layout.orientation !== 'vertical' &&
    layout.orientation !== 'horizontal'
  ) {
    fail('snapshot.layout.orientation', 'is not supported');
  }
  if (
    layout.kind === 'grid' &&
    (!Number.isInteger(layout.gridColumns) ||
      (layout.gridColumns as number) < 2 ||
      (layout.gridColumns as number) > 7)
  ) {
    fail('snapshot.layout.gridColumns', 'must be an integer from 2 to 7');
  }
  for (const field of [
    'contentPadding',
    'contentPaddingHorizontal',
    'contentPaddingTop',
    'contentPaddingBottom',
    'itemSpacing',
    'overscan',
  ] as const) {
    const value = layout[field];
    if (
      value !== undefined &&
      (typeof value !== 'number' || !Number.isFinite(value) || value < 0)
    ) {
      fail(`snapshot.layout.${field}`, 'must be non-negative');
    }
  }

  const reorderActivation = snapshot.capabilities?.reorderActivation;
  if (
    reorderActivation !== undefined &&
    reorderActivation !== 'row' &&
    reorderActivation !== 'handle'
  ) {
    fail(
      'snapshot.capabilities.reorderActivation',
      "must be 'row' or 'handle'"
    );
  }

  if (snapshot.disclosure !== undefined) {
    const disclosure = assertObject(snapshot.disclosure, 'snapshot.disclosure');
    if (typeof disclosure.expanded !== 'boolean')
      fail('snapshot.disclosure.expanded', 'must be a boolean');
    const inset = disclosure.expandedTrailingInset;
    if (
      inset !== undefined &&
      (typeof inset !== 'number' || !Number.isFinite(inset) || inset < 0)
    ) {
      fail(
        'snapshot.disclosure.expandedTrailingInset',
        'must be finite and nonnegative'
      );
    }
  }

  if (snapshot.structuralTransition !== undefined) {
    const transition = assertObject(
      snapshot.structuralTransition,
      'snapshot.structuralTransition'
    );
    assertKey(transition.id, 'snapshot.structuralTransition.id');
    if (transition.anchorKey !== undefined)
      assertKey(
        transition.anchorKey,
        'snapshot.structuralTransition.anchorKey'
      );
    const duration = transition.durationMs;
    if (
      duration !== undefined &&
      (typeof duration !== 'number' ||
        !Number.isFinite(duration) ||
        duration < 0 ||
        duration > 2000)
    ) {
      fail(
        'snapshot.structuralTransition.durationMs',
        'must be finite within 0...2000'
      );
    }
  }

  if (!Array.isArray(snapshot.rows)) fail('snapshot.rows', 'must be an array');

  const normalized = transformValue(
    snapshot,
    'snapshot',
    '',
    new Set<object>(),
    false
  ) as NativeListSnapshot;

  const keys = new Set<string>();
  const selectableKeys = new Set<string>();
  let rowsChanged = false;
  const rawRows = normalized.rows;
  const nextRows: RowModel[] = new Array(rawRows.length);

  for (let index = 0; index < rawRows.length; index += 1) {
    let row = rawRows[index];
    assertSafeRow(row, `rows[${index}]`);
    if (keys.has(row.key)) fail(`rows[${index}].key`, 'duplicate row identity');
    keys.add(row.key);
    if (isSelectableRowModel(row)) selectableKeys.add(row.key);

    row = resolveRowStyles(row);
    if (row.groupId) {
      const previous = rawRows[index - 1]?.groupId === row.groupId;
      const following = rawRows[index + 1]?.groupId === row.groupId;
      const position = previous
        ? following
          ? 'middle'
          : 'last'
        : following
        ? 'first'
        : 'single';
      if (row.groupPosition !== position) {
        row = { ...row, groupPosition: position };
      }
    }

    if (row !== rawRows[index]) rowsChanged = true;
    nextRows[index] = row;
  }

  let emptyState = normalized.emptyState;
  if (emptyState !== undefined) {
    assertSafeRow(emptyState, 'emptyState');
    emptyState = resolveRowStyles(emptyState);
  }

  let fixedFooter = normalized.fixedFooter;
  if (fixedFooter !== undefined) {
    assertSafeRow(fixedFooter, 'fixedFooter');
    fixedFooter = resolveRowStyles(fixedFooter);
  }

  let selection = normalized.selection;
  if (selection !== undefined) {
    assertObject(selection, 'snapshot.selection');
    if (!Array.isArray(selection.selectedKeys))
      fail('snapshot.selection.selectedKeys', 'must be an array');
    const filtered = [
      ...new Set(
        selection.selectedKeys.filter(
          (key) => typeof key === 'string' && selectableKeys.has(key)
        )
      ),
    ];
    const reconciledKeys =
      selection.mode === 'none'
        ? []
        : selection.mode === 'single'
        ? filtered.slice(0, 1)
        : filtered;
    const sameSelection =
      reconciledKeys.length === selection.selectedKeys.length &&
      reconciledKeys.every((key, i) => key === selection!.selectedKeys[i]);
    if (!sameSelection) {
      selection = { ...selection, selectedKeys: reconciledKeys };
    }
  }

  if (
    !rowsChanged &&
    emptyState === normalized.emptyState &&
    fixedFooter === normalized.fixedFooter &&
    selection === normalized.selection
  ) {
    return normalized;
  }

  return {
    ...normalized,
    rows: rowsChanged ? nextRows : normalized.rows,
    ...(emptyState !== undefined ? { emptyState } : {}),
    ...(fixedFooter !== undefined ? { fixedFooter } : {}),
    ...(selection !== undefined ? { selection } : {}),
  };
}

/** Record row-key index for an owned native snapshot so patches run in O(patches). */
export function ownNativeSnapshot(
  snapshot: NativeListSnapshot
): NativeListSnapshot {
  const index = new Map(snapshot.rows.map((row, i) => [row.key, i]));
  ownedNativeSnapshots.set(snapshot, index);
  snapshotRowIndexes.set(snapshot, index);
  return snapshot;
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  if (typeof left !== 'object' || typeof right !== 'object') return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => sameJsonValue(value, right[index]))
    );
  }
  const leftObject = left as Record<string, unknown>;
  const rightObject = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftObject).filter(
    (key) => leftObject[key] !== undefined
  );
  const rightKeys = Object.keys(rightObject).filter(
    (key) => rightObject[key] !== undefined
  );
  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every((key) => sameJsonValue(leftObject[key], rightObject[key]))
  );
}

function sameOptionalPresence(left: unknown, right: unknown): boolean {
  return (left === undefined) === (right === undefined);
}

function sameTableGeometry(
  a: readonly NativeListTableColumn[] | undefined,
  b: readonly NativeListTableColumn[]
): boolean {
  return (
    a?.length === b.length &&
    b.every(
      (column, i) =>
        column.key === a[i].key &&
        column.width === a[i].width &&
        (column.alignment ?? 'start') === (a[i].alignment ?? 'start')
    )
  );
}

/** Plan value-only patches between two immutable snapshots. */
export function planNativeListPatches(
  previous: NativeListSnapshot,
  next: NativeListSnapshot
): readonly RowPatch[] | undefined {
  if (previous === next) return EMPTY_ROW_PATCHES;
  const { rows: previousRows, ...previousMetadata } = previous;
  const { rows: nextRows, ...nextMetadata } = next;
  if (
    previousRows.length !== nextRows.length ||
    !sameJsonValue(previousMetadata, nextMetadata)
  )
    return undefined;
  if (previousRows === nextRows) return EMPTY_ROW_PATCHES;

  const patches: RowPatch[] = [];
  for (let index = 0; index < nextRows.length; index += 1) {
    const oldRow = previousRows[index];
    const row = nextRows[index];
    if (oldRow.key !== row.key || oldRow.type !== row.type) return undefined;
    if (oldRow === row) continue;

    if (
      (oldRow.type === 'dataRow' || oldRow.type === 'market') &&
      (row.type === 'dataRow' || row.type === 'market') &&
      row.tableColumns
    ) {
      if (!sameTableGeometry(oldRow.tableColumns, row.tableColumns))
        return undefined;
      if (sameJsonValue(oldRow, row)) continue;
      const values = {
        tableColumns: row.tableColumns,
        revision: row.revision,
        accessibilityLabel: row.accessibilityLabel,
      };
      if (
        !sameOptionalPresence(oldRow.revision, row.revision) ||
        !sameOptionalPresence(oldRow.accessibilityLabel, row.accessibilityLabel)
      )
        return undefined;
      if (sameJsonValue({ ...oldRow, ...values }, row)) {
        patches.push({ type: row.type, key: row.key, changes: values });
      } else if (row.type === 'dataRow' && oldRow.type === 'dataRow') {
        const changes = { ...values, columns: row.columns };
        if (!sameJsonValue({ ...oldRow, ...changes }, row)) return undefined;
        patches.push({ type: row.type, key: row.key, changes });
      } else if (row.type === 'market' && oldRow.type === 'market') {
        const changes = {
          ...values,
          price: row.price,
          priceSegments: row.priceSegments,
          change: row.change,
        };
        if (!sameJsonValue({ ...oldRow, ...changes }, row)) return undefined;
        patches.push({ type: row.type, key: row.key, changes });
      }
    } else if (oldRow.type === 'identity' && row.type === 'identity') {
      const {
        subtitle: oldSubtitle,
        subtitleSegments: oldSubtitleSegments,
        trailing: oldTrailing,
        ...oldMetadata
      } = oldRow;
      const { subtitle, subtitleSegments, trailing, ...metadata } = row;
      if (
        !sameOptionalPresence(oldSubtitle, subtitle) ||
        !sameOptionalPresence(oldSubtitleSegments, subtitleSegments) ||
        !sameOptionalPresence(oldTrailing, trailing) ||
        !sameJsonValue(oldMetadata, metadata)
      )
        return undefined;
      if (
        !sameJsonValue(oldSubtitle, subtitle) ||
        !sameJsonValue(oldSubtitleSegments, subtitleSegments) ||
        !sameJsonValue(oldTrailing, trailing)
      ) {
        patches.push({
          type: 'identity',
          key: row.key,
          changes: { subtitle, subtitleSegments, trailing },
        });
      }
    } else if (oldRow.type === 'dataRow' && row.type === 'dataRow') {
      const {
        columns: oldColumns,
        trailing: oldTrailing,
        ...oldMetadata
      } = oldRow;
      const { columns, trailing, ...metadata } = row;
      if (
        !sameOptionalPresence(oldTrailing, trailing) ||
        !sameJsonValue(oldMetadata, metadata) ||
        !sameJsonValue(oldColumns[0], columns[0])
      )
        return undefined;
      if (
        !sameJsonValue(oldColumns.slice(1), columns.slice(1)) ||
        !sameJsonValue(oldTrailing, trailing)
      ) {
        patches.push({
          type: 'dataRow',
          key: row.key,
          changes: { columns, trailing },
        });
      }
    } else if (!sameJsonValue(oldRow, row)) {
      return undefined;
    }
  }
  return patches.length === 0 ? EMPTY_ROW_PATCHES : patches;
}

function normalizePatch(patch: RowPatch, index: number): RowPatch | undefined {
  const path = `patches[${index}]`;
  assertObject(patch, path);
  assertKey(patch.key, `${path}.key`);
  assertRowType(patch.type, path);
  const raw = assertObject(patch.changes, `${path}.changes`);
  const required = REQUIRED_ROW_FIELDS[patch.type];
  const changes: Record<string, unknown> = {};

  for (const [field, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (SNAPSHOT_ONLY_ROW_FIELDS.has(field)) {
      fail(
        `${path}.changes.${field}`,
        'snapshot-owned field cannot be patched'
      );
    }
    if (field === 'tableColumns' && value !== null && !Array.isArray(value)) {
      fail(
        `${path}.changes.tableColumns`,
        'expected an array; use a snapshot to change table geometry'
      );
    }
    if (value === null) {
      if (required.includes(field)) {
        fail(`${path}.changes.${field}`, 'required field cannot be cleared');
      }
      changes[field] = null;
      continue;
    }
    if (
      (field === 'priceSegments' || field === 'subtitleSegments') &&
      Array.isArray(value) &&
      value.length === 0
    ) {
      changes[field] = null;
      continue;
    }
    if (
      patch.type === 'activity' &&
      field === 'descriptionActionStart' &&
      !isDescriptionActionStart(value)
    ) {
      continue;
    }
    const normalized = transformValue(
      value,
      `${path}.changes.${field}`,
      field,
      new Set<object>(),
      true
    );
    if (normalized === undefined) {
      if (!required.includes(field)) changes[field] = null;
      continue;
    }
    changes[field] = normalized;
  }

  if (Object.keys(changes).length === 0) return undefined;

  if (isRecord(changes.style)) {
    changes.style = resolveStyleTokens(changes.style, patch.type);
  }
  if (
    patch.type === 'market' &&
    isRecord(changes.subtitlePrefix) &&
    isRecord(changes.subtitlePrefix.style)
  ) {
    const resolved = resolveTextStyle(
      changes.subtitlePrefix.style as NativeListTextStyle
    );
    if (resolved !== changes.subtitlePrefix.style) {
      changes.subtitlePrefix = { ...changes.subtitlePrefix, style: resolved };
    }
  }

  return { type: patch.type, key: patch.key, changes } as RowPatch;
}

function reportRejectedPatch(index: number): void {
  console.warn(`NativeList rejected invalid patch unit at patches[${index}]`);
}

export function transformPatches(
  patches: readonly RowPatch[]
): readonly RowPatch[] {
  if (!Array.isArray(patches)) fail('patches', 'must be an array');
  const units = new Map<string, { patch: RowPatch; index: number }>();
  const rejectedKeys = new Set<string>();

  patches.forEach((input, index) => {
    const key =
      isRecord(input) && typeof input.key === 'string' ? input.key : '';
    try {
      assertObject(input, `patches[${index}]`);
      assertKey(input.key, `patches[${index}].key`);
      assertRowType(input.type, `patches[${index}]`);
      const changes = capturePlainData(
        assertObject(input.changes, `patches[${index}].changes`)
      );
      const previous = units.get(key);
      if (previous && previous.patch.type !== input.type)
        fail(`patches[${index}].type`, 'conflicting row types');
      const defined: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(changes)) {
        if (value !== undefined) defined[field] = value;
      }
      units.set(key, {
        index,
        patch: {
          key,
          type: input.type,
          changes: { ...previous?.patch.changes, ...defined },
        } as RowPatch,
      });
    } catch {
      rejectedKeys.add(key);
      reportRejectedPatch(index);
    }
  });

  const accepted: RowPatch[] = [];
  for (const [key, unit] of units) {
    if (rejectedKeys.has(key)) continue;
    try {
      const normalized = normalizePatch(unit.patch, unit.index);
      if (normalized) accepted.push(normalized);
    } catch {
      rejectedKeys.add(key);
      reportRejectedPatch(unit.index);
    }
  }
  return accepted;
}

function mergeRowPatch(
  previous: RowModel,
  patch: RowPatch,
  index: number
): { row: RowModel; patch: RowPatch } {
  if (previous.key !== patch.key)
    fail(`patches[${index}].key`, 'does not match row identity');
  if (previous.type !== patch.type)
    fail(`patches[${index}].type`, 'does not match row type');

  const changes = { ...patch.changes } as Record<string, unknown>;

  if (
    (previous.type === 'market' || previous.type === 'dataRow') &&
    changes.tableColumns &&
    !sameTableGeometry(
      previous.tableColumns,
      changes.tableColumns as readonly NativeListTableColumn[]
    )
  ) {
    fail(
      `patches[${index}].changes.tableColumns`,
      'use a snapshot to change table geometry'
    );
  }

  if (
    (previous.type === 'market' || previous.type === 'dataRow') &&
    previous.tableColumns &&
    typeof changes.accessibilityLabel === 'string' &&
    !changes.accessibilityLabel.trim()
  ) {
    changes.accessibilityLabel = null;
  }

  if (previous.type === 'market') {
    if (
      typeof changes.price === 'string' &&
      !('priceSegments' in changes) &&
      previous.priceSegments !== undefined
    ) {
      changes.priceSegments = null;
    }
    if (
      !previous.tableColumns &&
      previous.webTable !== undefined &&
      changes.webTable === undefined &&
      ['price', 'priceSegments', 'change'].some((field) => field in changes)
    ) {
      fail(
        `patches[${index}].changes.webTable`,
        'table quote changes require visible table cells'
      );
    }
  }

  if (previous.type === 'identity' || previous.type === 'market') {
    if (
      typeof changes.subtitle === 'string' &&
      !('subtitleSegments' in changes) &&
      previous.subtitleSegments !== undefined
    ) {
      changes.subtitleSegments = null;
    }
    if (
      Array.isArray(changes.subtitleSegments) &&
      changes.subtitleSegments.length > 0 &&
      !('subtitle' in changes) &&
      previous.subtitle !== undefined
    ) {
      changes.subtitle = null;
    }
  }

  // The offset points into one specific description string, so replacing or clearing
  // description without restating descriptionActionStart resets it.
  if (
    previous.type === 'activity' &&
    'description' in changes &&
    changes.description !== previous.description &&
    !('descriptionActionStart' in changes) &&
    previous.descriptionActionStart !== undefined
  ) {
    changes.descriptionActionStart = null;
  }

  const merged = { ...previous } as unknown as Record<string, unknown>;
  for (const [field, value] of Object.entries(changes)) {
    if (value === null) delete merged[field];
    else if (value !== undefined) merged[field] = value;
  }

  const next = resolveRowStyles(merged as unknown as RowModel);
  assertSafeRow(next, `rows[${index}]`);

  return {
    row: next,
    patch: { type: patch.type, key: patch.key, changes } as RowPatch,
  };
}

/** One canonical batch owns both accepted JS rows and the serialized native payload. */
export function applyTransformedRowPatches(
  snapshot: NativeListSnapshot,
  patches: readonly RowPatch[]
): {
  patches: readonly RowPatch[];
  snapshot: NativeListSnapshot;
  json: string;
} {
  if (!Array.isArray(patches)) fail('patches', 'must be an array');
  const owned = ownedNativeSnapshots.has(snapshot);
  const rowIndexes =
    ownedNativeSnapshots.get(snapshot) ??
    snapshotRowIndexes.get(snapshot) ??
    new Map(snapshot.rows.map((row, index) => [row.key, index]));
  snapshotRowIndexes.set(snapshot, rowIndexes);

  const units = new Map<
    string,
    { index: number; changes: Record<string, unknown>; type: RowPatch['type'] }
  >();
  const rejected = new Set<string>();
  const rejectedGroups = new Set<string>();

  const reject = (key: string, index: number) => {
    rejected.add(key);
    const rowIndex = rowIndexes.get(key);
    const group =
      rowIndex === undefined ? undefined : snapshot.rows[rowIndex].groupId;
    if (group) rejectedGroups.add(group);
    reportRejectedPatch(index);
  };

  patches.forEach((input, index) => {
    const key =
      isRecord(input) && typeof input.key === 'string' ? input.key : '';
    try {
      assertObject(input, `patches[${index}]`);
      assertKey(input.key, `patches[${index}].key`);
      const rowIndex = rowIndexes.get(input.key);
      if (rowIndex === undefined)
        fail(`patches[${index}].key`, 'unknown row identity');
      if (snapshot.rows[rowIndex].type !== input.type)
        fail(`patches[${index}].type`, 'does not match row type');
      const captured = capturePlainData(
        assertObject(input.changes, `patches[${index}].changes`)
      );
      const previous = units.get(input.key);
      const defined: Record<string, unknown> = {};
      for (const [field, value] of Object.entries(captured)) {
        if (value !== undefined) defined[field] = value;
      }
      units.set(input.key, {
        index,
        type: input.type,
        changes: { ...previous?.changes, ...defined },
      });
    } catch {
      reject(key, index);
    }
  });

  const pending = new Map<string, { row: RowModel; patch: RowPatch }>();
  for (const [key, unit] of units) {
    if (rejected.has(key)) continue;
    try {
      const patch = normalizePatch(
        { key, type: unit.type, changes: unit.changes } as RowPatch,
        unit.index
      );
      if (!patch) continue;
      const rowIndex = rowIndexes.get(key)!;
      const merged = mergeRowPatch(snapshot.rows[rowIndex], patch, rowIndex);
      if (
        merged.row.disabled &&
        snapshot.selection?.selectedKeys.includes(key)
      ) {
        fail(`patches[${unit.index}]`, 'cannot disable a selected row');
      }
      pending.set(key, merged);
    } catch {
      reject(key, unit.index);
    }
  }

  const accepted: RowPatch[] = [];
  let rows: RowModel[] | undefined;
  for (const [key, value] of pending) {
    const index = rowIndexes.get(key)!;
    const group = snapshot.rows[index].groupId;
    if (rejected.has(key) || (group && rejectedGroups.has(group))) continue;
    if (!rows) rows = snapshot.rows.slice();
    rows[index] = value.row;
    accepted.push(value.patch);
  }

  if (!rows) return { patches: EMPTY_ROW_PATCHES, snapshot, json: '[]' };
  const next: NativeListSnapshot = { ...snapshot, rows };
  if (owned) ownedNativeSnapshots.set(next, rowIndexes);
  snapshotRowIndexes.set(next, rowIndexes);
  return { patches: accepted, snapshot: next, json: JSON.stringify(accepted) };
}

export function applyOwnedNativePatches(
  snapshot: NativeListSnapshot,
  patches: readonly RowPatch[]
) {
  const owned = ownedNativeSnapshots.has(snapshot)
    ? snapshot
    : ownNativeSnapshot(transformSnapshot(capturePlainData(snapshot)));
  return applyTransformedRowPatches(owned, patches);
}

export function applyRowPatches(
  snapshot: NativeListSnapshot,
  patches: readonly RowPatch[]
): NativeListSnapshot {
  const baseline = ownedNativeSnapshots.has(snapshot)
    ? snapshot
    : transformSnapshot(snapshot);
  return applyTransformedRowPatches(baseline, patches).snapshot;
}

export function serializeSnapshot(snapshot: NativeListSnapshot): string {
  return JSON.stringify(transformSnapshot(snapshot));
}

export function serializePatches(patches: readonly RowPatch[]): string {
  return JSON.stringify(transformPatches(patches));
}

// Backwards-compatible aliases kept for existing consumers.
export const validateSnapshot = transformSnapshot;
export const validatePatches = transformPatches;
export const applyValidatedRowPatches = applyTransformedRowPatches;
export const ownValidatedNativeSnapshot = ownNativeSnapshot;
