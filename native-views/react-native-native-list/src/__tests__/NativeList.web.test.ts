import React from 'react';
import type {
  ActivityRow,
  IdentityRow,
  NativeListSnapshot,
  RowModel,
} from '../models';
import {
  WEB_LIST_CSS,
  WEB_REORDER_ANIMATION,
  NativeListWebEngine,
  applyRowStyle,
  canStartWebWalletGroupReorder,
  cancelWebReorderRows,
  computeWebListLayout,
  createRowBody,
  estimateWebRowHeight,
  hasExceededWebReorderMouseThreshold,
  isWebRowReorderable,
  moveWebReorderRow,
  resolveWebCollapsiblePagerRawOffset,
  resolveWebCollapsiblePagerScrollMetrics,
  visibleWebLayoutItems,
  webSectionIndexActiveKey,
  webSectionIndexContainerLayout,
  webSectionIndexInverseScale,
  webSectionIndexMetrics,
  webReorderAutoScrollVelocity,
  webReorderEventForRows,
  webLayoutItemsForMount,
  webActionAnchorPayload,
  webRowRenderSignature,
  webWalletGroupReorderBadge,
} from '../web/NativeListWebEngine';
import { applyTextStyleToSlot } from '../web/templates/RowText';
import { applyRowPatches, validateSnapshot } from '../validation';

jest.mock('@onekeyfe/react-native-image/icon/dom', () =>
  jest.requireActual('../../../react-native-image/src/icon/dom')
);

jest.mock('../web/NativeListWebAvatarCache', () => ({
  acquireNativeListAvatar: jest.fn(),
  canonicalNativeListAvatarUri: jest.fn(),
}));

const image = {
  uri: 'data:image/png;base64,AA==',
  width: 40,
  height: 40,
} as const;

const rows: readonly RowModel[] = [
  {
    type: 'sectionHeader',
    key: 'summary',
    sectionKey: 'summary',
    variant: 'summary',
    title: 'Summary',
  },
  {
    type: 'sectionHeader',
    key: 'header-a',
    sectionKey: 'a',
    indexTitle: '#',
    title: 'Assets',
  },
  {
    type: 'identity',
    key: 'identity',
    sectionKey: 'a',
    leading: { kind: 'token', image, networkImage: image },
    title: 'Identity',
    subtitle: 'Subtitle',
    tertiary: 'Tertiary',
    trailing: [
      {
        kind: 'checkbox',
        state: 'unchecked',
        target: { scope: 'row' },
      },
    ],
  },
  {
    type: 'rail',
    key: 'rail',
    sectionKey: 'a',
    visual: { kind: 'icon', name: 'star' },
    title: 'Rail',
    draggable: true,
  },
  {
    type: 'activity',
    key: 'activity',
    sectionKey: 'a',
    leading: { kind: 'icon', name: 'swap' },
    title: 'Activity',
    footerActions: [{ key: 'retry', label: 'Retry' }],
  },
  {
    type: 'message',
    key: 'message',
    sectionKey: 'a',
    title: 'Message',
    body: 'A bounded multi-line notification body.',
    time: '12:00',
  },
  {
    type: 'dataRow',
    key: 'data',
    sectionKey: 'a',
    columns: [
      { key: 'asset', text: 'BTC', secondaryText: 'Bitcoin' },
      { key: 'price', text: '$1', alignment: 'end' },
    ],
  },
  {
    type: 'mediaTile',
    key: 'media',
    sectionKey: 'a',
    variant: 'gallery',
    image,
    title: 'Media',
  },
  {
    type: 'metricCard',
    key: 'metric',
    sectionKey: 'a',
    title: 'Metric',
    value: '$1',
  },
  {
    type: 'action',
    key: 'action',
    title: 'Action',
    actionKey: 'action.run',
    icon: { kind: 'icon', name: 'plus' },
  },
  {
    type: 'system',
    key: 'system',
    variant: 'retry',
    message: 'Retry',
    actionKey: 'retry',
  },
];

function snapshot(
  layout: NativeListSnapshot['layout'],
  sourceRows: readonly RowModel[] = rows
): NativeListSnapshot {
  return {
    schemaVersion: 1,
    generation: 1,
    layout,
    rows: sourceRows,
    selection: {
      mode: 'multiple',
      selectedKeys: [],
      rowPressToggles: true,
    },
    capabilities: {
      reorderable: true,
      sectionIndex: { enabled: true },
    },
  };
}

describe('NativeList pure DOM web layout', () => {
  it('centers a fixed-spacing container-hosted section index', () => {
    expect(webSectionIndexContainerLayout(22, 668)).toEqual({
      top: 84,
      height: 500,
    });
    expect(webSectionIndexContainerLayout(22, 588)).toEqual({
      top: 44,
      height: 500,
    });
    expect(webSectionIndexContainerLayout(22, 472)).toEqual({
      top: 0,
      height: 472,
    });
    expect(webSectionIndexMetrics(22, 472, true)).toEqual({
      originY: 8,
      trackHeight: 456,
    });
    expect(webSectionIndexMetrics(22, 700, true)).toEqual({
      originY: 8,
      trackHeight: 484,
    });
    expect(webSectionIndexMetrics(22, 472)).toEqual({
      originY: 60,
      trackHeight: 352,
    });
  });

  it('cancels the container scale without changing section index layout', () => {
    expect(webSectionIndexInverseScale(640, 608)).toBeCloseTo(1 / 0.95);
    expect(webSectionIndexInverseScale(640, 642.77888)).toBeCloseTo(
      1 / 1.004342
    );
    expect(webSectionIndexInverseScale(640, 640)).toBe(1);
    expect(webSectionIndexInverseScale(640, 0)).toBe(1);
  });

  it('uses explicit header variants instead of row or section key naming', () => {
    const header = {
      type: 'sectionHeader',
      key: 'ordinary',
      sectionKey: 'ordinary',
      title: 'Date',
    } as const;
    const state = snapshot({ kind: 'sectioned' }, [header]);
    const height = estimateWebRowHeight(header, state, 320);
    for (const keys of [
      { key: 'history-today', sectionKey: 'ordinary' },
      { key: 'ordinary', sectionKey: 'history-today' },
      { key: 'ordinary', sectionKey: 'linear-tokens' },
      { key: 'ordinary', sectionKey: 'action-tokens' },
    ]) {
      expect(estimateWebRowHeight({ ...header, ...keys }, state, 320)).toBe(
        height
      );
      expect(
        estimateWebRowHeight(
          { ...header, ...keys, variant: 'history' },
          state,
          320
        )
      ).toBe(16);
      expect(
        estimateWebRowHeight(
          { ...header, ...keys, style: { container: { height: 30 } } },
          state,
          320
        )
      ).toBe(30);
    }
  });

  it('keeps the final indexed section active at the scroll limit', () => {
    const indexedRows: readonly RowModel[] = [
      {
        type: 'sectionHeader',
        key: 'header-x',
        sectionKey: 'x',
        indexTitle: 'X',
        title: 'X',
      },
      {
        type: 'identity',
        key: 'x-row',
        sectionKey: 'x',
        leading: { kind: 'icon', name: 'x' },
        title: 'X row',
      },
      {
        type: 'sectionHeader',
        key: 'header-z',
        sectionKey: 'z',
        indexTitle: 'Z',
        title: 'Z',
      },
      {
        type: 'identity',
        key: 'z-row',
        sectionKey: 'z',
        leading: { kind: 'icon', name: 'z' },
        title: 'Z row',
      },
    ];
    const layout = computeWebListLayout(
      snapshot({ kind: 'sectioned' }, indexedRows),
      320,
      120
    );
    expect(webSectionIndexActiveKey(indexedRows, layout, 0, 120)).toBe(
      'header-x'
    );
    expect(
      webSectionIndexActiveKey(
        indexedRows,
        layout,
        layout.contentHeight - 120,
        120
      )
    ).toBe('header-z');
  });

  it('uses list-relative offsets inside a collapsible pager viewport', () => {
    expect(resolveWebCollapsiblePagerScrollMetrics(134, 800, 134, 120)).toEqual(
      {
        offset: 0,
        viewportLength: 680,
      }
    );
    expect(resolveWebCollapsiblePagerScrollMetrics(734, 800, 134, 120)).toEqual(
      {
        offset: 600,
        viewportLength: 680,
      }
    );
    expect(resolveWebCollapsiblePagerRawOffset(600, 134)).toBe(734);
    expect(resolveWebCollapsiblePagerScrollMetrics(-20, 80, -1, 120)).toEqual({
      offset: 0,
      viewportLength: 0,
    });
  });

  it('distinguishes first-load skeleton and pagination without changing legacy loading height', () => {
    const loading = {
      type: 'system',
      key: 'loading',
      variant: 'loading',
      presentation: 'market',
    } as const;
    const list = snapshot({ kind: 'linear' }, [loading]);
    expect(estimateWebRowHeight(loading, list, 402)).toBe(68);
    expect(
      estimateWebRowHeight({ ...loading, loadingStyle: 'skeleton' }, list, 402)
    ).toBe(56);
    expect(
      estimateWebRowHeight({ ...loading, loadingStyle: 'spinner' }, list, 402)
    ).toBe(52);
  });

  it('captures logical window geometry and preserves media-close source', () => {
    expect(
      webActionAnchorPayload(
        'list:3:9:2',
        { left: 12, top: 24, width: 36, height: 36 },
        'mediaClose',
        3,
        'rtl'
      )
    ).toEqual({
      token: 'list:3:9:2',
      windowRect: { x: 12, y: 24, width: 36, height: 36 },
      source: 'mediaClose',
      slot: undefined,
      generation: 3,
      layoutDirection: 'rtl',
    });
  });

  it('matches native template heights for specialized examples', () => {
    const linear = snapshot({ kind: 'linear' });
    expect(estimateWebRowHeight(rows[0], linear, 320)).toBe(68);
    expect(estimateWebRowHeight(rows[2], linear, 320)).toBe(72);
    expect(estimateWebRowHeight(rows[4], linear, 320)).toBe(100);
    expect(estimateWebRowHeight(rows[6], linear, 320)).toBe(60);
    expect(estimateWebRowHeight(rows[8], linear, 320)).toBe(132);
    expect(estimateWebRowHeight(rows[9], linear, 320)).toBe(60);
    expect(estimateWebRowHeight(rows[10], linear, 320)).toBe(44);
    expect(
      estimateWebRowHeight(
        { ...rows[2], presentation: 'accountSelector' } as RowModel,
        linear,
        320
      )
    ).toBe(58);
  });

  it('reorders wallet-sidebar identities without a visible drag accessory', () => {
    const walletRows: readonly RowModel[] = [
      {
        type: 'identity',
        key: 'wallet-a',
        presentation: 'walletSidebar',
        leading: { kind: 'wallet', fallbackText: 'A' },
        title: 'Wallet A',
        draggable: true,
      },
      {
        type: 'identity',
        key: 'wallet-b',
        presentation: 'walletSidebar',
        leading: { kind: 'wallet', fallbackText: 'B' },
        title: 'Wallet B',
        draggable: true,
      },
    ];
    const reorderable = snapshot({ kind: 'linear' }, walletRows);

    expect(walletRows[0]?.type).toBe('identity');
    expect(
      walletRows[0] && isWebRowReorderable(reorderable, walletRows[0])
    ).toBe(true);
    expect('trailing' in (walletRows[0] ?? {})).toBe(false);
    expect(moveWebReorderRow(walletRows, 0, 1).map((row) => row.key)).toEqual([
      'wallet-b',
      'wallet-a',
    ]);
    expect(moveWebReorderRow(walletRows, 0, 0)).toBe(walletRows);
    expect(
      isWebRowReorderable(reorderable, {
        ...(walletRows[0] as IdentityRow),
        draggable: false,
      })
    ).toBe(false);
  });

  it('uses deterministic hardware wallet group height and atomic reorder', () => {
    const parent: IdentityRow = {
      type: 'identity',
      key: 'hardware',
      presentation: 'walletSidebar',
      leading: { kind: 'wallet', fallbackText: 'H' },
      title: 'Hardware',
    };
    const group: RowModel = {
      type: 'walletGroup',
      key: parent.key,
      parent,
      children: [
        {
          ...parent,
          key: 'hidden-1',
          title: 'Hidden 1',
          draggable: true,
        },
        { ...parent, key: 'hidden-2', title: 'Hidden 2' },
        {
          ...parent,
          key: 'add-hidden',
          title: 'Add hidden wallet',
          draggable: false,
        },
      ],
      draggable: true,
    };
    const peer: RowModel = { ...parent, key: 'peer', title: 'Peer' };
    const reorderable = snapshot({ kind: 'linear' }, [group, peer]);

    expect(estimateWebRowHeight(group, reorderable, 136)).toBe(308);
    expect(isWebRowReorderable(reorderable, group)).toBe(true);
    expect(moveWebReorderRow([group, peer], 0, 1)).toEqual([peer, group]);
    expect(webWalletGroupReorderBadge(group)).toBe('+2');
    expect(canStartWebWalletGroupReorder(group, 'hidden-1')).toBe(true);
    expect(canStartWebWalletGroupReorder(group, 'hidden-2')).toBe(true);
    expect(canStartWebWalletGroupReorder(group, 'add-hidden')).toBe(false);

    const compact = computeWebListLayout(reorderable, 136, 640, group.key);
    expect(compact.items.map((item) => item.height)).toEqual([68, 68]);
    expect(compact.items[1]?.y).toBe(68);

    const movedRows = moveWebReorderRow([group, peer], 0, 1);
    const movedCompact = computeWebListLayout(
      snapshot({ kind: 'linear' }, movedRows),
      136,
      640,
      group.key
    );
    expect(movedCompact.items.map((item) => item.height)).toEqual([68, 68]);
    expect(movedCompact.items[1]?.key).toBe(group.key);
  });

  it('models live wallet movement, cancellation, and stable final anchors', () => {
    const reorderRows: readonly RowModel[] = ['a', 'b', 'c', 'd'].map(
      (key) => ({
        type: 'identity',
        key,
        leading: { kind: 'wallet', fallbackText: key },
        title: key,
        draggable: true,
      })
    );
    const moved = moveWebReorderRow(reorderRows, 0, 2);

    expect(moved.map((row) => row.key)).toEqual(['b', 'c', 'a', 'd']);
    expect(reorderRows.map((row) => row.key)).toEqual(['a', 'b', 'c', 'd']);
    expect(cancelWebReorderRows(reorderRows)).toBe(reorderRows);
    expect(webReorderEventForRows(reorderRows, moved, 'a')).toEqual({
      key: 'a',
      fromIndex: 0,
      toIndex: 2,
      beforeKey: 'c',
      afterKey: 'd',
    });
  });

  it('uses a dampened quadratic edge curve for deep-list auto-scroll', () => {
    const top = 61;
    const bottom = 605;
    const edgeStart = bottom - (bottom - top) * 0.25;
    const maxZone = bottom - (bottom - top) * 0.05;

    expect(webReorderAutoScrollVelocity(300, top, bottom, 1_200)).toBe(0);
    expect(webReorderAutoScrollVelocity(edgeStart, top, bottom, 1_200)).toBe(1);
    expect(
      webReorderAutoScrollVelocity(
        (edgeStart + maxZone) / 2,
        top,
        bottom,
        1_200
      )
    ).toBeCloseTo(7);
    expect(
      webReorderAutoScrollVelocity(maxZone, top, bottom, 1_200)
    ).toBeCloseTo(28);
    expect(webReorderAutoScrollVelocity(maxZone, top, bottom, 0)).toBe(1);
    expect(webReorderAutoScrollVelocity(maxZone, top, bottom, 359)).toBe(1);
    expect(webReorderAutoScrollVelocity(maxZone, top, bottom, 360)).toBe(0);
    expect(webReorderAutoScrollVelocity(maxZone, top, bottom, 780)).toBe(7);
    expect(
      webReorderAutoScrollVelocity(maxZone, top, bottom, 1_200)
    ).toBeCloseTo(28);
  });

  it('uses react-beautiful-dnd mouse sloppiness per axis', () => {
    expect(hasExceededWebReorderMouseThreshold(3.6, 3.6)).toBe(false);
    expect(hasExceededWebReorderMouseThreshold(5, 0)).toBe(true);
    expect(hasExceededWebReorderMouseThreshold(0, -5)).toBe(true);
  });

  it('matches the wallet sidebar out-of-way and overridden drop animation', () => {
    expect(WEB_REORDER_ANIMATION).toEqual({
      outOfWayDurationMs: 200,
      outOfWayTimingFunction: 'cubic-bezier(0.2, 0, 0, 1)',
      dropDurationMs: 80,
      dropTimingFunction: 'ease',
    });
  });

  it('windows 5,000 rows instead of materializing every row', () => {
    const manyRows: RowModel[] = Array.from({ length: 5_000 }, (_, index) => ({
      type: 'identity',
      key: 'row-' + String(index),
      leading: { kind: 'icon', name: 'row' },
      title: 'Row ' + String(index),
    }));
    const layout = computeWebListLayout(
      snapshot({ kind: 'linear' }, manyRows),
      360,
      640
    );
    const visible = visibleWebLayoutItems(layout, 120_000, 640, 640);
    expect(layout.items).toHaveLength(5_000);
    expect(visible.length).toBeGreaterThan(0);
    expect(visible.length).toBeLessThan(40);
    expect(visible[0].index).toBeGreaterThan(2_000);
    expect(webLayoutItemsForMount(layout, 120_000, 640, true, 640)).toEqual(
      visible
    );
    expect(
      webLayoutItemsForMount(layout, 120_000, 640, false, 640)
    ).toHaveLength(5_000);

    const grid = computeWebListLayout(
      snapshot({ kind: 'grid', gridColumns: 2 }, manyRows),
      360,
      640
    );
    const visibleGrid = visibleWebLayoutItems(grid, 60_000, 640, 640);
    expect(visibleGrid.length).toBeGreaterThan(0);
    expect(visibleGrid.length).toBeLessThan(80);
    expect(visibleGrid[0].index).toBeGreaterThan(1_900);
  });

  it('does not invalidate image rows for controlled selection echoes', () => {
    const identity = rows[2];
    if (identity.type !== 'identity') throw new Error('Invalid fixture');
    const checked = {
      ...identity,
      selected: true,
      trailing: [
        {
          kind: 'checkbox' as const,
          state: 'checked' as const,
          target: { scope: 'row' as const },
        },
      ],
    };
    expect(webRowRenderSignature(checked)).toBe(
      webRowRenderSignature(identity)
    );
    expect(webRowRenderSignature({ ...identity, title: 'Changed' })).not.toBe(
      webRowRenderSignature(identity)
    );
  });

  it('keeps the default cursor on pressable rows and trailing buttons', () => {
    expect(WEB_LIST_CSS).not.toMatch(
      /row-press-enabled="true"\]>\.ok-native-list-row\{[^}]*cursor:pointer/
    );
    expect(WEB_LIST_CSS).toMatch(
      /\.ok-native-list-trailing-button\{[^}]*cursor:default/
    );
  });

  it('keeps the default row cursor from disarming interactive controls', () => {
    const rule = WEB_LIST_CSS.split('\n').find(
      (line) =>
        line.includes('.ok-native-list-wallet-row') &&
        line.includes('cursor:default')
    );
    if (!rule) throw new Error('Missing default row cursor rule');
    const selectors = rule
      .slice(0, rule.indexOf('{'))
      .split(',')
      .map((selector) => selector.trim());
    expect(selectors).toEqual([
      '.ok-native-list-root .ok-native-list-item>.ok-native-list-wallet-row',
      '.ok-native-list-root .ok-native-list-wallet-member>.ok-native-list-wallet-row',
      '.ok-native-list-root .ok-native-list-item>.ok-native-list-account-row',
      '.ok-native-list-root .ok-native-list-item>.ok-native-list-account-action-row',
      '.ok-native-list-wallet-member',
    ]);
    // cursor inherits, so the row surface already covers its plain children, and a
    // descendant selector would outrank the controls' own pointer rules.
    expect(selectors.filter((selector) => selector.endsWith('*'))).toEqual([]);
    for (const control of [
      'ok-native-list-icon-button',
      'ok-native-list-checkbox',
      'ok-native-list-action-button',
    ]) {
      expect(
        new RegExp(`\\.${control}\\{[^}]*cursor:pointer`).test(WEB_LIST_CSS)
      ).toBe(true);
    }
  });
});

describe('web row style', () => {
  // The workspace ships jsdom without its type package; type the one entry used.
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };

  test.each([true, false])(
    'contains rejected snapshots and patch batches (development=%s)',
    (development) => {
      const environment = globalThis as typeof globalThis & {
        __DEV__: boolean;
      };
      const previous = environment.__DEV__;
      environment.__DEV__ = development;
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const { document } = new JSDOM('<!doctype html><body></body>').window;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const row: IdentityRow = {
        type: 'identity',
        key: development ? 'sensitive-key' : ` ${'k'.repeat(257)} `,
        title: development ? 'Accepted' : `Accepted${'T'.repeat(4097)}`,
        leading: {
          kind: 'token',
          fallbackText: 'A',
          ...(!development
            ? { image: { uri: '', width: 32, height: 32 } }
            : {}),
        },
        style: { title: { token: '$bodySm' } },
      };
      const valid = snapshot({ kind: 'sectioned' }, [row]);
      const invalid = { ...valid, rows: [row, row] };
      const engine = new NativeListWebEngine(host, invalid, {}, false);
      try {
        expect(engine.currentSnapshot().rows).toEqual([]);
        engine.applySnapshot(valid);
        const accepted = engine.currentSnapshot();
        expect(accepted.rows[0]).toMatchObject({
          key: row.key,
          style: { title: { fontSize: 12 } },
        });
        expect(host.textContent).toContain('Accepted');
        expect(() => engine.applySnapshot(invalid)).not.toThrow();
        expect(engine.currentSnapshot()).toBe(accepted);
        expect(() =>
          engine.applyPatches([
            {
              type: 'identity',
              key: 'unknown-sensitive-key',
              changes: { title: 'Rejected' },
            },
          ])
        ).not.toThrow();
        expect(engine.currentSnapshot()).toBe(accepted);
        engine.applyPatches([
          {
            type: 'identity',
            key: row.key,
            changes: {
              title: 'Updated',
              style: { title: { token: '$bodyLg' } },
            },
          },
        ]);
        expect(host.textContent).toContain('Updated');
        expect(engine.currentSnapshot().rows[0]).toMatchObject({
          style: { title: { fontSize: 16, lineHeight: 24 } },
        });
        expect(JSON.stringify(warning.mock.calls)).not.toContain(
          'sensitive-key'
        );
      } finally {
        engine.destroy();
        environment.__DEV__ = previous;
        warning.mockRestore();
      }
    }
  );

  test.each([undefined, Array(257).fill(1)])(
    'sanitizes unsafe production sparkline samples without rejecting the row (%j)',
    (points) => {
      const environment = globalThis as typeof globalThis & {
        __DEV__: boolean;
      };
      const previous = environment.__DEV__;
      environment.__DEV__ = false;
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      const { document } = new JSDOM('<!doctype html><body></body>').window;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const valid = snapshot({ kind: 'linear' }, [rows[2]]);
      const engine = new NativeListWebEngine(host, valid, {}, false);
      const malformed: RowModel = {
        type: 'market',
        key: 'chart',
        variant: 'token',
        title: 'Chart',
        price: '$1',
        change: { text: '0%', tone: 'neutral' },
        leading: { kind: 'token', fallbackText: 'C' },
        webTable: {
          columns: [
            { key: 'chart', width: 100 },
            { key: 'label', width: 100 },
          ],
          cells: [
            { key: 'chart', kind: 'sparkline', points, width: 100, height: 40 },
            { key: 'label', kind: 'text', primary: [{ text: 'Chart' }] },
          ],
        },
      } as unknown as RowModel;
      try {
        expect(() =>
          engine.applySnapshot(snapshot({ kind: 'linear' }, [malformed]))
        ).not.toThrow();
        expect(engine.currentSnapshot().rows[0]).toMatchObject({
          key: 'chart',
          title: 'Chart',
          price: '$1',
        });
        const accepted = engine.currentSnapshot().rows[0];
        if (accepted.type === 'market') {
          const cell = accepted.webTable?.cells[0];
          if (points)
            expect(cell).toMatchObject({
              kind: 'sparkline',
              points: Array(256).fill(1),
            });
          else expect(cell).toMatchObject({ kind: 'text', primary: [] });
        }
        expect(host.textContent).toContain('Chart');
      } finally {
        engine.destroy();
        environment.__DEV__ = previous;
        warning.mockRestore();
      }
    }
  );

  test('locks the list viewport in place and leaves an external owner alone', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const owner = document.createElement('div');
    const standalone = document.createElement('div');
    const embedded = document.createElement('div');
    document.body.append(owner, standalone);
    owner.append(embedded);
    owner.style.overflowY = 'auto';
    const data = snapshot({ kind: 'linear' }, []);
    const list = new NativeListWebEngine(standalone, data, {}, false);
    const external = new NativeListWebEngine(embedded, data, {}, false, null, '{}', {
      scrollHost: owner,
    });
    const viewport = standalone.querySelector<HTMLElement>('.ok-native-list-viewport')!;
    try {
      viewport.scrollTop = 60;
      list.setUserScrollEnabled(false);
      external.setUserScrollEnabled(false);
      expect(viewport.style.overflowY).toBe('hidden');
      expect(viewport.scrollTop).toBe(60);
      expect(owner.style.overflowY).toBe('auto');
      list.setUserScrollEnabled(true);
      expect(viewport.style.overflowY).toBe('');
      expect(viewport.scrollTop).toBe(60);
    } finally {
      list.destroy();
      external.destroy();
    }
  });

  test('blocks section index input on a locked list', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const engine = new NativeListWebEngine(host, snapshot({ kind: 'sectioned' }, [
      { type: 'sectionHeader', key: 'a', sectionKey: 'a', indexTitle: 'A', title: 'A' },
      { type: 'sectionHeader', key: 'b', sectionKey: 'b', indexTitle: 'B', title: 'B' },
    ]), {}, false);
    const scrollToIndex = jest.spyOn(engine, 'scrollToIndex').mockImplementation(() => {});
    const previousElement = global.Element;
    global.Element = document.defaultView!.Element;
    try {
      const button = host.querySelector<HTMLElement>('[data-section-entry-index="1"]')!;
      engine.setUserScrollEnabled(false);
      button.click();
      expect(scrollToIndex).not.toHaveBeenCalled();
      engine.setUserScrollEnabled(true);
      button.click();
      expect(scrollToIndex).toHaveBeenCalledWith(1, expect.objectContaining({ animated: false }));
    } finally {
      engine.destroy();
      global.Element = previousElement;
    }
  });

  test('renders and updates whitespace keys without changing action identity', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const key = '\tmarket-token \u00a0';
    const market: Extract<RowModel, { type: 'market' }> = {
      type: 'market',
      key,
      variant: 'token',
      leading: { kind: 'token', fallbackText: 'T' },
      title: 'TOKEN ',
      price: '$1',
      change: { text: '0%', tone: 'neutral' },
      pressActionKey: 'open',
    };
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [market, { ...market, key: key.trim() }]),
      { onRowAction },
      false
    );
    const previousElement = global.Element;
    global.Element = document.defaultView!.Element;
    try {
      const elements = Array.from(
        host.querySelectorAll<HTMLElement>('[data-native-list-row-key]')
      );
      expect(
        elements.map((element) => element.dataset.nativeListRowKey)
      ).toEqual([key, key.trim()]);
      engine.applyPatches([
        { type: 'market', key, changes: { price: '$2', revision: 2 } },
      ]);
      expect(elements[0]!.textContent).toContain('$2');
      expect(elements[1]!.textContent).toContain('$1');
      elements[0]!.click();
      expect(onRowAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ rowKey: key, actionKey: 'open' })
      );
      elements[1]!.click();
      expect(onRowAction).toHaveBeenLastCalledWith(
        expect.objectContaining({ rowKey: key.trim(), actionKey: 'open' })
      );
    } finally {
      engine.destroy();
      global.Element = previousElement;
    }
  });

  test('font configuration is instance-local, literal, and preserves patched rows', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const firstHost = document.createElement('div');
    const secondHost = document.createElement('div');
    document.body.append(firstHost, secondHost);
    const initial = snapshot({ kind: 'sectioned' }, [
      { type: 'message', key: 'm', title: 'Initial', body: 'Body', time: '' },
    ]);
    const literal = 'Host, "Quoted" Family';
    const first = new NativeListWebEngine(
      firstHost,
      initial,
      {},
      false,
      undefined,
      JSON.stringify({ regular: literal, medium: 'Medium' })
    );
    const second = new NativeListWebEngine(secondHost, initial, {}, false);
    try {
      const root = firstHost.querySelector<HTMLElement>(
        '.ok-native-list-root'
      )!;
      expect(root.style.getPropertyValue('--nl-font-regular')).toBe(
        `${JSON.stringify(
          literal
        )},-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif`
      );
      const secondRoot = secondHost.querySelector<HTMLElement>(
        '.ok-native-list-root'
      )!;
      expect(
        secondRoot.style.getPropertyValue('--nl-font-regular')
      ).not.toContain('Host');
      first.applyPatches([
        { type: 'message', key: 'm', changes: { title: 'Patched' } },
      ]);
      first.setFontFamiliesJson(JSON.stringify({ bold: 'Bold' }));
      expect(firstHost.textContent).toContain('Patched');
      expect(firstHost.textContent).not.toContain('Initial');
      expect(root.style.getPropertyValue('--nl-font-regular')).not.toContain(
        'Host'
      );
      expect(root.style.getPropertyValue('--nl-font-bold')).toContain('"Bold"');
      const preview = document.querySelector<HTMLElement>(
        '.ok-native-list-reorder-preview'
      )!;
      expect(preview.style.getPropertyValue('--nl-font-bold')).toBe(
        root.style.getPropertyValue('--nl-font-bold')
      );
      first.setFontFamiliesJson('{}');
      expect(root.style.getPropertyValue('--nl-font-bold')).not.toContain(
        'Bold'
      );
      expect(secondRoot.style.getPropertyValue('--nl-font-bold')).not.toContain(
        'Bold'
      );
    } finally {
      first.destroy();
      second.destroy();
    }
  });

  test('semibold CSS templates use the configured face through updates and reset', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }),
      {},
      false,
      undefined,
      JSON.stringify({ semibold: 'Host Semibold' })
    );
    try {
      const root = host.querySelector<HTMLElement>('.ok-native-list-root')!;
      const rules = Array.from(
        document.querySelector<HTMLStyleElement>('style')!.sheet!.cssRules
      ).filter((rule): rule is CSSStyleRule => 'selectorText' in rule);
      const selectors = [
        '.ok-native-list-title',
        '.ok-native-list-action-title',
        '.ok-native-list-action-button',
        '.ok-native-list-visual-fallback',
        '.ok-native-list-composite-value',
        '.ok-native-list-index-preview',
        '.ok-native-list-reorder-count',
      ];
      const fallback = '-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif';
      for (const face of ['Host Semibold', 'Updated Semibold', undefined]) {
        engine.setFontFamiliesJson(JSON.stringify({ semibold: face }));
        for (const selector of selectors) {
          const rule = rules.find((entry) => entry.selectorText === selector)!;
          const font =
            rule.style.getPropertyValue('font-family') ||
            rule.style.getPropertyValue('font');
          const variable = font.match(/var\((--nl-font-[a-z]+)\)/)?.[1];
          expect(variable).toBeDefined();
          expect(root.style.getPropertyValue(variable!)).toBe(
            face === undefined
              ? fallback
              : `${JSON.stringify(face)},${fallback}`
          );
        }
      }
    } finally {
      engine.destroy();
    }
  });

  const render = (styledRow: RowModel): HTMLElement => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const body = createRowBody(
      {
        document,
        snapshot: {
          schemaVersion: 1,
          generation: 1,
          layout: { kind: 'linear' },
          rows: [styledRow],
        },
        selectedKeys: new Set<string>(),
        itemIndex: 0,
      },
      styledRow
    );
    applyRowStyle(body, styledRow);
    return body;
  };

  it('renders the Swap menu as an SVG while preserving its name and disabled state', () => {
    for (const accessibilityLabel of [undefined, 'Token actions']) {
      for (const disabled of [false, true]) {
        const body = render({
          key: 'swap-menu',
          type: 'identity',
          title: 'USDC',
          leading: { kind: 'token', image },
          trailing: [
            {
              kind: 'icon',
              name: 'DotVerSolid',
              actionKey: 'menu',
              buttonStyle: 'tertiary',
              accessibilityLabel,
              disabled,
            },
          ],
        });
        const button = body.querySelector<HTMLButtonElement>('button')!;
        expect(button.getAttribute('aria-label')).toBe(
          accessibilityLabel ?? '⋮'
        );
        expect(button.disabled).toBe(disabled);
        expect(button.textContent).toBe('');
        expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
          'true'
        );
        expect(button.querySelector('svg use')?.getAttribute('href')).toBe(
          'https://fixture.invalid/assets/DotVerSolid.svg#onekey-DotVerSolid'
        );
      }
    }
  });

  it('resolves migrated NativeList Web built-in icons through the SDK fixture provider', () => {
    const marketCopy = render({
      key: 'market-copy',
      type: 'market',
      variant: 'token',
      title: 'ONEKEY',
      price: '$1',
      change: { text: '+1%', tone: 'positive' },
      leading: { kind: 'token', image },
      webTable: {
        columns: [{ key: 'asset', width: 200 }],
        cells: [
          {
            key: 'asset',
            kind: 'asset',
            leading: { kind: 'token', image },
            title: { text: 'ONEKEY' },
            secondary: [{ text: '0x1234' }],
            hoverSecondary: [{ text: '0x1234' }],
            hoverActionKey: 'copy-address',
          },
        ],
      },
    });
    expect(
      marketCopy
        .querySelector('[data-native-list-action="copy-address"] svg use')
        ?.getAttribute('href')
    ).toBe(
      'https://fixture.invalid/assets/Copy3Outline.svg#onekey-Copy3Outline'
    );

    for (const name of [
      'ArrowTopOutline',
      'ArrowBottomOutline',
      'SwitchHorOutline',
      'CoinsOutline',
      'ShieldCheckDoneOutline',
      'UnlockedOutline',
      'Document2Outline',
      'CryptoCoinOutline',
      'ImageSquareWavesOutline',
      'DotHorOutline',
    ]) {
      const history = render({
        key: `history-${name}`,
        type: 'activity',
        presentation: 'stacked',
        leading: { kind: 'icon', name },
        title: name,
        amounts: [{ key: 'amount', text: '1 ETH' }],
      });
      expect(
        history
          .querySelector('.ok-native-list-history-visual svg use')
          ?.getAttribute('href')
      ).toBe(`https://fixture.invalid/assets/${name}.svg#onekey-${name}`);
    }
  });

  it('keeps Circle primitive and unknown icon fallback outside shared coverage', () => {
    const row: IdentityRow = {
      key: 'coverage',
      type: 'identity',
      title: 'Coverage',
      leading: { kind: 'token', image },
    };
    const circle = render({
      ...row,
      trailing: [{ kind: 'icon', name: 'Circle', actionKey: 'menu' }],
    });
    expect(circle.querySelector('svg circle')?.getAttribute('r')).toBe('12');
    expect(circle.querySelector('svg use')).toBeNull();
    const unknown = render({
      ...row,
      trailing: [{ kind: 'icon', name: 'AirplaneOutline', actionKey: 'menu' }],
    });
    expect(unknown.querySelector('svg use')).toBeNull();
    expect(unknown.querySelector('button')?.textContent).not.toBe('');
  });

  it('honors legacy identity line limits and restores them when style is cleared', () => {
    const base: IdentityRow = {
      type: 'identity',
      key: 'legacy-lines',
      leading: { kind: 'icon', name: 'coin' },
      title: 'First\nSecond',
      subtitle: 'One\nTwo',
      titleLines: 2,
      subtitleLines: 2,
      titleMatch: [{ start: 0, end: 5 }],
    };
    for (const style of [
      { title: { lines: 1 as const }, subtitle: { lines: 3 as const } },
      {},
    ]) {
      const body = render({ ...base, style });
      const title = body.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
      const subtitle = body.querySelector<HTMLElement>(
        '[data-nl-slot="subtitle"]'
      )!;
      expect(title.style.getPropertyValue('-webkit-line-clamp')).toBe(
        'title' in style ? '' : '2'
      );
      expect(title.textContent).toBe(
        'title' in style ? 'First Second' : base.title
      );
      expect(subtitle.style.getPropertyValue('-webkit-line-clamp')).toBe(
        'subtitle' in style ? '3' : '2'
      );
    }
  });

  it('uses template line height for detached multi-line clip and retains unbounded warning defaults', () => {
    const message = render({
      type: 'message',
      key: 'clip',
      title: 'Title',
      body: 'One\nTwo\nThree\nFour',
      time: 'Now',
      style: { body: { lines: 3, truncate: 'clip' } },
    });
    expect(
      message.querySelector<HTMLElement>('[data-nl-slot="body"]')!.style
        .maxHeight
    ).toBe('54px');
    const warning = render({
      type: 'system',
      key: 'warning',
      variant: 'warning',
      title: 'Warning',
      message: 'One\nTwo\nThree\nFour',
      style: { message: { truncate: 'clip' } },
    });
    const text = warning.querySelector<HTMLElement>(
      '[data-nl-slot="message"]'
    )!;
    expect(text.style.whiteSpace).toBe('pre-wrap');
    expect(text.style.maxHeight).toBe('');
    expect(text.textContent).toContain('\n');
  });

  it('applies Market badge metrics and center image fitting without changing overlays', () => {
    const body = render({
      type: 'market',
      key: 'market-badge',
      variant: 'token',
      title: 'Market',
      leading: { kind: 'token', image, networkImage: image },
      price: '$1',
      change: { text: '+1%', tone: 'positive' },
      badges: [
        {
          key: 'tag',
          text: 'Tag',
          style: {
            fontSize: 15,
            fontWeight: 'bold',
            lineHeight: 22,
            height: 30,
            horizontalPadding: 7,
          },
        },
      ],
      style: { image: { contentFit: 'center' }, leadingGap: 9 },
    });
    const badge = body.querySelector<HTMLElement>(
      '.ok-native-list-market-badge'
    )!;
    expect(badge.style.fontSize).toBe('15px');
    expect(badge.style.fontWeight).toBe('700');
    expect(badge.style.lineHeight).toBe('22px');
    expect(badge.style.height).toBe('30px');
    expect(badge.style.paddingInline).toBe('7px');
    const visual = body.querySelector<HTMLElement>('.ok-native-list-visual')!;
    expect(visual.style.marginInlineEnd).toBe('9px');
    expect(
      visual.querySelector<HTMLElement>('.ok-native-list-visual-main')!.style
        .objectFit
    ).toBe('none');
    expect(
      visual.querySelector<HTMLElement>('.ok-native-list-visual-corner')!.style
        .objectFit
    ).not.toBe('none');
  });

  it('clips a bordered Market image to the inset box with the inner radius', () => {
    const body = render({
      type: 'market',
      key: 'market-bordered-image',
      variant: 'token',
      title: 'Market',
      leading: { kind: 'token', image, borderColor: '#1f1f1f' },
      price: '$1',
      change: { text: '+1%', tone: 'positive' },
      style: {
        image: { width: 32, height: 32, shape: 'circle', cornerRadius: 16 },
      },
    });
    const visual = body.querySelector<HTMLElement>('.ok-native-list-visual')!;
    expect(visual.style.borderWidth).toBe('1px');
    expect(visual.style.boxSizing).toBe('border-box');
    const bitmap = visual.querySelector<HTMLElement>(
      '.ok-native-list-visual-main'
    )!;
    // The bitmap ends at the inset box, so an outset clip leaves flat sides.
    expect(bitmap.style.clipPath).toBe('inset(0 round 15px)');
  });

  it('keeps the compact Web quote when native Market metrics are present', () => {
    const body = render({
      type: 'market',
      key: 'market-native-metrics',
      variant: 'token',
      title: 'ETH',
      leading: { kind: 'icon', name: 'coin' },
      price: '$42',
      change: { text: '+2%', tone: 'positive' },
      metrics: [
        { key: 'price', text: '$99' },
        { key: 'change', text: '+9%' },
      ],
    });
    expect(
      body.querySelector('.ok-native-list-market-price')?.textContent
    ).toBe('$42');
    expect(
      body.querySelector('.ok-native-list-market-change')?.textContent
    ).toBe('+2%');
    expect(body.textContent).not.toContain('$99');
  });

  it('scales Market subscript runs with explicit typography and legacy change colors', () => {
    const body = render({
      type: 'market',
      key: 'market-rich',
      variant: 'token',
      title: 'Market',
      leading: { kind: 'icon', name: 'coin' },
      price: '$01',
      priceSegments: [{ text: '$0' }, { text: '1', style: 'subscript' }],
      change: {
        text: '+01',
        textSegments: [{ text: '+0' }, { text: '1', style: 'subscript' }],
        tone: 'positive',
        textColor: '#ff0000',
      },
      style: {
        price: { fontSize: 18 },
        change: { fontSize: 17, color: '#123456' },
      },
    });
    const price = body.querySelector<HTMLElement>(
      '.ok-native-list-market-price'
    )!;
    const change = body.querySelector<HTMLElement>(
      '.ok-native-list-market-change'
    )!;
    expect(
      Array.from(price.querySelectorAll('span')).map((run) => [
        run.style.fontSize,
        run.style.lineHeight,
      ])
    ).toEqual([
      ['18px', ''],
      // Legacy subscript metrics: ceil(size * 0.6) on a field-size line box.
      ['11px', '18px'],
    ]);
    expect(
      Array.from(
        change.querySelectorAll<HTMLElement>(
          '.ok-native-list-text-content > span'
        )
      ).map((run) => run.style.fontSize)
    ).toEqual(['17px', '11px']);
    expect(change.style.color).toBe('rgb(18, 52, 86)');
    const styledLine = render({
      type: 'market',
      key: 'market-rich-line',
      variant: 'token',
      title: 'Market',
      leading: { kind: 'icon', name: 'coin' },
      price: '$01',
      priceSegments: [{ text: '$0' }, { text: '1', style: 'subscript' }],
      change: { text: '+1', tone: 'positive' },
      style: { price: { fontSize: 20, lineHeight: 28 } },
    }).querySelectorAll<HTMLElement>('.ok-native-list-market-price span');
    expect(
      Array.from(styledLine).map((run) => [
        run.style.fontSize,
        run.style.lineHeight,
      ])
    ).toEqual([
      ['20px', '28px'],
      ['12px', '20px'],
    ]);
  });

  it('allows Market measurement changes while giving explicit style height precedence', () => {
    const row: RowModel = {
      type: 'market',
      key: 'market-height',
      variant: 'token',
      title: 'Market',
      leading: { kind: 'icon', name: 'coin' },
      price: '$1',
      change: { text: '+1%', tone: 'positive' },
    };
    const config = snapshot({ kind: 'linear' }, [row]);
    expect(
      estimateWebRowHeight(
        { ...row, style: { image: { height: 140 }, verticalPadding: 48 } },
        config,
        320
      )
    ).toBeGreaterThan(estimateWebRowHeight(row, config, 320));
    expect(
      estimateWebRowHeight(
        {
          ...row,
          height: 180,
          style: { image: { height: 140 }, verticalPadding: 48 },
        },
        config,
        320
      )
    ).toBe(180);
  });

  it('resolves style heights in linear, grid, horizontal, nested and footer paths without overwriting legacy heights', () => {
    const base: IdentityRow = {
      type: 'identity',
      key: 'sized',
      height: 80,
      title: 'Sized',
      leading: { kind: 'icon', name: 'coin' },
    };
    const sized: IdentityRow = {
      ...base,
      style: { container: { height: 124 } },
    };
    for (const layout of [
      { kind: 'linear' },
      { kind: 'grid', gridColumns: 2 },
      { kind: 'linear', orientation: 'horizontal' },
    ] as const) {
      expect(
        computeWebListLayout(snapshot(layout, [sized]), 360, 500).items[0]!
          .height
      ).toBe(124);
      expect(sized.height).toBe(80);
    }
    const media: RowModel = {
      type: 'mediaTile',
      variant: 'gallery',
      key: 'media-sized',
      title: 'Media',
      style: { container: { height: 150 } },
    };
    expect(
      computeWebListLayout(
        snapshot({ kind: 'grid', gridColumns: 2 }, [media]),
        360,
        500
      ).items[0]!.height
    ).toBe(150);
    const parent: IdentityRow = {
      ...base,
      key: 'parent',
      presentation: 'walletSidebar',
      style: { container: { height: 100 } },
    };
    const group: RowModel = {
      type: 'walletGroup',
      key: 'parent',
      parent,
      children: [
        { ...parent, key: 'child', style: { container: { height: 90 } } },
      ],
    };
    expect(
      estimateWebRowHeight(group, snapshot({ kind: 'linear' }, [group]), 360)
    ).toBe(204);
    const groupBody = render(group);
    expect(
      Array.from(groupBody.children).map(
        (node) => (node as HTMLElement).style.height
      )
    ).toEqual(['100px', '90px']);
    const compact = computeWebListLayout(
      snapshot({ kind: 'linear' }, [
        { ...group, style: { container: { height: 250 } } },
      ]),
      360,
      500,
      'parent'
    );
    expect(compact.items[0]!.height).toBe(68);
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const footer = {
      type: 'action',
      key: 'footer',
      actionKey: 'footer-action',
      title: 'Footer',
      height: 50,
      style: { container: { height: 92 } },
    } as const;
    const engine = new NativeListWebEngine(
      host,
      { ...snapshot({ kind: 'sectioned' }, [sized]), fixedFooter: footer },
      {},
      false
    );
    try {
      expect(
        host.querySelector<HTMLElement>('[data-native-list-row-key="sized"]')!
          .style.height
      ).toBe('124px');
      expect(
        host.querySelector<HTMLElement>(
          '.ok-native-list-footer > .ok-native-list-item'
        )!.style.height
      ).toBe('92px');
      engine.applySnapshot({
        ...snapshot({ kind: 'sectioned' }, [{ ...base, style: {} }]),
        fixedFooter: { ...footer, style: {} },
      });
      expect(
        host.querySelector<HTMLElement>('[data-native-list-row-key="sized"]')!
          .style.height
      ).toBe('80px');
      expect(
        host.querySelector<HTMLElement>(
          '.ok-native-list-footer > .ok-native-list-item'
        )!.style.height
      ).toBe('50px');
    } finally {
      engine.destroy();
    }
  });

  it('includes timestamp line limits in measured message height and respects a styled height', () => {
    const base = {
      type: 'message',
      key: 'time-height',
      title: 'Title',
      body: 'Body',
      time: 'One\nTwo\nThree',
    } as const;
    const config = snapshot({ kind: 'linear' }, [base]);
    const single = {
      ...base,
      style: { time: { lines: 1 as const, lineHeight: 22 } },
    };
    const multi = {
      ...base,
      style: { time: { lines: 3 as const, lineHeight: 22 } },
    };
    expect(
      estimateWebRowHeight(multi, config, 400) -
        estimateWebRowHeight(single, config, 400)
    ).toBe(28); // Time is beside the 38px title/body column: max(66,38)-max(22,38).
    expect(
      estimateWebRowHeight(
        { ...multi, style: { ...multi.style, container: { height: 120 } } },
        config,
        400
      )
    ).toBe(120);
  });

  it('wraps an inline warning body without a line cap and marks its horizontal border', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const engine = new NativeListWebEngine(
      host,
      {
        schemaVersion: 1,
        generation: 1,
        layout: { kind: 'linear' },
        rows: [
          {
            type: 'message',
            key: 'warning',
            title: '',
            body: 'A warning that must wrap completely',
            bodyLines: 0,
            time: '',
            presentation: 'inlineWarning',
            style: { container: { borderWidth: 1, borderColor: '#aabbcc' } },
          },
        ],
      },
      {},
      false
    );
    try {
      const row = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="warning"]'
      )!;
      const body = row.querySelector<HTMLElement>('[data-nl-slot="body"]')!;
      expect(
        row.querySelector('[data-nl-inline-warning="true"]')
      ).not.toBeNull();
      expect(body.style.whiteSpace).toBe('pre-wrap');
      expect(body.style.maxHeight).toBe('none');
    } finally {
      engine.destroy();
    }
  });

  it('rebinds a message through styled, cleared and different-template snapshots', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const message = {
      type: 'message',
      key: 'reused-message',
      title: 'First\nSecond',
      body: 'One\nTwo\nThree',
      time: 'Now',
      bodyLines: 1,
      height: 136,
      unread: true,
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [message]),
      {},
      false
    );
    const item = () =>
      host.querySelector<HTMLElement>(
        '[data-native-list-row-key="reused-message"]'
      )!;
    const body = () =>
      item().querySelector<HTMLElement>('[data-nl-slot="body"]')!;
    try {
      const wrapper = item();
      expect(body().textContent).toBe('One Two Three');
      engine.applyPatches([
        {
          type: 'message',
          key: message.key,
          changes: {
            style: {
              container: { height: 192, contentVerticalAlignment: 'bottom' },
              body: {
                lines: 3,
                lineHeight: 22,
                truncate: 'clip',
                color: '#FF0000',
              },
            },
          },
        },
      ]);
      expect(item()).toBe(wrapper);
      expect(item().style.height).toBe('192px');
      expect(body().textContent).toBe(message.body);
      expect(body().style.maxHeight).toBe('66px');
      engine.applyPatches([
        { type: 'message', key: message.key, changes: { style: {} } },
      ]);
      expect(item().style.height).toBe('136px');
      expect(body().textContent).toBe('One Two Three');
      expect(body().style.color).toBe('var(--nl-secondary)');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...message,
            title: 'Updated',
            body: 'Replacement',
            time: 'Later',
            unread: false,
          },
        ])
      );
      expect(item()).toBe(wrapper);
      expect(item().querySelector('.ok-native-list-unread')).toBeNull();
      expect(item().querySelector('[data-nl-slot="time"]')?.textContent).toBe(
        'Later'
      );
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            type: 'identity',
            key: message.key,
            title: 'Identity',
            leading: { kind: 'icon', name: 'StarOutline' },
          },
        ])
      );
      expect(item().querySelector('[data-nl-slot="body"]')).toBeNull();
      expect(item().querySelector('[data-nl-slot="time"]')).toBeNull();
      expect(item()).not.toBe(wrapper);
      expect(wrapper.isConnected).toBe(false);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [message]));
      expect(item()).toBe(wrapper);
      expect(item().style.height).toBe('136px');
      expect(body().textContent).toBe('One Two Three');
    } finally {
      engine.destroy();
    }
  });

  it('retains Rail views and image requests while resetting semantic styles and compatible pools', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const rail = {
      type: 'rail',
      key: 'rail-pilot',
      title: 'Bitcoin',
      visual: { kind: 'token', image, networkImage: image },
      badge: { key: 'change', text: '+12%', tone: 'success' },
      status: 'online',
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [rail]),
      {},
      false
    );
    const row = () =>
      host.querySelector<HTMLElement>(
        '[data-native-list-row-key="rail-pilot"]'
      )!;
    try {
      const wrapper = row();
      const body = wrapper.firstElementChild as HTMLElement;
      const title = body.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
      const visual = body.querySelector<HTMLElement>('.ok-native-list-visual')!;
      const badge = body.querySelector<HTMLElement>('[data-nl-slot="badge"]')!;
      const images = Array.from(body.querySelectorAll('img'));
      const corner = body.querySelector<HTMLElement>(
        '.ok-native-list-visual-corner'
      )!;
      const cornerStyle = corner.style.cssText;
      engine.applyPatches([
        {
          type: 'rail',
          key: rail.key,
          changes: {
            title: 'Updated',
            style: {
              container: { height: 96 },
              horizontalPadding: 12,
              verticalPadding: 10,
              leadingGap: 14,
              titleBadgeGap: 12,
              trailingGap: 10,
              title: { fontSize: 18, lineHeight: 24, lines: 2 },
              badge: { color: '#BC3030' },
              image: { width: 32, height: 24, shape: 'square' },
            },
          },
        },
      ]);
      expect(row()).toBe(wrapper);
      expect(row().firstElementChild).toBe(body);
      expect(body.querySelector('[data-nl-slot="title"]')).toBe(title);
      expect(title.textContent).toBe('Updated');
      expect(title.style.fontSize).toBe('18px');
      expect(row().style.height).toBe('96px');
      expect(visual.style.width).toBe('32px');
      expect(corner.style.cssText).toBe(cornerStyle);
      expect(Array.from(body.querySelectorAll('img'))).toEqual(images);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [rail]));
      expect(row()).toBe(wrapper);
      expect(title.style.fontSize).toBe('');
      expect(visual.style.width).toBe('20px');
      expect(row().style.height).toBe('40px');
      expect(Array.from(body.querySelectorAll('img'))).toEqual(images);
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          { ...rail, badge: undefined, status: 'none' },
        ])
      );
      expect(body.querySelector('[data-nl-slot="badge"]')).toBeNull();
      expect(body.querySelector('[data-nl-slot="status"]')).toBeNull();
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [rail]));
      expect(body.querySelector('[data-nl-slot="badge"]')).toBe(badge);
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            type: 'message',
            key: rail.key,
            title: 'Other',
            body: 'Body',
            time: '',
          },
        ])
      );
      expect(row()).not.toBe(wrapper);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [rail]));
      expect(row()).toBe(wrapper);
      expect(row().firstElementChild).toBe(body);
      expect(title.textContent).toBe(rail.title);
    } finally {
      engine.destroy();
    }
  });

  it('retains MediaTile assets and restores styles, empty states and close actions across family reuse', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const media = {
      type: 'mediaTile',
      variant: 'gallery',
      key: 'media-pilot',
      title: 'Collectible',
      subtitle: 'Collection',
      image: { ...image, contentFit: 'contain' },
      networkImage: image,
      badge: { key: 'amount', text: '×2' },
      closeActionKey: 'close',
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [media]),
      {},
      false
    );
    const current = () =>
      host.querySelector<HTMLElement>(
        '[data-native-list-row-key="media-pilot"]'
      )!;
    try {
      const wrapper = current();
      const body = wrapper.firstElementChild as HTMLElement;
      const picture = body.querySelector<HTMLElement>(
        '.ok-native-list-media-image'
      )!;
      const title = body.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...media,
            title: 'Updated',
            style: {
              container: { height: 260 },
              image: { width: 120, height: 100, contentFit: 'cover' },
              title: { fontSize: 13, lines: 2 },
              lineGap: 6,
              leadingGap: 14,
            },
          },
        ])
      );
      expect(current().firstElementChild).toBe(body);
      expect(body.querySelector('.ok-native-list-media-image')).toBe(picture);
      expect(title.textContent).toBe('Updated');
      expect(picture.style.width).toBe('120px');
      expect(picture.style.objectFit).toBe('cover');
      expect(current().style.height).toBe('260px');
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [media]));
      expect(title.style.fontSize).toBe('');
      expect(picture.style.width).toBe('');
      expect(picture.style.objectFit).toBe('contain');
      expect(current().style.height).toBe('244px');
      expect(
        body
          .querySelector('[data-native-list-action="close"]')
          ?.getAttribute('data-native-list-anchor-source')
      ).toBe('mediaClose');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          { ...media, imageState: 'error', closeActionKey: undefined },
        ])
      );
      expect(body.querySelector('[data-state="error"]')).not.toBeNull();
      expect(body.querySelector('[data-native-list-action]')).toBeNull();
      expect(picture.isConnected).toBe(false);
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            type: 'rail',
            key: media.key,
            title: 'Other',
            visual: { kind: 'icon', name: 'star' },
          },
        ])
      );
      expect(current()).not.toBe(wrapper);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [media]));
      expect(current()).toBe(wrapper);
      expect(current().firstElementChild).toBe(body);
      expect(title.textContent).toBe(media.title);
      expect(body.querySelectorAll('img')).toHaveLength(2);
    } finally {
      engine.destroy();
    }
  });

  it('retains Activity images while resetting amount styles and footer actions', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row = {
      type: 'activity',
      key: 'tx',
      leading: {
        kind: 'image',
        image: { uri: 'https://example.com/a.png', width: 40, height: 40 },
      },
      title: 'Received',
      description: 'From Alice',
      status: 'Failed',
      primaryAmount: '+1 BTC',
      secondaryAmount: '$42',
      footerActions: [{ key: 'retry', label: 'Retry' }],
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      {},
      false
    );
    const body = host.querySelector<HTMLElement>(
      '[data-nl-renderer="activity"]'
    )!;
    const image = body.querySelector('img');
    try {
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...row,
            style: {
              container: { height: 120 },
              primaryAmount: { fontSize: 12 },
              status: { color: '#ff0000' },
              image: { width: 28 },
            },
          },
        ])
      );
      expect(body.querySelector('img')).toBe(image);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="primaryAmount"]')!.style
          .fontSize
      ).toBe('12px');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          { ...row, status: 'Confirmed', footerActions: undefined },
        ])
      );
      expect(body.querySelector('img')).toBe(image);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="primaryAmount"]')!.style
          .fontSize
      ).toBe('');
      expect(
        body.querySelector('[data-native-list-action="retry"]')
      ).toBeNull();
      expect(body.textContent).toContain('Confirmed');
    } finally {
      engine.destroy();
    }
  });

  it('takes the Activity description action text from descriptionActionStart, never from the string', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: ActivityRow = {
      type: 'activity',
      key: 'tx',
      leading: { kind: 'image', image },
      title: 'Send',
      amounts: [{ key: 'send', text: '-1 ETH' }],
      description: 'Router • V2',
      descriptionActionKey: 'address-info',
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      {},
      false
    );
    const body = host.querySelector<HTMLElement>(
      '[data-nl-renderer="activity"]'
    )!;
    const description = () =>
      body.querySelector<HTMLElement>('[data-nl-slot="description"]')!;
    const action = () =>
      description().querySelector<HTMLElement>('[data-native-list-action]');
    const bind = (changes: Partial<ActivityRow>) =>
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [{ ...row, ...changes }])
      );
    try {
      // A label holding the separator a time prefix would use is one action.
      expect(action()?.dataset.nativeListAction).toBe('address-info');
      expect(action()?.textContent).toBe('Router • V2');
      expect(description().textContent).toBe('Router • V2');
      const style = {
        description: { letterSpacing: 4, tabularNumbers: false },
      };
      bind({ style });
      expect(description().style.letterSpacing).toBe('4px');
      expect(description().style.fontVariantNumeric).toBe('proportional-nums');
      expect(action()?.style.letterSpacing).toBe('inherit');
      expect(action()?.style.fontVariantNumeric).toBe('inherit');

      bind({
        description: '08:48 • Router • V2',
        descriptionActionStart: 8,
        style,
      });
      expect(action()?.style.letterSpacing).toBe('inherit');
      expect(action()?.textContent).toBe('Router • V2');
      expect(description().textContent).toBe('08:48 • Router • V2');

      // UTF-16 units: the emoji counts two.
      const prefix = '🕘 08:48 • ';
      bind({
        description: `${prefix}Router`,
        descriptionActionStart: prefix.length,
      });
      expect(action()?.textContent).toBe('Router');
      expect(description().textContent).toBe(`${prefix}Router`);

      // A start at the end leaves no action text.
      bind({ description: '08:48 • ', descriptionActionStart: 8 });
      expect(action()).toBeNull();
      expect(description().textContent).toBe('08:48 • ');

      // Without the key the offset splits nothing.
      bind({
        description: '08:48 • Router',
        descriptionActionStart: 8,
        descriptionActionKey: undefined,
      });
      expect(action()).toBeNull();
      expect(description().textContent).toBe('08:48 • Router');

      bind({});
      expect(action()?.textContent).toBe('Router • V2');
    } finally {
      engine.destroy();
    }
  });

  it('keeps room for the Activity description action behind a prefix wider than the row', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    Object.defineProperty(host, 'clientWidth', { value: 160 });
    document.body.appendChild(host);
    const prefix = 'Received from a very long counterparty name • ';
    const row: ActivityRow = {
      type: 'activity',
      key: 'tx',
      leading: { kind: 'image', image },
      title: 'Send',
      amounts: [{ key: 'send', text: '-1 ETH' }],
      description: `${prefix}Router`,
      descriptionActionKey: 'address-info',
      descriptionActionStart: prefix.length,
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      {},
      false
    );
    const description = host.querySelector<HTMLElement>(
      '[data-nl-slot="description"]'
    )!;
    const [prefixNode, action] = Array.from(
      description.children
    ) as HTMLElement[];
    try {
      expect(prefixNode!.textContent).toBe(prefix);
      expect(action!.dataset.nativeListAction).toBe('address-info');
      // The prefix keeps its own width but can never take the whole line: it
      // is capped short of the row and truncates, so the action after it
      // cannot be squeezed to nothing.
      expect(prefixNode!.style.flexShrink).toBe('0');
      expect(prefixNode!.style.maxWidth).toBe('calc(100% - 3em)');
      expect(prefixNode!.style.overflow).toBe('hidden');
      expect(prefixNode!.style.textOverflow).toBe('ellipsis');
      expect(action!.style.display).toBe('block');
      expect(action!.style.minWidth).toBe('0');

      // Nothing is reserved when no action text follows the prefix.
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...row,
            description: prefix,
            descriptionActionStart: prefix.length,
          },
        ])
      );
      expect(prefixNode!.style.maxWidth).toBe('100%');
      expect(action!.style.display).toBe('none');
    } finally {
      engine.destroy();
    }
  });

  it.each([false, true])(
    'removes and restores the Activity leading slot on %s rich rows',
    (rich) => {
      const { document } = new JSDOM('<!doctype html><body></body>').window;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const row: ActivityRow = {
        type: 'activity',
        key: 'tx',
        leading: { kind: 'image', image },
        title: 'Send',
        description: 'To Alice',
        footerActions: [{ key: 'speed-up', label: 'Speed up' }],
        ...(rich
          ? { amounts: [{ key: 'send', text: '-1 ETH' }] }
          : {
              primaryAmount: '-1 ETH',
            }),
      };
      const engine = new NativeListWebEngine(
        host,
        snapshot({ kind: 'sectioned' }, [row]),
        {},
        false
      );
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="activity"]'
      )!;
      const visual = () =>
        rich
          ? body.querySelector<HTMLElement>('.ok-native-list-history-visual')!
          : body;
      const action = () =>
        body.querySelector<HTMLElement>(
          '[data-native-list-action="speed-up"]'
        )!;
      try {
        expect(visual().querySelector('img')).not.toBeNull();
        engine.applySnapshot(
          snapshot({ kind: 'sectioned' }, [
            {
              ...row,
              hideLeading: true,
            },
          ])
        );
        expect(visual().querySelector('img')).toBeNull();
        expect(body.textContent).toContain('-1 ETH');
        expect(action()).not.toBeNull();
        if (rich) {
          expect(visual().style.display).toBe('none');
          expect(
            body.querySelector<HTMLElement>('.ok-native-list-history-identity')!
              .style.gap
          ).toBe('0');
          expect(
            body.querySelector<HTMLElement>('.ok-native-list-history-actions')!
              .style.paddingLeft
          ).toBe('0px');
        } else {
          expect(body.firstElementChild?.className).toBe('ok-native-list-flex');
        }
        engine.applySnapshot(snapshot({ kind: 'sectioned' }, [row]));
        expect(visual().querySelector('img')).not.toBeNull();
        if (rich) {
          expect(visual().style.display).not.toBe('none');
          expect(
            body.querySelector<HTMLElement>('.ok-native-list-history-actions')!
              .style.paddingLeft
          ).toBe('52px');
        }
      } finally {
        engine.destroy();
      }
    }
  );

  it('restores System warning styles and replaces variant content in its own host', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const warning = {
      type: 'system',
      key: 'status',
      variant: 'warning',
      title: 'Warning',
      message: 'Multiple lines of warning content',
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [warning]),
      {},
      false
    );
    const body = host.querySelector<HTMLElement>(
      '[data-nl-renderer="system"]'
    )!;
    // Text styles rebuild the text nodes (see the set→clear regression test);
    // the renderer host is what stays.
    const title = () =>
      body.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
    try {
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...warning,
            style: {
              container: { height: 160 },
              title: { fontSize: 18, lines: 2 },
              message: { lines: 1, truncate: 'clip' },
              lineGap: 8,
            },
          },
        ])
      );
      expect(host.querySelector('[data-nl-renderer="system"]')).toBe(body);
      expect(title().style.fontSize).toBe('18px');
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [warning]));
      expect(host.querySelector('[data-nl-renderer="system"]')).toBe(body);
      expect(title().style.fontSize).toBe('');
      expect(body.style.rowGap).toBe('');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            type: 'system',
            key: 'status',
            variant: 'loading',
            loadingStyle: 'spinner',
          },
        ])
      );
      expect(host.querySelector('[data-nl-renderer="system"]')).toBe(body);
      expect(body.querySelector('[data-nl-slot="title"]')).toBeNull();
      expect(body.querySelector('[role="progressbar"]')).not.toBeNull();
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            type: 'system',
            key: 'status',
            variant: 'retry',
            message: 'Retry connection',
            actionKey: 'retry',
          },
        ])
      );
      expect(body.querySelector('[role="progressbar"]')).toBeNull();
      // Legacy Web: a non-Market retry shows only its message; the row press
      // carries the retry action.
      expect(
        body.querySelector('[data-native-list-action="retry"]')
      ).toBeNull();
      expect(body.textContent).toBe('Retry connection');
    } finally {
      engine.destroy();
    }
  });

  it('preserves Action views through style clearing and selection echoes', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const action = {
      type: 'action',
      key: 'action-pilot',
      title: 'Action',
      actionKey: 'open',
      icon: { kind: 'icon', name: 'PlusSmallOutline' },
      checkbox: {
        kind: 'checkbox',
        state: 'unchecked',
        target: { scope: 'list' },
      },
      trailing: [
        {
          kind: 'value',
          text: '$0.012',
          textSegments: [
            { text: '$0.0' },
            { text: '5', style: 'subscript' },
            { text: '12' },
          ],
        },
        { kind: 'checkbox', state: 'unchecked', target: { scope: 'row' } },
      ],
    } as const;
    const selectable = {
      type: 'identity',
      key: 'selectable',
      title: 'Other',
      leading: { kind: 'icon', name: 'star' },
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [action, selectable]),
      {},
      false
    );
    const current = () =>
      host.querySelector<HTMLElement>(
        '[data-native-list-row-key="action-pilot"]'
      )!;
    try {
      const wrapper = current();
      const body = wrapper.firstElementChild as HTMLElement;
      const title = body.querySelector('[data-nl-slot="title"]');
      const icon = body.querySelector('.ok-native-list-visual');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...action,
            style: {
              container: { height: 100 },
              title: { fontSize: 20, lines: 2 },
              value: { fontSize: 12, lines: 1 },
              leadingGap: 18,
              image: { width: 28, height: 30 },
            },
          },
        ])
      );
      expect(current().firstElementChild).toBe(body);
      expect(body.querySelector('[data-nl-slot="title"]')).toBe(title);
      expect(body.querySelector('.ok-native-list-visual')).toBe(icon);
      expect(current().style.height).toBe('100px');
      expect((icon as HTMLElement).style.width).toBe('28px');
      expect((icon as HTMLElement).style.height).toBe('30px');
      const selected = snapshot({ kind: 'sectioned' }, [action, selectable]);
      engine.applySnapshot({
        ...selected,
        selection: { ...selected.selection!, selectedKeys: [selectable.key] },
      });
      expect(current().firstElementChild).toBe(body);
      expect(current().style.height).toBe('60px');
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="title"]')!.style
          .fontSize
      ).toBe('');
      expect(
        body.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')
      ).toBe('true');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            type: 'message',
            key: action.key,
            title: 'Other',
            body: 'Body',
            time: '',
          },
        ])
      );
      expect(current()).not.toBe(wrapper);
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [action, selectable])
      );
      expect(current()).toBe(wrapper);
      expect(
        body.querySelector('[role="checkbox"]')?.getAttribute('aria-checked')
      ).toBe('false');
    } finally {
      engine.destroy();
    }
  });

  it('recomputes horizontal Rail placement from styled metrics and restores default widths', () => {
    const rail = {
      type: 'rail',
      key: 'one',
      title: 'BTC',
      visual: { kind: 'icon', name: 'StarOutline' },
      badge: { key: 'change', text: '+1%' },
    } as const;
    const layout = (row: RowModel) =>
      computeWebListLayout(
        snapshot(
          { kind: 'linear', orientation: 'horizontal', itemSpacing: 8 },
          [row, { ...rail, key: 'two' }]
        ),
        390,
        200
      );
    const plain = layout(rail);
    const styled = layout({
      ...rail,
      style: {
        title: { fontSize: 24 },
        horizontalPadding: 12,
        leadingGap: 16,
        titleBadgeGap: 12,
        image: { width: 32 },
      },
    });
    expect(styled.items[0]!.width).toBeGreaterThan(plain.items[0]!.width);
    expect(styled.items[1]!.x - plain.items[1]!.x).toBe(
      styled.items[0]!.width - plain.items[0]!.width
    );
    expect(layout({ ...rail, style: {} })).toEqual(plain);
  });

  it('retains Message text and image slots through content/style updates and cancels removed retries', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const message = {
      type: 'message',
      key: 'persistent',
      title: 'First',
      body: 'Body',
      time: 'Now',
      height: 136,
      leading: {
        kind: 'token',
        image: { ...image, retryTimes: 2 },
        networkImage: image,
      },
      thumbnail: image,
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [message]),
      {},
      false
    );
    const row = () =>
      host.querySelector<HTMLElement>(
        '[data-native-list-row-key="persistent"]'
      )!;
    try {
      const body = row().firstElementChild!;
      const title = body.querySelector('[data-nl-slot="title"]')!;
      const images = Array.from(body.querySelectorAll('img'));
      expect(images).toHaveLength(3);
      const corner = body.querySelector<HTMLElement>(
        '.ok-native-list-visual-corner'
      )!;
      const cornerStyle = corner.style.cssText;
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...message,
            title: 'Updated',
            style: {
              image: { width: 56, height: 32, cornerRadius: 3 },
              title: { fontSize: 18 },
            },
          },
        ])
      );
      expect(row().firstElementChild).toBe(body);
      expect(body.querySelector('[data-nl-slot="title"]')).toBe(title);
      expect(title.textContent).toBe('Updated');
      expect(corner.style.cssText).toBe(cornerStyle);
      expect(Array.from(body.querySelectorAll('img'))).toEqual(images);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [message]));
      expect(Array.from(body.querySelectorAll('img'))).toEqual(images);
      expect((title as HTMLElement).style.fontSize).toBe('15px');
      const source = images[0]!.src;
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          { ...message, leading: undefined, thumbnail: undefined },
        ])
      );
      images[0]!.dispatchEvent(new document.defaultView!.Event('error'));
      expect(images[0]!.isConnected).toBe(false);
      expect(images[0]!.src).toBe(source);
      expect(body.querySelector('img')).toBeNull();
      expect(body.querySelector('[data-nl-slot="title"]')).toBe(title);
    } finally {
      engine.destroy();
    }
  });

  it('reuses only compatible row hosts after removal, insertion and index changes', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const message = {
      type: 'message',
      key: 'old-message',
      title: 'Old',
      body: 'Old body',
      time: 'Now',
      style: { container: { height: 192 }, body: { color: '#FF0000' } },
    } as const;
    const identity = {
      type: 'identity',
      key: 'identity',
      title: 'Identity',
      leading: { kind: 'icon', name: 'StarOutline' },
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [message, identity]),
      {},
      false
    );
    const item = (key: string) =>
      host.querySelector<HTMLElement>(`[data-native-list-row-key="${key}"]`)!;
    try {
      const messageHost = item(message.key);
      const identityHost = item(identity.key);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, []));
      expect(messageHost.isConnected).toBe(false);
      expect(identityHost.isConnected).toBe(false);
      const replacement = {
        type: 'message',
        key: 'new-message',
        title: 'New',
        body: 'Fresh',
        time: 'Later',
        height: 136,
      } as const;
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [identity, replacement])
      );
      expect(item(identity.key)).toBe(identityHost);
      expect(item(replacement.key)).toBe(messageHost);
      expect(messageHost.style.height).toBe('136px');
      expect(
        messageHost.querySelector<HTMLElement>('[data-nl-slot="body"]')!.style
          .color
      ).toBe('var(--nl-secondary)');
      expect(messageHost.textContent).toContain('Fresh');
      expect(messageHost.textContent).not.toContain('Old body');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [replacement, identity])
      );
      expect(item(identity.key)).toBe(identityHost);
      expect(item(replacement.key)).toBe(messageHost);
    } finally {
      engine.destroy();
    }
  });

  it('preserves the value-pair break inside a shared multi-line budget', () => {
    const base: IdentityRow = {
      type: 'identity',
      key: 'pair-lines',
      title: 'Pair',
      leading: { kind: 'icon', name: 'coin' },
      trailing: [{ kind: 'valuePair', primary: 'One', secondary: 'Two' }],
    };
    const multi = render({
      ...base,
      style: { value: { lines: 3, truncate: 'clip' } },
    }).querySelector<HTMLElement>('[data-nl-slot="value"]')!;
    expect(multi.textContent).toBe('One\nTwo');
    expect(multi.lastElementChild?.getAttribute('style')).toContain(
      'white-space: inherit'
    );
    const single = render({
      ...base,
      style: { value: { lines: 1 } },
    }).querySelector<HTMLElement>('[data-nl-slot="value"]')!;
    expect(single.textContent).toBe('One Two');
  });

  it('applies optional medium weight only to the primary value-pair line and clears it on rebind', () => {
    const base: IdentityRow = {
      type: 'identity',
      key: 'weighted-pair',
      title: 'Pair',
      leading: { kind: 'icon', name: 'coin' },
      trailing: [
        {
          kind: 'valuePair',
          primary: '$3.00',
          secondary: '1 ETH',
          primaryFontWeight: 'medium',
        },
      ],
    };
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [base]),
      {},
      false
    );
    try {
      const lines = () =>
        host.querySelectorAll<HTMLElement>('.ok-native-list-amounts > span');
      expect(lines()[0].style.fontWeight).toBe('500');
      expect(lines()[0].style.fontFamily).toBe('var(--nl-font-medium)');
      expect(lines()[1].style.fontWeight).toBe('');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...base,
            trailing: [
              { kind: 'valuePair', primary: '$4.00', secondary: '2 ETH' },
            ],
          },
        ])
      );
      expect(lines()[0].style.fontWeight).toBe('');
      expect(lines()[1].style.fontWeight).toBe('');
    } finally {
      engine.destroy();
    }
  });

  it('renders both segmented value-pair lines and clears runs on a plain rebind', () => {
    const base: IdentityRow = {
      type: 'identity',
      key: 'tiny-pair',
      title: 'Tiny',
      leading: { kind: 'icon', name: 'coin' },
      trailing: [
        {
          kind: 'valuePair',
          primary: '0.001',
          secondary: '$0.01',
          primaryTextSegments: [
            { text: '0.00' },
            { text: '1', style: 'subscript' },
          ],
          secondaryTextSegments: [
            { text: '$0.0' },
            { text: '1', style: 'subscript' },
          ],
        },
      ],
      style: { value: { fontSize: 18, color: '#123456' } },
    };
    const rich = render(base);
    const lines = rich.querySelectorAll<HTMLElement>(
      '.ok-native-list-amounts > span'
    );
    expect(Array.from(lines, (line) => line.textContent)).toEqual([
      '0.001',
      '$0.01',
    ]);
    expect(
      Array.from(
        rich.querySelectorAll<HTMLElement>('[data-nl-segment="subscript"]'),
        (run) => [run.textContent, run.style.fontSize, run.style.color]
      )
    ).toEqual([
      ['1', '11px', 'rgb(18, 52, 86)'],
      ['1', '11px', 'rgb(18, 52, 86)'],
    ]);
    const plain = render({
      ...base,
      trailing: [{ kind: 'valuePair', primary: '10', secondary: '$2' }],
    });
    expect(plain.textContent).toContain('10\n$2');
    expect(plain.querySelector('[data-nl-segment="subscript"]')).toBeNull();
    const empty = render({
      ...base,
      trailing: [
        {
          kind: 'valuePair',
          primary: '10',
          secondary: '$2',
          primaryTextSegments: [],
          secondaryTextSegments: [],
        },
      ],
    });
    expect(empty.textContent).toContain('10\n$2');
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [base]),
      {},
      false
    );
    try {
      const row = () =>
        host.querySelector<HTMLElement>(
          '[data-native-list-row-key="tiny-pair"]'
        )!;
      const wrapper = row();
      expect(
        wrapper.querySelectorAll('[data-nl-segment="subscript"]')
      ).toHaveLength(2);
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...base,
            trailing: [{ kind: 'valuePair', primary: '10', secondary: '$2' }],
          },
        ])
      );
      expect(row()).toBe(wrapper);
      expect(row().querySelector('[data-nl-segment="subscript"]')).toBeNull();
      expect(row().querySelector('.ok-native-list-amounts')?.textContent).toBe(
        '10\n$2'
      );
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...base,
            trailing: [
              {
                kind: 'valuePair',
                primary: '11',
                secondary: '$3',
                primaryTextSegments: [],
                secondaryTextSegments: [],
              },
            ],
          },
        ])
      );
      expect(row()).toBe(wrapper);
      expect(row().querySelector('.ok-native-list-amounts')?.textContent).toBe(
        '11\n$3'
      );
    } finally {
      engine.destroy();
    }
  });

  it('keeps the media leading gap independent of container alignment', () => {
    const body = render({
      type: 'mediaTile',
      key: 'media-gap',
      variant: 'gallery',
      title: 'Media',
      image,
      style: {
        leadingGap: 11,
        container: { contentVerticalAlignment: 'bottom' },
      },
    });
    expect(
      body.querySelector<HTMLElement>('.ok-native-list-media-meta')!.style
        .paddingTop
    ).toBe('11px');
    expect(
      body.querySelector<HTMLElement>('.ok-native-list-media-image')!.style
        .marginBottom
    ).toBe('');
  });

  it('shares container appearance across every template without styling nested text', () => {
    const parent: IdentityRow = {
      type: 'identity',
      key: 'parent',
      presentation: 'walletSidebar',
      leading: { kind: 'icon', name: 'coin' },
      title: 'Parent',
    };
    const allRows: RowModel[] = [
      ...rows,
      {
        type: 'market',
        key: 'all-market',
        variant: 'token',
        title: 'Market',
        leading: { kind: 'icon', name: 'coin' },
        price: '$1',
        change: { text: '+1%', tone: 'positive' },
      },
      {
        type: 'walletGroup',
        key: parent.key,
        parent,
        children: [{ ...parent, key: 'child' }],
      },
    ];
    for (const row of allRows) {
      const body = render({
        ...row,
        style: {
          container: {
            height: 141,
            backgroundColor: '#123456',
            borderWidth: 2,
            borderColor: '#abcdef',
            cornerRadius: 7,
            contentVerticalAlignment: 'bottom',
          },
        },
      } as RowModel);
      expect(
        estimateWebRowHeight(
          { ...row, style: { container: { height: 141 } } } as RowModel,
          snapshot({ kind: 'linear' }, [row]),
          320
        )
      ).toBe(141);
      expect(body.style.getPropertyValue('--nl-container-background')).toBe(
        '#123456'
      );
      expect(body.style.borderRadius).toBe('7px');
      expect(body.getAttribute('data-nl-container-border')).toBe('true');
      expect(body.style.getPropertyValue('--nl-container-border-width')).toBe(
        '2px'
      );
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="title"]')?.style
          .color ?? ''
      ).toBe(row.type === 'message' ? 'var(--nl-primary)' : '');
    }
  });

  it('treats rich text as one single-line budget and keeps badges independent', () => {
    const body = render({
      type: 'identity',
      key: 'rich-lines',
      leading: { kind: 'icon', name: 'coin' },
      title: 'Bit\r\ncoin',
      titleMatch: [{ start: 0, end: 4 }],
      badges: [{ key: 'badge', text: 'Badge' }],
      style: {
        title: {
          lines: 1,
          truncate: 'clip',
          verticalAlignment: 'bottom',
          offsetY: -2,
        },
      },
    });
    const title = body.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
    const content = title.querySelector<HTMLElement>(
      '.ok-native-list-text-content'
    )!;
    expect(title.textContent).toBe('Bit coin');
    expect(title.style.justifyContent).toBe('flex-end');
    expect(content.style.whiteSpace).toBe('nowrap');
    expect(content.style.textOverflow).toBe('clip');
    expect(content.style.transform).toBe('translateY(-2px)');
    expect(
      body.querySelector('[data-nl-slot="badge"] .ok-native-list-text-content')
    ).toBeNull();
  });

  it('lets message style override legacy line limits and distinguishes multi-line clipping', () => {
    const message = {
      type: 'message',
      key: 'message-lines',
      title: 'Message',
      body: 'First\nSecond\nThird\nFourth',
      time: 'Now',
      bodyLines: 1,
    } as const;
    const tail = render({
      ...message,
      style: { body: { lines: 3 } },
    }).querySelector<HTMLElement>('[data-nl-slot="body"]')!;
    expect(tail.style.getPropertyValue('-webkit-line-clamp')).toBe('3');
    expect(tail.style.whiteSpace).toBe('pre-wrap');
    expect(tail.textContent).toBe(message.body);
    const clip = render({
      ...message,
      style: { body: { lines: 3, lineHeight: 18, truncate: 'clip' } },
    }).querySelector<HTMLElement>('[data-nl-slot="body"]')!;
    expect(clip.style.getPropertyValue('-webkit-line-clamp')).toBe('');
    expect(clip.style.maxHeight).toBe('54px');
    expect(clip.style.textOverflow).toBe('clip');
  });

  it('restores legacy container appearance and fixed allocation after styles are removed', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const base: IdentityRow = {
      type: 'identity',
      key: 'container-reset',
      leading: { kind: 'icon', name: 'coin' },
      title: 'Text',
      height: 80,
      opacity: 0.6,
      backgroundColor: '#ffffff',
      disabled: true,
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [
        {
          ...base,
          style: {
            container: {
              backgroundColor: '#123456',
              opacity: 0.8,
              cornerRadius: 8,
              borderWidth: 2,
              borderColor: '#654321',
            },
            title: { lines: 3, truncate: 'clip' },
          },
        },
      ]),
      {},
      false
    );
    try {
      const item = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="container-reset"]'
      )!;
      expect(item.style.opacity).toBe('0.4');
      const height = item.style.height;
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [{ ...base, style: {} }])
      );
      expect(item.style.opacity).toBe('0.3');
      expect(item.style.height).toBe(height);
      expect(
        item.firstElementChild?.getAttribute('data-nl-container-background')
      ).toBeNull();
      expect((item.firstElementChild as HTMLElement).style.borderRadius).toBe(
        ''
      );
      expect(
        item.querySelector<HTMLElement>('[data-nl-slot="title"]')?.style
          .maxHeight
      ).toBe('');
    } finally {
      engine.destroy();
    }
  });

  it('keeps the text layout through fast Market quote updates', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const base = {
      type: 'market',
      key: 'quote-layout',
      variant: 'token',
      height: 108,
      title: 'Market',
      leading: { kind: 'icon', name: 'coin' },
      price: '$1',
      change: { text: 'Up\n1%', tone: 'positive' },
      style: {
        changeHeight: 76,
        change: {
          lines: 2,
          truncate: 'clip',
          verticalAlignment: 'bottom',
          offsetY: 2,
        },
      },
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [base]),
      {},
      false
    );
    try {
      for (let quote = 2; quote <= 5; quote++) {
        engine.applySnapshot(
          snapshot({ kind: 'sectioned' }, [
            {
              ...base,
              price: `$${quote}`,
              change: { ...base.change, text: `Up\n${quote}%` },
            },
          ])
        );
        const change = host.querySelector<HTMLElement>(
          '.ok-native-list-market-change'
        )!;
        expect(change.textContent).toBe(`Up\n${quote}%`);
        expect(change.style.justifyContent).toBe('flex-end');
        expect(
          change.querySelectorAll('.ok-native-list-text-content')
        ).toHaveLength(1);
        const content = change.firstElementChild as HTMLElement;
        expect(content.style.maxHeight).toBe('2lh');
        expect(content.style.transform).toBe('translateY(2px)');
      }
    } finally {
      engine.destroy();
    }
  });

  it('styles primary and secondary data independently without restyling badges', () => {
    const body = render({
      type: 'dataRow',
      key: 'data',
      columns: [
        {
          key: 'asset',
          text: 'BTC',
          secondaryLeadingText: '1',
          secondaryText: 'Bitcoin',
        },
        { key: 'price', text: '$1' },
      ],
      badges: [{ key: 'tag', text: 'Tag' }],
      style: {
        columns: { fontSize: 22, color: '#112233', alignment: 'end' },
        columnSecondary: { fontSize: 11, color: '#445566' },
        lineGap: 9,
        titleBadgeGap: 12,
      },
    });
    const primary = body.querySelector<HTMLElement>(
      '[data-nl-slot="columns"]'
    )!;
    const secondary = Array.from(
      body.querySelectorAll<HTMLElement>('[data-nl-slot="columnSecondary"]')
    );
    expect(primary.style.fontSize).toBe('22px');
    expect(primary.textContent).toBe('BTC');
    expect(primary.style.textAlign).toBe('end');
    expect(secondary.map((node) => node.textContent)).toEqual(['1', 'Bitcoin']);
    expect(secondary.every((node) => node.style.fontSize === '11px')).toBe(
      true
    );
    expect(
      body.querySelector<HTMLElement>('[data-nl-slot="badge"]')!.style.fontSize
    ).toBe('');
    expect(
      body.querySelector<HTMLElement>('.ok-native-list-data-cell')!.style.rowGap
    ).toBe('9px');
  });

  it('keeps explicit media dimensions and independent caption spacing', () => {
    const body = render({
      type: 'mediaTile',
      variant: 'gallery',
      key: 'media',
      title: 'Title',
      subtitle: 'Subtitle',
      image,
      style: {
        image: {
          width: 80,
          height: 60,
          shape: 'square',
          contentFit: 'contain',
        },
        leadingGap: 13,
        lineGap: 5,
      },
    });
    const bitmap = body.querySelector<HTMLElement>(
      '.ok-native-list-media-image'
    )!;
    expect(bitmap.style.width).toBe('80px');
    expect(bitmap.style.height).toBe('60px');
    expect(bitmap.style.objectFit).toBe('contain');
    expect(bitmap.style.borderRadius).toBe('0px');
    expect(
      body.querySelector<HTMLElement>('.ok-native-list-media-meta')!.style
        .rowGap
    ).toBe('5px');
  });

  it('keeps title and badge styling independent even with search highlights', () => {
    const body = render({
      type: 'identity',
      leading: { kind: 'icon', name: 'coin' },
      key: 'badge',
      title: 'Bitcoin',
      titleMatch: [{ start: 0, end: 3 }],
      badges: [{ key: 'tag', text: 'Tag' }],
      style: {
        title: { fontSize: 24, color: '#112233' },
        badge: { fontSize: 10 },
        titleBadgeGap: 7,
      },
    });
    const title = body.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
    const badge = body.querySelector<HTMLElement>('[data-nl-slot="badge"]')!;
    expect(title.textContent).toBe('Bitcoin');
    expect(title.contains(badge)).toBe(false);
    expect(
      title.querySelector<HTMLElement>('.ok-native-list-info')!.style.color
    ).toBe('rgb(17, 34, 51)');
    expect(badge.style.fontSize).toBe('10px');
  });

  it('applies missing status, rich subtitle and retry action roles', () => {
    const activity = render({
      type: 'activity',
      leading: { kind: 'icon', name: 'coin' },
      key: 'a',
      title: 'Sent',
      status: 'Pending',
      style: { status: { fontSize: 19 } },
    });
    expect(
      activity.querySelector<HTMLElement>('[data-nl-slot="status"]')!.style
        .fontSize
    ).toBe('19px');
    const identity = render({
      type: 'identity',
      leading: { kind: 'icon', name: 'coin' },
      key: 'i',
      title: 'Wallet',
      subtitleSegments: [{ text: 'Balance' }],
      style: { subtitle: { fontSize: 18 } },
    });
    expect(
      identity.querySelector<HTMLElement>('[data-nl-slot="subtitle"]')!.style
        .fontSize
    ).toBe('18px');
    // Legacy Web draws no retry button, so `style.actionText` has no Web
    // target (it styles the native retry button only).
    const retry = render({
      type: 'system',
      key: 's',
      variant: 'retry',
      presentation: 'market',
      message: 'Failed',
      actionText: 'Try again',
      actionKey: 'retry',
      style: { actionText: { fontSize: 20 }, message: { fontSize: 15 } },
    });
    expect(retry.querySelector('[data-nl-slot="actionText"]')).toBeNull();
    expect(retry.querySelector('button')).toBeNull();
    expect(
      retry.querySelector<HTMLElement>('[data-nl-slot="message"]')!.style
        .fontSize
    ).toBe('15px');
  });

  it('applies header accessory spacing and keeps rail badge before status', () => {
    const header = render({
      type: 'sectionHeader',
      key: 'h',
      sectionKey: 'assets',
      title: 'Assets',
      value: '$1',
      checkbox: {
        kind: 'checkbox',
        state: 'unchecked',
        target: { scope: 'list' },
      },
      style: { trailingGap: 17 },
    });
    expect(
      (header.lastElementChild as HTMLElement).style.marginInlineStart
    ).toContain('17px');
    const rail = render({
      type: 'rail',
      visual: { kind: 'icon', name: 'coin' },
      key: 'r',
      title: 'Wallet',
      badge: { key: 'tag', text: 'Tag' },
      status: 'online',
    });
    expect(
      Array.from(rail.querySelectorAll<HTMLElement>('[data-nl-slot]')).map(
        (node) => node.dataset.nlSlot
      )
    ).toEqual(['title', 'badge', 'status']);
  });

  it('styles the first value accessory independently of preceding controls', () => {
    const body = render({
      type: 'identity',
      key: 'value',
      title: 'Wallet',
      leading: { kind: 'icon', name: 'coin' },
      trailing: [
        { kind: 'checkbox', state: 'unchecked' },
        { kind: 'valuePair', primary: '$10', secondary: '2 BTC' },
      ],
      style: { value: { fontSize: 19, color: '#123456' } },
    });
    const value = body.querySelector<HTMLElement>('[data-nl-slot="value"]')!;
    expect(value.textContent).toBe('$10\n2 BTC');
    expect(value.style.fontSize).toBe('19px');
    expect(
      Array.from(value.children).every(
        (run) => (run as HTMLElement).style.fontSize === '19px'
      )
    ).toBe(true);
    expect(body.querySelector('[data-nl-slot="valueSecondary"]')).toBeNull();
  });

  it('spaces identity trailing accessories without separating the lines of a value pair', () => {
    const body = render({
      type: 'identity',
      key: 'network',
      title: 'Arbitrum',
      subtitle: '88.0%',
      leading: { kind: 'icon', name: 'coin' },
      trailing: [
        { kind: 'valuePair', primary: '0.002909', secondary: '$40.96' },
        { kind: 'chevron' },
      ],
      style: { trailingGap: 12 },
    });
    const accessories = body.querySelector<HTMLElement>(
      '.ok-native-list-accessories'
    )!;
    const pair = body.querySelector<HTMLElement>('.ok-native-list-amounts')!;
    expect(pair.parentElement).toBe(accessories);
    expect(accessories.style.gap).toBe('12px');
    // A value pair is one accessory: trailingGap never spreads its two lines.
    expect(pair.style.gap).toBe('');
  });

  it('tags each slot with the model field it renders', () => {
    const body = render({
      type: 'message',
      key: 'notification',
      title: 'Title',
      body: 'Body',
      time: '1m',
    });
    expect(body.querySelector('[data-nl-slot="title"]')?.textContent).toBe(
      'Title'
    );
    expect(body.querySelector('[data-nl-slot="body"]')?.textContent).toBe(
      'Body'
    );
    expect(body.querySelector('[data-nl-slot="time"]')?.textContent).toBe('1m');
  });

  it('styles the named model field, not the view that carries it', () => {
    // metricCard renders `value` through the view identity uses for `title`.
    const body = render({
      type: 'metricCard',
      key: 'kpi',
      title: 'Volume',
      value: '42',
      style: {
        title: { fontSize: 11 },
        value: { fontSize: 22, fontWeight: 'bold' },
      },
    });
    const label = body.querySelector<HTMLElement>('[data-nl-slot="title"]');
    const value = body.querySelector<HTMLElement>('[data-nl-slot="value"]');
    expect(label?.textContent).toBe('Volume');
    expect(label?.style.fontSize).toBe('11px');
    expect(value?.textContent).toBe('42');
    expect(value?.style.fontSize).toBe('22px');
    expect(value?.style.fontWeight).toBe('700');
  });

  it.each(['activity', 'performance'] as const)(
    'targets the %s metric heading without restyling nested metric values',
    (variant) => {
      const body = render({
        type: 'metricCard',
        key: 'composite',
        variant,
        title: 'Summary',
        value: 'Unused standard value',
        metrics: [
          { key: 'a', label: 'Sent', value: '12' },
          { key: 'b', label: 'Received', value: '34' },
        ],
        style: {
          title: { color: '#ff0000' },
          value: { color: '#00ff00' },
        },
      });
      const heading = body.querySelector<HTMLElement>('[data-nl-slot="title"]');
      expect(heading?.textContent).toBe('Summary');
      expect(heading?.style.color).toBe('rgb(255, 0, 0)');
      expect(body.querySelector('[data-nl-slot="value"]')).toBeNull();
      expect(body.textContent).toContain('12');
      expect(body.textContent).toContain('34');
      expect(body.querySelector('[style*="rgb(0, 255, 0)"]')).toBeNull();
    }
  );

  it('keeps wallet member typography independent from the group and siblings', () => {
    const parent: IdentityRow = {
      type: 'identity',
      key: 'wallet',
      presentation: 'walletSidebar',
      leading: { kind: 'icon', name: 'StarOutline' },
      title: 'Parent wallet',
      style: { title: { color: '#ff0000' }, lineGap: 7 },
    };
    const body = render({
      type: 'walletGroup',
      key: 'wallet',
      parent,
      children: [
        { ...parent, key: 'child', title: 'Child wallet', style: undefined },
      ],
      style: { horizontalPadding: 13 },
    });
    const titles = body.querySelectorAll<HTMLElement>('[data-nl-slot="title"]');
    expect(titles).toHaveLength(2);
    expect(titles[0]?.style.color).toBe('rgb(255, 0, 0)');
    expect(titles[1]?.style.color).toBe('');
    expect(
      titles[0]?.closest<HTMLElement>('.ok-native-list-flex')?.style.rowGap
    ).toBe('7px');
    expect(
      titles[1]?.closest<HTMLElement>('.ok-native-list-flex')?.style.rowGap
    ).toBe('');
  });

  it("keeps today's numbers as the chrome fallbacks", () => {
    // An untouched list must render exactly as before, so every chrome variable
    // carries the current value as its CSS fallback.
    expect(WEB_LIST_CSS).toContain(
      'border-bottom:1px solid var(--nl-separator-color,var(--nl-separator))'
    );
    expect(WEB_LIST_CSS).toContain('border-radius:var(--nl-group-radius,12px)');
    // The inset variant keeps the transparent border so row height is unchanged.
    expect(WEB_LIST_CSS).toContain('border-bottom-color:transparent');
    expect(WEB_LIST_CSS).toContain(
      'inset-inline-start:var(--nl-separator-inset,0)'
    );
  });

  it('applies box padding only when the row asks for it', () => {
    const base: RowModel = {
      type: 'identity',
      key: 'btc',
      leading: { kind: 'icon', name: 'coin' },
      title: 'Bitcoin',
    };
    expect(render(base).style.paddingInline).toBe('');
    const styled = render({
      ...base,
      style: { horizontalPadding: 16, verticalPadding: 10 },
    } as RowModel);
    expect(styled.style.paddingInline).toBe('16px');
    expect(styled.style.paddingBlock).toBe('10px');
  });

  it.each(['accountSelector', 'networkSelector'] as const)(
    'applies %s styles after presentation defaults and restores them on removal',
    (presentation) => {
      const { document } = new JSDOM('<!doctype html><body></body>').window;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const base: IdentityRow = {
        type: 'identity',
        key: 'selector',
        height: 76,
        presentation,
        leading: { kind: 'icon', name: 'StarOutline' },
        title: 'Selector title',
      };
      const engine = new NativeListWebEngine(
        host,
        snapshot({ kind: 'sectioned' }, [
          {
            ...base,
            style: {
              title: { fontSize: 18, lineHeight: 28, fontWeight: 'bold' },
            },
          },
        ]),
        {},
        false
      );
      try {
        const title = () =>
          host.querySelector<HTMLElement>('[data-nl-slot="title"]');
        expect(title()?.style.fontSize).toBe('18px');
        expect(title()?.style.lineHeight).toBe('28px');
        expect(title()?.style.fontWeight).toBe('700');
        const item = host.querySelector<HTMLElement>(
          '[data-native-list-row-key="selector"]'
        );
        const height = item?.style.height;
        engine.applySnapshot(snapshot({ kind: 'sectioned' }, [base]));
        expect(title()?.style.lineHeight).toBe('24px');
        expect(title()?.style.fontWeight).not.toBe('700');
        expect(item?.style.height).toBe(height);
      } finally {
        engine.destroy();
      }
    }
  );
});

describe('DataRow renderer lifecycle', () => {
  const dataSnapshot = (
    layout: NativeListSnapshot['layout'],
    items: readonly RowModel[]
  ): NativeListSnapshot => ({
    schemaVersion: 1,
    generation: 1,
    layout,
    rows: items,
  });
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };
  it('retains the image while removing columns and restoring text styles', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: Extract<RowModel, { type: 'dataRow' }> = {
      type: 'dataRow',
      key: 'data',
      leading: { kind: 'image', image },
      index: 2,
      columns: [
        { key: 'asset', text: 'Bitcoin', secondaryText: 'BTC', weight: 2 },
        { key: 'price', text: '$42,000', alignment: 'end' },
        { key: 'change', text: '+2.4%' },
      ],
    };
    const engine = new NativeListWebEngine(
      host,
      dataSnapshot({ kind: 'table' }, [row]),
      {},
      false
    );
    try {
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="dataRow"]'
      )!;
      const leading = body.querySelector('img');
      engine.applySnapshot(
        dataSnapshot({ kind: 'table' }, [
          {
            ...row,
            style: {
              columns: { fontSize: 22, lines: 2 },
              columnSecondary: { color: '#ff0000' },
              image: { width: 28, height: 30 },
            },
          },
        ])
      );
      expect(body.querySelector('img')).toBe(leading);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="columns"]')?.style
          .fontSize
      ).toBe('22px');
      engine.applySnapshot(
        dataSnapshot({ kind: 'table' }, [
          {
            ...row,
            columns: [
              { key: 'asset', text: 'Ether' },
              { key: 'price', text: '$2,000' },
            ],
          },
        ])
      );
      expect(host.querySelector('[data-nl-renderer="dataRow"]')).toBe(body);
      expect(body.querySelector('img')).toBe(leading);
      expect(body.querySelectorAll('[data-nl-slot="columns"]')).toHaveLength(2);
      expect(
        body.querySelectorAll('[data-nl-slot="columnSecondary"]')
      ).toHaveLength(0);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="columns"]')?.style
          .fontSize
      ).not.toBe('22px');
      expect(body.textContent).not.toContain('$42,000');
      engine.applySnapshot(dataSnapshot({ kind: 'table' }, [row]));
      expect(body.querySelectorAll('[data-nl-slot="columns"]')).toHaveLength(3);
      expect(body.textContent).toContain('BTC');
    } finally {
      engine.destroy();
    }
  });
});

describe('MetricCard renderer lifecycle', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };
  it('restores standard and composite defaults without restarting unchanged images', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: Extract<RowModel, { type: 'metricCard' }> = {
      type: 'metricCard',
      key: 'metric',
      title: 'Portfolio',
      value: '$42,000',
      subtitle: 'Total balance',
      trend: '+2.4%',
      visual: { kind: 'image', image },
      metrics: [
        {
          key: 'volume',
          label: 'Volume',
          value: '$42M',
          visual: { kind: 'image', image },
        },
        { key: 'trades', label: 'Trades', value: '123' },
        { key: 'change', label: 'Change', value: '+2.4%' },
      ],
      progress: 0.5,
    };
    const metricSnapshot = (item: typeof row): NativeListSnapshot => ({
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: [item],
    });
    const engine = new NativeListWebEngine(
      host,
      metricSnapshot(row),
      {},
      false
    );
    try {
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="metricCard"]'
      )!;
      const leading = body.querySelector('img');
      const styled: typeof row = {
        ...row,
        style: {
          container: { height: 240 },
          image: { width: 28, height: 30 },
          value: { fontSize: 22 },
          lineGap: 9,
        },
      };
      engine.applySnapshot(metricSnapshot(styled));
      expect(body.querySelector('img')).toBe(leading);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="value"]')?.style
          .fontSize
      ).toBe('22px');
      // A content update during styling must not promote styles into defaults.
      engine.applySnapshot(metricSnapshot({ ...styled, value: '$43,000' }));
      engine.applySnapshot(metricSnapshot({ ...row, value: '$43,000' }));
      expect(body.querySelector('img')).toBe(leading);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="value"]')?.style
          .fontSize
      ).toBe('');
      expect(
        body.querySelector<HTMLElement>('.ok-native-list-visual')?.style.width
      ).toBe('40px');
      for (const variant of ['activity', 'performance'] as const) {
        const composite = { ...row, variant };
        engine.applySnapshot(metricSnapshot(composite));
        expect(host.querySelector('[data-nl-renderer="metricCard"]')).toBe(
          body
        );
        const icon = body.querySelector('img');
        engine.applySnapshot(
          metricSnapshot({
            ...composite,
            style: {
              title: { fontSize: 20 },
              value: { fontSize: 30 },
              image: { width: 80, height: 80 },
            },
          })
        );
        expect(body.querySelector('img')).toBe(icon);
        expect(
          body.querySelector<HTMLElement>('[data-nl-slot="title"]')?.style
            .fontSize
        ).toBe('20px');
        expect(
          body.querySelector<HTMLElement>('.ok-native-list-composite-value')
            ?.style.fontSize
        ).toBe('');
        expect(
          body.querySelector<HTMLElement>('.ok-native-list-visual')?.style.width
        ).toBe('16px');
        engine.applySnapshot(metricSnapshot(composite));
        expect(
          body.querySelector<HTMLElement>('[data-nl-slot="title"]')?.style
            .fontSize
        ).toBe('');
        expect(body.querySelectorAll('.ok-native-list-progress')).toHaveLength(
          variant === 'performance' ? 1 : 0
        );
      }
      engine.applySnapshot(metricSnapshot(row));
      expect(
        body.querySelectorAll('.ok-native-list-composite-cell')
      ).toHaveLength(0);
      expect(
        body.querySelector<HTMLElement>('.ok-native-list-visual')?.style.width
      ).toBe('40px');
    } finally {
      engine.destroy();
    }
  });
});

describe('complex renderer lifecycle', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };
  const snap = (row: RowModel): NativeListSnapshot => ({
    schemaVersion: 1,
    generation: 1,
    layout: { kind: 'linear' },
    rows: [row],
  });
  it('keeps Identity badges beside a one-line title', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const style = document.createElement('style');
    style.textContent = WEB_LIST_CSS;
    document.head.appendChild(style);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'badged',
      title: 'ETH',
      leading: { kind: 'token', image },
      badges: [{ key: 'multichain', text: 'Multichain', tone: 'neutral' }],
      style: { title: { lines: 1 } },
    };
    const engine = new NativeListWebEngine(host, snap(row), {}, false);
    try {
      const title = host.querySelector<HTMLElement>('.ok-native-list-title')!;
      const text = title.querySelector<HTMLElement>('[data-nl-slot="title"]')!;
      const badges = title.querySelector<HTMLElement>(
        '.ok-native-list-badges'
      )!;
      expect(title.style.display).toBe('flex');
      expect(title.style.alignItems).toBe('center');
      expect(text.nextElementSibling).toBe(badges);
      expect(text.style.minWidth).toBe('0');
      expect(text.style.whiteSpace).toBe('nowrap');
      expect(
        document.defaultView!.getComputedStyle(badges.firstElementChild!).height
      ).toBe('20px');
      expect(
        document.defaultView!.getComputedStyle(badges.firstElementChild!)
          .fontSize
      ).toBe('12px');
      engine.applySnapshot(
        snap({ ...row, badges: [{ key: 'multichain', text: 'Multichain' }] })
      );
      const defaultBadge = host.querySelector<HTMLElement>(
        '.ok-native-list-badge'
      )!;
      expect(defaultBadge.dataset.tone).toBeUndefined();
      expect(document.defaultView!.getComputedStyle(defaultBadge).height).toBe(
        '18px'
      );
      expect(
        document.defaultView!.getComputedStyle(defaultBadge).fontSize
      ).toBe('11px');
    } finally {
      engine.destroy();
    }
  });
  it('clears stale production image help when a replacement descriptor is malformed', () => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const original = environment.__DEV__;
    environment.__DEV__ = false;
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRowAction = jest.fn();
    const onActionAnchorInvalidated = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap({
        type: 'identity',
        key: 'stock',
        title: 'STOCK',
        leading: { kind: 'token', image },
        titleImage: {
          image: { ...image, width: 14, height: 14 },
          hoverActionKey: 'old-help',
        },
      }),
      { onRowAction, onActionAnchorInvalidated },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    try {
      const holder = host.querySelector<HTMLElement>(
        '.ok-native-list-identity-title-image'
      )!;
      holder.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event('pointerover', { bubbles: true }),
          { pointerType: 'mouse' }
        )
      );
      expect(onRowAction).toHaveBeenCalledTimes(1);
      engine.setActionAnchorState({
        token: onRowAction.mock.calls[0]![0].anchor.token,
        open: true,
      });
      engine.applyPatches([
        {
          type: 'identity',
          key: 'stock',
          changes: {
            titleImage: {
              image: { uri: 'ftp://invalid', width: 14, height: 14 },
            },
          },
        },
      ]);
      expect(
        host.querySelector('.ok-native-list-identity-title-image')
      ).toBeNull();
      expect(engine.currentSnapshot().rows[0]).not.toHaveProperty('titleImage');
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(1);
      holder.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event('pointerover', { bubbles: true }),
          { pointerType: 'mouse' }
        )
      );
      expect(onRowAction).toHaveBeenCalledTimes(1);
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
      environment.__DEV__ = original;
    }
  });
  it('retains title image requests, isolates help and clears removed images and anchors', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const titleImage = {
      image: { uri: 'https://example.com/issuer.png', width: 14, height: 14 },
      accessibilityLabel: 'Issuer',
      hoverActionKey: 'issuer-info',
    };
    const row: IdentityRow = {
      type: 'identity',
      key: 'stock',
      title: 'STOCK',
      leading: { kind: 'token', image },
      titleImage,
    };
    const onRowAction = jest.fn();
    const onActionAnchorInvalidated = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap(row),
      { onRowAction, onActionAnchorInvalidated },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    const holder = () =>
      host.querySelector<HTMLElement>('.ok-native-list-identity-title-image')!;
    const pointer = (type: string, pointerType: string) =>
      holder().dispatchEvent(
        Object.assign(
          new document.defaultView!.Event(type, { bubbles: true }),
          { pointerType }
        )
      );
    try {
      const bitmap = holder().querySelector('img')!;
      expect(holder().style.width).toBe('14px');
      expect(holder().style.height).toBe('14px');
      expect(holder().style.borderRadius).toBe('50%');
      expect(holder().getAttribute('aria-label')).toBe('Issuer');
      expect(holder().tabIndex).toBe(-1);
      engine.applySnapshot(snap({ ...row, title: 'Changed title' }));
      expect(holder().querySelector('img')).toBe(bitmap);
      pointer('pointerover', 'mouse');
      const event = onRowAction.mock.calls[0]![0];
      expect(event).toMatchObject({
        rowKey: 'stock',
        actionKey: 'issuer-info',
        anchor: { source: 'leadingAction' },
      });
      engine.setActionAnchorState({ token: event.anchor.token, open: true });
      bitmap.click();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      engine.applyPatches([
        {
          type: 'identity',
          key: 'stock',
          changes: {
            titleImage: {
              image: {
                ...titleImage.image,
                uri: 'https://example.com/new.png',
              },
            },
          },
        },
      ]);
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(1);
      const replacement = holder().querySelector('img')!;
      expect(replacement).not.toBe(bitmap);
      expect(holder().dataset.nativeListHoverAction).toBeUndefined();
      expect(holder().getAttribute('aria-hidden')).toBe('true');
      replacement.dispatchEvent(new document.defaultView!.Event('error'));
      expect(holder().style.width).toBe('14px');
      replacement.click();
      expect(onRowAction.mock.calls[1]![0].actionKey).toBe('press');
      engine.applySnapshot(snap(row));
      pointer('pointerdown', 'touch');
      expect(onRowAction.mock.calls[2]![0].actionKey).toBe('issuer-info');
      pointer('pointerup', 'touch');
      holder().querySelector<HTMLElement>('img')!.click();
      expect(onRowAction).toHaveBeenCalledTimes(3);
      engine.setActionAnchorState({
        token: onRowAction.mock.calls[2]![0].anchor.token,
        open: true,
      });
      engine.applySnapshot(snap({ ...row, titleImage: undefined }));
      expect(
        host.querySelector('.ok-native-list-identity-title-image')
      ).toBeNull();
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(2);
      bitmap.dispatchEvent(new document.defaultView!.Event('load'));
      expect(
        host.querySelector('.ok-native-list-identity-title-image')
      ).toBeNull();
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
    }
  });

  it('opens icon-only help and clears it on press, rebind and touch toggle', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'gas',
      title: 'ETH',
      leading: { kind: 'token', image },
      titleIcon: { name: 'GasSolid', hoverActionKey: 'native-token-info' },
    };
    const onRowAction = jest.fn();
    const onActionAnchorInvalidated = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap(row),
      {
        onRowAction,
        onActionAnchorInvalidated,
      },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    const icon = () =>
      host.querySelector<HTMLElement>('.ok-native-list-identity-title-icon')!;
    const pointer = (type: string, pointerType: string) =>
      icon().dispatchEvent(
        Object.assign(
          new document.defaultView!.Event(type, { bubbles: true }),
          { pointerType }
        )
      );
    try {
      expect(icon().tabIndex).toBe(-1);
      pointer('pointerover', 'touch');
      expect(onRowAction).not.toHaveBeenCalled();
      pointer('pointerover', 'mouse');
      expect(onRowAction).toHaveBeenCalledTimes(1);
      const event = onRowAction.mock.calls[0]![0];
      expect(event).toMatchObject({
        rowKey: 'gas',
        actionKey: 'native-token-info',
        anchor: { source: 'leadingAction' },
      });
      engine.setActionAnchorState({ token: event.anchor.token, open: true });
      pointer('pointerdown', 'mouse');
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(1);
      pointer('pointerover', 'mouse');
      expect(onRowAction).toHaveBeenCalledTimes(1);
      pointer('pointerout', 'mouse');
      pointer('pointerdown', 'touch');
      expect(onRowAction).toHaveBeenCalledTimes(2);
      pointer('pointerup', 'touch');
      icon().click();
      expect(onRowAction).toHaveBeenCalledTimes(2);
      const touchEvent = onRowAction.mock.calls[1]![0];
      engine.setActionAnchorState({
        token: touchEvent.anchor.token,
        open: true,
      });
      pointer('pointerout', 'touch');
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(1);
      pointer('pointerdown', 'touch');
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(2);
      pointer('pointerup', 'touch');
      icon().click();
      expect(onRowAction).toHaveBeenCalledTimes(2);
      host.querySelector<HTMLElement>('[data-native-list-row-key]')!.click();
      expect(onRowAction.mock.calls[2]![0].actionKey).toBe('press');
      pointer('pointerover', 'mouse');
      const reboundEvent = onRowAction.mock.calls[3]![0];
      engine.setActionAnchorState({
        token: reboundEvent.anchor.token,
        open: true,
      });
      engine.applySnapshot(snap({ ...row, titleIcon: { name: 'GasSolid' } }));
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(3);
      expect(icon().dataset.nativeListHoverAction).toBeUndefined();
      pointer('pointerover', 'mouse');
      expect(onRowAction).toHaveBeenCalledTimes(4);
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
    }
  });
  it.each([
    'Document2Outline',
    'WalletOutline',
    'PlusLargeOutline',
    'TicketOutline',
  ])(
    'binds the main-line %s title glyph through the shared external resource',
    (name) => {
      const { document } = new JSDOM('<!doctype html><body></body>').window;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const row: IdentityRow = {
        type: 'identity',
        key: 'main-line-glyph',
        title: 'Asset',
        leading: { kind: 'token', image },
        titleIcon: { name },
      };
      const engine = new NativeListWebEngine(host, snap(row), {}, false);
      try {
        const icon = host.querySelector('.ok-native-list-identity-title-icon');
        expect(icon?.querySelector('svg use')?.getAttribute('href')).toContain(
          `#onekey-${name}`
        );
        expect(icon?.querySelector('path')).toBeNull();
      } finally {
        engine.destroy();
      }
    }
  );
  it('anchors two title help icons to their own rectangles and clears removed icons', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'two-help',
      title: 'ETH',
      leading: { kind: 'token', image },
      titleIcon: { name: 'TicketOutline', hoverActionKey: 'ticket-info' },
      secondaryTitleIcon: { name: 'GasSolid', hoverActionKey: 'gas-info' },
    };
    const onRowAction = jest.fn();
    const onActionAnchorInvalidated = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap(row),
      {
        onRowAction,
        onActionAnchorInvalidated,
      },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    const icons = () =>
      host.querySelectorAll<HTMLElement>('.ok-native-list-identity-title-icon');
    const pointer = (element: HTMLElement, type: string, pointerType: string) =>
      element.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event(type, { bubbles: true }),
          { pointerType }
        )
      );
    try {
      expect(icons()).toHaveLength(2);
      expect(
        Array.from(icons(), (icon) => icon.querySelectorAll('svg use').length)
      ).toEqual([1, 1]);
      expect(
        icons()[0]!.querySelector('svg use')?.getAttribute('href')
      ).toContain('#onekey-TicketOutline');
      expect(
        Array.from(icons(), (icon) => icon.dataset.nativeListHoverAction)
      ).toEqual(['ticket-info', 'gas-info']);
      expect(Array.from(icons(), (icon) => icon.tabIndex)).toEqual([-1, -1]);
      icons()[0]!.getBoundingClientRect = () =>
        ({
          left: 10,
          top: 20,
          width: 20,
          height: 20,
        } as DOMRect);
      icons()[1]!.getBoundingClientRect = () =>
        ({
          left: 70,
          top: 80,
          width: 20,
          height: 20,
        } as DOMRect);
      pointer(icons()[0]!, 'pointerover', 'mouse');
      const first = onRowAction.mock.calls[0]![0];
      expect(first).toMatchObject({
        actionKey: 'ticket-info',
        anchor: {
          source: 'leadingAction',
          windowRect: { x: 10, y: 20, width: 20, height: 20 },
        },
      });
      engine.setActionAnchorState({ token: first.anchor.token, open: true });
      pointer(icons()[1]!, 'pointerover', 'mouse');
      const second = onRowAction.mock.calls[1]![0];
      expect(second).toMatchObject({
        actionKey: 'gas-info',
        anchor: {
          source: 'leadingAction',
          windowRect: { x: 70, y: 80, width: 20, height: 20 },
        },
      });
      expect(second.anchor.token).not.toBe(first.anchor.token);
      expect(onActionAnchorInvalidated).toHaveBeenCalledWith(
        expect.objectContaining({ token: first.anchor.token })
      );
      engine.setActionAnchorState({ token: second.anchor.token, open: true });
      pointer(icons()[1]!, 'pointerdown', 'touch');
      pointer(icons()[1]!, 'pointerup', 'touch');
      icons()[1]!.click();
      expect(onActionAnchorInvalidated).toHaveBeenCalledWith(
        expect.objectContaining({ token: second.anchor.token })
      );
      pointer(icons()[1]!, 'pointerdown', 'touch');
      pointer(icons()[1]!, 'pointerup', 'touch');
      icons()[1]!.click();
      const touched = onRowAction.mock.calls[2]![0];
      expect(touched).toMatchObject({
        actionKey: 'gas-info',
        anchor: { windowRect: { x: 70, y: 80, width: 20, height: 20 } },
      });
      expect(
        onRowAction.mock.calls.every(([action]) => action.actionKey !== 'press')
      ).toBe(true);
      engine.setActionAnchorState({ token: touched.anchor.token, open: true });
      engine.applySnapshot(snap({ ...row, secondaryTitleIcon: undefined }));
      expect(icons()).toHaveLength(1);
      expect(onActionAnchorInvalidated).toHaveBeenCalledWith(
        expect.objectContaining({ token: touched.anchor.token })
      );
      pointer(icons()[0]!, 'pointerdown', 'touch');
      pointer(icons()[0]!, 'pointerup', 'touch');
      const glyph = icons()[0]!.querySelector('svg use')!;
      const glyphClick = new document.defaultView!.Event('click', {
        bubbles: true,
        cancelable: true,
      });
      glyph.dispatchEvent(glyphClick);
      expect(glyphClick.defaultPrevented).toBe(true);
      expect(onRowAction.mock.calls[3]![0].actionKey).toBe('ticket-info');
      expect(
        onRowAction.mock.calls.every(([action]) => action.actionKey !== 'press')
      ).toBe(true);
      pointer(icons()[0]!, 'pointerdown', 'pen');
      icons()[0]!.click();
      expect(onRowAction).toHaveBeenCalledTimes(4);
      engine.applyPatches([
        {
          type: 'identity',
          key: 'two-help',
          changes: { titleIcon: { name: 'TicketOutline' } },
        },
      ]);
      expect(icons()[0]!.dataset.nativeListHoverAction).toBeUndefined();
      engine.applySnapshot(
        snap({ ...row, titleIcon: undefined, secondaryTitleIcon: undefined })
      );
      expect(icons()).toHaveLength(0);
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
    }
  });
  it('renders the source refresh icon for missing detail and anchors its hover', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'missing-detail',
      title: 'Asset',
      leading: { kind: 'token', image },
      trailing: [
        {
          kind: 'icon',
          name: 'RefreshCcwOutline',
          hoverActionKey: 'missing-detail',
        },
        { kind: 'chevron' },
      ],
    };
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap(row),
      { onRowAction },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    try {
      const refresh = host.querySelector<HTMLElement>(
        '[data-native-list-hover-action="missing-detail"]'
      )!;
      expect(refresh.querySelectorAll('svg use')).toHaveLength(1);
      expect(refresh.querySelector('svg use')?.getAttribute('href')).toContain(
        '#onekey-RefreshCcwOutline'
      );
      expect(refresh.tagName).toBe('SPAN');
      expect(refresh.querySelector('svg')?.getAttribute('width')).toBe('16');
      expect(refresh.querySelector('svg')?.getAttribute('height')).toBe('16');
      expect(document.defaultView!.getComputedStyle(refresh).width).toBe(
        '16px'
      );
      expect(document.defaultView!.getComputedStyle(refresh).height).toBe(
        '16px'
      );
      refresh.getBoundingClientRect = () =>
        ({
          left: 30,
          top: 40,
          width: 24,
          height: 24,
        } as DOMRect);
      refresh.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event('pointerover', { bubbles: true }),
          { pointerType: 'mouse' }
        )
      );
      expect(onRowAction).toHaveBeenCalledWith(
        expect.objectContaining({
          rowKey: 'missing-detail',
          actionKey: 'missing-detail',
          anchor: expect.objectContaining({
            source: 'trailingAccessory',
            slot: 0,
            windowRect: { x: 30, y: 40, width: 24, height: 24 },
          }),
        })
      );
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
    }
  });
  it('clears an explicit image skeleton on load, failure and rebind', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'visual-loading',
      title: 'ETH',
      leading: {
        kind: 'token',
        image: { ...image, loadingStrategy: 'skeleton' },
      },
    };
    const engine = new NativeListWebEngine(host, snap(row), {}, false);
    try {
      const visual = () =>
        host.querySelector<HTMLElement>('.ok-native-list-visual')!;
      expect(
        visual().querySelector('.ok-native-list-image-skeleton')
      ).not.toBeNull();
      visual()
        .querySelector('img')!
        .dispatchEvent(new document.defaultView!.Event('load'));
      expect(
        visual().querySelector('.ok-native-list-image-skeleton')
      ).toBeNull();
      engine.applySnapshot(snap({ ...row, key: 'failed-loading' }));
      expect(
        visual().querySelector('.ok-native-list-image-skeleton')
      ).not.toBeNull();
      visual()
        .querySelector('img')!
        .dispatchEvent(new document.defaultView!.Event('error'));
      expect(
        visual().querySelector('.ok-native-list-image-skeleton')
      ).toBeNull();
      engine.applySnapshot(
        snap({
          ...row,
          key: 'plain',
          leading: {
            kind: 'token',
            image: { ...image, loadingStrategy: 'none' },
          },
        })
      );
      expect(
        visual().querySelector('.ok-native-list-image-skeleton')
      ).toBeNull();
    } finally {
      engine.destroy();
    }
  });
  it('isolates identity buttons and clears risk controls on rebind', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRowAction = jest.fn();
    const first: IdentityRow = {
      type: 'identity',
      key: 'risk',
      title: 'A long risk token symbol',
      titleIcon: { name: 'GasSolid', tintColor: '#888888' },
      leading: {
        kind: 'token',
        image,
        borderColor: '#111111',
        overlays: [
          { position: 'bottomRight', text: 'E', fontWeight: 'semibold' },
        ],
      },
      style: { leadingContentMaxWidthRatio: 0.6 },
      trailing: [
        {
          kind: 'button',
          label: 'Show',
          actionKey: 'show',
          testID: 'risk-show',
        },
      ],
    };
    const engine = new NativeListWebEngine(
      host,
      snap(first),
      { onRowAction },
      false
    );
    const originalElement = global.Element;
    global.Element = document.defaultView!.Element;
    try {
      const button = host.querySelector<HTMLButtonElement>(
        '.ok-native-list-trailing-button'
      )!;
      expect(button.type).toBe('button');
      expect(button.dataset.testid).toBe('risk-show');
      expect(
        host.querySelector('.ok-native-list-identity-title-icon')
      ).not.toBeNull();
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-flex')?.style.maxWidth
      ).toContain('60%');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-accessories')?.style
          .marginInlineStart
      ).toBe('auto');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-visual')?.style
          .borderColor
      ).toBe('rgb(17, 17, 17)');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-visual-overlay')?.style
          .fontWeight
      ).toBe('600');
      button.click();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      expect(onRowAction.mock.calls[0]![0]).toMatchObject({
        rowKey: 'risk',
        actionKey: 'show',
        anchor: { source: 'trailingAccessory', slot: 0 },
      });
      engine.applySnapshot(
        snap({
          ...first,
          trailing: [
            {
              kind: 'button',
              label: 'Hide',
              actionKey: 'hide',
              disabled: true,
            },
          ],
        })
      );
      const accessoryDisabledButton = host.querySelector<HTMLButtonElement>(
        '.ok-native-list-trailing-button'
      )!;
      expect(accessoryDisabledButton.disabled).toBe(true);
      accessoryDisabledButton.click();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      engine.applySnapshot(snap({ ...first, disabled: true }));
      const rowDisabledButton = host.querySelector<HTMLButtonElement>(
        '.ok-native-list-trailing-button'
      )!;
      expect(rowDisabledButton.disabled).toBe(true);
      expect(rowDisabledButton.getAttribute('aria-disabled')).toBe('true');
      rowDisabledButton.focus();
      expect(document.activeElement).not.toBe(rowDisabledButton);
      rowDisabledButton.click();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      engine.applyPatches([
        {
          type: 'identity',
          key: 'risk',
          changes: { disabled: false },
        },
      ]);
      const reenabledButton = host.querySelector<HTMLButtonElement>(
        '.ok-native-list-trailing-button'
      )!;
      expect(reenabledButton.disabled).toBe(false);
      expect(reenabledButton.getAttribute('aria-disabled')).toBe('false');
      reenabledButton.focus();
      expect(document.activeElement).toBe(reenabledButton);
      reenabledButton.click();
      expect(onRowAction).toHaveBeenCalledTimes(2);
      engine.applySnapshot(
        snap({
          ...first,
          key: 'other-risk',
          titleIcon: undefined,
          leading: {
            kind: 'token',
            image,
            overlays: [{ position: 'bottomRight', text: 'E' }],
          },
          style: undefined,
          trailing: [{ kind: 'icon', name: 'EditOutline', actionKey: 'edit' }],
        })
      );
      expect(host.querySelector('.ok-native-list-trailing-button')).toBeNull();
      expect(
        host.querySelector('.ok-native-list-identity-title-icon')
      ).toBeNull();
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-visual')?.style
          .borderColor
      ).toBe('');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-visual-overlay')?.style
          .fontWeight
      ).toBe('');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-flex')?.style.maxWidth
      ).toBe('');
      engine.applySnapshot(
        snap({
          ...first,
          key: 'third-risk',
          titleIcon: undefined,
          trailing: [],
        })
      );
      expect(host.querySelector('[data-native-list-action="show"]')).toBeNull();
      expect(host.querySelector('[data-native-list-action="edit"]')).toBeNull();
    } finally {
      engine.destroy();
      global.Element = originalElement;
    }
  });
  it('renders official risk glyphs and swaps overlay image failure to fallback', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'risk-icons',
      title: 'Token',
      titleIcon: { name: 'GasSolid' },
      leading: {
        kind: 'token',
        fallbackIcon: {
          name: 'CryptoCoinOutline',
          size: 28,
          backgroundColor: '#eeeeee',
        },
        overlays: [
          {
            position: 'bottomRight',
            size: 20,
            padding: 2,
            image,
            fallbackIcon: { name: 'GlobusOutline' },
          },
        ],
      },
      trailing: [
        {
          kind: 'icon',
          name: 'CryptoCoinOutline',
          actionKey: 'edit',
          buttonStyle: 'tertiary',
        },
      ],
    };
    const engine = new NativeListWebEngine(host, snap(row), {}, false);
    try {
      expect(
        host
          .querySelector('.ok-native-list-identity-title-icon svg use')
          ?.getAttribute('href')
      ).toContain('#onekey-GasSolid');
      expect(
        host
          .querySelector('.ok-native-list-visual-fallback svg use')
          ?.getAttribute('href')
      ).toContain('#onekey-CryptoCoinOutline');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-visual')?.style
          .background
      ).toBe('rgb(238, 238, 238)');
      expect(
        host.querySelector('.ok-native-list-tertiary-icon')
      ).not.toBeNull();
      const style = document.createElement('style');
      style.textContent = WEB_LIST_CSS;
      document.head.appendChild(style);
      const tertiaryFocus = Array.from(style.sheet!.cssRules).find((rule) =>
        rule.cssText.startsWith(
          '.ok-native-list-icon-button.ok-native-list-tertiary-icon:focus-visible:not(:disabled)'
        )
      );
      expect(tertiaryFocus?.cssText).toContain(
        'outline: 2px solid var(--nl-accent)'
      );
      const networkImage = host.querySelector<HTMLImageElement>(
        '.ok-native-list-visual-overlay img'
      )!;
      expect(networkImage.style.borderRadius).toBe('50%');
      expect(host.querySelector('.ok-native-list-overlay-fallback')).toBeNull();
      networkImage.dispatchEvent(new document.defaultView!.Event('error'));
      expect(
        host.querySelector('.ok-native-list-visual-overlay img')
      ).toBeNull();
      expect(
        host.querySelector('.ok-native-list-overlay-fallback svg use')
      ).not.toBeNull();
      engine.applySnapshot(
        snap({
          ...row,
          titleIcon: undefined,
          leading: {
            kind: 'token',
            overlays: [{ position: 'bottomRight', text: 'E' }],
          },
          trailing: [],
        })
      );
      expect(host.querySelector('.ok-native-list-overlay-fallback')).toBeNull();
      expect(host.querySelector('.ok-native-list-tertiary-icon')).toBeNull();
      expect(
        host.querySelector('.ok-native-list-visual-overlay img')
      ).toBeNull();
    } finally {
      engine.destroy();
    }
  });
  it('keeps Market image slots and action context through quotes, styles and clear', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: Extract<RowModel, { type: 'market' }> = {
      type: 'market',
      key: 'quote',
      variant: 'token',
      leading: { kind: 'token', image },
      title: 'Bitcoin',
      price: '$42',
      change: { text: '+2%', tone: 'positive' },
      badges: [{ key: 'badge', text: 'Info', icon: image, actionKey: 'info' }],
    };
    const engine = new NativeListWebEngine(host, snap(row), {}, false);
    try {
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="market"]'
      )!;
      const images = Array.from(body.querySelectorAll('img'));
      images.forEach((bitmap) =>
        bitmap.dispatchEvent(new document.defaultView!.Event('load'))
      );
      const badge = body.querySelector('.ok-native-list-market-badge');
      engine.applyPatches([
        {
          type: 'market',
          key: row.key,
          changes: { price: '$43', change: { text: '-1%', tone: 'negative' } },
        },
      ]);
      expect(body.querySelector('.ok-native-list-market-badge')).toBe(badge);
      expect(
        body.querySelector('.ok-native-list-market-price')?.textContent
      ).toBe('$43');
      const styled = {
        ...row,
        title: 'Updated',
        style: {
          container: { height: 100 },
          image: { width: 38 },
          title: { fontSize: 19 },
          price: { fontSize: 20 },
        },
      };
      engine.applySnapshot(snap(styled));
      expect(host.querySelector('[data-nl-renderer="market"]')).toBe(body);
      expect(Array.from(body.querySelectorAll('img'))).toEqual(images);
      expect(images.every((bitmap) => bitmap.style.opacity === '1')).toBe(true);
      engine.applySnapshot(snap(row));
      expect(Array.from(body.querySelectorAll('img'))).toEqual(images);
      expect(images.every((bitmap) => bitmap.style.opacity === '1')).toBe(true);
      expect(
        body.querySelector<HTMLElement>('.ok-native-list-market-title')?.style
          .fontSize
      ).toBe('16px');
      expect(
        body.querySelector<HTMLElement>('.ok-native-list-visual')?.style.width
      ).toBe('32px');
    } finally {
      engine.destroy();
    }
  });
  it('retains Identity images while replacing accessories and switching to a header on the same key', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: IdentityRow = {
      type: 'identity',
      key: 'complex',
      title: 'Wallet',
      leading: { kind: 'account', image },
      trailing: [{ kind: 'value', text: '$42' }],
    };
    const engine = new NativeListWebEngine(host, snap(row), {}, false);
    try {
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="identity"]'
      )!;
      const imageElement = body.querySelector('img');
      engine.applySnapshot(
        snap({
          ...row,
          title: 'Renamed',
          trailing: [{ kind: 'menu', actionKey: 'menu' }],
          style: { image: { width: 30 }, title: { fontSize: 20 } },
        })
      );
      expect(body.querySelector('img')).toBe(imageElement);
      expect(body.textContent).not.toContain('$42');
      engine.applySnapshot(snap(row));
      expect(body.querySelector('img')).toBe(imageElement);
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="title"]')?.style
          .fontSize
      ).toBe('');
      engine.applySnapshot(
        snap({
          type: 'sectionHeader',
          key: row.key,
          sectionKey: 'a',
          variant: 'summary',
          title: 'Assets',
          value: '$100',
        })
      );
      expect(host.querySelector('[data-nl-renderer="identity"]')).toBeNull();
      expect(
        host.querySelector('[data-nl-renderer="sectionHeader"]')?.textContent
      ).toBe('Assets$100');
    } finally {
      engine.destroy();
    }
  });
  it('reconciles WalletGroup members by key and clears local styles without replacing images', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const parent: IdentityRow = {
      type: 'identity',
      key: 'group',
      presentation: 'walletSidebar',
      title: 'Parent',
      leading: { kind: 'wallet', image },
      height: 68,
    };
    const child = { ...parent, key: 'child', title: 'Child' };
    const removed = { ...parent, key: 'removed', title: 'Removed' };
    const row: Extract<RowModel, { type: 'walletGroup' }> = {
      type: 'walletGroup',
      key: parent.key,
      parent,
      children: [child, removed],
    };
    const engine = new NativeListWebEngine(host, snap(row), {}, false);
    try {
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="walletGroup"]'
      )!;
      const member = body.querySelector<HTMLElement>(
        '[data-native-list-group-member-key="child"]'
      )!;
      const imageElement = member.querySelector('img');
      const discarded = body.querySelector<HTMLElement>(
        '[data-native-list-group-member-key="removed"]'
      )!;
      engine.applySnapshot(
        snap({
          ...row,
          children: [
            removed,
            {
              ...child,
              style: {
                container: { height: 96, opacity: 0.6 },
                title: { fontSize: 21 },
              },
            },
          ],
          style: {
            horizontalPadding: 9,
            verticalPadding: 3,
            container: { backgroundColor: '#123456' },
          },
        })
      );
      expect(body.children[2]).toBe(member);
      expect(member.querySelector('img')).toBe(imageElement);
      expect(member.style.height).toBe('96px');
      expect(body.style.paddingInline).toBe('8px');
      expect(
        body.querySelector<HTMLElement>('[data-nl-slot="title"]')!.style
          .fontSize
      ).not.toContain('21px');
      engine.applySnapshot(snap({ ...row, children: [child] }));
      expect(body.children).toHaveLength(2);
      expect(body.children[1]).toBe(member);
      expect(member.querySelector('img')).toBe(imageElement);
      expect(member.style.height).toBe('68px');
      expect(member.style.opacity).toBe('1');
      expect(
        member.querySelector<HTMLElement>('[data-nl-slot="title"]')!.style
          .fontSize
      ).toBe('');
      expect(body.style.paddingInline).toBe('');
      expect(body.style.getPropertyValue('--nl-container-background')).toBe('');
      expect(
        discarded.querySelector('[data-nl-renderer="identity"]')!.childNodes
      ).toHaveLength(0);
      engine.applySnapshot(snap(parent));
      expect(host.querySelector('[data-nl-renderer="walletGroup"]')).toBeNull();
      expect(
        host.querySelector('[data-nl-renderer="identity"]')!.textContent
      ).toContain('Parent');
    } finally {
      engine.destroy();
    }
  });
  it('keeps legacy disabled group member actions and drag after rebinding', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const member: IdentityRow = {
      type: 'identity',
      key: 'child',
      presentation: 'walletSidebar',
      title: 'Child',
      leading: { kind: 'icon', name: 'StarOutline' },
      trailing: [
        { kind: 'menu', actionKey: 'menu' },
        { kind: 'checkbox', target: { scope: 'row' }, state: 'unchecked' },
      ],
    };
    const row: Extract<RowModel, { type: 'walletGroup' }> = {
      type: 'walletGroup',
      key: 'parent',
      parent: { ...member, key: 'parent' },
      children: [member],
    };
    const onRowAction = jest.fn();
    const onSelectionDelta = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      { ...snap(row), selection: { mode: 'multiple', selectedKeys: [] } },
      { onRowAction, onSelectionDelta },
      false
    );
    const previousElement = global.Element;
    global.Element = document.defaultView!.Element;
    const buttons = () =>
      host
        .querySelector('[data-native-list-group-member-key="child"]')!
        .querySelectorAll<HTMLButtonElement>('button');
    try {
      buttons()[0]!.click();
      expect(onRowAction.mock.calls[0]![0]).toMatchObject({
        rowKey: 'child',
        actionKey: 'menu',
      });
      engine.applySnapshot(
        snap({ ...row, children: [{ ...member, disabled: true }] })
      );
      // Legacy Web: a disabled member keeps its own actions.
      buttons()[0]!.click();
      expect(onRowAction).toHaveBeenCalledTimes(2);
      expect(onRowAction.mock.calls[1]![0]).toMatchObject({
        rowKey: 'child',
        actionKey: 'menu',
      });
      // Legacy: a disabled member can still start the atomic group drag;
      // only `draggable: false` excludes it.
      expect(
        canStartWebWalletGroupReorder(
          { ...row, children: [{ ...member, disabled: true }] },
          'child'
        )
      ).toBe(true);
      expect(
        canStartWebWalletGroupReorder(
          { ...row, children: [{ ...member, draggable: false }] },
          'child'
        )
      ).toBe(false);
      // Legacy: the disabled member's own press stays blocked.
      host
        .querySelector<HTMLElement>(
          '[data-native-list-group-member-key="child"]'
        )!
        .click();
      expect(onRowAction).toHaveBeenCalledTimes(2);
    } finally {
      engine.destroy();
      global.Element = previousElement;
    }
  });
  it('keeps legacy WalletGroup member hover actions keyed on the member only', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const window = document.defaultView!;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const member: IdentityRow = {
      type: 'identity',
      key: 'child',
      presentation: 'walletSidebar',
      title: 'Child',
      leading: { kind: 'icon', name: 'StarOutline' },
      titleActionKey: 'help',
      titleActionOnHover: true,
    };
    const row: Extract<RowModel, { type: 'walletGroup' }> = {
      type: 'walletGroup',
      key: 'parent',
      disabled: true,
      parent: { ...member, key: 'parent', titleActionKey: undefined },
      children: [member],
    };
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap(row),
      { onRowAction },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    const hover = () =>
      host
        .querySelector<HTMLElement>(
          '[data-native-list-group-member-key="child"] [data-native-list-hover-action]'
        )!
        .dispatchEvent(new window.Event('pointerover', { bubbles: true }));
    try {
      // Legacy Web checks only the member's `disabled`, not the group's.
      hover();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      expect(onRowAction.mock.calls[0]![0]).toMatchObject({
        rowKey: 'child',
        actionKey: 'help',
      });
      engine.applySnapshot(
        snap({ ...row, children: [{ ...member, disabled: true }] })
      );
      hover();
      expect(onRowAction).toHaveBeenCalledTimes(1);
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
    }
  });
});

describe('legacy default regressions', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => {
      window: { document: Document; Event: typeof Event };
    };
  };
  const snap = (
    items: readonly RowModel[],
    layout: NativeListSnapshot['layout'] = { kind: 'linear' }
  ): NativeListSnapshot => ({
    schemaVersion: 1,
    generation: 1,
    layout,
    rows: items,
  });
  const mount = (initial: NativeListSnapshot) => {
    const { window } = new JSDOM('<!doctype html><body></body>');
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    const engine = new NativeListWebEngine(host, initial, {}, false);
    return { window, host, engine };
  };

  it('shows cache-hit images at once and never fades them in on a late load', () => {
    const row: Extract<RowModel, { type: 'identity' }> = {
      type: 'identity',
      key: 'network',
      title: 'Arbitrum',
      leading: { kind: 'network', image },
    };
    const mountWith = (cached: boolean, selector = false) => {
      const { window } = new JSDOM('<!doctype html><body></body>');
      const view = window as unknown as {
        HTMLImageElement: typeof HTMLImageElement;
        HTMLElement: typeof HTMLElement;
        Event: typeof Event;
        performance: Performance;
      };
      const proto = view.HTMLImageElement.prototype;
      const spies = [
        jest.spyOn(proto, 'complete', 'get').mockReturnValue(cached),
        jest
          .spyOn(proto, 'naturalWidth', 'get')
          .mockReturnValue(cached ? 32 : 0),
      ];
      let now = 1000;
      spies.push(
        jest.spyOn(view.performance, 'now').mockImplementation(() => now)
      );
      const animate = jest.fn();
      (view.HTMLElement.prototype as unknown as { animate: unknown }).animate =
        animate;
      const host = window.document.createElement('div');
      window.document.body.appendChild(host);
      const engine = new NativeListWebEngine(
        host,
        snap([
          selector
            ? { ...row, presentation: 'accountSelector', height: 76 }
            : row,
        ]),
        {},
        false
      );
      const img = host.querySelector(
        'img.ok-native-list-visual-main'
      ) as HTMLImageElement;
      const openingOpacity = img.style.opacity;
      // The queued load event runs well after the 100 ms fade threshold.
      now += 500;
      img.dispatchEvent(new view.Event('load'));
      const paint = host.querySelector<HTMLElement>(
        '.ok-native-list-selector-image-background'
      );
      const result = { openingOpacity, img, paint, animate };
      engine.destroy();
      spies.forEach((spy) => spy.mockRestore());
      return result;
    };

    const cached = mountWith(true);
    expect(cached.openingOpacity).toBe('1');
    expect(cached.img.style.opacity).toBe('1');
    expect(cached.animate).not.toHaveBeenCalled();

    // An image that really had to load keeps the fade-in.
    const loaded = mountWith(false);
    expect(loaded.openingOpacity).toBe('0');
    expect(loaded.img.style.opacity).toBe('1');
    expect(loaded.animate).toHaveBeenCalledTimes(1);

    // Selector rows paint the image as a background; it must not fade either.
    const selector = mountWith(true, true);
    expect(selector.paint).not.toBeNull();
    expect(selector.paint!.style.opacity).toBe('1');
    expect(selector.animate).not.toHaveBeenCalled();
  });

  it('keeps loaded MetricCard images visible across content and style rebinding', () => {
    const row: Extract<RowModel, { type: 'metricCard' }> = {
      type: 'metricCard',
      key: 'metric',
      title: 'Portfolio',
      value: '$42,000',
      visual: { kind: 'image', image },
    };
    const composite: typeof row = {
      ...row,
      key: 'composite',
      variant: 'activity',
      metrics: [
        { key: 'a', label: 'A', value: '1', visual: { kind: 'image', image } },
        { key: 'b', label: 'B', value: '2' },
      ],
    };
    const { window, host, engine } = mount(snap([row, composite]));
    try {
      const images = Array.from(host.querySelectorAll('img'));
      expect(images).toHaveLength(2);
      images.forEach((img) => {
        expect(img.style.opacity).toBe('0');
        img.dispatchEvent(new window.Event('load'));
        expect(img.style.opacity).toBe('1');
      });
      const updates: readonly (readonly RowModel[])[] = [
        // Content-only change rebuilds the template while reusing the image.
        [
          { ...row, value: '$43,000' },
          { ...composite, title: 'Changed' },
        ],
        // Style-only change restores defaults before applying the style.
        [
          { ...row, value: '$43,000', style: { value: { fontSize: 22 } } },
          {
            ...composite,
            title: 'Changed',
            style: { title: { fontSize: 20 } },
          },
        ],
        // Clearing the style restores defaults again.
        [
          { ...row, value: '$43,000' },
          { ...composite, title: 'Changed' },
        ],
      ];
      updates.forEach((items) => {
        engine.applySnapshot(snap(items));
        const current = Array.from(host.querySelectorAll('img'));
        expect(current).toEqual(images);
        current.forEach((img) => expect(img.style.opacity).toBe('1'));
      });
    } finally {
      engine.destroy();
    }
  });

  it('includes group vertical padding in WalletGroup height and keeps legacy member presets', () => {
    const member = (
      key: string,
      extra: Partial<IdentityRow> = {}
    ): IdentityRow => ({
      type: 'identity',
      key,
      presentation: 'walletSidebar',
      leading: { kind: 'wallet', fallbackText: key },
      title: key,
      ...extra,
    });
    const group: Extract<RowModel, { type: 'walletGroup' }> = {
      type: 'walletGroup',
      key: 'parent',
      // Legacy walletSidebar presets ignore `size`; badges add 24.
      parent: member('parent', { size: 'large' }),
      children: [
        member('badged', { badges: [{ key: 'hidden', text: 'Hidden' }] }),
        member('plain', { size: 'small' }),
      ],
    };
    const unstyled = 68 + 92 + 68 + 2 * 12;
    expect(estimateWebRowHeight(group, snap([group]), 320)).toBe(unstyled);
    const padded = { ...group, style: { verticalPadding: 10 } };
    expect(estimateWebRowHeight(padded, snap([padded]), 320)).toBe(
      unstyled + 20
    );
    // An explicit parent `height` keeps the legacy 2-unit border budget
    // (native: a 1-unit inset); a container-only height does not.
    const explicit = {
      ...group,
      parent: { ...group.parent, height: 60 },
    };
    expect(estimateWebRowHeight(explicit, snap([explicit]), 320)).toBe(
      60 + 92 + 68 + 2 * 12 + 2
    );
    const containerOnly = {
      ...group,
      parent: { ...group.parent, style: { container: { height: 60 } } },
    };
    expect(
      estimateWebRowHeight(containerOnly, snap([containerOnly]), 320)
    ).toBe(60 + 92 + 68 + 2 * 12);
    // `verticalPadding` replaces that inset instead of adding to it (native).
    const explicitPadded = { ...explicit, style: { verticalPadding: 10 } };
    expect(
      estimateWebRowHeight(explicitPadded, snap([explicitPadded]), 320)
    ).toBe(60 + 92 + 68 + 2 * 12 + 20);

    const { host, engine } = mount(snap([padded]));
    try {
      const wrappers = Array.from(
        host.querySelectorAll<HTMLElement>('.ok-native-list-wallet-member')
      );
      expect(wrappers.map((wrapper) => wrapper.style.height)).toEqual([
        '68px',
        '92px',
        '68px',
      ]);
      const body = host.querySelector<HTMLElement>(
        '.ok-native-list-wallet-group'
      )!;
      // The 1px group border is the first unit of the 10-unit inset, so the
      // rendered box matches the measured height exactly.
      expect(body.style.paddingBlock).toBe('9px');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-item')?.style.height
      ).toBe(`${unstyled + 20}px`);
    } finally {
      engine.destroy();
    }
  });

  it('keeps a renderer value that equals the previous container write', () => {
    const plain: IdentityRow = {
      type: 'identity',
      key: 'selector',
      leading: { kind: 'icon', name: 'StarOutline' },
      title: 'Selector',
      style: { container: { cornerRadius: 12 } },
    };
    const { host, engine } = mount(snap([plain]));
    const body = () =>
      host.querySelector<HTMLElement>('[data-nl-renderer="identity"]')!;
    try {
      const reused = body();
      expect(reused.style.borderRadius).toBe('12px');
      // The accountSelector preset re-writes the same 12px radius itself; the
      // stale container write must not revert it on this rebind.
      engine.applySnapshot(
        snap([
          {
            ...plain,
            presentation: 'accountSelector',
            height: 76,
            style: undefined,
          },
        ])
      );
      expect(body()).toBe(reused);
      expect(reused.style.borderRadius).toBe('12px');
      engine.applySnapshot(snap([{ ...plain, style: undefined }]));
      expect(reused.style.borderRadius).toBe('');
    } finally {
      engine.destroy();
    }
  });

  it('clears container alignment from reused Activity and DataRow children', () => {
    const activity: Extract<RowModel, { type: 'activity' }> = {
      type: 'activity',
      key: 'activity',
      leading: { kind: 'icon', name: 'coin' },
      title: 'Sent',
      primaryAmount: '-1 BTC',
    };
    const data: Extract<RowModel, { type: 'dataRow' }> = {
      type: 'dataRow',
      key: 'data',
      favorite: true,
      columns: [
        { key: 'asset', text: 'BTC' },
        { key: 'price', text: '$1' },
      ],
    };
    const aligned = (alignment: 'top' | 'bottom') => ({
      container: { contentVerticalAlignment: alignment },
    });
    const { host, engine } = mount(
      snap([
        { ...activity, style: aligned('bottom') },
        { ...data, style: aligned('bottom') },
      ])
    );
    try {
      const activityBody = host.querySelector<HTMLElement>(
        '[data-nl-renderer="activity"]'
      )!;
      const dataBody = host.querySelector<HTMLElement>(
        '[data-nl-renderer="dataRow"]'
      )!;
      const favorite = dataBody.querySelector<HTMLElement>(
        '.ok-native-list-favorite'
      )!;
      const column = activityBody.querySelector<HTMLElement>(
        ':scope > .ok-native-list-flex'
      )!;
      const amounts = activityBody.querySelector<HTMLElement>(
        '.ok-native-list-amounts'
      )!;
      [column, amounts, favorite].forEach((node) =>
        expect(node.style.alignSelf).toBe('flex-end')
      );
      engine.applySnapshot(
        snap([
          { ...activity, style: aligned('top') },
          { ...data, style: aligned('top') },
        ])
      );
      [column, amounts, favorite].forEach((node) =>
        expect(node.style.alignSelf).toBe('flex-start')
      );
      engine.applySnapshot(snap([activity, data]));
      expect(host.querySelector('[data-nl-renderer="activity"]')).toBe(
        activityBody
      );
      expect(host.querySelector('[data-nl-renderer="dataRow"]')).toBe(dataBody);
      [column, amounts, favorite].forEach((node) =>
        expect(node.style.alignSelf).toBe('')
      );
      expect(activityBody.style.alignItems).toBe('');
      expect(dataBody.style.alignItems).toBe('');
    } finally {
      engine.destroy();
    }
  });

  it('keeps legacy DataRow table/linear measurement', () => {
    const data = (secondary: boolean, size?: 'small'): RowModel => ({
      type: 'dataRow',
      key: `data-${secondary}-${size}`,
      size,
      columns: [
        {
          key: 'asset',
          text: 'BTC',
          secondaryText: secondary ? 'Bitcoin' : undefined,
        },
        { key: 'price', text: '$1' },
      ],
    });
    const items = [data(false), data(true), data(false, 'small')];
    const heights = (kind: 'table' | 'linear') =>
      computeWebListLayout(snap(items, { kind }), 320, 640).items.map(
        (item) => item.height
      );
    expect(heights('table')).toEqual([48, 60, 40]);
    expect(heights('linear')).toEqual([56, 60, 48]);
  });

  it('enables selector layout for row.height and style.container.height alike', () => {
    const selectorRows = (
      height: Partial<{
        height: number;
        style: { container: { height: number } };
      }>
    ): readonly RowModel[] => [
      {
        type: 'identity',
        key: 'account',
        presentation: 'accountSelector',
        leading: { kind: 'icon', name: 'coin' },
        title: 'Account',
        trailing: [
          { kind: 'icon', name: 'PlusSmallOutline', actionKey: 'create' },
        ],
        ...height,
      } as RowModel,
      {
        type: 'action',
        key: 'action',
        presentation: 'accountSelector',
        title: 'Add',
        actionKey: 'add',
        trailing: [
          { kind: 'icon', name: 'PlusSmallOutline', actionKey: 'create' },
        ],
        ...height,
      } as RowModel,
    ];
    const selectorState = (items: readonly RowModel[]) => {
      const { host, engine } = mount(snap(items));
      try {
        const identity = host.querySelector<HTMLElement>(
          '[data-nl-renderer="identity"]'
        )!;
        const action = host.querySelector<HTMLElement>(
          '[data-nl-renderer="action"]'
        )!;
        return {
          selector: identity.dataset.nativeListSelector,
          identityControl: identity.querySelector(
            '[data-native-list-account-control="createAddress"]'
          )
            ? 'createAddress'
            : undefined,
          actionControl: action.querySelector(
            '[data-native-list-account-control="createAddress"]'
          )
            ? 'createAddress'
            : undefined,
        };
      } finally {
        engine.destroy();
      }
    };
    const legacy = selectorState(selectorRows({ height: 58 }));
    expect(legacy).toEqual({
      selector: 'accountSelector',
      identityControl: 'createAddress',
      actionControl: 'createAddress',
    });
    expect(
      selectorState(selectorRows({ style: { container: { height: 58 } } }))
    ).toEqual(legacy);
    expect(selectorState(selectorRows({}))).toEqual({
      selector: undefined,
      identityControl: undefined,
      actionControl: undefined,
    });
  });

  it('styles text identically whether or not the row is attached', () => {
    const { window } = new JSDOM('<!doctype html><body></body>');
    const style = window.document.createElement('style');
    style.textContent = WEB_LIST_CSS;
    window.document.head.appendChild(style);
    const output = (
      attached: boolean,
      text: Parameters<typeof applyTextStyleToSlot>[1]
    ) => {
      const element = window.document.createElement('span');
      element.className = 'ok-native-list-title';
      element.textContent = 'Title';
      if (attached) window.document.body.appendChild(element);
      applyTextStyleToSlot(element, text);
      const html = element.outerHTML;
      element.remove();
      return html;
    };
    for (const text of [
      { offsetY: 2 },
      { verticalAlignment: 'center' as const },
      { lines: 2 as const },
      { lines: 1 as const, truncate: 'clip' as const },
    ])
      expect(output(true, text)).toBe(output(false, text));
    expect(output(false, { offsetY: 2 })).toContain(
      'white-space: inherit; text-overflow: inherit'
    );
  });

  it('keeps the legacy Web DataRow column structure', () => {
    const data: Extract<RowModel, { type: 'dataRow' }> = {
      type: 'dataRow',
      key: 'data',
      badges: [{ key: 'b', text: 'NEW' }],
      columns: [
        {
          key: 'asset',
          text: 'BTC',
          secondaryLeadingText: '1',
          secondaryText: 'Bitcoin',
          secondaryTone: 'positive',
        },
        { key: 'price', text: '$1' },
      ],
    };
    const { host, engine } = mount(snap([data]));
    try {
      const cell = host.querySelector<HTMLElement>(
        '.ok-native-list-data-cell'
      )!;
      const primaryLine = cell.querySelector<HTMLElement>(
        '.ok-native-list-data-primary'
      )!;
      // Leading text, primary text and badges share the primary line.
      expect(primaryLine.textContent).toBe('1BTCNEW');
      const [leading, secondary] = Array.from(
        cell.querySelectorAll<HTMLElement>('[data-nl-slot="columnSecondary"]')
      );
      expect(leading?.parentElement).toBe(primaryLine);
      expect(leading?.style.color).toBe('');
      expect(secondary?.textContent).toBe('Bitcoin');
      expect(secondary?.style.color).toBe('var(--nl-positive)');
      expect(secondary?.parentElement?.style.display).toBe('contents');
      // Removing the secondary text removes the second line again.
      engine.applySnapshot(
        snap([
          {
            ...data,
            columns: [{ key: 'asset', text: 'BTC' }, data.columns[1]!],
          },
        ])
      );
      expect(
        cell.querySelectorAll('[data-nl-slot="columnSecondary"]')
      ).toHaveLength(0);
      expect(
        cell.querySelector<HTMLElement>('.ok-native-list-data-secondary-line')
          ?.style.display
      ).toBe('none');
    } finally {
      engine.destroy();
    }
  });

  it('renders every retry as a legacy message-only row that fires on press', () => {
    const retry: RowModel = {
      type: 'system',
      key: 'retry',
      variant: 'retry',
      message: 'Failed to load',
      actionText: 'Try again',
      actionKey: 'reload',
    };
    const { window } = new JSDOM('<!doctype html><body></body>');
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snap([retry, { ...retry, key: 'market', presentation: 'market' }]),
      { onRowAction },
      false
    );
    const domWindow = window as unknown as {
      Element: typeof Element;
      HTMLElement: typeof HTMLElement;
      KeyboardEvent: typeof KeyboardEvent;
    };
    const previousElement = global.Element;
    const previousHTMLElement = global.HTMLElement;
    global.Element = domWindow.Element;
    global.HTMLElement = domWindow.HTMLElement;
    try {
      const bodies = Array.from(
        host.querySelectorAll<HTMLElement>('[data-nl-renderer="system"]')
      );
      expect(bodies).toHaveLength(2);
      for (const body of bodies) {
        expect(body.querySelector('button')).toBeNull();
        expect(body.querySelector('[data-nl-slot="actionText"]')).toBeNull();
        expect(body.textContent).toBe('Failed to load');
      }
      bodies[0]!.click();
      bodies[1]!.click();
      bodies[1]!
        .closest<HTMLElement>('[data-native-list-row-key]')!
        .dispatchEvent(
          new domWindow.KeyboardEvent('keydown', {
            key: 'Enter',
            bubbles: true,
          })
        );
      expect(onRowAction.mock.calls.map(([event]) => event)).toEqual([
        expect.objectContaining({ rowKey: 'retry', actionKey: 'reload' }),
        expect.objectContaining({ rowKey: 'market', actionKey: 'reload' }),
        expect.objectContaining({ rowKey: 'market', actionKey: 'reload' }),
      ]);
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.HTMLElement = previousHTMLElement;
    }
  });

  it('lays out an automatic-height warning at its legacy DOM border-box height', () => {
    const warning: RowModel = {
      type: 'system',
      key: 'warning',
      variant: 'warning',
      title: 'Warning',
      message: 'A long message that wraps in the rendered row',
    };
    const { window } = new JSDOM('<!doctype html><body></body>');
    const domWindow = window as unknown as { HTMLElement: typeof HTMLElement };
    // Legacy read offsetHeight (padding + both borders + wrapped text).
    Object.defineProperty(domWindow.HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains('ok-native-list-warning') ? 150 : 0;
      },
    });
    const host = window.document.createElement('div');
    window.document.body.appendChild(host);
    const engine = new NativeListWebEngine(
      host,
      snap([
        warning,
        { ...warning, key: 'row-height', height: 80 },
        {
          ...warning,
          key: 'container-height',
          style: { container: { height: 90 } },
        },
      ]),
      {},
      false
    );
    const itemHeight = (key: string) =>
      host.querySelector<HTMLElement>(`[data-native-list-row-key="${key}"]`)!
        .style.height;
    try {
      expect(itemHeight('warning')).toBe('150px');
      expect(itemHeight('row-height')).toBe('80px');
      expect(itemHeight('container-height')).toBe('90px');
    } finally {
      engine.destroy();
    }
  });

  it('restores a fresh unstyled render after clearing System and MetricCard text layout styles', () => {
    const warning: RowModel = {
      type: 'system',
      key: 'warning',
      variant: 'warning',
      title: 'Warning',
      message: 'One\nTwo',
    };
    const metric: RowModel = {
      type: 'metricCard',
      key: 'metric',
      title: 'Portfolio',
      value: '$42,000',
      visual: { kind: 'image', image },
    };
    const markup = (host: HTMLElement, renderer: string) => {
      const body = host.querySelector<HTMLElement>(
        `[data-nl-renderer="${renderer}"]`
      )!;
      // Image load start times differ between the two engines by design.
      return body.outerHTML.replace(
        / data-native-list-image-started-at="[^"]*"/g,
        ''
      );
    };
    const fresh = mount(snap([warning, metric]));
    const reused = mount(snap([warning, metric]));
    try {
      const image = reused.host.querySelector('img');
      reused.engine.applySnapshot(
        snap([
          {
            ...warning,
            style: { message: { lines: 1, offsetY: 3 } },
          },
          { ...metric, style: { value: { offsetY: 4, lines: 1 } } },
        ])
      );
      const message = reused.host.querySelector<HTMLElement>(
        '[data-nl-slot="message"]'
      )!;
      expect(message.textContent).toBe('One Two');
      expect(
        message.querySelector<HTMLElement>('.ok-native-list-text-content')!
          .style.transform
      ).toBe('translateY(3px)');
      expect(
        reused.host.querySelector<HTMLElement>(
          '[data-nl-slot="value"] > .ok-native-list-text-content'
        )!.style.transform
      ).toBe('translateY(4px)');
      reused.engine.applySnapshot(snap([warning, metric]));
      expect(markup(reused.host, 'system')).toBe(markup(fresh.host, 'system'));
      expect(markup(reused.host, 'metricCard')).toBe(
        markup(fresh.host, 'metricCard')
      );
      expect(
        reused.host.querySelector('[data-nl-slot="message"]')!.textContent
      ).toBe('One\nTwo');
      // Rebuilding text reuses the loaded image node.
      expect(reused.host.querySelector('img')).toBe(image);
    } finally {
      fresh.engine.destroy();
      reused.engine.destroy();
    }
  });

  it('clears walletSidebar leadingGap from reused visuals, standalone and in a WalletGroup', () => {
    const sidebar: IdentityRow = {
      type: 'identity',
      key: 'sidebar',
      presentation: 'walletSidebar',
      title: 'Wallet',
      leading: { kind: 'wallet', image },
    };
    const group: Extract<RowModel, { type: 'walletGroup' }> = {
      type: 'walletGroup',
      key: 'group',
      parent: { ...sidebar, key: 'group', title: 'Parent' },
      children: [{ ...sidebar, key: 'child', title: 'Child' }],
    };
    const visuals = (host: HTMLElement) =>
      Array.from(
        host.querySelectorAll<HTMLElement>(
          '[data-nl-renderer="identity"] > .ok-native-list-visual'
        )
      );
    const fresh = mount(snap([sidebar, group]));
    const reused = mount(snap([sidebar, group]));
    try {
      const nodes = visuals(reused.host);
      expect(nodes).toHaveLength(3);
      const styled = { leadingGap: 10 };
      reused.engine.applySnapshot(
        snap([
          { ...sidebar, style: styled },
          {
            ...group,
            parent: { ...group.parent, style: styled },
            children: [{ ...group.children[0]!, style: styled }],
          },
        ])
      );
      expect(visuals(reused.host)).toEqual(nodes);
      nodes.forEach((node) => expect(node.style.marginBottom).not.toBe(''));
      reused.engine.applySnapshot(snap([sidebar, group]));
      expect(visuals(reused.host)).toEqual(nodes);
      // Restoring re-sets properties, so compare declarations, not order.
      const declarations = (node: HTMLElement) =>
        node.style.cssText
          .split(';')
          .map((part) => part.trim())
          .filter(Boolean)
          .sort();
      expect(nodes.map(declarations)).toEqual(
        visuals(fresh.host).map(declarations)
      );
      nodes.forEach((node) => expect(node.style.marginBottom).toBe(''));
    } finally {
      fresh.engine.destroy();
      reused.engine.destroy();
    }
  });
});

describe('Web migration layout and table regressions', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };

  function commandFixture(external = true) {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const view = document.defaultView!;
    const page = document.createElement('div');
    const scrollHost = document.createElement('div');
    const rowsHost = document.createElement('div');
    scrollHost.dataset.collapsiblePagerScroll = 'true';
    page.append(scrollHost);
    scrollHost.append(rowsHost);
    document.body.append(page);
    let ready = true;
    let origin = 120;
    let frameId = 0;
    const frames = new Map<number, FrameRequestCallback>();
    const requestFrame = (callback: FrameRequestCallback) => {
      frames.set(++frameId, callback);
      return frameId;
    };
    const cancelFrame = (id: number) => frames.delete(id);
    const globals = [
      'Element',
      'requestAnimationFrame',
      'cancelAnimationFrame',
    ];
    const originalGlobals = globals.map((key) =>
      Object.getOwnPropertyDescriptor(globalThis, key)
    );
    for (const [key, value] of Object.entries({
      Element: view.Element,
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: cancelFrame,
    }))
      Object.defineProperty(globalThis, key, { configurable: true, value });
    Object.assign(view, {
      requestAnimationFrame: requestFrame,
      cancelAnimationFrame: cancelFrame,
    });
    // JSDOM has no DOM scrollTo. Keep its realm method separate from RNW's
    // instance decoration so calling the wrong signature cannot pass silently.
    const domScroll = jest.fn(function (
      this: HTMLElement,
      options: ScrollToOptions
    ) {
      if (options.top !== undefined) this.scrollTop = options.top;
      if (options.left !== undefined) this.scrollLeft = options.left;
    });
    Object.defineProperty(view.Element.prototype, 'scrollTo', {
      configurable: true,
      value: domScroll,
    });
    const rnwScroll = jest.fn((options: { x?: number; y?: number }) => {
      scrollHost.scrollTop = options.y ?? 0;
      scrollHost.scrollLeft = options.x ?? 0;
    });
    Object.defineProperty(scrollHost, 'scrollTo', {
      configurable: true,
      value: rnwScroll,
    });
    Object.defineProperties(scrollHost, {
      clientWidth: { value: 360 },
      clientHeight: { get: () => (ready ? 240 : 0) },
      scrollHeight: { value: 3000 },
    });
    const rect = (top: number, height: number) => ({
      x: 20,
      y: top,
      left: 20,
      right: 380,
      top,
      bottom: top + height,
      width: 360,
      height,
      toJSON: () => ({}),
    });
    scrollHost.getBoundingClientRect = () => rect(20, 240);
    rowsHost.getBoundingClientRect = () =>
      rect(20 + origin - scrollHost.scrollTop, 1200);
    const sourceRows: RowModel[] = Array.from({ length: 30 }, (_, index) => ({
      type: 'message',
      key: `command-${index}`,
      height: 40,
      title: 'Row',
      body: '',
      time: '',
    }));
    const hostAddListener = jest.spyOn(scrollHost, 'addEventListener');
    const engine = new NativeListWebEngine(
      rowsHost,
      { ...snapshot({ kind: 'linear' }, sourceRows), capabilities: {} },
      {},
      false,
      null,
      '{}',
      external
        ? { scrollHost, contentBounds: rowsHost, stickyInset: 20 }
        : undefined
    );
    const viewport = rowsHost.querySelector<HTMLElement>(
      '.ok-native-list-viewport'
    )!;
    Object.defineProperties(viewport, {
      clientWidth: { value: 360 },
      clientHeight: { get: () => (ready ? 240 : 0) },
    });
    viewport.getBoundingClientRect = rowsHost.getBoundingClientRect;
    const resize = () => view.dispatchEvent(new view.Event('resize'));
    resize();
    const flushFrames = () => {
      for (let count = 0; frames.size; count += 1) {
        if (count === 20) throw new Error('Unexpected recurring scroll frame');
        const pending = [...frames.entries()];
        frames.clear();
        pending.forEach(([, callback]) => callback(0));
      }
    };
    return {
      document,
      page,
      scrollHost,
      viewport,
      engine,
      domScroll,
      rnwScroll,
      hostAddListener,
      resize,
      flushFrames,
      frames,
      setReady: (value: boolean) => {
        ready = value;
      },
      setOrigin: (value: number) => {
        origin = value;
      },
      cleanup: () => {
        engine.destroy();
        globals.forEach((key, index) => {
          const descriptor = originalGlobals[index];
          if (descriptor) Object.defineProperty(globalThis, key, descriptor);
          else Reflect.deleteProperty(globalThis, key);
        });
        view.close();
      },
    };
  }

  it('consumes Pager inset changes before restoring its external owner without losing later slot anchoring', () => {
    const f = commandFixture();
    try {
      f.setOrigin(0);
      f.resize();
      f.setOrigin(345);
      f.scrollHost.dispatchEvent(
        new f.document.defaultView!.Event('ok-collapsible-pager-insets-changed')
      );
      // Pager restores C after configuring the inner inset; the subsequent
      // ResizeObserver must not treat that inset as new list content.
      f.scrollHost.scrollTop = 212;
      f.resize();
      expect(f.scrollHost.scrollTop).toBe(212);
      f.scrollHost.scrollTop = 600;
      f.setOrigin(385);
      f.resize();
      expect(f.scrollHost.scrollTop).toBe(640);
    } finally {
      f.cleanup();
    }
  });

  it('uses realm DOM commands at nonzero offsets on an RNW-decorated external owner', () => {
    const f = commandFixture();
    try {
      f.scrollHost.scrollTop = 80;
      f.engine.scrollToOffset(200, false);
      expect(f.scrollHost.scrollTop).toBe(320);
      f.engine.scrollToIndex(5, {
        alignment: 'start',
        animated: false,
        viewPosition: 0,
        viewOffset: 0,
      });
      expect(f.scrollHost.scrollTop).toBe(300);
      f.engine.scrollToEnd(false);
      expect(f.scrollHost.scrollTop).toBe(1080);
      expect(f.domScroll.mock.contexts).toEqual([
        f.scrollHost,
        f.scrollHost,
        f.scrollHost,
      ]);
      expect(f.rnwScroll).not.toHaveBeenCalled();
      expect(f.viewport.scrollTop).toBe(0);
    } finally {
      f.cleanup();
    }
  });

  it('hands pending commands between the real Pager and List on their shared external owner', () => {
    const { CollapsiblePagerView } = jest.requireActual(
      '../../../react-native-pager-view/src/CollapsiblePagerView.web'
    ) as {
      CollapsiblePagerView: new (props: {
        header: null;
        stickyHeader: null;
        headerHeight: number;
        stickyHeaderHeight: number;
        children: React.ReactNode;
      }) => {
        scrollToPageTop: (options: { animated: boolean }) => void;
        scrollToStickyTop: (options: { animated: boolean }) => void;
        componentWillUnmount: () => void;
      };
    };
    const f = commandFixture();
    const pager = new CollapsiblePagerView({
      header: null,
      stickyHeader: null,
      headerHeight: 80,
      stickyHeaderHeight: 40,
      children: React.createElement('div', { key: 'page' }),
    });
    const internals = pager as unknown as {
      pageHosts: Map<number, HTMLElement>;
      configureActiveScrollElement: () => void;
    };
    internals.pageHosts.set(0, f.page);
    internals.configureActiveScrollElement();
    const accepted: EventTarget[] = [];
    f.scrollHost.addEventListener(
      'ok-native-list-scroll-command-accepted',
      (e) => accepted.push(e.target!)
    );
    try {
      f.scrollHost.scrollTop = 300;
      f.setReady(false);
      f.engine.scrollToOffset(600, false);
      f.viewport.dispatchEvent(
        new f.document.defaultView!.Event(
          'ok-collapsible-pager-cancel-scroll-command',
          { bubbles: true }
        )
      );
      f.setReady(true);
      f.resize();
      expect(f.scrollHost.scrollTop).toBe(720);
      f.setReady(false);
      f.engine.scrollToOffset(600, false);
      pager.scrollToStickyTop({ animated: false });
      f.setReady(true);
      f.resize();
      f.flushFrames();
      expect(f.scrollHost.scrollTop).toBe(80);

      pager.scrollToPageTop({ animated: false });
      // A bubbling event from the inner list viewport is not a new owner command.
      f.viewport.dispatchEvent(
        new f.document.defaultView!.Event(
          'ok-native-list-scroll-command-accepted',
          { bubbles: true }
        )
      );
      const acceptedBeforeInvalid = accepted.length;
      expect(() => f.engine.scrollToOffset(-1, false)).toThrow();
      expect(accepted).toHaveLength(acceptedBeforeInvalid);
      f.flushFrames();
      expect(f.scrollHost.scrollTop).toBe(0);

      pager.scrollToPageTop({ animated: false });
      f.engine.scrollToOffset(270, false);
      f.flushFrames();
      expect(f.scrollHost.scrollTop).toBe(390);
      expect(accepted.at(-1)).toBe(f.scrollHost);
      expect(f.rnwScroll).not.toHaveBeenCalled();
    } finally {
      pager.componentWillUnmount();
      f.cleanup();
    }
  });

  it.each([true, false])(
    'removes owner listeners and queued commands on destroy (external=%s)',
    (external) => {
      const f = commandFixture(external);
      const owner = external ? f.scrollHost : f.viewport;
      const removed = jest.spyOn(owner, 'removeEventListener');
      const cancel = () =>
        owner.dispatchEvent(
          new f.document.defaultView!.Event(
            'ok-collapsible-pager-cancel-scroll-command'
          )
        );
      try {
        owner.scrollTop = 125;
        f.engine.scrollToOffset(200, false);
        expect(owner.scrollTop).toBe(external ? 320 : 200);
        cancel();
        expect(f.domScroll).toHaveBeenLastCalledWith({
          left: 0,
          top: owner.scrollTop,
          behavior: 'instant',
        });
        f.setReady(false);
        f.engine.scrollToOffset(900, false);
        expect(f.frames.size).toBeGreaterThan(0);
        f.engine.destroy();
        expect(f.frames.size).toBe(0);
        if (external) {
          const cancelBinding = f.hostAddListener.mock.calls.find(
            ([type]) => type === 'ok-collapsible-pager-cancel-scroll-command'
          );
          const scrollBinding = f.hostAddListener.mock.calls.find(
            ([type]) => type === 'scroll'
          );
          const insetBinding = f.hostAddListener.mock.calls.find(
            ([type]) => type === 'ok-collapsible-pager-insets-changed'
          );
          expect(insetBinding).toBeDefined();
          expect(removed).toHaveBeenCalledWith(
            insetBinding![0],
            insetBinding![1]
          );
          expect(cancelBinding).toBeDefined();
          expect(scrollBinding).toBeDefined();
          expect(removed).toHaveBeenCalledWith(
            cancelBinding![0],
            cancelBinding![1]
          );
          expect(scrollBinding![2]).toEqual({ passive: true, capture: true });
          expect(removed).toHaveBeenCalledWith(
            'scroll',
            scrollBinding![1],
            true
          );
          expect(
            f.hostAddListener.mock.contexts.every((target) => target === owner)
          ).toBe(true);
          expect(
            removed.mock.contexts.every((target) => target === owner)
          ).toBe(true);
        } else
          expect(removed).toHaveBeenCalledWith(
            'ok-collapsible-pager-cancel-scroll-command',
            expect.any(Function)
          );
        const callsAfterDestroy = f.domScroll.mock.calls.length;
        f.setReady(true);
        cancel();
        owner.dispatchEvent(new f.document.defaultView!.Event('scroll'));
        f.resize();
        f.flushFrames();
        expect(f.frames.size).toBe(0);
        expect(f.domScroll).toHaveBeenCalledTimes(callsAfterDestroy);
        expect(f.rnwScroll).not.toHaveBeenCalled();
      } finally {
        f.cleanup();
      }
    }
  );

  it('captures only external host and intermediate ancestor scrolls, then removes capture on destroy', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    const pager = document.createElement('div');
    const rowsHost = document.createElement('div');
    const unrelated = document.createElement('div');
    host.append(pager, unrelated);
    pager.append(rowsHost);
    document.body.append(host);
    const originalElement = Object.getOwnPropertyDescriptor(
      globalThis,
      'Element'
    );
    Object.defineProperty(globalThis, 'Element', {
      configurable: true,
      value: document.defaultView!.Element,
    });
    const engine = new NativeListWebEngine(
      rowsHost,
      snapshot({ kind: 'sectioned' }, [
        {
          type: 'message',
          key: 'scroll-row',
          title: 'Row',
          body: '',
          time: '',
        },
      ]),
      {},
      false,
      null,
      '{}',
      { scrollHost: host }
    );
    const scroll = jest.spyOn(
      engine as unknown as { handleScroll: () => void },
      'handleScroll'
    );
    const dispatch = (target: HTMLElement) =>
      target.dispatchEvent(new document.defaultView!.Event('scroll'));
    try {
      dispatch(pager);
      expect(scroll).toHaveBeenCalledTimes(1);
      dispatch(host);
      expect(scroll).toHaveBeenCalledTimes(2);
      dispatch(unrelated);
      expect(scroll).toHaveBeenCalledTimes(2);
      dispatch(rowsHost);
      const root = rowsHost.querySelector<HTMLElement>('.ok-native-list-root')!;
      const slot = document.createElement('div');
      root.append(slot);
      dispatch(root);
      dispatch(slot);
      expect(scroll).toHaveBeenCalledTimes(3);
      engine.destroy();
      dispatch(pager);
      dispatch(host);
      expect(scroll).toHaveBeenCalledTimes(3);
      expect(host.scrollTop).toBe(0);
    } finally {
      engine.destroy();
      if (originalElement) {
        Object.defineProperty(globalThis, 'Element', originalElement);
      } else {
        Reflect.deleteProperty(globalThis, 'Element');
      }
    }
  });

  it('gates table pointer reveal on primary hover while retaining keyboard focus reveal', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const style = document.createElement('style');
    style.textContent = WEB_LIST_CSS;
    document.head.append(style);
    const rules = Array.from(style.sheet!.cssRules);
    expect(WEB_LIST_CSS).toContain(
      '.ok-native-list-table-secondary{display:block;min-width:0;overflow:clip}'
    );
    const media = rules.filter(
      (rule): rule is CSSMediaRule => 'media' in rule && 'cssRules' in rule
    );
    const hover = media.find(
      (rule) => rule.media.mediaText.replace(/\s/g, '') === '(hover:hover)'
    )!;
    expect(hover).toBeDefined();
    expect(hover.cssText).toContain('.ok-native-list-market-table:hover');
    expect(
      rules.some(
        (rule) =>
          !('media' in rule) &&
          rule.cssText.includes('.ok-native-list-market-table:hover')
      )
    ).toBe(false);
    expect(
      rules.some(
        (rule) =>
          !('media' in rule) &&
          rule.cssText.includes('.ok-native-list-market-table:focus-within')
      )
    ).toBe(true);
  });

  it('keeps compact touch holds for pointer-only micro-moves but cancels real touch movement', () => {
    jest.useFakeTimers();
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const originalElement = Object.getOwnPropertyDescriptor(
      globalThis,
      'Element'
    );
    Object.defineProperty(globalThis, 'Element', {
      configurable: true,
      value: document.defaultView!.Element,
    });
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [
        {
          type: 'market',
          key: 'touch-hold',
          variant: 'token',
          title: 'Token',
          leading: { kind: 'icon', name: 'CryptoCoinOutline' },
          price: '$1',
          change: { text: '+1%', tone: 'positive' },
          pressActionKey: 'press',
          longPressActionKey: 'hold',
        },
      ]),
      { onRowAction },
      false
    );
    const row = host.querySelector<HTMLElement>('[data-native-list-row-key]')!;
    const pointer = (type: string, pointerType: string, x: number) =>
      row.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event(type, { bubbles: true }),
          {
            pointerId: 1,
            pointerType,
            button: 0,
            clientX: x,
            clientY: 20,
          }
        )
      );
    const touch = (points: Array<{ clientX: number; clientY: number }>) =>
      row.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event('touchmove', { bubbles: true }),
          {
            touches: points,
            changedTouches: points,
          }
        )
      );
    try {
      pointer('pointerdown', 'touch', 10);
      pointer('pointermove', 'touch', 15);
      jest.advanceTimersByTime(800);
      expect(onRowAction.mock.calls.map(([event]) => event.actionKey)).toEqual([
        'hold',
      ]);
      onRowAction.mockClear();
      pointer('pointerdown', 'touch', 10);
      touch([{ clientX: 15, clientY: 20 }]);
      jest.advanceTimersByTime(800);
      expect(onRowAction).not.toHaveBeenCalled();
      pointer('pointerdown', 'touch', 10);
      touch([
        { clientX: 10, clientY: 20 },
        { clientX: 11, clientY: 20 },
      ]);
      jest.advanceTimersByTime(800);
      expect(onRowAction).not.toHaveBeenCalled();
      pointer('pointerdown', 'mouse', 10);
      pointer('pointermove', 'mouse', 15);
      jest.advanceTimersByTime(800);
      expect(onRowAction).not.toHaveBeenCalled();
      pointer('pointerdown', 'touch', 10);
      engine.destroy();
      jest.advanceTimersByTime(800);
      expect(onRowAction).not.toHaveBeenCalled();
    } finally {
      engine.destroy();
      if (originalElement)
        Object.defineProperty(globalThis, 'Element', originalElement);
      else Reflect.deleteProperty(globalThis, 'Element');
      jest.useRealTimers();
    }
  });

  it('emits an identity long press without also selecting the recipient', () => {
    jest.useFakeTimers();
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const originalElement = Object.getOwnPropertyDescriptor(
      globalThis,
      'Element'
    );
    Object.defineProperty(globalThis, 'Element', {
      configurable: true,
      value: document.defaultView!.Element,
    });
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [
        {
          type: 'identity',
          key: 'recipient',
          leading: { kind: 'icon', name: 'AccountCircleOutline' },
          title: 'Recipient',
          subtitle: 'bc1qlongaddress',
          longPressActionKey: 'recipient.menu',
        },
      ]),
      { onRowAction },
      false
    );
    try {
      const row = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="recipient"]'
      )!;
      row.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event('pointerdown', { bubbles: true }),
          {
            pointerId: 1,
            pointerType: 'touch',
            button: 0,
            clientX: 10,
            clientY: 10,
          }
        )
      );
      jest.advanceTimersByTime(800);
      row.dispatchEvent(
        new document.defaultView!.Event('click', { bubbles: true })
      );
      expect(onRowAction.mock.calls.map(([event]) => event.actionKey)).toEqual([
        'recipient.menu',
      ]);
    } finally {
      engine.destroy();
      if (originalElement)
        Object.defineProperty(globalThis, 'Element', originalElement);
      else Reflect.deleteProperty(globalThis, 'Element');
      jest.useRealTimers();
    }
  });

  it.each([2, 3, 4, 6, 7] as const)(
    'retains fractional grid widths for %i columns',
    (columns) => {
      const source: RowModel[] = Array.from(
        { length: columns },
        (_, index) => ({
          type: 'message',
          key: `fraction-${index}`,
          title: 'Grid',
          body: '',
          time: '',
          height: 50,
        })
      );
      for (const width of [1000, 1001]) {
        const layout = computeWebListLayout(
          snapshot(
            {
              kind: 'grid',
              gridColumns: columns,
              itemSpacing: 7,
              contentPaddingHorizontal: 13,
            },
            source
          ),
          width,
          400
        );
        const first = layout.items[0]!;
        const last = layout.items[columns - 1]!;
        expect(first.x).toBe(13);
        expect(last.x + last.width).toBeCloseTo(width - 13, 8);
        expect(first.width).toBeCloseTo(
          (width - 26 - 7 * (columns - 1)) / columns,
          8
        );
      }
    }
  );

  it.each([undefined, { width: 32 }])(
    'fits bounded bitmaps and ignores hidden Web table interactions (%j)',
    (imageStyle) => {
      const { window } = new JSDOM('<!doctype html><body></body>');
      const original = Object.getOwnPropertyDescriptor(globalThis, 'Element');
      Object.defineProperty(globalThis, 'Element', {
        configurable: true,
        value: window.document.defaultView!.Element,
      });
      const market = {
        type: 'market',
        key: 'quote',
        variant: 'token',
        leading: { kind: 'token' },
        title: 'ETH',
        price: '$1',
        change: { text: '+1%', tone: 'positive' },
        style: { image: imageStyle },
        tableColumns: [
          { key: 'asset', text: 'ETH', leading: { kind: 'token', image } },
          { key: 'price', text: '$1' },
        ],
        webTable: {
          draggable: true,
          contextMenuActionKey: 'menu',
          columns: [{ key: 'price', width: 80 }],
          cells: [{ key: 'price', kind: 'text', primary: [{ text: '$1' }] }],
        },
      } as const;
      const state = {
        ...snapshot({ kind: 'linear' }, [market]),
        capabilities: { reorderable: true },
      };
      const onRowAction = jest.fn();
      const engine = new NativeListWebEngine(
        window.document.body,
        state,
        { onRowAction },
        false
      );
      try {
        const bitmap = window.document.querySelector<HTMLImageElement>(
          'img.ok-native-list-visual-main'
        )!;
        expect(bitmap.parentElement?.style.width).toBe(
          (imageStyle?.width ?? 24) + 'px'
        );
        expect(bitmap.style.width).toBe('100%');
        expect(bitmap.style.height).toBe('100%');
        expect(isWebRowReorderable(state, market)).toBe(false);
        bitmap.dispatchEvent(
          new window.document.defaultView!.MouseEvent('contextmenu', {
            bubbles: true,
          })
        );
        expect(onRowAction).not.toHaveBeenCalled();
      } finally {
        engine.destroy();
        if (original) Object.defineProperty(globalThis, 'Element', original);
        else Reflect.deleteProperty(globalThis, 'Element');
      }
    }
  );

  it('announces complete subscript amounts and uses segments for ordinary lines', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const columns = [
      {
        key: 'asset',
        text: 'fallback',
        textSegments: [
          { text: 'E' },
          { text: '', style: 'subscript' as const },
          { text: 'TH' },
        ],
      },
      {
        key: 'price',
        text: '$0.000001',
        textSegments: [
          { text: '$0.0' },
          { text: '5', style: 'subscript' as const },
          { text: '1' },
        ],
        secondaryText: '0.000002 ETH',
        secondaryTextSegments: [
          { text: '0.0' },
          { text: '5', style: 'subscript' as const },
          { text: '2 ETH' },
        ],
      },
      {
        key: 'change',
        text: '24h',
        secondaryTextSegments: [
          { text: '+' },
          { text: '2%' },
          { text: '', style: 'subscript' as const },
        ],
      },
    ];
    const detail = {
      type: 'dataRow' as const,
      key: 'detail',
      columns,
      tableColumns: columns,
    };
    const engine = new NativeListWebEngine(
      document.body,
      snapshot({ kind: 'sectioned' }, [
        detail,
        {
          ...detail,
          key: 'custom',
          accessibilityLabel: 'My quote',
        },
      ]),
      {},
      false
    );
    try {
      const label = (key: string) =>
        document
          .querySelector('[data-native-list-row-key="' + key + '"]')
          ?.getAttribute('aria-label');
      expect(label('detail')).toBe('ETH, $0.000001, 0.000002 ETH, 24h, +2%');
      expect(
        document.querySelector('[data-native-list-row-key="detail"]')
          ?.textContent
      ).toContain('$0.051');
      expect(label('custom')).toBe('My quote');
      engine.applyPatches([
        {
          type: 'dataRow',
          key: 'custom',
          changes: { accessibilityLabel: '  ' },
        },
      ]);
      expect(label('custom')).toBe(label('detail'));
    } finally {
      engine.destroy();
    }
  });

  it('dispatches both table column icons independently and preserves focus on quote updates', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const original = Object.getOwnPropertyDescriptor(globalThis, 'Element');
    Object.defineProperty(globalThis, 'Element', {
      configurable: true,
      value: document.defaultView!.Element,
    });
    const actions = [
      { name: 'Copy3Outline', actionKey: 'copy', accessibilityLabel: 'Copy' },
      {
        name: 'OpenOutline',
        actionKey: 'open',
        accessibilityLabel: 'Explorer',
      },
    ];
    const cols = [
      {
        key: 'address',
        text: 'abc',
        actions,
        actionPlacement: 'below' as const,
      },
      { key: 'value', text: '$1' },
    ];
    const row = {
      key: 'holder',
      type: 'dataRow' as const,
      columns: cols.map(({ key, text }) => ({ key, text })),
      tableColumns: cols,
    };
    const onRowAction = jest.fn();
    const engine = new NativeListWebEngine(
      document.body,
      snapshot({ kind: 'sectioned' }, [row]),
      { onRowAction },
      false
    );
    try {
      const copy = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Copy"]'
      )!;
      const open = document.querySelector<HTMLButtonElement>(
        'button[aria-label="Explorer"]'
      )!;
      const group = copy.parentElement!.parentElement!;
      expect(group.style.flexDirection).toBe('column');
      copy.click();
      open.focus();
      open.click();
      engine.applyPatches([
        {
          key: row.key,
          type: 'dataRow',
          changes: { tableColumns: [cols[0], { key: 'value', text: '$2' }] },
        },
      ]);
      expect(document.activeElement).toBe(open);
      expect(
        onRowAction.mock.calls.map(([event]) => [
          event.actionKey,
          event.anchor.slot,
        ])
      ).toEqual([
        ['copy', 0],
        ['open', 0],
      ]);
      engine.applyPatches([
        { key: row.key, type: 'dataRow', changes: { disabled: true } },
      ]);
      expect(
        document.querySelector<HTMLButtonElement>('button[aria-label="Copy"]')
          ?.disabled
      ).toBe(true);
      engine.applyPatches([
        {
          key: row.key,
          type: 'dataRow',
          changes: { tableColumns: row.columns },
        },
      ]);
      expect(
        document.querySelector('button[aria-label="Explorer"]')
      ).toBeNull();
      expect(group.style.flexDirection).toBe('row');
      expect(group.style.alignItems).toBe('center');
    } finally {
      engine.destroy();
      if (original) Object.defineProperty(globalThis, 'Element', original);
      else Reflect.deleteProperty(globalThis, 'Element');
    }
  });

  it('keeps an inline table action independent of the row and updates the recycled cell', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const original = Object.getOwnPropertyDescriptor(globalThis, 'Element');
    Object.defineProperty(globalThis, 'Element', {
      configurable: true,
      value: document.defaultView!.Element,
    });
    const host = document.body.appendChild(document.createElement('div'));
    const onRowAction = jest.fn();
    const row = {
      type: 'dataRow',
      key: 'pool',
      style: { container: { contentVerticalAlignment: 'top' } },
      columns: [
        { key: 'pool', text: 'Pool' },
        { key: 'fee', text: '1%' },
      ],
      tableColumns: [
        { key: 'pool', text: 'USDC/ETH', width: 140 },
        {
          key: 'address',
          text: '0x123',
          actionKey: 'copy',
          accessibilityLabel: 'Copy address',
        },
      ],
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      { onRowAction },
      false
    );
    try {
      const button = host.querySelector(
        'button[data-native-list-action="copy"]'
      ) as HTMLButtonElement;
      expect(button.style.alignSelf).toBe('stretch');
      expect(button.style.alignItems).toBe('flex-start');
      button.click();
      expect(onRowAction.mock.calls.map(([event]) => event.actionKey)).toEqual([
        'copy',
      ]);
      expect(button.previousElementSibling?.getAttribute('style')).toContain(
        '140px'
      );
      engine.applyPatches([
        {
          type: 'dataRow',
          key: row.key,
          changes: {
            style: { container: { contentVerticalAlignment: 'bottom' } },
            tableColumns: [
              row.tableColumns[0],
              {
                ...row.tableColumns[1],
                text: '0x456',
                actionKey: 'explore',
                accessibilityLabel: 'Open explorer',
              },
            ],
          },
        },
      ]);
      const updated = host.querySelector(
        'button[data-native-list-action="explore"]'
      ) as HTMLButtonElement;
      expect(updated).toBe(button);
      expect(updated.style.alignSelf).toBe('stretch');
      expect(updated.style.alignItems).toBe('flex-end');
      expect(updated.textContent).toContain('0x456');
      updated.click();
      expect(onRowAction.mock.calls.map(([event]) => event.actionKey)).toEqual([
        'copy',
        'explore',
      ]);
    } finally {
      engine.destroy();
      if (original) Object.defineProperty(globalThis, 'Element', original);
      else Reflect.deleteProperty(globalThis, 'Element');
    }
  });

  it('keeps favorite focus and row/image identity through table quote patches', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const originalElement = Object.getOwnPropertyDescriptor(
      globalThis,
      'Element'
    );
    Object.defineProperty(globalThis, 'Element', {
      configurable: true,
      value: document.defaultView!.Element,
    });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: Extract<RowModel, { type: 'market' }> = {
      type: 'market',
      key: 'table-quote',
      variant: 'token',
      change: { text: '+1%', tone: 'positive' },
      title: 'Token',
      leading: { kind: 'token', image },
      price: '$42',
      webTable: {
        columns: [
          { key: 'favorite', width: 38 },
          { key: 'asset', width: 280 },
          { key: 'price', flex: 1 },
        ],
        cells: [
          {
            key: 'favorite',
            kind: 'favorite',
            active: false,
            actionKey: 'favorite',
            accessibilityLabel: 'Favorite',
          },
          {
            key: 'asset',
            kind: 'asset',
            leading: { kind: 'token', image },
            title: { text: 'Token' },
          },
          { key: 'price', kind: 'text', primary: [{ text: '$42' }] },
        ],
      },
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      {},
      false
    );
    try {
      const body = host.querySelector<HTMLElement>(
        '[data-nl-renderer="marketTable"]'
      )!;
      const favorite = body.querySelector<HTMLButtonElement>(
        '[data-native-list-action="favorite"]'
      )!;
      const bitmap = body.querySelector('img');
      expect(bitmap).not.toBeNull();
      expect(bitmap!.getAttribute('src')).toBe(image.uri);
      expect(favorite.querySelector('use')?.getAttribute('href')).toContain(
        '#onekey-StarOutline'
      );
      favorite.focus();
      for (let tick = 0; tick < 100; tick++) {
        const price = `$${43 + tick}`;
        engine.applyPatches([
          {
            type: 'market',
            key: row.key,
            changes: {
              price,
              webTable: {
                ...row.webTable!,
                cells: [
                  {
                    key: 'favorite',
                    kind: 'favorite',
                    active: true,
                    actionKey: 'favorite',
                    accessibilityLabel: 'Remove favorite',
                  },
                  row.webTable!.cells[1]!,
                  { key: 'price', kind: 'text', primary: [{ text: price }] },
                ],
              },
            },
          },
        ]);
      }
      expect(host.querySelector('[data-nl-renderer="marketTable"]')).toBe(body);
      expect(body.querySelector('img')).toBe(bitmap);
      expect(body.querySelector('[data-native-list-action="favorite"]')).toBe(
        favorite
      );
      expect(document.activeElement).toBe(favorite);
      expect(favorite.getAttribute('aria-pressed')).toBe('true');
      expect(favorite.querySelector('use')?.getAttribute('href')).toContain(
        '#onekey-StarSolid'
      );
      expect(body.textContent).toContain('$142');
    } finally {
      engine.destroy();
      if (originalElement)
        Object.defineProperty(globalThis, 'Element', originalElement);
      else Reflect.deleteProperty(globalThis, 'Element');
    }
  });

  it('retains gallery collection padding with and without a network without changing legacy subtitles', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const gallery: Extract<RowModel, { type: 'mediaTile' }> = {
      type: 'mediaTile',
      key: 'gallery',
      variant: 'gallery',
      imageState: 'empty',
      title: 'NFT',
      subtitle: 'Collection',
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [
        gallery,
        { ...gallery, key: 'network', networkImage: image },
        { ...gallery, key: 'legacy', variant: 'browserPreview' },
      ]),
      {},
      false
    );
    try {
      const subtitles = host.querySelectorAll<HTMLElement>(
        '.ok-native-list-media-subtitle'
      );
      for (const subtitle of Array.from(subtitles).slice(0, 2)) {
        expect(subtitle.style.paddingRight).toBe('8px');
        expect(subtitle.style.boxSizing).toBe('border-box');
        expect(subtitle.parentElement!.style.gap).toBe('0px');
      }
      expect(
        subtitles[1]!.parentElement!.querySelector(
          '.ok-native-list-media-network'
        )
      ).not.toBeNull();
      expect(subtitles[2]!.style.paddingRight).toBe('');
    } finally {
      engine.destroy();
    }
  });

  it('preserves table token frame colors, border and external overlays through loading and reuse', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row = (dark: boolean): Extract<RowModel, { type: 'market' }> => ({
      type: 'market',
      key: 'parity',
      variant: 'token',
      title: 'Token',
      price: '$1',
      leading: { kind: 'token', image },
      change: { text: '+1%', tone: 'positive' },
      webTable: {
        columns: [{ key: 'asset', width: 300 }],
        cells: [
          {
            key: 'asset',
            kind: 'asset',
            title: { text: 'Token' },
            leading: {
              kind: 'token',
              image: { ...image, loadingStrategy: 'static', retryTimes: 0 },
              backgroundColor: dark ? '#2b2b2b' : '#ffffff',
              borderColor: dark ? '#777777' : undefined,
              fallbackIcon: { name: 'CryptoCoinOutline' },
              overlays: [
                {
                  position: 'bottomRight',
                  size: 20,
                  padding: 2,
                  offset: 4,
                  image,
                },
              ],
            },
          },
        ],
      },
    });
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row(true)]),
      {},
      false
    );
    try {
      const visual = host.querySelector<HTMLElement>(
        '[data-column-key="asset"] .ok-native-list-visual'
      )!;
      const bitmap = visual.querySelector<HTMLImageElement>(
        '.ok-native-list-visual-main'
      );
      expect(bitmap).not.toBeNull();
      expect(visual.style.background).toBe('rgb(43, 43, 43)');
      expect(visual.style.borderWidth).toBe('1px');
      expect(visual.style.boxSizing).toBe('border-box');
      expect(bitmap!.style.width).toBe('100%');
      const overlay = visual.querySelector<HTMLElement>(
        '.ok-native-list-visual-overlay'
      )!;
      expect(overlay.style.right).toBe('-5px');
      expect(overlay.style.bottom).toBe('-5px');
      const ErrorEvent = document.defaultView!.Event;
      bitmap!.dispatchEvent(new ErrorEvent('error'));
      expect(
        visual.querySelector('.ok-native-list-visual-fallback')
      ).not.toBeNull();
      expect(visual.style.background).toBe('rgb(43, 43, 43)');
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [row(false)]));
      const light = host.querySelector<HTMLElement>(
        '[data-column-key="asset"] .ok-native-list-visual'
      )!;
      expect(light.style.background).toBe('rgb(255, 255, 255)');
      expect(light.style.borderWidth).toBe('0px');
      expect(light.querySelector('.ok-native-list-visual-fallback')).toBeNull();
      expect(
        light.querySelector<HTMLElement>('.ok-native-list-visual-overlay')!
          .style.right
      ).toBe('-4px');
    } finally {
      engine.destroy();
    }
  });

  it.each(['loaded', 'failed', 'pending-load', 'pending-error'] as const)(
    'retains the main table image lifecycle through overlay changes when %s',
    (state) => {
      const { document } = new JSDOM('<!doctype html><body></body>').window;
      const host = document.createElement('div');
      document.body.appendChild(host);
      const row = (
        networkUri?: string,
        tokenUri: string = image.uri
      ): Extract<RowModel, { type: 'market' }> => ({
        type: 'market',
        key: `token:${networkUri ?? ''}`,
        variant: 'token',
        title: 'Token',
        price: '$1',
        leading: { kind: 'token', image },
        change: { text: '+1%', tone: 'positive' },
        webTable: {
          columns: [{ key: 'asset', width: 300 }],
          cells: [
            {
              key: 'asset',
              kind: 'asset',
              title: { text: 'Token' },
              leading: {
                kind: 'token',
                image: {
                  ...image,
                  uri: tokenUri,
                  loadingStrategy: 'static',
                  retryTimes: 0,
                },
                borderColor: '#777777',
                fallbackIcon: { name: 'CryptoCoinOutline' },
                overlays: networkUri
                  ? [
                      {
                        position: 'bottomRight',
                        offset: 4,
                        size: 20,
                        padding: 2,
                        image: { ...image, uri: networkUri },
                      },
                    ]
                  : undefined,
              },
            },
          ],
        },
      });
      const engine = new NativeListWebEngine(
        host,
        snapshot({ kind: 'sectioned' }, [row()]),
        {},
        false
      );
      try {
        const visual = host.querySelector<HTMLElement>(
          '[data-column-key="asset"] .ok-native-list-visual'
        )!;
        const bitmap = visual.querySelector<HTMLImageElement>(
          '.ok-native-list-visual-main'
        )!;
        const event = (name: string) => new document.defaultView!.Event(name);
        if (state === 'loaded') bitmap.dispatchEvent(event('load'));
        if (state === 'failed') bitmap.dispatchEvent(event('error'));
        const fallback = visual.querySelector(
          '.ok-native-list-visual-fallback'
        );
        for (const uri of [
          'https://example.test/network-a.png',
          'https://example.test/network-b.png',
          undefined,
        ]) {
          engine.applySnapshot(snapshot({ kind: 'sectioned' }, [row(uri)]));
          expect(
            host.querySelector(
              '[data-column-key="asset"] .ok-native-list-visual'
            )
          ).toBe(visual);
          expect(visual.querySelector('.ok-native-list-visual-main')).toBe(
            state === 'failed' ? null : bitmap
          );
          expect(bitmap.style.opacity).toBe(state === 'loaded' ? '1' : '0');
          expect(visual.querySelector('.ok-native-list-visual-fallback')).toBe(
            fallback
          );
          const overlay = visual.querySelector<HTMLElement>(
            '.ok-native-list-visual-overlay'
          );
          expect(overlay?.querySelector('img')?.getAttribute('src')).toBe(uri);
          if (uri) {
            expect(overlay!.style.right).toBe('-5px');
            expect(overlay!.style.padding).toBe('2px');
            expect(overlay!.querySelector('img')!.style.borderRadius).toBe(
              '50%'
            );
          }
        }
        if (state === 'pending-load') {
          bitmap.dispatchEvent(event('load'));
          expect(bitmap.style.opacity).toBe('1');
          expect(
            visual.querySelector('.ok-native-list-visual-fallback')
          ).toBeNull();
        }
        if (state === 'pending-error') {
          bitmap.dispatchEvent(event('error'));
          expect(
            visual.querySelector('.ok-native-list-visual-main')
          ).toBeNull();
          expect(
            visual.querySelector('.ok-native-list-visual-fallback')
          ).not.toBeNull();
        }
        const replacementUri = 'https://example.test/other-token.png';
        engine.applySnapshot(
          snapshot({ kind: 'sectioned' }, [row(undefined, replacementUri)])
        );
        const replacement = host.querySelector<HTMLImageElement>(
          '[data-column-key="asset"] .ok-native-list-visual-main'
        )!;
        expect(replacement).not.toBe(bitmap);
        expect(replacement.getAttribute('src')).toBe(replacementUri);
        bitmap.dispatchEvent(event('error'));
        expect(replacement.isConnected).toBe(true);
      } finally {
        engine.destroy();
      }
    }
  );

  it('uses the legacy two pixel address-copy gap while keeping Stock hover logos at four', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const row: Extract<RowModel, { type: 'market' }> = {
      type: 'market',
      key: 'gaps',
      variant: 'token',
      title: 'Token',
      price: '$1',
      leading: { kind: 'token', image },
      change: { text: '+1%', tone: 'positive' },
      webTable: {
        columns: [
          { key: 'copy', width: 300 },
          { key: 'stock', width: 300 },
        ],
        cells: [
          {
            key: 'copy',
            kind: 'asset',
            title: { text: 'Token' },
            secondary: [{ text: '1D' }],
            hoverSecondary: [{ text: '0x123...456' }],
            hoverActionKey: 'copy',
            leading: { kind: 'token', image },
          },
          {
            key: 'stock',
            kind: 'asset',
            title: { text: 'Stock' },
            secondary: [{ text: 'Company' }],
            hoverSecondary: [{ text: '2 tokens' }],
            hoverImages: [image, image],
            leading: { kind: 'token', image },
          },
        ],
      },
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      {},
      false
    );
    try {
      const copy = host.querySelector<HTMLElement>(
        '[data-native-list-action="copy"]'
      )!;
      expect(copy.parentElement!.style.gap).toBe('2px');
      const stockTrack = host.querySelector<HTMLElement>(
        '[data-column-key="stock"] .ok-native-list-table-secondary-track'
      )!;
      expect((stockTrack.lastElementChild as HTMLElement).style.gap).toBe(
        '4px'
      );
      expect(
        stockTrack.querySelectorAll('.ok-native-list-visual')
      ).toHaveLength(2);
    } finally {
      engine.destroy();
    }
  });
  it('recycles history loading headings and explicit compact Pending content', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const header = {
      type: 'sectionHeader',
      key: 'pending-title',
      sectionKey: 'pending',
      variant: 'history',
      title: 'Confirming',
      titleLoading: true,
      height: 32,
    } as const;
    const pending = {
      type: 'activity',
      key: 'pending-row',
      presentation: 'stacked',
      leading: { kind: 'icon', name: 'Document2Outline' },
      title: 'Receive',
      amounts: [{ key: 'amount', text: '+1 USDC' }],
      badges: [{ key: 'risk', text: 'Malicious', tone: 'warning' }],
      height: 60,
    } as const;
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [header, pending]),
      {},
      false
    );
    const heading = () =>
      host.querySelector<HTMLElement>('[data-nl-renderer="sectionHeader"]')!;
    const activity = () =>
      host.querySelector<HTMLElement>('[data-nl-renderer="activity"]')!;
    try {
      expect(heading().querySelector('[role="progressbar"]')).not.toBeNull();
      expect(heading().style.height).toBe('calc(100% + 4px)');
      expect(
        heading().querySelector<HTMLElement>('.ok-native-list-section-title')!
          .style.textTransform
      ).toBe('uppercase');
      expect(activity().style.height).toBe('100%');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          { ...header, titleLoading: false, title: 'Today' },
          { ...pending, height: undefined },
        ])
      );
      expect(heading().querySelector('[role="progressbar"]')).toBeNull();
      expect(heading().style.height).not.toBe('calc(100% + 4px)');
      expect(
        heading().querySelector<HTMLElement>('.ok-native-list-section-title')!
          .style.textTransform
      ).toBe('');
      expect(activity().style.height).toBe('calc(100% - 8px)');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          header,
          {
            ...pending,
            height: undefined,
            footerActions: [
              { key: 'speed-up', label: 'Speed up' },
              { key: 'cancel', label: 'Cancel' },
            ],
          },
        ])
      );
      expect(heading().querySelector('[role="progressbar"]')).not.toBeNull();
      expect(
        activity().querySelectorAll('.ok-native-list-action-button')
      ).toHaveLength(2);
      expect(activity().style.height).toBe('100%');
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [header, pending]));
      expect(
        activity().querySelectorAll('.ok-native-list-action-button')
      ).toHaveLength(0);
      expect(activity().style.height).toBe('100%');
      const badge = activity().querySelector<HTMLElement>(
        '.ok-native-list-badge'
      )!;
      expect(badge.style.padding).toBe('2px 8px');
      expect(badge.style.borderRadius).toBe('4px');
      expect(badge.style.fontWeight).toBe('500');
      expect(badge.style.background).toContain('--nl-caution-background');
    } finally {
      engine.destroy();
    }
  });
});

describe.each([375, 1920])('review DOM regressions at %ipx', (width) => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => {
      window: {
        document: Document;
        Element: typeof Element;
        HTMLElement: typeof HTMLElement;
      };
    };
  };
  it('patches hover copy labels without replacing the button or action', () => {
    const { window } = new JSDOM('<!doctype html><body></body>');
    const host = window.document.createElement('div');
    host.style.width = `${width}px`;
    Object.defineProperty(host, 'clientWidth', { value: width });
    window.document.body.append(host);
    const onRowAction = jest.fn();
    const row = (label?: string): Extract<RowModel, { type: 'market' }> => ({
      type: 'market',
      key: 'copy-label',
      variant: 'token',
      title: 'Token',
      price: '$1',
      leading: { kind: 'token', image },
      change: { text: '+1%', tone: 'positive' },
      webTable: {
        columns: [{ key: 'asset', width: 300 }],
        cells: [
          {
            key: 'asset',
            kind: 'asset',
            leading: { kind: 'token', image },
            title: { text: 'Token' },
            hoverSecondary: [{ text: '0x123' }],
            hoverActionKey: 'copy',
            hoverActionLabel: label,
          },
        ],
      },
    });
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row('Copy token')]),
      { onRowAction },
      false
    );
    const previousElement = global.Element;
    const previousHTMLElement = global.HTMLElement;
    global.Element = window.Element;
    global.HTMLElement = window.HTMLElement;
    try {
      const button = host.querySelector<HTMLButtonElement>('button')!;
      expect(button.getAttribute('aria-label')).toBe('Copy token');
      for (const label of ['Copier', undefined]) {
        engine.applyPatches([
          {
            type: 'market',
            key: 'copy-label',
            changes: { webTable: row(label).webTable },
          },
        ]);
        expect(host.querySelector('button')).toBe(button);
        expect(button.getAttribute('aria-label')).toBe(label ?? 'Copy address');
        expect(button.querySelector('svg use')?.getAttribute('href')).toContain(
          '#onekey-Copy3Outline'
        );
        engine.applySnapshot(
          snapshot({ kind: 'sectioned' }, [
            row(label === undefined ? 'Snapshot label' : 'Snapshot translated'),
          ])
        );
        expect(host.querySelector('button')).toBe(button);
        expect(button.getAttribute('aria-label')).toBe(
          label === undefined ? 'Snapshot label' : 'Snapshot translated'
        );
        button.click();
      }
      expect(onRowAction.mock.calls.map(([event]) => event.actionKey)).toEqual([
        'copy',
        'copy',
      ]);
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.HTMLElement = previousHTMLElement;
    }
  });

  it('honors gallery media precedence and explicit states while releasing stale probes', () => {
    const { window } = new JSDOM('<!doctype html><body></body>');
    const host = window.document.createElement('div');
    host.style.width = `${width}px`;
    Object.defineProperty(host, 'clientWidth', { value: width });
    window.document.body.append(host);
    const row: Extract<RowModel, { type: 'mediaTile' }> = {
      type: 'mediaTile',
      key: 'precedence',
      variant: 'gallery',
      title: 'NFT',
      image,
      media: {
        source: {
          uri: 'https://example.test/media.png',
          width: 40,
          height: 40,
        },
        probeOrder: ['image'],
      },
    };
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [row]),
      {},
      false
    );
    try {
      const probe = host.querySelector<HTMLImageElement>(
        '.ok-native-list-media-image img'
      )!;
      expect(probe).not.toBeNull();
      expect(probe.getAttribute('src')).toBe(row.media!.source.uri);
      const staleReady = probe.onload!;
      const staleError = probe.onerror!;
      for (const imageState of ['empty', 'error'] as const) {
        engine.applySnapshot(
          snapshot({ kind: 'sectioned' }, [
            { ...row, image: undefined, imageState },
          ])
        );
        expect(host.querySelector('img, video')).toBeNull();
        expect(
          host.querySelector('.ok-native-list-media-fallback')
        ).not.toBeNull();
        expect(probe.isConnected).toBe(false);
        expect(probe.getAttribute('src')).toBeNull();
        staleReady.call(probe, new Event('load'));
        staleError.call(probe, new Event('error'));
        expect(host.querySelector('img, video')).toBeNull();
      }
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [{ ...row, media: undefined }])
      );
      expect(host.querySelector('img')?.getAttribute('src')).toBe(image.uri);
      engine.applySnapshot(snapshot({ kind: 'sectioned' }, [row]));
      expect(
        host
          .querySelector('.ok-native-list-media-image img')
          ?.getAttribute('src')
      ).toBe(row.media!.source.uri);
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          { ...row, image: undefined, media: undefined, imageState: 'empty' },
        ])
      );
      expect(
        host.querySelector('.ok-native-list-media-fallback')
      ).not.toBeNull();
    } finally {
      engine.destroy();
    }
  });
});

describe.each([375, 1920])('ordered image fallback gaps at %ipx', (width) => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => {
      window: { document: Document; Event: typeof Event };
    };
  };
  const primary = 'https://example.test/primary.png';
  const fallback = 'https://example.test/fallback.png';
  const row = (
    fallbackUris: readonly string[],
    retryTimes = 0
  ): IdentityRow => ({
    type: 'identity',
    key: 'fallback-gaps',
    title: 'Token',
    leading: {
      kind: 'token',
      fallbackText: 'Missing',
      image: {
        ...image,
        uri: primary,
        fallbackUris,
        retryTimes,
        loadingStrategy: 'static',
      },
    },
  });
  const mount = (item: IdentityRow) => {
    const { window } = new JSDOM('<!doctype html><body></body>');
    const host = window.document.createElement('div');
    window.document.body.append(host);
    Object.defineProperty(host, 'clientWidth', { value: width });
    const engine = new NativeListWebEngine(
      host,
      snapshot({ kind: 'sectioned' }, [item]),
      {},
      false
    );
    return {
      window,
      host,
      engine,
      bitmap: host.querySelector<HTMLImageElement>('img')!,
    };
  };
  it('retries hover logos independently from the title image and releases them on rebind', () => {
    const item: IdentityRow = {
      ...row([]),
      subtitle: 'Balance',
      titleImage: { image: { ...image, width: 16, height: 16 } },
      hoverSubtitle: {
        text: 'Tokens',
        images: [{ ...image, uri: primary, fallbackUris: [fallback, primary] }],
      },
    };
    const { window, host, engine } = mount(item);
    try {
      const title = host.querySelector(
        '.ok-native-list-identity-title-image img'
      );
      const logo = host.querySelector<HTMLImageElement>(
        '.ok-native-list-identity-hover-subtitle img'
      )!;
      expect(title).toBeTruthy();
      logo.dispatchEvent(new window.Event('error'));
      expect(logo.src).toBe(fallback);
      expect(logo.style.width).toBe('16px');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [{ ...item, hoverSubtitle: undefined }])
      );
      expect(
        host.querySelector('.ok-native-list-identity-title-image img')
      ).toBe(title);
      expect(logo.isConnected).toBe(false);
      host.appendChild(logo);
      logo.dispatchEvent(new window.Event('error'));
      expect(logo.src).toBe(fallback);
    } finally {
      engine.destroy();
    }
  });
  it('skips empty, whitespace and unsafe entries and preserves duplicate usable continuations', () => {
    const { window, host, engine, bitmap } = mount(
      row(['', '  ', 'data:text/html,ignored', fallback, fallback])
    );
    const terminal = jest.fn();
    bitmap.addEventListener('error', terminal);
    try {
      bitmap.dispatchEvent(new window.Event('error'));
      expect(bitmap.getAttribute('src')).toBe(fallback);
      expect(bitmap.isConnected).toBe(true);
      expect(terminal).not.toHaveBeenCalled();
      bitmap.dispatchEvent(new window.Event('load'));
      expect(bitmap.style.opacity).toBe('1');
      bitmap.dispatchEvent(new window.Event('error'));
      expect(bitmap.getAttribute('src')).toBe(fallback);
      expect(bitmap.isConnected).toBe(true);
      expect(terminal).not.toHaveBeenCalled();
      bitmap.dispatchEvent(new window.Event('error'));
      expect(terminal).toHaveBeenCalledTimes(1);
      expect(host.querySelector('img')).toBeNull();
      expect(host.textContent).toContain('Missing');
    } finally {
      engine.destroy();
    }
  });
  it('exhausts an entirely unusable chain and exposes the existing visual fallback', () => {
    const { window, host, engine, bitmap } = mount(
      row(['', '  ', 'data:text/html,ignored', 'not-a-uri'])
    );
    const terminal = jest.fn();
    bitmap.addEventListener('error', terminal);
    try {
      bitmap.dispatchEvent(new window.Event('error'));
      expect(terminal).toHaveBeenCalledTimes(1);
      expect(host.querySelector('img')).toBeNull();
      expect(host.textContent).toContain('Missing');
    } finally {
      engine.destroy();
    }
  });
  it('keeps each usable source retry budget and cancels old timers on rebind and destroy', () => {
    jest.useFakeTimers();
    const next = 'https://example.test/next.png';
    const replacement = 'https://example.test/replacement.png';
    const { window, host, engine, bitmap } = mount(
      row(['', fallback, ' ', next], 1)
    );
    const error = (element: HTMLImageElement) =>
      element.dispatchEvent(new window.Event('error'));
    try {
      error(bitmap);
      expect(bitmap.getAttribute('src')).toBe(primary);
      jest.advanceTimersByTime(2100);
      error(bitmap);
      expect(bitmap.getAttribute('src')).toBe(fallback);
      error(bitmap);
      expect(bitmap.getAttribute('src')).toBe(fallback);
      jest.advanceTimersByTime(2100);
      error(bitmap);
      expect(bitmap.getAttribute('src')).toBe(next);
      error(bitmap);
      const initial = row([fallback], 1);
      if (initial.leading.kind !== 'token' || !initial.leading.image)
        throw new Error('Expected token image');
      engine.applySnapshot(
        snapshot({ kind: 'sectioned' }, [
          {
            ...initial,
            leading: {
              ...initial.leading,
              image: { ...initial.leading.image, uri: replacement },
            },
          },
        ])
      );
      const current = host.querySelector<HTMLImageElement>('img')!;
      expect(current).not.toBe(bitmap);
      expect(current.getAttribute('src')).toBe(replacement);
      jest.advanceTimersByTime(2100);
      error(bitmap);
      expect(bitmap.getAttribute('src')).toBe(next);
      expect(current.getAttribute('src')).toBe(replacement);
      error(current);
      engine.destroy();
      jest.advanceTimersByTime(2100);
      expect(current.getAttribute('src')).toBe(replacement);
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });
});

describe.each([375, 1920])(
  'retained History visual binding at %ipx',
  (width) => {
    const { JSDOM } = require('jsdom') as {
      JSDOM: new (html: string) => {
        window: { document: Document; Event: typeof Event };
      };
    };
    it.each([
      [false, 'load', 'static'],
      [false, 'load', 'none'],
      [true, 'load', 'none'],
      [false, 'load', undefined],
      [true, 'load', undefined],
      [true, 'load', 'static'],
      [false, 'error', 'static'],
      [true, 'error', 'static'],
    ] as const)(
      'matches fresh styling through presentation changes (pair=%s, state=%s, strategy=%s)',
      (pair, state, loadingStrategy) => {
        const { window } = new JSDOM('<!doctype html><body></body>');
        const mount = (row: ActivityRow) => {
          const host = window.document.createElement('div');
          window.document.body.append(host);
          Object.defineProperty(host, 'clientWidth', { value: width });
          const engine = new NativeListWebEngine(
            host,
            snapshot({ kind: 'sectioned' }, [row]),
            {},
            false
          );
          return { host, engine };
        };
        const base: ActivityRow = {
          type: 'activity',
          key: 'retained-history',
          presentation: 'table',
          title: 'Receive',
          height: 60,
          amounts: [{ key: 'amount', text: '+1 USDC' }],
          leading: {
            kind: 'token',
            image: { ...image, loadingStrategy },
            fallbackText: 'Token',
            fallbackIcon: { name: 'CoinsOutline' },
            networkImage: { ...image, uri: 'https://example.test/network.png' },
          },
          ...(pair
            ? {
                secondaryLeading: {
                  kind: 'token' as const,
                  image: {
                    ...image,
                    uri: 'https://example.test/secondary.png',
                    loadingStrategy,
                  },
                  fallbackText: 'Other',
                },
              }
            : {}),
        };
        const { host, engine } = mount(base);
        const corners = Array.from(
          host.querySelectorAll('.ok-native-list-visual-corner')
        );
        const images = Array.from(
          host.querySelectorAll<HTMLImageElement>('.ok-native-list-visual-main')
        );
        images.forEach((bitmap) =>
          bitmap.dispatchEvent(new window.Event(state))
        );
        const fallbacks = Array.from(
          host.querySelectorAll<HTMLElement>('.ok-native-list-visual-fallback')
        );
        const geometry = (root: HTMLElement) =>
          Array.from(
            root.querySelector<HTMLElement>('.ok-native-list-history-visual')!
              .children
          ).map((visual) => {
            const node = visual as HTMLElement;
            const bitmap = node.querySelector<HTMLElement>(
              '.ok-native-list-visual-main, .ok-native-list-visual-fallback'
            )!;
            return [
              [
                'width',
                'height',
                'border-radius',
                'background',
                'border',
                'position',
                'left',
                'top',
                'overflow',
                'box-sizing',
              ].map((key) => node.style.getPropertyValue(key)),
              bitmap.style.borderRadius,
              bitmap.style.objectFit,
              bitmap.style.width,
              bitmap.style.height,
              bitmap.parentElement === node,
            ];
          });
        try {
          for (const row of [
            {
              ...base,
              style: {
                image: {
                  shape: 'square' as const,
                  contentFit: 'contain' as const,
                },
              },
            },
            {
              ...base,
              presentation: 'stacked' as const,
              style: {
                image: { cornerRadius: 7, contentFit: 'center' as const },
              },
            },
            { ...base, presentation: 'stacked' as const },
            base,
          ]) {
            engine.applySnapshot(snapshot({ kind: 'sectioned' }, [row]));
            const fresh = mount(row);
            fresh.host
              .querySelectorAll('.ok-native-list-visual-main')
              .forEach((bitmap) =>
                bitmap.dispatchEvent(new window.Event(state))
              );
            try {
              if (state === 'load')
                expect(geometry(host)).toEqual(geometry(fresh.host));
              else {
                expect(geometry(host).map(([frame]) => frame)).toEqual(
                  geometry(fresh.host).map(([frame]) => frame)
                );
                fallbacks.forEach((fallback) => {
                  expect(fallback.style.borderRadius).toBe(
                    row.style?.image?.cornerRadius !== undefined
                      ? `${row.style.image.cornerRadius}px`
                      : row.style?.image?.shape === 'square'
                      ? '0px'
                      : ''
                  );
                  expect(fallback.style.objectFit).toBe(
                    row.style?.image?.contentFit === 'center'
                      ? 'none'
                      : row.style?.image?.contentFit ?? ''
                  );
                });
              }
            } finally {
              fresh.engine.destroy();
              fresh.host.remove();
            }
            expect(
              Array.from(host.querySelectorAll('.ok-native-list-visual-main'))
            ).toEqual(state === 'load' ? images : []);
            expect(
              Array.from(
                host.querySelectorAll('.ok-native-list-visual-fallback')
              )
            ).toEqual(fallbacks);
            expect(
              Array.from(host.querySelectorAll('.ok-native-list-visual-corner'))
            ).toEqual(corners);
            images.forEach((bitmap) =>
              expect(bitmap.style.opacity).toBe(state === 'load' ? '1' : '0')
            );
            fallbacks.forEach((fallback) =>
              expect(fallback.isConnected).toBe(true)
            );
          }
        } finally {
          engine.destroy();
        }
      }
    );
  }
);

describe('DeFi position Web controls', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };
  const snap = (row: RowModel): NativeListSnapshot => ({
    schemaVersion: 1,
    generation: 1,
    layout: { kind: 'linear' },
    rows: [row],
  });

  it('keeps every equal-width button and drops stale actions on rebind', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRowAction = jest.fn();
    const first: RowModel = {
      type: 'buttonGroup',
      key: 'actions',
      buttons: [
        { key: 'withdraw', label: 'Withdraw', actionKey: 'withdraw' },
        { key: 'claim', label: 'Claim', actionKey: 'claim', loading: true },
        { key: 'repay', label: 'Repay', actionKey: 'repay', disabled: true },
      ],
    };
    const engine = new NativeListWebEngine(
      host,
      snap(first),
      { onRowAction },
      false
    );
    const previousElement = global.Element;
    global.Element = document.defaultView!.Element;
    try {
      const buttons = () =>
        Array.from(
          host.querySelectorAll<HTMLButtonElement>(
            '.ok-native-list-block-button'
          )
        );
      expect(buttons()).toHaveLength(3);
      expect(buttons()[0]?.style.flex).toBe(buttons()[1]?.style.flex);
      expect(buttons()[1]?.disabled).toBe(true);
      expect(buttons()[1]?.getAttribute('aria-busy')).toBe('true');
      expect(buttons()[1]?.textContent).toContain('Claim');
      expect(
        buttons()[1]?.querySelector('[role="progressbar"]')?.nextElementSibling
          ?.textContent
      ).toBe('Claim');
      buttons()[0]?.click();
      buttons()[1]?.click();
      buttons()[2]?.click();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      expect(onRowAction.mock.calls[0]![0]).toMatchObject({
        rowKey: 'actions',
        actionKey: 'withdraw',
        anchor: { source: 'buttonGroup', slot: 0 },
      });
      engine.applySnapshot(
        snap({
          type: 'buttonGroup',
          key: 'actions',
          buttons: [{ key: 'new', label: 'New', actionKey: 'new' }],
        })
      );
      expect(buttons()).toHaveLength(1);
      expect(
        host.querySelector('[data-native-list-action="withdraw"]')
      ).toBeNull();
      buttons()[0]?.click();
      expect(onRowAction.mock.calls[1]![0].actionKey).toBe('new');
    } finally {
      engine.destroy();
      global.Element = previousElement;
    }
  });

  it('keeps tabular digits on a network selector success badge beside proportional text', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const engine = new NativeListWebEngine(
      host,
      snap({
        type: 'sectionHeader',
        key: 'networks',
        sectionKey: 'networks',
        presentation: 'networkSelector',
        title: '11111111',
        leadingBadge: { key: 'enabled', text: '88888888', tone: 'success' },
        value: '22222222',
        style: {
          title: { tabularNumbers: false },
          value: { tabularNumbers: false },
        },
      }),
      {},
      false
    );
    try {
      const badge = host.querySelector<HTMLElement>(
        '.ok-native-list-section > [data-tone="success"]'
      )!;
      const style = document.defaultView!.getComputedStyle(badge);
      expect(style.fontVariantNumeric).toBe('inherit');
      expect(badge.parentElement?.style.fontVariantNumeric).toBe(
        'tabular-nums'
      );
      for (const slot of ['title', 'value']) {
        const text = host.querySelector<HTMLElement>(
          `[data-nl-slot="${slot}"]`
        )!;
        expect(text.style.fontVariantNumeric).toBe('proportional-nums');
      }
    } finally {
      engine.destroy();
    }
  });

  it('uses hover only for tooltip help and click only for popover help', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRowAction = jest.fn();
    const onActionAnchorInvalidated = jest.fn();
    const base: RowModel = {
      type: 'sectionHeader',
      key: 'position',
      sectionKey: 'position',
      title: 'LIDO',
      leadingBadge: { key: 'staking', text: 'Staking', tone: 'success' },
      value: '--',
      valueHelp: { actionKey: 'missing', presentation: 'tooltip' },
      style: { titleDecoration: 'none' },
    };
    const engine = new NativeListWebEngine(
      host,
      snap(base),
      {
        onRowAction,
        onActionAnchorInvalidated,
      },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    global.Element = document.defaultView!.Element;
    global.Node = document.defaultView!.Node;
    const value = () =>
      host.querySelector<HTMLElement>('[data-nl-slot="value"]')!;
    const pointer = (type: string, pointerType: string) =>
      value().dispatchEvent(
        Object.assign(
          new document.defaultView!.Event(type, { bubbles: true }),
          { pointerType }
        )
      );
    try {
      expect(host.textContent).toContain('Staking');
      expect(
        host.querySelector<HTMLElement>('.ok-native-list-section-title')?.style
          .textDecoration
      ).toBe('none');
      pointer('pointerover', 'mouse');
      expect(onRowAction.mock.calls[0]![0]).toMatchObject({
        actionKey: 'missing',
        anchor: { source: 'trailingAccessory' },
      });
      const token = onRowAction.mock.calls[0]![0].anchor.token;
      engine.setActionAnchorState({ token, open: true });
      pointer('pointerdown', 'mouse');
      expect(onActionAnchorInvalidated).toHaveBeenCalledTimes(1);
      value().click();
      expect(onRowAction).toHaveBeenCalledTimes(1);
      engine.applySnapshot(
        snap({
          ...base,
          value: '$1',
          valueHelp: {
            actionKey: 'partial',
            presentation: 'popover',
            underline: 'dashed',
          },
          style: { valuePlacement: 'afterTitle', titleDecoration: 'dashed' },
        })
      );
      expect(
        value().parentElement?.classList.contains('ok-native-list-flex')
      ).toBe(true);
      expect(value().style.textDecoration).toBe('underline dashed');
      pointer('pointerover', 'mouse');
      expect(onRowAction).toHaveBeenCalledTimes(1);
      value().click();
      expect(onRowAction.mock.calls[1]![0].actionKey).toBe('partial');
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
    }
  });

  it('keeps valuePair help on its primary line', () => {
    const { window } = new JSDOM('<!doctype html><body></body>');
    const { document } = window;
    const domWindow = window as unknown as {
      Element: typeof Element;
      Node: typeof Node;
      HTMLElement: typeof HTMLElement;
      KeyboardEvent: typeof KeyboardEvent;
    };
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRowAction = jest.fn();
    const row: IdentityRow = {
      type: 'identity',
      key: 'asset',
      pressDisabled: true,
      title: 'ETH',
      leading: { kind: 'token', image },
      trailing: [
        {
          kind: 'valuePair',
          primary: '$1',
          secondary: '2 ETH',
          primaryHelp: {
            actionKey: 'partial',
            presentation: 'popover',
            underline: 'dashed',
          },
        },
      ],
    };
    const engine = new NativeListWebEngine(
      host,
      snap(row),
      { onRowAction },
      false
    );
    const previousElement = global.Element;
    const previousNode = global.Node;
    const previousHTMLElement = global.HTMLElement;
    global.Element = domWindow.Element;
    global.Node = domWindow.Node;
    global.HTMLElement = domWindow.HTMLElement;
    try {
      const pair = host.querySelector<HTMLElement>('.ok-native-list-amounts')!;
      const primary = pair.firstElementChild as HTMLElement;
      const secondary = pair.lastElementChild as HTMLElement;
      expect(primary.style.textDecoration).toBe('underline dashed');
      expect(primary.tabIndex).toBe(0);
      expect(primary.getAttribute('role')).toBe('button');
      secondary.click();
      expect(onRowAction).not.toHaveBeenCalled();
      primary.focus();
      primary.dispatchEvent(
        new domWindow.KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
      );
      expect(onRowAction.mock.calls[0]![0]).toMatchObject({
        rowKey: 'asset',
        actionKey: 'partial',
        anchor: { source: 'trailingAccessory' },
      });
      primary.dispatchEvent(
        new domWindow.KeyboardEvent('keydown', { key: ' ', bubbles: true })
      );
      expect(onRowAction).toHaveBeenCalledTimes(2);

      engine.applySnapshot(
        snap({
          ...row,
          trailing: [
            {
              kind: 'valuePair',
              primary: '$1',
              secondary: '2 ETH',
              primaryHelp: { actionKey: 'tip', presentation: 'tooltip' },
            },
          ],
        })
      );
      const tooltip = host.querySelector<HTMLElement>(
        '.ok-native-list-amounts'
      )!.firstElementChild as HTMLElement;
      expect(tooltip.tabIndex).toBe(0);
      tooltip.focus();
      expect(onRowAction.mock.calls[2]![0].actionKey).toBe('tip');
      const token = onRowAction.mock.calls[2]![0].anchor.token;
      engine.setActionAnchorState({ token, open: true });
      tooltip.dispatchEvent(
        new domWindow.KeyboardEvent('keydown', { key: ' ', bubbles: true })
      );
      expect(onRowAction).toHaveBeenCalledTimes(3);
      tooltip.blur();
    } finally {
      engine.destroy();
      global.Element = previousElement;
      global.Node = previousNode;
      global.HTMLElement = previousHTMLElement;
    }
  });
});

test('commits valid production rows and renders null-cleared overlays in one patch transaction', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => { window: { document: Document } };
  };
  const environment = globalThis as typeof globalThis & { __DEV__: boolean };
  const previous = environment.__DEV__;
  environment.__DEV__ = false;
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const { document } = new JSDOM('<!doctype html><body></body>').window;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const identity = rows[2] as IdentityRow;
  const initial = snapshot({ kind: 'linear' }, [
    {
      ...identity,
      key: 'good',
      subtitle: 'Before',
      subtitleSegments: [{ text: 'Old overlay' }],
    },
    { ...identity, key: 'bad', title: 'Retained' },
  ]);
  const engine = new NativeListWebEngine(host, initial, {}, false);
  try {
    engine.applyPatches([
      {
        type: 'identity',
        key: 'good',
        changes: { title: 'Updated', subtitle: 'Fresh' },
      },
      {
        type: 'identity',
        key: 'bad',
        changes: {
          trailing: [{ kind: 'button', label: 'Send', actionKey: '' }],
        },
      },
    ]);
    expect(host.textContent).toContain('Updated');
    expect(host.textContent).toContain('Fresh');
    expect(host.textContent).not.toContain('Old overlay');
    expect(host.textContent).toContain('Retained');
    expect(host.textContent).not.toContain('Send');
    expect(engine.currentSnapshot().rows[0]).not.toHaveProperty(
      'subtitleSegments'
    );
    expect(engine.currentSnapshot().rows[1]).toBe(initial.rows[1]);
    engine.applyPatches([
      { type: 'identity', key: 'good', changes: { subtitle: null } },
    ]);
    expect(host.textContent).not.toContain('Fresh');
    expect(engine.currentSnapshot().rows[0]).not.toHaveProperty('subtitle');
  } finally {
    engine.destroy();
    environment.__DEV__ = previous;
    warning.mockRestore();
  }
});

describe('NativeList web handle reorder and host icons', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => {
      window: { document: Document } & Window;
    };
  };
  const handleRows: readonly IdentityRow[] = ['a', 'b', 'c'].map((key) => ({
    type: 'identity',
    key,
    leading: { kind: 'icon', name: 'GlobusOutline' },
    title: `Site ${key}`,
    subtitle: `https://${key}.example`,
    trailing: [
      { kind: 'icon', name: 'PencilOutline', actionKey: 'rename' },
      { kind: 'drag' },
    ],
  }));

  function mount(
    reorderActivation?: 'row' | 'handle',
    sourceRows: readonly RowModel[] = handleRows,
    options: Readonly<{
      fixedFooter?: NativeListSnapshot['fixedFooter'];
      virtualizationEnabled?: boolean;
    }> = {}
  ) {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const base = snapshot({ kind: 'linear' }, sourceRows);
    const engine = new NativeListWebEngine(
      host,
      {
        ...base,
        selection: undefined,
        capabilities: { reorderable: true, reorderActivation },
        fixedFooter: options.fixedFooter,
      },
      {},
      options.virtualizationEnabled ?? false
    );
    const pointerDown = (target: Element) =>
      target.dispatchEvent(
        Object.assign(
          new document.defaultView!.Event('pointerdown', { bubbles: true }),
          {
            pointerId: 1,
            pointerType: 'touch',
            isPrimary: true,
            button: 0,
            clientX: 10,
            clientY: 20,
          }
        )
      );
    const dragging = () =>
      host.querySelector<HTMLElement>('.ok-native-list-root')!.dataset
        .nativeListDragging === 'true';
    const rowElement = (key: string) =>
      host.querySelector<HTMLElement>(`[data-native-list-row-key="${key}"]`)!;
    const keyDown = (key: string, target = document.activeElement!) =>
      target.dispatchEvent(
        new document.defaultView!.KeyboardEvent('keydown', {
          key,
          bubbles: true,
          cancelable: true,
        })
      );
    return {
      document,
      host,
      engine,
      pointerDown,
      dragging,
      rowElement,
      keyDown,
    };
  }

  function withElement<T>(document: Document, run: () => T): T {
    const names = ['Element', 'HTMLElement'] as const;
    const originals = names.map((name) =>
      Object.getOwnPropertyDescriptor(globalThis, name)
    );
    names.forEach((name) =>
      Object.defineProperty(globalThis, name, {
        configurable: true,
        value: document.defaultView![name],
      })
    );
    try {
      return run();
    } finally {
      names.forEach((name, index) => {
        const original = originals[index];
        if (original) Object.defineProperty(globalThis, name, original);
        else Reflect.deleteProperty(globalThis, name);
      });
    }
  }

  it('validates reorderActivation', () => {
    expect(() =>
      validateSnapshot({
        ...snapshot({ kind: 'linear' }, handleRows),
        capabilities: { reorderable: true, reorderActivation: 'handle' },
      })
    ).not.toThrow();
    expect(() =>
      validateSnapshot({
        ...snapshot({ kind: 'linear' }, handleRows),
        capabilities: {
          reorderable: true,
          reorderActivation: 'icon' as unknown as 'handle',
        },
      })
    ).toThrow(/reorderActivation/);
  });

  it('starts a handle-mode reorder only from the drag accessory', () => {
    jest.useFakeTimers();
    const { document, host, engine, pointerDown, dragging } = mount('handle');
    try {
      withElement(document, () => {
        const handle = host.querySelector(
          '[data-native-list-row-key="a"] [data-native-list-reorder-handle]'
        )!;
        expect(handle).not.toBeNull();
        const title = host.querySelector(
          '[data-native-list-row-key="a"] .ok-native-list-title'
        )!;
        pointerDown(title);
        jest.advanceTimersByTime(800);
        expect(dragging()).toBe(false);
        pointerDown(handle);
        jest.advanceTimersByTime(800);
        expect(dragging()).toBe(true);
      });
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });

  it('keeps row-wide reorder activation by default', () => {
    jest.useFakeTimers();
    const { document, host, engine, pointerDown, dragging } = mount();
    try {
      withElement(document, () => {
        pointerDown(
          host.querySelector(
            '[data-native-list-row-key="a"] .ok-native-list-title'
          )!
        );
        jest.advanceTimersByTime(800);
        expect(dragging()).toBe(true);
      });
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });

  it.each([false, true])(
    'clears a row gesture on a mode change (active: %s)',
    (active) => {
      jest.useFakeTimers();
      const { document, host, engine, pointerDown, dragging } = mount('row');
      const onReorder = jest.fn();
      engine.updateCallbacks({ onReorder });
      try {
        withElement(document, () => {
          const title = host.querySelector(
            '[data-native-list-row-key="a"] .ok-native-list-title'
          )!;
          pointerDown(title);
          if (active) jest.advanceTimersByTime(800);
          expect(dragging()).toBe(active);
          engine.applySnapshot({
            ...engine.currentSnapshot(),
            capabilities: { reorderable: true, reorderActivation: 'handle' },
          });
          expect(
            host
              .querySelector('.ok-native-list-root')
              ?.getAttribute('data-native-list-reorder-activation')
          ).toBe('handle');
          expect(host.contains(title)).toBe(true);
          jest.advanceTimersByTime(800);
          expect(dragging()).toBe(false);
          expect(onReorder).not.toHaveBeenCalled();
          pointerDown(title);
          jest.advanceTimersByTime(800);
          expect(dragging()).toBe(false);
        });
      } finally {
        engine.destroy();
        jest.useRealTimers();
      }
    }
  );

  it.each([false, true])(
    'retains a patch that removes a pressed handle (active: %s)',
    (active) => {
      jest.useFakeTimers();
      const { document, host, engine, pointerDown, dragging } = mount(
        'handle',
        [
          { ...(handleRows[0] as IdentityRow), draggable: true },
          ...handleRows.slice(1),
        ]
      );
      const onReorder = jest.fn();
      engine.updateCallbacks({ onReorder });
      try {
        withElement(document, () => {
          pointerDown(
            host.querySelector(
              '[data-native-list-row-key="a"] [data-native-list-reorder-handle]'
            )!
          );
          if (active) jest.advanceTimersByTime(800);
          expect(dragging()).toBe(active);
          engine.applyPatches([
            {
              type: 'identity',
              key: 'a',
              changes: { trailing: [], title: 'Updated' },
            },
          ]);
          jest.advanceTimersByTime(800);
          expect(dragging()).toBe(false);
          expect(onReorder).not.toHaveBeenCalled();
          expect(engine.currentSnapshot().rows[0]).toMatchObject({
            key: 'a',
            title: 'Updated',
            trailing: [],
          });
          expect(
            host.querySelector(
              '[data-native-list-row-key="a"] [data-native-list-reorder-handle]'
            )
          ).toBeNull();
        });
      } finally {
        engine.destroy();
        jest.useRealTimers();
      }
    }
  );

  it('lets an actionable handle start a reorder and retain its short-tap action', () => {
    jest.useFakeTimers();
    const { document, host, engine, pointerDown, dragging } = mount('handle', [
      {
        ...(handleRows[0] as IdentityRow),
        trailing: [{ kind: 'drag', actionKey: 'handle.info' }],
      },
      ...handleRows.slice(1),
    ]);
    const onRowAction = jest.fn();
    engine.updateCallbacks({ onRowAction });
    try {
      withElement(document, () => {
        const handle = host.querySelector<HTMLButtonElement>(
          'button[data-native-list-reorder-handle]'
        )!;
        pointerDown(handle);
        handle.dispatchEvent(
          Object.assign(
            new document.defaultView!.Event('pointerup', { bubbles: true }),
            { pointerId: 1 }
          )
        );
        handle.click();
        expect(onRowAction).toHaveBeenCalledWith(
          expect.objectContaining({ actionKey: 'handle.info' })
        );
        pointerDown(handle);
        jest.advanceTimersByTime(800);
        expect(dragging()).toBe(true);
      });
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });

  it.each([
    ['mouse', true],
    ['touch', true],
    ['touch', false],
  ])(
    'suppresses a cancelled %s drag click after a long hold (pointer click: %s)',
    (pointerType, pointerClick) => {
      jest.useFakeTimers();
      const { document, host, engine, dragging } = mount('handle', [
        {
          ...(handleRows[0] as IdentityRow),
          trailing: [{ kind: 'drag', actionKey: 'handle.info' }],
        },
        ...handleRows.slice(1),
      ]);
      const onRowAction = jest.fn();
      const onReorder = jest.fn();
      engine.updateCallbacks({ onRowAction, onReorder });
      try {
        withElement(document, () => {
          const handle = host.querySelector<HTMLButtonElement>(
            'button[data-native-list-reorder-handle]'
          )!;
          const pointer = (type: string, clientX = 10) =>
            handle.dispatchEvent(
              Object.assign(
                new document.defaultView!.Event(type, {
                  bubbles: true,
                  cancelable: true,
                }),
                {
                  pointerId: 1,
                  pointerType,
                  isPrimary: true,
                  button: 0,
                  clientX,
                  clientY: 20,
                }
              )
            );
          const click = () => {
            const event = new document.defaultView!.MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              detail: 1,
              clientX: 10,
              clientY: 20,
            });
            if (pointerClick) Object.assign(event, { pointerId: 1 });
            handle.dispatchEvent(event);
          };
          pointer('pointerdown');
          if (pointerType === 'mouse') pointer('pointermove', 60);
          else jest.advanceTimersByTime(800);
          expect(dragging()).toBe(true);

          engine.applySnapshot({ ...engine.currentSnapshot(), generation: 2 });
          expect(dragging()).toBe(false);
          expect(handle.isConnected).toBe(true);
          handle.click();
          expect(onRowAction).toHaveBeenCalledTimes(1);
          onRowAction.mockClear();
          jest.advanceTimersByTime(450);
          pointer('pointerup');
          click();
          expect(onReorder).not.toHaveBeenCalled();
          expect(onRowAction).not.toHaveBeenCalled();

          pointer('pointerdown');
          pointer('pointerup');
          click();
          expect(onRowAction).toHaveBeenCalledTimes(1);
          expect(onRowAction).toHaveBeenCalledWith(
            expect.objectContaining({ actionKey: 'handle.info' })
          );
        });
      } finally {
        engine.destroy();
        jest.useRealTimers();
      }
    }
  );

  it.each([true, false])(
    'suppresses overlapping touch and mouse reorder clicks independently (pointer click: %s)',
    (pointerClick) => {
      jest.useFakeTimers();
      const sources = handleRows.slice(0, 2).map((row) => ({
        ...(row as IdentityRow),
        trailing: [{ kind: 'drag' as const, actionKey: row.key }],
      }));
      const { document, host, engine, dragging } = mount('handle', sources);
      const onRowAction = jest.fn();
      const onReorder = jest.fn();
      engine.updateCallbacks({ onRowAction, onReorder });
      try {
        withElement(document, () => {
          const handles = host.querySelectorAll<HTMLButtonElement>(
            'button[data-native-list-reorder-handle]'
          );
          const sendPointer = (
            type: string,
            handle: HTMLButtonElement,
            pointerId: number,
            pointerType: 'touch' | 'mouse',
            clientX = 10
          ) =>
            handle.dispatchEvent(
              Object.assign(
                new document.defaultView!.Event(type, {
                  bubbles: true,
                  cancelable: true,
                }),
                {
                  pointerId,
                  pointerType,
                  isPrimary: true,
                  button: 0,
                  clientX,
                  clientY: 20,
                }
              )
            );
          const click = (handle: HTMLButtonElement, pointerId: number) => {
            const event = new document.defaultView!.MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              detail: 1,
              clientX: 10,
              clientY: 20,
            });
            if (pointerClick) Object.assign(event, { pointerId });
            handle.dispatchEvent(event);
          };

          sendPointer('pointerdown', handles[0]!, 7, 'touch');
          jest.advanceTimersByTime(800);
          expect(dragging()).toBe(true);
          engine.applySnapshot({ ...engine.currentSnapshot(), generation: 2 });
          expect(dragging()).toBe(false);

          sendPointer('pointerdown', handles[1]!, 1, 'mouse');
          sendPointer('pointermove', handles[1]!, 1, 'mouse', 60);
          expect(dragging()).toBe(true);
          engine.applySnapshot({ ...engine.currentSnapshot(), generation: 3 });
          expect(dragging()).toBe(false);
          jest.advanceTimersByTime(600);

          sendPointer('pointerup', handles[0]!, 7, 'touch');
          click(handles[0]!, 7);
          sendPointer('pointerup', handles[1]!, 1, 'mouse');
          click(handles[1]!, 1);
          expect(onRowAction).not.toHaveBeenCalled();
          expect(onReorder).not.toHaveBeenCalled();

          sendPointer('pointerdown', handles[1]!, 1, 'mouse');
          sendPointer('pointerup', handles[1]!, 1, 'mouse');
          click(handles[1]!, 1);
          expect(onRowAction).toHaveBeenCalledTimes(1);
          expect(onRowAction).toHaveBeenCalledWith(
            expect.objectContaining({ actionKey: 'b' })
          );
        });
      } finally {
        engine.destroy();
        jest.useRealTimers();
      }
    }
  );

  it('matches a delayed legacy click to its drag release across unrelated releases', () => {
    jest.useFakeTimers();
    const { document, host, engine, dragging } = mount(
      'handle',
      handleRows.slice(0, 2).map((row) => ({
        ...(row as IdentityRow),
        trailing: [{ kind: 'drag', actionKey: row.key }],
      }))
    );
    const onRowAction = jest.fn();
    engine.updateCallbacks({ onRowAction });
    const outside = document.createElement('button');
    document.body.append(outside);
    try {
      withElement(document, () => {
        const [handle, unrelated] = host.querySelectorAll<HTMLButtonElement>(
          'button[data-native-list-reorder-handle]'
        );
        const pointer = (
          type: string,
          target: Element,
          pointerId: number,
          pointerType: 'touch' | 'mouse',
          clientX = 10,
          clientY = 20
        ) =>
          target.dispatchEvent(
            Object.assign(
              new document.defaultView!.Event(type, {
                bubbles: true,
                cancelable: true,
              }),
              {
                pointerId,
                pointerType,
                isPrimary: true,
                button: 0,
                clientX,
                clientY,
              }
            )
          );
        const click = (target: Element, clientX = 10, clientY = 20) =>
          target.dispatchEvent(
            new document.defaultView!.MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              detail: 1,
              clientX,
              clientY,
            })
          );

        pointer('pointerdown', handle!, 7, 'touch');
        jest.advanceTimersByTime(800);
        expect(dragging()).toBe(true);
        engine.applySnapshot({ ...engine.currentSnapshot(), generation: 2 });
        expect(dragging()).toBe(false);
        pointer('pointerup', handle!, 7, 'touch', 10.5, 20.5);

        // At the same location, the newer short tap on this button still fires.
        pointer('pointerdown', handle!, 1, 'mouse');
        pointer('pointerup', handle!, 1, 'mouse');
        click(handle!);
        expect(onRowAction).toHaveBeenCalledTimes(1);

        // A different target at the same coordinates is a separate activation.
        click(unrelated!);
        expect(onRowAction).toHaveBeenCalledTimes(2);
        // The same target at a different position is also a separate activation.
        click(handle!, 19, 24);
        expect(onRowAction).toHaveBeenCalledTimes(3);

        pointer('pointerdown', outside, 1, 'mouse');
        pointer('pointerup', outside, 1, 'mouse');
        jest.advanceTimersByTime(250);
        click(handle!);
        expect(onRowAction).toHaveBeenCalledTimes(3);
      });
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });

  it('suppresses a legacy row click after releasing a cancelled drag over an adjacent action', () => {
    const { document, host, engine, dragging } = mount('handle', [
      {
        ...(handleRows[0] as IdentityRow),
        trailing: [
          { kind: 'icon', name: 'PencilOutline', actionKey: 'edit' },
          { kind: 'drag', actionKey: 'handle.info' },
        ],
      },
    ]);
    const onRowAction = jest.fn();
    engine.updateCallbacks({ onRowAction });
    try {
      withElement(document, () => {
        const handle = host.querySelector(
          '[data-native-list-action="handle.info"]'
        )!;
        const edit = host.querySelector('[data-native-list-action="edit"]')!;
        const common = handle.parentElement!;
        expect(edit.parentElement).toBe(common);
        const pointer = (type: string, target: Element, clientX: number) =>
          target.dispatchEvent(
            Object.assign(
              new document.defaultView!.Event(type, {
                bubbles: true,
                cancelable: true,
              }),
              {
                pointerId: 1,
                pointerType: 'mouse',
                isPrimary: true,
                button: 0,
                clientX,
                clientY: 20,
              }
            )
          );
        const click = (target: Element) =>
          target.dispatchEvent(
            new document.defaultView!.MouseEvent('click', {
              bubbles: true,
              cancelable: true,
              detail: 1,
              clientX: 60,
              clientY: 20,
            })
          );

        pointer('pointerdown', handle, 10);
        pointer('pointermove', handle, 60);
        expect(dragging()).toBe(true);
        engine.applySnapshot({ ...engine.currentSnapshot(), generation: 2 });
        expect(dragging()).toBe(false);
        pointer('pointerup', edit, 60);
        click(common);
        expect(onRowAction).not.toHaveBeenCalled();

        pointer('pointerdown', edit, 60);
        pointer('pointerup', edit, 60);
        click(edit);
        expect(onRowAction).toHaveBeenCalledTimes(1);
        expect(onRowAction).toHaveBeenCalledWith(
          expect.objectContaining({ actionKey: 'edit' })
        );
      });
    } finally {
      engine.destroy();
    }
  });

  it.each(['wheel', 'Tab', 'another row receives a key'] as const)(
    'does not commit a stale keyboard reorder after %s',
    (interruption) => {
      const { document, host, engine } = mount(
        'handle',
        handleRows.map((row) => ({ ...row, pressDisabled: true }))
      );
      const onReorder = jest.fn();
      engine.updateCallbacks({ onReorder });
      const original = Object.getOwnPropertyDescriptor(
        globalThis,
        'HTMLElement'
      );
      Object.defineProperty(globalThis, 'HTMLElement', {
        configurable: true,
        value: document.defaultView!.HTMLElement,
      });
      try {
        const viewport = host.querySelector<HTMLElement>(
          '.ok-native-list-viewport'
        )!;
        viewport.scrollTo = jest.fn();
        const source = host.querySelector<HTMLElement>(
          '[data-native-list-row-key="a"]'
        )!;
        const destination = host.querySelector<HTMLElement>(
          '[data-native-list-row-key="b"]'
        )!;
        const keyDown = (key: string) =>
          document.activeElement!.dispatchEvent(
            new document.defaultView!.KeyboardEvent('keydown', {
              key,
              bubbles: true,
              cancelable: true,
            })
          );

        source.focus();
        expect(document.activeElement).toBe(source);
        keyDown(' ');
        keyDown('ArrowDown');
        expect(source.dataset.nativeListRowIndex).toBe('1');

        if (interruption === 'wheel') {
          source.dispatchEvent(
            new document.defaultView!.WheelEvent('wheel', { bubbles: true })
          );
        } else if (interruption === 'Tab') {
          expect(keyDown('Tab')).toBe(true);
        }
        if (interruption !== 'another row receives a key') {
          expect(source.dataset.nativeListRowIndex).toBe('0');
        }

        destination.focus();
        keyDown(' ');
        expect(onReorder).not.toHaveBeenCalled();
        expect(source.dataset.nativeListRowIndex).toBe('0');
        expect(destination.getAttribute('aria-grabbed')).toBe('true');
        expect(document.activeElement).toBe(destination);
      } finally {
        if (original)
          Object.defineProperty(globalThis, 'HTMLElement', original);
        else Reflect.deleteProperty(globalThis, 'HTMLElement');
        engine.destroy();
      }
    }
  );

  it.each([false, true])(
    'reveals a keyboard move past a tall row before checking overscan (measured: %s)',
    (measureHeight) => {
      const { document, host, engine, rowElement, keyDown } = mount(
        'handle',
        [
          { ...handleRows[0]!, pressDisabled: true },
          {
            ...handleRows[1]!,
            ...(measureHeight ? { contentHeight: 'auto' } : { height: 650 }),
          },
          ...handleRows.slice(2),
        ],
        { virtualizationEnabled: true }
      );
      const onReorder = jest.fn();
      engine.updateCallbacks({ onReorder });
      const viewport = host.querySelector<HTMLElement>(
        '.ok-native-list-viewport'
      )!;
      Object.defineProperty(viewport, 'clientHeight', { value: 200 });
      viewport.scrollTo = jest.fn((options?: ScrollToOptions | number) => {
        if (typeof options === 'object') viewport.scrollTop = options.top ?? 0;
      });
      try {
        withElement(document, () => {
          document.defaultView!.dispatchEvent(
            new document.defaultView!.Event('resize')
          );
          const source = rowElement('a');
          source.focus();
          keyDown(' ');
          if (measureHeight) {
            Object.defineProperty(
              rowElement('b').firstElementChild,
              'offsetHeight',
              { value: 650 }
            );
          }
          keyDown('ArrowDown');

          expect(viewport.scrollTop).toBeGreaterThan(400);
          expect(document.activeElement).toBe(source);
          expect(source.dataset.nativeListRowIndex).toBe('1');
          keyDown(' ');
          expect(onReorder).toHaveBeenCalledTimes(1);
          expect(onReorder).toHaveBeenCalledWith(
            expect.objectContaining({ key: 'a', fromIndex: 0, toIndex: 1 })
          );
        });
      } finally {
        engine.destroy();
      }
    }
  );

  it('restores the keyboard source focus when Escape comes from another row', () => {
    const { document, host, engine, rowElement, keyDown, dragging } =
      mount('handle');
    try {
      withElement(document, () => {
        host.querySelector<HTMLElement>('.ok-native-list-viewport')!.scrollTo =
          jest.fn();
        rowElement('a').focus();
        keyDown(' ');
        keyDown('ArrowDown');
        rowElement('b').focus();

        expect(keyDown('Escape')).toBe(false);
        expect(dragging()).toBe(false);
        expect(rowElement('a').dataset.nativeListRowIndex).toBe('0');
        expect(document.activeElement).toBe(rowElement('a'));
      });
    } finally {
      engine.destroy();
    }
  });

  it('keeps a short handle click and starts a stationary touch reorder from the restored index', () => {
    jest.useFakeTimers();
    const {
      document,
      host,
      engine,
      rowElement,
      keyDown,
      pointerDown,
      dragging,
    } = mount('handle', [
      ...handleRows.slice(0, 2),
      { ...handleRows[2]!, trailing: [{ kind: 'drag', actionKey: 'info' }] },
    ]);
    const onReorder = jest.fn();
    const onRowAction = jest.fn();
    engine.updateCallbacks({ onReorder, onRowAction });
    try {
      withElement(document, () => {
        const viewport = host.querySelector<HTMLElement>(
          '.ok-native-list-viewport'
        )!;
        viewport.scrollTo = jest.fn();
        rowElement('a').focus();
        keyDown(' ');
        keyDown('ArrowDown');
        keyDown('ArrowDown');
        const handle = rowElement('c').querySelector<HTMLButtonElement>(
          '[data-native-list-reorder-handle]'
        )!;
        const release = () =>
          viewport.dispatchEvent(
            Object.assign(
              new document.defaultView!.Event('pointerup', { bubbles: true }),
              { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 20 }
            )
          );

        pointerDown(handle);
        expect(rowElement('a').dataset.nativeListRowIndex).toBe('2');
        release();
        handle.click();
        expect(onRowAction).toHaveBeenCalledWith(
          expect.objectContaining({ rowKey: 'c', actionKey: 'info' })
        );

        pointerDown(handle);
        jest.advanceTimersByTime(800);
        expect(rowElement('a').dataset.nativeListRowIndex).toBe('0');
        expect(dragging()).toBe(true);
        release();
        expect(rowElement('c').dataset.nativeListRowIndex).toBe('2');
        expect(onReorder).not.toHaveBeenCalled();
        jest.advanceTimersByTime(800);
        expect(dragging()).toBe(false);
      });
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });

  it.each(['Tab', 'snapshot', 'row patch'] as const)(
    'cancels the pointer handoff when %s supersedes the keyboard layout',
    (interruption) => {
      jest.useFakeTimers();
      const { document, host, engine, pointerDown, rowElement, keyDown } =
        mount('handle');
      const onReorder = jest.fn();
      const onVisibleRangeChanged = jest.fn();
      try {
        withElement(document, () => {
          const viewport = host.querySelector<HTMLElement>(
            '.ok-native-list-viewport'
          )!;
          viewport.scrollTo = jest.fn();
          const originalSnapshot = engine.currentSnapshot();
          rowElement('a').focus();
          keyDown(' ');
          keyDown('ArrowDown');
          const handle = rowElement('b').querySelector(
            '[data-native-list-reorder-handle]'
          )!;
          engine.updateCallbacks({ onReorder });

          if (interruption !== 'Tab') {
            onVisibleRangeChanged.mockImplementationOnce(() => {
              if (interruption === 'row patch') {
                engine.applyPatches([
                  { type: 'identity', key: 'b', changes: { disabled: true } },
                ]);
              } else {
                engine.applySnapshot({
                  ...originalSnapshot,
                  rows: [handleRows[0]!, handleRows[2]!],
                });
              }
            });
            engine.updateCallbacks({ onReorder, onVisibleRangeChanged });
          }
          pointerDown(handle);
          if (interruption === 'Tab') expect(keyDown('Tab')).toBe(true);
          jest.advanceTimersByTime(800);

          expect(
            document.querySelector<HTMLElement>(
              '.ok-native-list-reorder-preview'
            )?.hidden
          ).toBe(true);
          viewport.dispatchEvent(
            Object.assign(
              new document.defaultView!.Event('pointerup', { bubbles: true }),
              { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 20 }
            )
          );
          expect(onReorder).not.toHaveBeenCalled();
          if (interruption === 'snapshot') {
            expect(onVisibleRangeChanged).toHaveBeenCalled();
            expect(engine.currentSnapshot().rows.map(({ key }) => key)).toEqual(
              ['a', 'c']
            );
          } else {
            if (interruption === 'row patch') {
              expect(onVisibleRangeChanged).toHaveBeenCalled();
              expect(engine.currentSnapshot().rows[1]).toMatchObject({
                key: 'b',
                disabled: true,
              });
            }
            expect(rowElement('a').dataset.nativeListRowIndex).toBe('0');
            expect(rowElement('b').dataset.nativeListRowIndex).toBe('1');
          }
        });
      } finally {
        engine.destroy();
        jest.useRealTimers();
      }
    }
  );

  it.each([true, false])(
    'suppresses the release click after a snapshot cancels a recognized handoff (pointer click: %s)',
    (pointerClick) => {
      jest.useFakeTimers();
      const { document, host, engine, rowElement, keyDown, pointerDown } =
        mount('row');
      const onReorder = jest.fn();
      const onRowAction = jest.fn();
      try {
        withElement(document, () => {
          host.querySelector<HTMLElement>(
            '.ok-native-list-viewport'
          )!.scrollTo = jest.fn();
          const original = engine.currentSnapshot();
          rowElement('a').focus();
          keyDown(' ');
          keyDown('ArrowDown');
          const pressedRow = rowElement('b');
          engine.updateCallbacks({
            onReorder,
            onRowAction,
            onVisibleRangeChanged: jest.fn().mockImplementationOnce(() => {
              engine.applySnapshot({
                ...original,
                rows: [handleRows[0]!, handleRows[2]!],
              });
            }),
          });

          pointerDown(pressedRow);
          jest.advanceTimersByTime(120);
          expect(rowElement('c')).toBe(pressedRow);
          const { Event, MouseEvent } = document.defaultView!;
          const pointer = {
            pointerId: 1,
            pointerType: 'touch',
            clientX: 10,
            clientY: 20,
          };
          pressedRow.dispatchEvent(
            Object.assign(new Event('pointerup', { bubbles: true }), {
              ...pointer,
              button: 0,
            })
          );
          const click = new MouseEvent('click', {
            bubbles: true,
            cancelable: true,
            detail: 1,
            clientX: pointer.clientX,
            clientY: pointer.clientY,
          });
          expect(
            pressedRow.dispatchEvent(
              pointerClick ? Object.assign(click, { pointerId: 1 }) : click
            )
          ).toBe(false);
          expect(onRowAction).not.toHaveBeenCalled();
          expect(onReorder).not.toHaveBeenCalled();
          pressedRow.click();
          expect(onRowAction).toHaveBeenCalledWith(
            expect.objectContaining({ rowKey: 'c', actionKey: 'press' })
          );
        });
      } finally {
        engine.destroy();
        jest.useRealTimers();
      }
    }
  );

  it('lets a wallet group settle when Tab cancels a fresh pending press', () => {
    jest.useFakeTimers();
    const parent: IdentityRow = {
      ...handleRows[0]!,
      key: 'group',
      presentation: 'walletSidebar',
    };
    const { document, host, engine, rowElement, keyDown, pointerDown } = mount(
      'row',
      [
        {
          type: 'walletGroup',
          key: parent.key,
          parent,
          children: [{ ...parent, key: 'child' }],
          draggable: true,
        },
        ...handleRows,
      ]
    );
    try {
      withElement(document, () => {
        const viewport = host.querySelector<HTMLElement>(
          '.ok-native-list-viewport'
        )!;
        viewport.scrollTo = jest.fn();
        const preview = document.querySelector<HTMLElement>(
          '.ok-native-list-reorder-preview'
        )!;
        pointerDown(rowElement('group'));
        jest.advanceTimersByTime(120);
        viewport.dispatchEvent(
          Object.assign(
            new document.defaultView!.Event('pointerup', { bubbles: true }),
            { pointerId: 1, pointerType: 'touch', clientX: 10, clientY: 20 }
          )
        );
        expect(preview.hidden).toBe(false);

        rowElement('a').focus();
        keyDown(' ');
        keyDown('ArrowDown');
        pointerDown(rowElement('b'));
        expect(keyDown('Tab')).toBe(true);

        expect(preview.hidden).toBe(false);
        expect(rowElement('a').dataset.nativeListRowIndex).toBe('1');
        jest.advanceTimersByTime(800);
        expect(preview.hidden).toBe(true);
      });
    } finally {
      engine.destroy();
      jest.useRealTimers();
    }
  });

  it.each([
    { writingMode: 'vertical-lr', direction: 'rtl', wrap: 'nowrap' },
    { writingMode: 'vertical-rl', direction: 'ltr', wrap: 'wrap-reverse' },
  ])(
    'keeps keyboard sorting when a $writingMode $direction $wrap sidecar scrolls',
    ({ writingMode, direction, wrap }) => {
      const { document, host, engine, rowElement, keyDown } = mount('handle');
      try {
        withElement(document, () => {
          const viewport = host.querySelector<HTMLElement>(
            '.ok-native-list-viewport'
          )!;
          viewport.scrollTo = jest.fn();
          const sidecar = document.createElement('div');
          sidecar.style.writingMode = writingMode;
          sidecar.style.direction = direction;
          sidecar.style.display = 'flex';
          sidecar.style.flexDirection = 'row';
          sidecar.style.flexWrap = wrap;
          sidecar.style.overflowX = 'auto';
          Object.defineProperties(sidecar, {
            clientWidth: { value: 200 },
            scrollWidth: { value: 400 },
          });
          sidecar.scrollLeft = 100;
          viewport.appendChild(sidecar);
          const source = rowElement('a');
          source.focus();
          keyDown(' ');
          keyDown('ArrowDown');
          sidecar.dispatchEvent(
            new document.defaultView!.WheelEvent('wheel', {
              bubbles: true,
              deltaX: 60,
            })
          );
          expect(source.dataset.nativeListRowIndex).toBe('1');
          expect(source.getAttribute('aria-grabbed')).toBe('true');
        });
      } finally {
        engine.destroy();
      }
    }
  );

  it('preserves a focused row action when sorting is disabled or enabled', () => {
    const action: RowModel = {
      type: 'action',
      key: 'actions',
      actionKey: 'press',
      title: 'Actions',
      pressDisabled: true,
      trailing: [
        { kind: 'icon', name: 'PencilOutline', actionKey: 'edit' },
        { kind: 'drag' },
      ],
    };
    const { document, engine, rowElement } = mount('handle', [action]);
    try {
      withElement(document, () => {
        const row = rowElement('actions');
        const edit = row.querySelector<HTMLElement>(
          '[data-native-list-action="edit"]'
        )!;
        const current = engine.currentSnapshot();
        edit.focus();
        for (const reorderable of [false, true]) {
          engine.applySnapshot({
            ...current,
            capabilities: { ...current.capabilities, reorderable },
          });
          expect(document.activeElement).toBe(edit);
          expect(row.querySelector('[data-native-list-action="edit"]')).toBe(
            edit
          );
          expect(row.tabIndex).toBe(reorderable ? 0 : -1);
        }
      });
    } finally {
      engine.destroy();
    }
  });

  it('keeps a fixed footer out of keyboard sorting and preserves its own actions', () => {
    const { document, host, engine, rowElement, keyDown, dragging } = mount(
      'handle',
      handleRows,
      {
        fixedFooter: {
          type: 'action',
          key: 'footer',
          actionKey: 'press',
          title: 'Footer',
          pressDisabled: true,
          trailing: [{ kind: 'drag', actionKey: 'footer.info' }],
        },
      }
    );
    const onRowAction = jest.fn();
    engine.updateCallbacks({ onRowAction });
    try {
      withElement(document, () => {
        const footer = rowElement('footer');
        expect(footer.hasAttribute('tabindex')).toBe(false);
        keyDown(' ', footer);
        expect(dragging()).toBe(false);
        const action = footer.querySelector<HTMLElement>(
          '[data-native-list-action="footer.info"]'
        )!;
        host.querySelector<HTMLElement>('.ok-native-list-viewport')!.scrollTo =
          jest.fn();
        rowElement('a').focus();
        keyDown(' ');
        keyDown('ArrowDown');
        expect(dragging()).toBe(true);

        action.focus();
        expect(keyDown('Enter')).toBe(true);
        expect(dragging()).toBe(false);
        expect(document.activeElement).toBe(action);
        action.click();
        expect(onRowAction).toHaveBeenCalledWith(
          expect.objectContaining({ actionKey: 'footer.info' })
        );
      });
    } finally {
      engine.destroy();
    }
  });

  it('ends a keyboard reorder when a new handle-mode snapshot arrives', () => {
    const { document, host, engine, dragging } = mount('row', [
      { ...(handleRows[0] as IdentityRow), draggable: true, trailing: [] },
      ...handleRows.slice(1),
    ]);
    const onReorder = jest.fn();
    engine.updateCallbacks({ onReorder });
    const original = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
    Object.defineProperty(globalThis, 'HTMLElement', {
      configurable: true,
      value: document.defaultView!.HTMLElement,
    });
    try {
      const row = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="a"]'
      )!;
      row.focus();
      const keyDown = (key: string) =>
        document.activeElement!.dispatchEvent(
          Object.assign(
            new document.defaultView!.Event('keydown', {
              bubbles: true,
              cancelable: true,
            }),
            { key }
          )
        );
      keyDown(' ');
      expect(dragging()).toBe(true);

      keyDown('ArrowDown');
      expect(engine.currentSnapshot().rows.map(({ key }) => key)).toEqual([
        'a',
        'b',
        'c',
      ]);
      engine.applySnapshot({
        ...engine.currentSnapshot(),
        capabilities: { reorderable: true, reorderActivation: 'handle' },
      });
      expect(dragging()).toBe(false);
      expect(
        document.activeElement?.getAttribute('data-native-list-row-key')
      ).toBe('a');
      keyDown('ArrowDown');
      keyDown(' ');
      expect(dragging()).toBe(false);
      expect(onReorder).not.toHaveBeenCalled();
      expect(engine.currentSnapshot().rows.map(({ key }) => key)).toEqual([
        'a',
        'b',
        'c',
      ]);
    } finally {
      if (original) Object.defineProperty(globalThis, 'HTMLElement', original);
      else Reflect.deleteProperty(globalThis, 'HTMLElement');
      engine.destroy();
    }
  });

  it('preserves the accepted handle mode when production rejects an invalid update', () => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const previous = environment.__DEV__;
    const { engine } = mount('handle');
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      environment.__DEV__ = false;
      const accepted = engine.currentSnapshot();
      engine.applySnapshot({
        ...accepted,
        capabilities: {
          reorderable: true,
          reorderActivation: 'invalid' as 'handle',
        },
      });
      expect(engine.currentSnapshot()).toBe(accepted);
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining('reorderActivation')
      );
    } finally {
      environment.__DEV__ = previous;
      warn.mockRestore();
      engine.destroy();
    }
  });

  it('reports the scaled glyph rect for a leading action, with artwork or text', () => {
    const iconRows = ['MinusCircleSolid', 'NoMatchingIcon'].map(
      (name, index) => ({
        ...(handleRows[index] as IdentityRow),
        leadingAction: {
          kind: 'icon' as const,
          name,
          actionKey: 'remove',
          accessibilityLabel: 'Remove item',
        },
      })
    );
    const { document, host, engine } = mount(undefined, iconRows);
    const onRowAction = jest.fn();
    engine.updateCallbacks({ onRowAction });
    try {
      withElement(document, () => {
        const buttons = host.querySelectorAll<HTMLButtonElement>(
          '[data-native-list-action="remove"]'
        );
        expect(buttons).toHaveLength(2);
        buttons.forEach((button) => {
          expect(button.getAttribute('aria-label')).toBe('Remove item');
          const slot = button.querySelector<HTMLElement>(
            '[data-native-list-anchor-glyph]'
          )!;
          button.getBoundingClientRect = () =>
            ({ left: 2.5, top: 1.5, width: 19, height: 19 } as DOMRect);
          slot.getBoundingClientRect = () =>
            ({ left: 6, top: 5, width: 12, height: 12 } as DOMRect);
          button.click();
          expect(onRowAction).toHaveBeenLastCalledWith(
            expect.objectContaining({
              anchor: expect.objectContaining({
                windowRect: { x: 6, y: 5, width: 12, height: 12 },
              }),
            })
          );
        });
      });
    } finally {
      engine.destroy();
    }
  });

  it('resolves unregistered icon names through the host catalog', () => {
    const { host, engine } = mount(undefined, [
      {
        type: 'identity',
        key: 'icons',
        leading: { kind: 'icon', name: 'GlobusOutline' },
        leadingAction: {
          kind: 'icon',
          name: 'MinusCircleSolid',
          actionKey: 'remove',
        },
        title: 'Icons',
        trailing: [
          { kind: 'icon', name: 'NotARealIconOutline', actionKey: 'x' },
        ],
      },
    ]);
    try {
      const removeIcon = host.querySelector<HTMLElement>(
        '[data-native-list-action="remove"] use'
      );
      expect(removeIcon?.getAttribute('href')).toContain('MinusCircleSolid');
      expect(removeIcon?.closest('button')?.getAttribute('aria-label')).toBe(
        '−'
      );
      const missing = host.querySelector<HTMLElement>(
        '[data-native-list-action="x"]'
      )!;
      expect(missing.querySelector('svg')).toBeNull();
      expect(missing.textContent).toBe('N');
    } finally {
      engine.destroy();
    }
  });
});

describe('grouped row outlines', () => {
  it('updates retained rows from list style and lets history rows inherit group corners', () => {
    const { document } = new (require('jsdom').JSDOM)(
      '<!doctype html><body></body>'
    ).window;
    const host: HTMLElement = document.createElement('div');
    document.body.append(host);
    const history: ActivityRow = {
      type: 'activity',
      key: 'history',
      leading: { kind: 'icon', name: 'Document2Outline' },
      title: 'History',
      presentation: 'stacked',
      groupId: 'card',
      groupPosition: 'first',
    };
    const initial = validateSnapshot({
      ...snapshot({ kind: 'linear' }, [
        history,
        {
          ...history,
          key: 'override',
          groupPosition: 'last',
          style: { container: { borderWidth: 0, cornerRadius: 4 } },
        },
        {
          ...history,
          key: 'ungrouped',
          groupId: undefined,
          groupPosition: undefined,
        },
      ]),
      capabilities: {},
    });
    const engine = new NativeListWebEngine(host, initial, {}, false);
    const item = (key: string) =>
      host.querySelector<HTMLElement>(`[data-native-list-row-key="${key}"]`)!;
    const body = (node: HTMLElement) =>
      node.querySelector<HTMLElement>('.ok-native-list-history')!;
    try {
      const mounted = item('history');
      const mountedBody = body(mounted);
      const root = host.querySelector<HTMLElement>('.ok-native-list-root')!;
      expect(root.dataset.groupBorderEnabled).toBe('false');
      expect(mounted.dataset.groupBorder).toBe('true');
      expect(mountedBody.style.borderRadius).toBe('');
      expect(item('override').dataset.groupBorder).toBe('false');
      expect(body(item('override')).style.borderRadius).toBe('4px');
      expect(item('ungrouped').dataset.groupBorder).toBe('false');
      expect(body(item('ungrouped')).style.borderRadius).toBe('12px');

      engine.applySnapshot({
        ...initial,
        listStyle: { groupBorderWidth: 4, groupCornerRadius: 24 },
      });
      expect(body(item('history'))).toBe(mountedBody);
      expect(root.dataset.groupBorderEnabled).toBe('true');
      expect(root.style.getPropertyValue('--nl-group-border-width')).toBe('4px');
      engine.applySnapshot(initial);
      expect(root.dataset.groupBorderEnabled).toBe('false');
    } finally {
      engine.destroy();
    }
  });
});

describe('ListItem parity styles', () => {
  const { JSDOM } = require('jsdom') as {
    JSDOM: new (html: string) => {
      window: { document: Document } & Window;
    };
  };
  const linear = (sourceRows: readonly RowModel[]) => ({
    ...snapshot({ kind: 'linear' }, sourceRows),
    selection: undefined,
    capabilities: {},
  });
  const siteRow = (overrides: Record<string, unknown> = {}): IdentityRow =>
    ({
      type: 'identity',
      key: 'site',
      leading: {
        kind: 'token',
        borderColor: '#0000001A',
        borderWidth: 0.5,
        fallbackIcon: { name: 'GlobusOutline', size: 40 },
      },
      title: 'Site',
      subtitle: 'https://site.example',
      collapseEmptyTrailing: true,
      style: {
        title: { letterSpacing: 0 },
        subtitle: { letterSpacing: -0.5 },
      },
      ...overrides,
    } as IdentityRow);

  it('validates letterSpacing, leading borderWidth and collapseEmptyTrailing', () => {
    expect(() => validateSnapshot(linear([siteRow()]))).not.toThrow();
    expect(() =>
      validateSnapshot(
        linear([
          siteRow({
            leading: {
              kind: 'token',
              borderColor: '#0000001A',
              borderWidth: 0,
            },
          }),
        ])
      )
    ).toThrow(/borderWidth/);
    expect(() =>
      validateSnapshot(
        linear([siteRow({ style: { title: { letterSpacing: 12 } } })])
      )
    ).toThrow(/letterSpacing/);
    expect(() =>
      validateSnapshot(
        linear([
          siteRow({
            style: {
              title: { tabularNumbers: 'yes' as unknown as boolean },
            },
          }),
        ])
      )
    ).toThrow(/tabularNumbers/);
    expect(() =>
      validateSnapshot(
        linear([siteRow({ style: { title: { tabularNumbers: true } } })])
      )
    ).not.toThrow();
  });

  it('applies, updates and clears the explicit trailing direction on Web', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const onRowAction = jest.fn();
    const row = siteRow({
      trailing: [
        { kind: 'icon', name: 'PencilOutline', actionKey: 'rename' },
        { kind: 'drag' },
      ],
    });
    const engine = new NativeListWebEngine(
      host,
      linear([row]),
      { onRowAction },
      false
    );
    const accessories = () =>
      host.querySelector<HTMLElement>(
        '[data-native-list-row-key="site"] .ok-native-list-accessories'
      )!;
    const setStyle = (style: IdentityRow['style'] | null) =>
      engine.applyPatches([
        { type: 'identity', key: row.key, changes: { style } },
      ]);
    const previousElement = global.Element;
    global.Element = document.defaultView!.Element;
    try {
      expect(accessories().style.flexDirection).toBe('');
      expect(accessories().style.gap).toBe('24px');

      setStyle({ trailingDirection: 'vertical', trailingGap: 6 });
      expect(accessories().style.flexDirection).toBe('column');
      expect(accessories().style.alignItems).toBe('flex-end');
      expect(accessories().style.gap).toBe('6px');

      engine.applyPatches([
        {
          type: 'identity',
          key: row.key,
          changes: {
            style: { trailingDirection: 'horizontal', trailingGap: 14 },
            trailing: [
              { kind: 'icon', name: 'DeleteOutline', actionKey: 'remove' },
              { kind: 'drag' },
            ],
          },
        },
      ]);
      expect(accessories().style.flexDirection).toBe('row');
      expect(accessories().style.alignItems).toBe('center');
      expect(accessories().style.gap).toBe('14px');
      expect(
        accessories().querySelector('[data-native-list-reorder-handle]')
      ).not.toBeNull();
      accessories()
        .querySelector<HTMLElement>('[data-native-list-action="remove"]')!
        .click();
      expect(onRowAction).toHaveBeenCalledWith(
        expect.objectContaining({ rowKey: row.key, actionKey: 'remove' })
      );

      setStyle(null);
      expect(accessories().style.flexDirection).toBe('');
      expect(accessories().style.alignItems).toBe('');
      expect(accessories().style.gap).toBe('');
    } finally {
      engine.destroy();
      global.Element = previousElement;
    }
  });

  it('cancels vertical icon overhang only when trailing accessories stack', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const row = siteRow({
      height: 112,
      trailing: [
        {
          kind: 'icon',
          name: 'PencilOutline',
          actionKey: 'rename',
          buttonStyle: 'tertiary',
        },
        {
          kind: 'icon',
          name: 'DeleteOutline',
          actionKey: 'remove',
          buttonStyle: 'tertiary',
        },
      ],
      style: { trailingDirection: 'vertical' },
    });
    const engine = new NativeListWebEngine(host, linear([row]), {}, false);
    const iconMargins = () =>
      Array.from(
        host.querySelectorAll<HTMLElement>(
          '.ok-native-list-accessories > .ok-native-list-icon-button'
        ),
        (button) => button.style.marginBlock
      );
    try {
      expect(iconMargins()).toEqual(['0px', '0px']);
      engine.applyPatches([
        { type: 'identity', key: row.key, changes: { style: null } },
      ]);
      expect(iconMargins()).toEqual(['', '']);
    } finally {
      engine.destroy();
    }
  });

  it('insets a bordered leading image by the border on Web', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const engine = new NativeListWebEngine(
      host,
      linear([
        siteRow({
          leading: {
            kind: 'token',
            borderColor: '#0000001A',
            borderWidth: 1,
            image: { uri: 'https://example.com/a.png', width: 40, height: 40 },
          },
        }),
      ]),
      {},
      false
    );
    try {
      const main = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="site"] .ok-native-list-visual-main'
      );
      expect(main?.style.width).toBe('100%');
      expect(main?.style.height).toBe('100%');
    } finally {
      engine.destroy();
    }
  });

  it('sets and clears collapseEmptyTrailing with row patches', () => {
    const base = linear([siteRow()]);
    const set = applyRowPatches(base, [
      {
        type: 'identity',
        key: 'site',
        changes: { collapseEmptyTrailing: false },
      },
    ]);
    expect(set.rows[0]).toMatchObject({ collapseEmptyTrailing: false });
    const cleared = applyRowPatches(set, [
      {
        type: 'identity',
        key: 'site',
        changes: { collapseEmptyTrailing: null },
      },
    ]);
    expect(cleared.rows[0]).not.toHaveProperty('collapseEmptyTrailing');
    expect(() =>
      applyRowPatches(base, [
        {
          type: 'identity',
          key: 'site',
          changes: { collapseEmptyTrailing: 'false' as unknown as boolean },
        },
      ])
    ).toThrow(/collapseEmptyTrailing/);
  });

  it('drops invalid visual border widths and text spacing in production snapshots and patches', () => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const previous = environment.__DEV__;
    try {
      environment.__DEV__ = false;
      const valid = siteRow();
      const invalid = siteRow({
        leading: {
          ...valid.leading,
          borderWidth: 100,
        } as IdentityRow['leading'],
        style: {
          title: {
            letterSpacing: 1000,
            tabularNumbers: 'false' as unknown as boolean,
          },
        },
      });
      const accepted = [
        validateSnapshot(linear([invalid])),
        applyRowPatches(linear([valid]), [
          {
            type: 'identity',
            key: 'site',
            changes: { leading: invalid.leading, style: invalid.style },
          },
        ]),
      ];
      for (const result of accepted) {
        expect(result.rows[0]).not.toHaveProperty('leading.borderWidth');
        expect(result.rows[0]).not.toHaveProperty('style.title.letterSpacing');
        expect(result.rows[0]).not.toHaveProperty('style.title.tabularNumbers');
      }
    } finally {
      environment.__DEV__ = previous;
    }
  });

  it('restores default gallery badge typography on the retained element', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const row: RowModel = {
      type: 'mediaTile',
      key: 'gallery-badge',
      variant: 'gallery',
      title: 'NFT',
      image,
      badge: { key: 'count', text: '123' },
      style: { badge: { letterSpacing: 3, tabularNumbers: true } },
    };
    const engine = new NativeListWebEngine(host, linear([row]), {}, false);
    try {
      const findBadge = () =>
        host.querySelector<HTMLElement>('[data-nl-slot="badge"]');
      const styled = findBadge();
      expect(styled?.style.letterSpacing).toBe('3px');
      expect(styled?.style.fontVariantNumeric).toBe('tabular-nums');
      engine.applyPatches([
        { type: 'mediaTile', key: row.key, changes: { style: null } },
      ]);
      expect(findBadge()).toBe(styled);
      expect(styled?.style.letterSpacing).toBe('');
      expect(styled?.style.fontVariantNumeric).toBe('');
    } finally {
      engine.destroy();
    }
  });

  it('draws the leading border at borderWidth and applies letterSpacing on Web', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const engine = new NativeListWebEngine(
      host,
      linear([siteRow()]),
      {},
      false
    );
    try {
      const row = host.querySelector('[data-native-list-row-key="site"]')!;
      const bordered = Array.from(row.querySelectorAll<HTMLElement>('*')).find(
        (element: HTMLElement) => element.style.border.includes('solid')
      );
      expect(bordered?.style.border).toContain('0.5px solid');
      // The fallback glyph keeps its requested size inside the bordered frame.
      const glyph = bordered?.querySelector<SVGElement>('svg');
      if (glyph) expect(glyph.style.flexShrink).toBe('0');
      const slot = document.createElement('span');
      applyTextStyleToSlot(slot, { letterSpacing: -0.5 });
      expect(slot.style.letterSpacing).toBe('-0.5px');
      applyTextStyleToSlot(slot, { tabularNumbers: true });
      expect(slot.style.fontVariantNumeric).toBe('tabular-nums');
    } finally {
      engine.destroy();
    }
  });

  it('renders named icon badges with tintColor, iconSize, and unclipped shape on Market rows and tables', () => {
    const { document } = new JSDOM('<!doctype html><body></body>').window;
    const host = document.createElement('div');
    document.body.append(host);
    const compactStock: RowModel = {
      type: 'market',
      key: 'stock-247',
      variant: 'stock',
      leading: { kind: 'token', image },
      title: 'Vanguard Morningstar Value ETF',
      subtitle: 'VTV',
      price: '$175.42',
      change: { text: '-2.51%', tone: 'negative' },
      badges: [
        {
          key: 'always-open',
          iconName: 'ChartTrendingUpOutline',
          tintColor: '#218358',
          iconSize: 16,
          accessibilityLabel: '24/7',
        },
        {
          key: 'verified',
          iconName: 'verified',
          tone: 'success',
        },
      ],
    };
    const tableStock: RowModel = {
      type: 'market',
      key: 'stock-table-247',
      variant: 'stock',
      leading: { kind: 'token', image },
      title: 'Apple Inc.',
      subtitle: 'AAPL',
      price: '$200.00',
      change: { text: '+1.20%', tone: 'positive' },
      webTable: {
        columns: [{ key: 'name', width: 240 }],
        cells: [
          {
            key: 'name',
            kind: 'asset',
            leading: { kind: 'token', image },
            title: { text: 'Apple Inc.' },
            badges: [
              {
                key: 'always-open',
                iconName: 'ChartTrendingUpOutline',
                tintColor: '#218358',
                iconSize: 16,
                accessibilityLabel: '24/7',
              },
              {
                key: 'verified',
                iconName: 'verified',
                textColor: '#218358',
              },
            ],
          },
        ],
      },
    };
    const engine = new NativeListWebEngine(
      host,
      linear([compactStock, tableStock]),
      {},
      false
    );
    try {
      const compactBadges = host.querySelectorAll<HTMLElement>(
        '[data-native-list-row-key="stock-247"] .ok-native-list-market-badge'
      );
      expect(compactBadges).toHaveLength(2);
      const compactNamed = compactBadges[0]!;
      expect(compactNamed.style.color).toBe('rgb(33, 131, 88)');
      expect(compactNamed.style.borderRadius).toBe('0');
      expect(compactNamed.style.background).toContain('transparent');
      expect(compactNamed.style.width).toBe('16px');
      expect(compactNamed.style.height).toBe('16px');
      expect(compactNamed.getAttribute('aria-label')).toBe('24/7');
      expect(compactNamed.getAttribute('role')).toBe('img');
      const compactSvg = compactNamed.querySelector('svg');
      expect(compactSvg?.getAttribute('width')).toBe('16');
      expect(compactSvg?.getAttribute('height')).toBe('16');
      expect(compactSvg?.querySelector('use')?.getAttribute('href')).toContain(
        'ChartTrendingUpOutline'
      );
      const compactVerifiedSvg = compactBadges[1]!.querySelector('svg');
      expect(
        compactVerifiedSvg?.querySelector('use')?.getAttribute('href')
      ).toContain('BadgeRecognizedSolid');

      const tableBadges = host.querySelectorAll<HTMLElement>(
        '[data-native-list-row-key="stock-table-247"] .ok-native-list-market-badge'
      );
      expect(tableBadges).toHaveLength(2);
      const tableNamed = tableBadges[0]!;
      expect(tableNamed.style.color).toBe('rgb(33, 131, 88)');
      expect(tableNamed.style.borderRadius).toBe('0');
      expect(tableNamed.style.width).toBe('16px');
      expect(tableNamed.style.height).toBe('16px');
      expect(tableNamed.getAttribute('aria-label')).toBe('24/7');
      expect(tableNamed.getAttribute('role')).toBe('img');
      const tableSvg = tableNamed.querySelector('svg');
      expect(tableSvg?.getAttribute('width')).toBe('16');
      expect(tableSvg?.style.width).toBe('16px');
      expect(tableSvg?.querySelector('use')?.getAttribute('href')).toContain(
        'ChartTrendingUpOutline'
      );
      const tableVerifiedSvg = tableBadges[1]!.querySelector('svg');
      expect(tableVerifiedSvg?.getAttribute('width')).toBe('14');
      expect(
        tableVerifiedSvg?.querySelector('use')?.getAttribute('href')
      ).toContain('BadgeRecognizedSolid');

      const mixedAndLargeCompact: RowModel = {
        ...compactStock,
        key: 'stock-mixed-247',
        badges: [
          {
            key: 'mixed-grow',
            text: '24/7',
            iconName: 'ChartTrendingUpOutline',
            iconSize: 24,
            style: { height: 16, horizontalPadding: 6 },
          },
          {
            key: 'mixed-tall',
            text: 'LIVE',
            iconName: 'ChartTrendingUpOutline',
            iconSize: 24,
            style: { height: 30, horizontalPadding: 6 },
          },
        ],
      };
      const mixedAndLargeTable: RowModel = {
        ...tableStock,
        key: 'stock-table-large-247',
        webTable: {
          columns: [{ key: 'name', width: 240 }],
          cells: [
            {
              key: 'name',
              kind: 'asset',
              leading: { kind: 'token', image },
              title: { text: 'Apple Inc.' },
              badges: [
                {
                  key: 'mixed-table',
                  text: '24/7',
                  iconName: 'ChartTrendingUpOutline',
                  iconSize: 24,
                  style: { height: 16, horizontalPadding: 6 },
                },
                {
                  key: 'large-icon',
                  iconName: 'ChartTrendingUpOutline',
                  iconSize: 32,
                },
              ],
            },
          ],
        },
      };
      const clippedGuardTable: RowModel = {
        ...tableStock,
        key: 'stock-table-tall-with-secondary',
        height: 48,
        webTable: {
          columns: [{ key: 'name', width: 240 }],
          cells: [
            {
              key: 'name',
              kind: 'asset',
              leading: { kind: 'token', image },
              title: { text: 'Apple Inc.' },
              secondary: [{ text: 'AAPL' }],
              badges: [
                {
                  key: 'tall-icon',
                  iconName: 'ChartTrendingUpOutline',
                  iconSize: 40,
                },
              ],
            },
          ],
        },
      };
      engine.applySnapshot(
        linear([mixedAndLargeCompact, mixedAndLargeTable, clippedGuardTable])
      );
      const mixedCompactBadges = host.querySelectorAll<HTMLElement>(
        '[data-native-list-row-key="stock-mixed-247"] .ok-native-list-market-badge'
      );
      expect(mixedCompactBadges).toHaveLength(2);
      expect(mixedCompactBadges[0]!.style.height).toBe('24px');
      expect(mixedCompactBadges[0]!.style.paddingInline).toBe('6px');
      expect(mixedCompactBadges[1]!.style.height).toBe('30px');

      const largeTableBadges = host.querySelectorAll<HTMLElement>(
        '[data-native-list-row-key="stock-table-large-247"] .ok-native-list-market-badge'
      );
      expect(largeTableBadges).toHaveLength(2);
      expect(largeTableBadges[0]!.style.height).toBe('24px');
      expect(largeTableBadges[0]!.style.paddingInline).toBe('6px');
      expect(largeTableBadges[1]!.style.width).toBe('32px');
      expect(largeTableBadges[1]!.style.height).toBe('32px');
      expect(largeTableBadges[1]!.parentElement?.style.height).toBe('32px');

      const guardedTableBadge = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="stock-table-tall-with-secondary"] .ok-native-list-market-badge'
      );
      // 48px row height minus 16px secondary line minus 4px lineGap = 28px max title height.
      expect(guardedTableBadge?.parentElement?.style.height).toBe('28px');

      const containerHeightTable: RowModel = {
        ...tableStock,
        key: 'stock-table-container-height',
        style: { container: { height: 88 } },
        webTable: {
          columns: [{ key: 'name', width: 240 }],
          cells: [
            {
              key: 'name',
              kind: 'asset',
              leading: { kind: 'token', image },
              title: { text: 'Apple Inc.' },
              secondary: [{ text: 'AAPL' }],
              badges: [
                {
                  key: 'tall-icon',
                  iconName: 'ChartTrendingUpOutline',
                  iconSize: 64,
                },
              ],
            },
          ],
        },
      };
      engine.applySnapshot(linear([containerHeightTable]));
      const tallContainerBadge = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="stock-table-container-height"] .ok-native-list-market-badge'
      );
      // 88px container height minus 16px secondary minus 4px gap = 68px, so 64px fits unclipped.
      expect(tallContainerBadge?.parentElement?.style.height).toBe('64px');

      engine.applySnapshot(
        linear([
          {
            ...containerHeightTable,
            style: { container: { height: 48 } },
          },
        ])
      );
      const shortContainerBadge = host.querySelector<HTMLElement>(
        '[data-native-list-row-key="stock-table-container-height"] .ok-native-list-market-badge'
      );
      expect(shortContainerBadge?.parentElement?.style.height).toBe('28px');
    } finally {
      engine.destroy();
    }
  });
});
