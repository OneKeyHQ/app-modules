import type {
  ActivityRow,
  DataRow,
  IdentityRow,
  MarketRow,
  NativeListSnapshot,
  RowPatch,
} from '../models';
import {
  applyOwnedNativePatches,
  applyRowPatches,
  containNativeListInput,
  emptyNativeListSnapshot,
  ownNativeSnapshot,
  planNativeListPatches,
  serializePatches,
  serializeSnapshot,
  transformPatches,
  transformSnapshot,
  validatePatches,
  validateSnapshot,
} from '../transform';

const baseIdentity = (
  key = 'btc',
  overrides: Partial<IdentityRow> = {}
): IdentityRow => ({
  type: 'identity',
  key,
  title: 'Bitcoin',
  leading: { kind: 'token', fallbackText: 'B' },
  ...overrides,
});

const linear = (
  rows: NativeListSnapshot['rows'],
  overrides: Partial<NativeListSnapshot> = {}
): NativeListSnapshot => ({
  schemaVersion: 1,
  generation: 1,
  layout: { kind: 'linear' },
  rows,
  ...overrides,
});

describe.each([true, false])(
  'unified transform parity in development=%s',
  (development) => {
    const env = globalThis as typeof globalThis & { __DEV__: boolean };
    const original = env.__DEV__;
    beforeEach(() => {
      env.__DEV__ = development;
    });
    afterEach(() => {
      env.__DEV__ = original;
    });

    const liveTableRow = (timestampMs: number): DataRow => ({
      type: 'dataRow',
      key: 'table',
      columns: [{ key: 'time', text: '1m' }],
      tableColumns: [
        {
          key: 'time',
          text: '1m',
          relativeTime: {
            timestampMs,
            line: 'primary',
            units: ['s', 'm', 'h', 'd', 'mo', 'y'],
          },
          textStyle: { fontSize: 14, fontWeight: 'medium' },
          secondaryText: 'token',
          secondaryTextStyle: { fontSize: 12, lineHeight: 16 },
        },
        { key: 'value', text: '0.000000001' },
      ],
    });

    it('keeps live table values and styles through snapshots and incremental patches', () => {
      const before = linear([liveTableRow(1_700_000_000_000)]);
      const after = linear([liveTableRow(1_700_000_001_000)]);
      expect(transformSnapshot(before)).toEqual(before);
      const patches = planNativeListPatches(before, after);
      expect(patches).toHaveLength(1);
      expect(applyRowPatches(before, patches ?? [])).toEqual(after);
    });

    it.each([NaN, Infinity, -Infinity])(
      'drops only the live descriptor for timestamp %s',
      (invalid) => {
        const row = liveTableRow(invalid);
        const neighbor = baseIdentity();
        const previous = linear([liveTableRow(0), neighbor]);
        const input = linear([row, neighbor]);
        const normalized = transformSnapshot(input);
        const column = (normalized.rows[0] as DataRow).tableColumns?.[0];
        expect(column?.relativeTime).toBeUndefined();
        expect(column?.text).toBe('1m');
        expect(normalized.rows[1]).toEqual(neighbor);
        expect(row.tableColumns?.[0]?.relativeTime?.timestampMs).toBe(invalid);
        expect(
          applyRowPatches(previous, [
            {
              type: 'dataRow',
              key: row.key,
              changes: { tableColumns: row.tableColumns },
            },
          ])
        ).toEqual(normalized);
        expect(() =>
          transformSnapshot(linear([{ ...row, height: invalid }]))
        ).toThrow('numbers must be finite');
        const unrelated = {
          ...neighbor,
          relativeTime: { timestampMs: invalid },
        };
        expect(() => transformSnapshot(linear([unrelated]))).toThrow(
          'numbers must be finite'
        );
      }
    );

    it('preserves data row style.columns, style.columnSecondary and style.index', () => {
      const textStyle = {
        fontSize: 12,
        lineHeight: 16,
        fontWeight: 'regular',
        tabularNumbers: true,
      } as const;
      const columns = [
        { key: 'time', text: '12:00:01' },
        { key: 'price', text: '45,092', tone: 'positive' as const },
      ];
      for (const table of [true, false]) {
        const row: DataRow = {
          type: 'dataRow',
          key: table ? 'table' : 'plain',
          columns,
          ...(table
            ? {
                tableColumns: columns.map((column) => ({
                  ...column,
                  width: 120,
                })),
              }
            : {}),
          style: {
            horizontalPadding: 20,
            columns: textStyle,
            columnSecondary: { fontSize: 11 },
            index: { fontSize: 10 },
          },
        };
        const accepted = transformSnapshot(linear([row])).rows[0] as DataRow;
        expect(accepted.style?.columns).toEqual(textStyle);
        expect(accepted.style?.columnSecondary).toEqual({ fontSize: 11 });
        expect(accepted.style?.index).toEqual({ fontSize: 10 });
        expect(accepted.columns).toEqual(columns);
      }
    });

    it('preserves theme (including separator and CSS colors) and listStyle without stripping', () => {
      const theme = {
        background: '#111111',
        rowBackground: '#181818',
        rowSelectedBackground: '#222222',
        separator: '#ffffff22',
        primaryText: 'white',
        secondaryText: '#999999',
        accent: '#2f6bff',
        positive: '#15803d',
        negative: '#dc2626',
      };
      const listStyle = {
        groupCornerRadius: 12,
        groupBorderWidth: 1,
        groupBorderColor: '#ffffff22',
        separator: { inset: 16, color: '#ffffff14' },
      };
      const accepted = transformSnapshot(
        linear([baseIdentity()], { theme, listStyle })
      );
      expect(accepted.theme).toEqual(theme);
      expect(accepted.listStyle).toEqual(listStyle);
    });

    it('preserves custom and platform image URI schemes without allowlist stripping', () => {
      const uris = [
        'onekey-avatar:v1/wallet/123?theme=dark#hash',
        'ONEKEY-AVATAR:custom',
        'android.resource://so.onekey.app.wallet/drawable/icon_btc',
        'https://example.com/token.png',
        'file:///tmp/avatar.png',
      ];
      const rows = uris.map((uri, index) =>
        baseIdentity(`img-${index}`, {
          leading: {
            kind: 'image',
            image: { uri, width: 32, height: 32 },
          },
        })
      );
      const accepted = transformSnapshot(linear(rows));
      accepted.rows.forEach((row, index) => {
        expect((row as IdentityRow).leading).toEqual({
          kind: 'image',
          image: { uri: uris[index], width: 32, height: 32 },
        });
      });
    });

    it('preserves opaque keys verbatim including surrounding whitespace and long strings', () => {
      const padded = '  wallet-1  ';
      const unpadded = 'wallet-1';
      const longKey = ` ${'k'.repeat(300)} `;
      const accepted = transformSnapshot(
        linear([
          baseIdentity(padded),
          baseIdentity(unpadded),
          baseIdentity(longKey, { title: 'T'.repeat(5000) }),
        ])
      );
      expect(accepted.rows.map((r) => r.key)).toEqual([
        padded,
        unpadded,
        longKey,
      ]);
    });
  }
);

describe('data transformations and assembly', () => {
  it('expands typography tokens in snapshots, walletGroup members, market prefix, and patches', () => {
    const market: MarketRow = {
      type: 'market',
      key: 'btc-usd',
      variant: 'token',
      title: 'BTC',
      price: '$90,000',
      change: { text: '+2%', tone: 'positive' },
      leading: { kind: 'token', fallbackText: 'B' },
      subtitlePrefix: {
        text: '10x',
        style: { token: '$bodyXs', fontWeight: 'bold' },
      },
      style: {
        title: { token: '$bodyLg' },
        price: { token: '$bodyMd', tabularNumbers: true },
      },
    };
    const groupParent = baseIdentity('group-1', {
      style: { title: { token: '$bodySm' } },
    });
    const groupChild = baseIdentity('child-1', {
      style: { subtitle: { token: '$bodyXs' } },
    });
    const accepted = transformSnapshot(
      linear([
        market,
        {
          type: 'walletGroup',
          key: 'group-1',
          parent: groupParent,
          children: [groupChild],
        },
      ])
    );

    const acceptedMarket = accepted.rows[0] as MarketRow;
    expect(acceptedMarket.style?.title).toEqual({
      fontSize: 16,
      lineHeight: 24,
      fontWeight: 'regular',
    });
    expect(acceptedMarket.style?.price).toEqual({
      fontSize: 14,
      lineHeight: 20,
      fontWeight: 'regular',
      tabularNumbers: true,
    });
    expect(acceptedMarket.subtitlePrefix?.style).toEqual({
      fontSize: 11,
      lineHeight: 16,
      fontWeight: 'bold',
    });

    const acceptedGroup = accepted.rows[1];
    expect(acceptedGroup).toMatchObject({
      parent: { style: { title: { fontSize: 12, lineHeight: 16 } } },
      children: [{ style: { subtitle: { fontSize: 11, lineHeight: 16 } } }],
    });

    const patched = transformPatches([
      {
        type: 'identity',
        key: 'btc',
        changes: { style: { title: { token: '$headingSm' } } },
      },
    ]);
    expect(patched[0]?.changes).toEqual({
      style: {
        title: { fontSize: 16, lineHeight: 24, fontWeight: 'medium' },
      },
    });
  });

  it('normalizes empty image descriptors, downgrades empty leading images, and clamps titleImage', () => {
    const accepted = transformSnapshot(
      linear([
        baseIdentity('empty-img', {
          leading: {
            kind: 'image',
            image: { uri: '   ', width: 32, height: 32 },
            fallbackText: 'B',
          } as IdentityRow['leading'],
          titleImage: {
            image: { uri: '', width: 16, height: 16 },
          },
        }),
        baseIdentity('clamped-title-img', {
          titleImage: {
            image: { uri: 'https://example.com/a.png', width: 80, height: 64 },
          },
        }),
      ])
    );

    const first = accepted.rows[0] as IdentityRow;
    expect(first.leading).toEqual({ kind: 'token', fallbackText: 'B' });
    expect(first.titleImage).toBeUndefined();

    const second = accepted.rows[1] as IdentityRow;
    expect(second.titleImage?.image).toEqual({
      uri: 'https://example.com/a.png',
      width: 40,
      height: 40,
    });
  });

  it('computes contiguous groupPosition and reconciles selection keys safely', () => {
    const accepted = transformSnapshot(
      linear(
        [
          baseIdentity('a', { groupId: 'g1' }),
          baseIdentity('b', { groupId: 'g1' }),
          baseIdentity('c', { groupId: 'g1' }),
          baseIdentity('solo', { groupId: 'g2' }),
          baseIdentity('disabled', { disabled: true }),
        ],
        {
          selection: {
            mode: 'multiple',
            selectedKeys: ['missing', 'a', 'disabled', 'a', 'solo'],
          },
        }
      )
    );
    expect(accepted.rows.map((r) => r.groupPosition)).toEqual([
      'first',
      'middle',
      'last',
      'single',
      undefined,
    ]);
    expect(accepted.selection?.selectedKeys).toEqual(['a', 'solo']);

    const singleMode = transformSnapshot(
      linear([baseIdentity('a'), baseIdentity('b')], {
        selection: { mode: 'single', selectedKeys: ['a', 'b'] },
      })
    );
    expect(singleMode.selection?.selectedKeys).toEqual(['a']);

    const noneMode = transformSnapshot(
      linear([baseIdentity('a')], {
        selection: { mode: 'none', selectedKeys: ['a'] },
      })
    );
    expect(noneMode.selection?.selectedKeys).toEqual([]);
  });

  it('caps sparkline points at 256 finite samples and falls back when under 2 points', () => {
    const makeMarket = (points: unknown): MarketRow =>
      ({
        type: 'market',
        key: 'chart',
        variant: 'token',
        title: 'BTC',
        price: '$1',
        change: { text: '0%', tone: 'neutral' },
        leading: { kind: 'token', fallbackText: 'B' },
        webTable: {
          columns: [{ key: 'chart', width: 100 }],
          cells: [
            { key: 'chart', kind: 'sparkline', points, width: 100, height: 40 },
          ],
        },
      } as unknown as MarketRow);

    const capped = transformSnapshot(
      linear([makeMarket([...Array(260).fill(1), Number.NaN])])
    ).rows[0] as MarketRow;
    expect(capped.webTable?.cells[0]).toMatchObject({
      kind: 'sparkline',
      points: Array(256).fill(1),
    });

    const fallback = transformSnapshot(linear([makeMarket([1])]))
      .rows[0] as MarketRow;
    expect(fallback.webTable?.cells[0]).toEqual({
      key: 'chart',
      kind: 'text',
      primary: [],
    });
  });
});

describe('crash-prevention invariants and containment', () => {
  it('rejects duplicate row keys, bad schema, non-finite numbers, circular graphs, and invalid layout', () => {
    expect(() =>
      transformSnapshot(linear([baseIdentity('dup'), baseIdentity('dup')]))
    ).toThrow(/duplicate row identity/);

    expect(() =>
      transformSnapshot({ ...linear([]), schemaVersion: 2 as 1 })
    ).toThrow(/schemaVersion/);

    expect(() =>
      transformSnapshot(linear([baseIdentity('neg', { height: -1 })]))
    ).toThrow(/height/);

    expect(() =>
      transformSnapshot(linear([baseIdentity('nan', { height: Number.NaN })]))
    ).toThrow(/finite/);

    const circular: Record<string, unknown> = { ...baseIdentity('c') };
    circular.self = circular;
    expect(() =>
      transformSnapshot(linear([circular as unknown as IdentityRow]))
    ).toThrow(/circular/);

    expect(() =>
      transformSnapshot({
        ...linear([]),
        capabilities: { reorderActivation: 'invalid' as 'row' },
      })
    ).toThrow(/reorderActivation/);

    expect(() =>
      transformSnapshot({
        ...linear([]),
        disclosure: { expanded: 'yes' as unknown as boolean },
      })
    ).toThrow(/disclosure\.expanded/);
  });

  it('contains unrecoverable input at component boundaries without leaking payload values', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const secretKey = 'secret-wallet-address-123';
      const result = containNativeListInput(() =>
        transformSnapshot(
          linear([baseIdentity(secretKey), baseIdentity(secretKey)])
        )
      );
      expect(result).toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0]?.[0]).not.toContain(secretKey);
    } finally {
      warn.mockRestore();
    }
  });
});

describe('patches and patch planner', () => {
  it('coalesces repeated patches, handles explicit null removal, and clears stale overlays', () => {
    const initial = ownNativeSnapshot(
      transformSnapshot(
        linear([
          baseIdentity('btc', {
            subtitle: 'Old',
            subtitleSegments: [{ text: 'Overlay' }],
          }),
          {
            type: 'activity',
            key: 'tx',
            title: 'Swap',
            leading: { kind: 'token', fallbackText: 'S' },
            description: '08:48 • Router',
            descriptionActionKey: 'open',
            descriptionActionStart: 8,
          } as ActivityRow,
        ])
      )
    );

    const applied = applyOwnedNativePatches(initial, [
      { type: 'identity', key: 'btc', changes: { title: 'BTC' } },
      {
        type: 'identity',
        key: 'btc',
        changes: { title: undefined, subtitle: 'New' },
      },
      {
        type: 'activity',
        key: 'tx',
        changes: { description: 'Router' },
      },
    ]);

    expect(applied.snapshot.rows[0]).toMatchObject({
      title: 'BTC',
      subtitle: 'New',
    });
    expect(applied.snapshot.rows[0]).not.toHaveProperty('subtitleSegments');
    expect(applied.snapshot.rows[1]).not.toHaveProperty(
      'descriptionActionStart'
    );
    expect(JSON.parse(applied.json)).toEqual([
      {
        type: 'identity',
        key: 'btc',
        changes: { title: 'BTC', subtitle: 'New', subtitleSegments: null },
      },
      {
        type: 'activity',
        key: 'tx',
        changes: { description: 'Router', descriptionActionStart: null },
      },
    ]);
  });

  it('isolates invalid patches by key and groupId while committing valid peers', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const initial = ownNativeSnapshot(
        transformSnapshot(
          linear(
            [
              baseIdentity('g-a', { groupId: 'g1', title: 'GA' }),
              baseIdentity('g-b', { groupId: 'g1', title: 'GB' }),
              baseIdentity('solo', { title: 'Solo' }),
            ],
            { selection: { mode: 'multiple', selectedKeys: ['g-a'] } }
          )
        )
      );

      const result = applyOwnedNativePatches(initial, [
        { type: 'identity', key: 'g-a', changes: { disabled: true } },
        { type: 'identity', key: 'g-b', changes: { title: 'ShouldNotCommit' } },
        { type: 'identity', key: 'solo', changes: { title: 'Committed' } },
      ]);

      expect(result.patches).toHaveLength(1);
      expect(result.patches[0]?.key).toBe('solo');
      expect((result.snapshot.rows[0] as IdentityRow).disabled).toBeUndefined();
      expect((result.snapshot.rows[1] as IdentityRow).title).toBe('GB');
      expect((result.snapshot.rows[2] as IdentityRow).title).toBe('Committed');
    } finally {
      warn.mockRestore();
    }
  });

  it('rejects snapshot-only fields and table geometry changes in patches', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const row: DataRow = {
        type: 'dataRow',
        key: 'r1',
        columns: [{ key: 'c1', text: '1' }],
        tableColumns: [{ key: 'c1', text: '1', width: 100 }],
      };
      const initial = ownNativeSnapshot(transformSnapshot(linear([row])));

      const geometryPatch = applyOwnedNativePatches(initial, [
        {
          type: 'dataRow',
          key: 'r1',
          changes: { tableColumns: [{ key: 'c1', text: '2', width: 200 }] },
        },
      ]);
      expect(geometryPatch.patches).toHaveLength(0);

      const groupPatch = applyOwnedNativePatches(initial, [
        {
          type: 'dataRow',
          key: 'r1',
          changes: { groupId: 'g1' },
        } as unknown as RowPatch,
      ]);
      expect(groupPatch.patches).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('requires webTable updates or explicit removal when patching scalar market quotes', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const market: MarketRow = {
        type: 'market',
        key: 'btc',
        variant: 'token',
        title: 'BTC',
        price: '$90,000',
        change: { text: '+1%', tone: 'positive' },
        leading: { kind: 'token', fallbackText: 'B' },
        webTable: {
          columns: [{ key: 'price', width: 100 }],
          cells: [
            { key: 'price', kind: 'text', primary: [{ text: '$90,000' }] },
          ],
        },
      };
      const initial = ownNativeSnapshot(transformSnapshot(linear([market])));

      const rejected = applyOwnedNativePatches(initial, [
        { type: 'market', key: 'btc', changes: { price: '$91,000' } },
      ]);
      expect(rejected.patches).toHaveLength(0);
      expect((rejected.snapshot.rows[0] as MarketRow).price).toBe('$90,000');

      const updatedTable = {
        columns: [{ key: 'price', width: 100 }],
        cells: [{ key: 'price', kind: 'text', primary: [{ text: '$91,000' }] }],
      } as const;
      const accepted = applyOwnedNativePatches(initial, [
        {
          type: 'market',
          key: 'btc',
          changes: { price: '$91,000', webTable: updatedTable },
        },
      ]);
      expect(accepted.patches).toHaveLength(1);
      expect((accepted.snapshot.rows[0] as MarketRow).webTable).toEqual(
        updatedTable
      );

      const cleared = applyOwnedNativePatches(initial, [
        {
          type: 'market',
          key: 'btc',
          changes: { price: '$92,000', webTable: null },
        },
      ]);
      expect(cleared.patches).toHaveLength(1);
      expect((cleared.snapshot.rows[0] as MarketRow).webTable).toBeUndefined();
    } finally {
      warn.mockRestore();
    }
  });

  it('plans value-only patches and preserves backwards-compatible aliases', () => {
    const before = transformSnapshot(
      linear([baseIdentity('btc', { subtitle: '$90,000' })])
    );
    const after = transformSnapshot(
      linear([baseIdentity('btc', { subtitle: '$91,000' })])
    );
    const patches = planNativeListPatches(before, after);
    expect(patches).toEqual([
      {
        type: 'identity',
        key: 'btc',
        changes: {
          subtitle: '$91,000',
          subtitleSegments: undefined,
          trailing: undefined,
        },
      },
    ]);
    expect(applyRowPatches(before, patches!).rows).toEqual(after.rows);
    expect(planNativeListPatches(before, { ...before })).toEqual([]);

    expect(validateSnapshot).toBe(transformSnapshot);
    expect(validatePatches).toBe(transformPatches);
    expect(serializeSnapshot(emptyNativeListSnapshot())).toBe(
      JSON.stringify(emptyNativeListSnapshot())
    );
    expect(serializePatches([])).toBe('[]');
  });
});
