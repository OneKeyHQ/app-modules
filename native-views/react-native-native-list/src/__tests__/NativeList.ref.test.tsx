import React, { createRef } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { Platform } from 'react-native';
import type { NativeListRef } from '../NativeList.types';
import type { NativeListSnapshot, RowPatch } from '../models';
import { configureNativeListFonts } from '../fonts';
import { ScrollEdgeEffect } from '../ScrollEdgeEffect';
import { applyRowPatches } from '../transform';

const mockNativeMethods = {
  applySnapshot: jest.fn(),
  applyPatches: jest.fn(),
  reconcileSelection: jest.fn(),
  scrollToKey: jest.fn(),
  scrollToIndex: jest.fn(),
  scrollToOffset: jest.fn(),
  scrollToEnd: jest.fn(),
  setActionAnchorState: jest.fn(),
  setRefreshing: jest.fn(),
};
let mockOnSelectionDelta: (payloadJson: string) => void;
let mockOnReorder: (payloadJson: string) => void;
let mockOnRowAction: (payloadJson: string) => void;
const mockFontRenders = jest.fn();
const mockHasHybridObject = jest.fn(() => false);
const mockCreateHybridObject = jest.fn(() => ({ liveTable: true }));
let mockRenderNativeChildren = false;
let mockWrapNativeCallbacks = false;
let mockDelayFirstNativeRef = false;
let mockDeliverFirstNativeRef: (() => void) | undefined;
const mockWebEngine = {
  setStickyInset: jest.fn(),
  setUserScrollEnabled: jest.fn(),
  currentSnapshot: jest.fn(() => snapshot),
  currentContentHeight: jest.fn(() => 0),
  setFontFamiliesJson: jest.fn(),
  applySnapshot: jest.fn(),
  setVirtualizationEnabled: jest.fn(),
  updateCallbacks: jest.fn(),
  scrollToKey: jest.fn(),
  scrollToIndex: jest.fn(),
  destroy: jest.fn(),
};

jest.mock('react-native', () => {
  const ReactForMock = require('react') as typeof React;
  return {
    Platform: { OS: 'ios', Version: 26 },
    View: ReactForMock.forwardRef((props, ref) =>
      ReactForMock.createElement('div', { ...props, ref })
    ),
  };
});

jest.mock('../web/NativeListWebEngine', () => ({
  NativeListWebEngine: jest.fn(() => mockWebEngine),
}));

jest.mock('../web/NativeListWebAvatarCache', () => ({
  acquireNativeListAvatar: jest.fn(() => jest.fn()),
  canonicalNativeListAvatarUri: jest.fn((uri: string) => uri.trim()),
}));

jest.mock('@onekeyfe/react-native-image', () => ({
  OneKeyImageCache: { preload: jest.fn().mockResolvedValue(true) },
  OneKeyImageCachePolicy: {
    MEMORY: 'memory',
    DISK: 'disk',
    MEMORY_DISK: 'memory-disk',
  },
}));

jest.mock('react-native-nitro-modules', () => ({
  NitroModules: {
    hasHybridObject: mockHasHybridObject,
    createHybridObject: mockCreateHybridObject,
  },
  callback: (value: unknown) =>
    mockWrapNativeCallbacks ? { f: value } : value,
  getHostComponent: () =>
    function MockNativeListHost(props: {
      hybridRef:
        | ((ref: typeof mockNativeMethods) => void)
        | { f: (ref: typeof mockNativeMethods) => void };
      testID?: string;
      fontFamiliesJson: string;
      snapshotJson: string;
      onSelectionDelta: (payloadJson: string) => void;
      onReorder: (payloadJson: string) => void;
      onRowAction: (payloadJson: string) => void;
      children?: React.ReactNode;
    }) {
      mockFontRenders(props);
      mockOnSelectionDelta = props.onSelectionDelta;
      mockOnReorder = props.onReorder;
      mockOnRowAction = props.onRowAction;
      const ReactForMock = require('react') as typeof React;
      const deliveredRef = ReactForMock.useRef(false);
      ReactForMock.useEffect(() => {
        const setRef =
          typeof props.hybridRef === 'function'
            ? props.hybridRef
            : props.hybridRef.f;
        const deliver = () => {
          deliveredRef.current = true;
          setRef(mockNativeMethods);
        };
        if (mockDelayFirstNativeRef && !deliveredRef.current) {
          mockDeliverFirstNativeRef = deliver;
        } else {
          deliver();
        }
      }, [props]);
      return mockRenderNativeChildren
        ? ReactForMock.createElement('native-host', null, props.children)
        : null;
    },
}));

const rows: NativeListSnapshot['rows'] = [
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
    title: 'A',
  },
  {
    type: 'system',
    key: 'a-0',
    sectionKey: 'a',
    variant: 'noMatch',
    message: 'A0',
  },
  {
    type: 'sectionHeader',
    key: 'header-b',
    sectionKey: 'b',
    title: 'B',
  },
  {
    type: 'system',
    key: 'b-0',
    sectionKey: 'b',
    variant: 'end',
    message: 'B0',
  },
];

const snapshot: NativeListSnapshot = {
  schemaVersion: 1,
  generation: 1,
  layout: { kind: 'sectioned' },
  rows,
};

describe('NativeList imperative ref', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRenderNativeChildren = false;
    mockWrapNativeCallbacks = false;
    mockDelayFirstNativeRef = false;
    mockDeliverFirstNativeRef = undefined;
  });

  it('checks the installed binary and discards callbacks after unsubscribe and unmount', async () => {
    const { NativeList, supportsNativeListLiveTable } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    mockWrapNativeCallbacks = true;
    const listener = jest.fn();
    const props = () => mockFontRenders.mock.calls.at(-1)?.[0];
    const list = (
      <NativeList snapshot={snapshot} onScrollInteractionChange={listener} />
    );
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<NativeList snapshot={snapshot} />);
    });
    expect(mockHasHybridObject).not.toHaveBeenCalled();
    await act(async () => renderer.update(list));
    expect(supportsNativeListLiveTable()).toBe(false);
    expect(props().onScrollInteractionChange).toBeUndefined();
    expect(mockCreateHybridObject).not.toHaveBeenCalled();

    mockHasHybridObject.mockReturnValue(true);
    expect(supportsNativeListLiveTable()).toBe(true);
    expect(mockCreateHybridObject).toHaveBeenCalledWith(
      'NativeListCapabilities'
    );
    await act(async () => renderer.update(<NativeList snapshot={snapshot} />));
    expect(props().onScrollInteractionChange).toBeUndefined();
    await act(async () => renderer.update(list));
    const first = props().onScrollInteractionChange.f;
    first(true);
    await act(async () => renderer.update(<NativeList snapshot={snapshot} />));
    expect(props().onScrollInteractionChange).toEqual({ f: undefined });
    await act(async () => renderer.update(list));
    const second = props().onScrollInteractionChange.f;
    first(false);
    second(true);
    second(false);
    await act(async () => renderer.unmount());
    second(true);
    expect(listener.mock.calls).toEqual([[true], [true], [false]]);
    expect(mockCreateHybridObject).toHaveBeenCalledTimes(1);
  });

  it.each([0, 44.2])(
    'keeps the iOS header pending until its first layout reports %s',
    async (height) => {
      const { NativeList } = jest.requireActual(
        '../NativeList'
      ) as typeof import('../NativeList');
      const platform = jest.replaceProperty(Platform, 'OS', 'ios');
      let renderer: TestRenderer.ReactTestRenderer | undefined;
      const currentProps = () => mockFontRenders.mock.calls.at(-1)?.[0];
      const measuredHeights = () =>
        JSON.parse(currentProps()?.containerSlotHeightsJson);
      const reportLayout = (index: number, measuredHeight: number) => {
        const slots = React.Children.toArray(
          currentProps()?.children
        ) as React.ReactElement<{
          onLayout: (event: {
            nativeEvent: { layout: { height: number } };
          }) => void;
        }>[];
        slots[index].props.onLayout({
          nativeEvent: { layout: { height: measuredHeight } },
        });
      };
      try {
        await act(async () => {
          renderer = TestRenderer.create(
            <NativeList snapshot={snapshot} listHeader={<React.Fragment />} />
          );
        });
        expect(measuredHeights()).toEqual([null, 0, 0, 0, 0, 0]);
        await act(async () => reportLayout(2, 17.2));
        expect(measuredHeights()).toEqual([null, 0, 18, 0, 0, 0]);
        await act(async () => reportLayout(0, height));
        expect(measuredHeights()).toEqual([Math.ceil(height), 0, 18, 0, 0, 0]);
      } finally {
        await act(async () => renderer?.unmount());
        platform.restore();
      }
    }
  );

  it.each([0, 44.2])(
    'remeasures an iOS header added after an empty slot measured zero (%s)',
    async (height) => {
      const { NativeList } = jest.requireActual(
        '../NativeList'
      ) as typeof import('../NativeList');
      const platform = jest.replaceProperty(Platform, 'OS', 'ios');
      let renderer: TestRenderer.ReactTestRenderer | undefined;
      const currentProps = () => mockFontRenders.mock.calls.at(-1)?.[0];
      const measuredHeights = () =>
        JSON.parse(currentProps()?.containerSlotHeightsJson);
      const slots = () =>
        React.Children.toArray(currentProps()?.children) as React.ReactElement<{
          onLayout: (event: {
            nativeEvent: { layout: { height: number } };
          }) => void;
        }>[];
      const layoutEvent = (value: number) => ({
        nativeEvent: { layout: { height: value } },
      });
      try {
        await act(async () => {
          renderer = TestRenderer.create(<NativeList snapshot={snapshot} />);
        });
        const emptySlots = slots();
        await act(async () => {
          emptySlots[0].props.onLayout(layoutEvent(0));
          emptySlots[2].props.onLayout(layoutEvent(17.2));
        });
        expect(measuredHeights()).toEqual([0, 0, 18, 0, 0, 0]);
        await act(async () => {
          renderer?.update(
            <NativeList snapshot={snapshot} listHeader={<React.Fragment />} />
          );
        });
        const firstHeaderSlots = slots();
        expect(measuredHeights()).toEqual([null, 0, 18, 0, 0, 0]);
        expect(firstHeaderSlots[0].key).not.toBe(emptySlots[0].key);
        expect(firstHeaderSlots.slice(1).map((slot) => slot.key)).toEqual(
          emptySlots.slice(1).map((slot) => slot.key)
        );
        await act(async () => emptySlots[0].props.onLayout(layoutEvent(0)));
        expect(measuredHeights()).toEqual([null, 0, 18, 0, 0, 0]);
        await act(async () =>
          firstHeaderSlots[0].props.onLayout(layoutEvent(height))
        );
        expect(measuredHeights()).toEqual([Math.ceil(height), 0, 18, 0, 0, 0]);
        await act(async () => {
          renderer?.update(
            <NativeList
              snapshot={snapshot}
              listHeader={<React.Fragment>new</React.Fragment>}
            />
          );
        });
        expect(slots()[0].key).toBe(firstHeaderSlots[0].key);
        expect(measuredHeights()).toEqual([Math.ceil(height), 0, 18, 0, 0, 0]);
        await act(async () => {
          renderer?.update(<NativeList snapshot={snapshot} />);
        });
        const removedSlots = slots();
        expect(measuredHeights()).toEqual([0, 0, 18, 0, 0, 0]);
        expect(removedSlots[0].key).not.toBe(firstHeaderSlots[0].key);
        await act(async () => {
          renderer?.update(
            <NativeList snapshot={snapshot} listHeader={<React.Fragment />} />
          );
        });
        expect(slots()[0].key).not.toBe(removedSlots[0].key);
        expect(measuredHeights()).toEqual([null, 0, 18, 0, 0, 0]);
        await act(async () => {
          firstHeaderSlots[0].props.onLayout(layoutEvent(65));
          removedSlots[0].props.onLayout(layoutEvent(0));
        });
        expect(measuredHeights()).toEqual([null, 0, 18, 0, 0, 0]);
        await act(async () => slots()[0].props.onLayout(layoutEvent(height)));
        expect(measuredHeights()).toEqual([Math.ceil(height), 0, 18, 0, 0, 0]);
      } finally {
        await act(async () => renderer?.unmount());
        platform.restore();
      }
    }
  );

  it.each([
    { platform: 'android' as const, header: true },
    { platform: 'ios' as const, header: false },
  ])(
    'keeps numeric initial slot heights on $platform with header=$header',
    async ({ platform: os, header }) => {
      const { NativeList } = jest.requireActual(
        '../NativeList'
      ) as typeof import('../NativeList');
      const platform = jest.replaceProperty(Platform, 'OS', os);
      let renderer: TestRenderer.ReactTestRenderer | undefined;
      try {
        await act(async () => {
          renderer = TestRenderer.create(
            <NativeList
              snapshot={snapshot}
              listHeader={header ? <React.Fragment /> : undefined}
            />
          );
        });
        expect(
          JSON.parse(
            mockFontRenders.mock.calls.at(-1)?.[0].containerSlotHeightsJson
          )
        ).toEqual([0, 0, 0, 0, 0, 0]);
      } finally {
        await act(async () => renderer?.unmount());
        platform.restore();
      }
    }
  );

  it('presents all accepted row values when the first host binds before a later single-row patch', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const input: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: ['a', 'b', 'c'].map((key) => ({
        type: 'identity' as const,
        key,
        title: key,
        leading: { kind: 'icon' as const, name: 'coin' },
        subtitle: '--',
        trailing: [
          { kind: 'valuePair' as const, primary: '--', secondary: '--' },
        ],
      })),
    };
    let nativeSnapshot = input;
    mockNativeMethods.applySnapshot.mockImplementation((json: string) => {
      nativeSnapshot = JSON.parse(json) as NativeListSnapshot;
    });
    mockNativeMethods.applyPatches.mockImplementation((json: string) => {
      nativeSnapshot = applyRowPatches(
        nativeSnapshot,
        JSON.parse(json) as RowPatch[]
      );
    });
    mockDelayFirstNativeRef = true;
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList
            ref={ref}
            snapshot={input}
            listStructureToggle={<React.Fragment />}
          />
        );
      });
      nativeSnapshot = JSON.parse(
        mockFontRenders.mock.calls.at(-1)?.[0].snapshotJson as string
      ) as NativeListSnapshot;
      const quote = (key: string, price: string): RowPatch => ({
        type: 'identity',
        key,
        changes: {
          subtitle: price,
          trailing: [{ kind: 'valuePair', primary: '10', secondary: price }],
        },
      });
      act(() =>
        ref.current?.applyPatches([
          quote('a', '$1'),
          quote('b', '$2'),
          quote('c', '$3'),
        ])
      );
      act(() => ref.current?.applyPatches([quote('b', '$5')]));
      const toggleSlot = React.Children.toArray(
        mockFontRenders.mock.calls.at(-1)?.[0].children
      )[5] as React.ReactElement<{ children: React.ReactNode }>;
      const measurementView = React.Children.only(
        toggleSlot.props.children
      ) as React.ReactElement<{
        onLayout: (event: {
          nativeEvent: { layout: { height: number } };
        }) => void;
      }>;
      await act(async () =>
        measurementView.props.onLayout({
          nativeEvent: { layout: { height: 40 } },
        })
      );
      await act(async () =>
        renderer?.update(
          <NativeList
            ref={ref}
            snapshot={{ ...input }}
            listStructureToggle={<React.Fragment />}
          />
        )
      );
      expect(mockDeliverFirstNativeRef).toEqual(expect.any(Function));
      act(() => mockDeliverFirstNativeRef?.());
      const snapshotsOnBind = mockNativeMethods.applySnapshot.mock.calls.length;
      const patchesOnBind = mockNativeMethods.applyPatches.mock.calls.length;
      act(() => mockDeliverFirstNativeRef?.());
      expect(mockNativeMethods.applySnapshot).toHaveBeenCalledTimes(
        snapshotsOnBind
      );
      act(() => ref.current?.applyPatches([quote('a', '$4')]));
      expect(mockNativeMethods.applySnapshot).toHaveBeenCalledTimes(
        snapshotsOnBind
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(
        patchesOnBind + 1
      );
      expect(nativeSnapshot.rows).toMatchObject([
        { key: 'a', subtitle: '$4', trailing: [{ secondary: '$4' }] },
        { key: 'b', subtitle: '$5', trailing: [{ secondary: '$5' }] },
        { key: 'c', subtitle: '$3', trailing: [{ secondary: '$3' }] },
      ]);
      const latestSnapshot = nativeSnapshot;
      const replacementHost = {
        ...mockNativeMethods,
        applySnapshot: jest.fn((json: string) => {
          nativeSnapshot = JSON.parse(json) as NativeListSnapshot;
        }),
      };
      const bind = mockFontRenders.mock.calls.at(-1)?.[0].hybridRef as (
        host: typeof mockNativeMethods
      ) => void;
      nativeSnapshot = input;
      act(() => bind(replacementHost));
      // The same rows, handed over as a new delivery with its own sequence.
      const delivered = (value: NativeListSnapshot) => {
        const { sequence, ...content } = value as NativeListSnapshot & {
          sequence?: number;
        };
        return { sequence, content };
      };
      expect(delivered(nativeSnapshot).content).toEqual(
        delivered(latestSnapshot).content
      );
      expect(delivered(nativeSnapshot).sequence).toBeGreaterThan(
        delivered(latestSnapshot).sequence as number
      );
      act(() => bind(replacementHost));
      expect(replacementHost.applySnapshot).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => renderer?.unmount());
      mockNativeMethods.applySnapshot.mockReset();
      mockNativeMethods.applyPatches.mockReset();
    }
  });

  it.each(['prop', 'imperative'] as const)(
    'retains the latest pre-bind values after a new %s snapshot and rejected updates',
    async (source) => {
      const { NativeList } = jest.requireActual(
        '../NativeList'
      ) as typeof import('../NativeList');
      const ref = createRef<NativeListRef>();
      const input: NativeListSnapshot = {
        schemaVersion: 1,
        generation: 1,
        layout: { kind: 'linear' },
        rows: [
          {
            type: 'identity',
            key: 'wallet',
            title: 'Wallet',
            leading: { kind: 'icon', name: 'wallet' },
            subtitle: '--',
          },
        ],
        selection: { mode: 'multiple', selectedKeys: [] },
      };
      const replacement: NativeListSnapshot = {
        ...input,
        generation: 2,
        rows: input.rows.map((row) => ({ ...row, title: 'Replacement' })),
      };
      let nativeSnapshot = input;
      mockNativeMethods.applySnapshot.mockImplementation((json: string) => {
        nativeSnapshot = JSON.parse(json) as NativeListSnapshot;
      });
      mockNativeMethods.applyPatches.mockImplementation((json: string) => {
        nativeSnapshot = applyRowPatches(
          nativeSnapshot,
          JSON.parse(json) as RowPatch[]
        );
      });
      mockDelayFirstNativeRef = true;
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      let renderer: TestRenderer.ReactTestRenderer | undefined;
      try {
        await act(async () => {
          renderer = TestRenderer.create(
            <NativeList ref={ref} snapshot={input} />
          );
        });
        act(() =>
          ref.current?.applyPatches([
            { type: 'identity', key: 'wallet', changes: { subtitle: 'old' } },
          ])
        );
        if (source === 'prop') {
          await act(async () =>
            renderer?.update(<NativeList ref={ref} snapshot={replacement} />)
          );
        } else {
          act(() => ref.current?.applySnapshot(replacement));
        }
        act(() => {
          ref.current?.applyPatches([
            {
              type: 'identity',
              key: 'wallet',
              changes: { subtitle: 'latest' },
            },
          ]);
          ref.current?.reconcileSelection(['wallet']);
          ref.current?.applyPatches([
            {
              type: 'identity',
              key: 'missing',
              changes: { subtitle: 'invalid' },
            },
          ]);
          ref.current?.applySnapshot({
            ...replacement,
            schemaVersion: 2,
          } as unknown as NativeListSnapshot);
        });
        expect(warning).toHaveBeenCalledTimes(2);
        await act(async () =>
          renderer?.update(
            <NativeList
              ref={ref}
              snapshot={{ ...(source === 'prop' ? replacement : input) }}
              testID="equivalent-pre-bind-render"
            />
          )
        );
        act(() => mockDeliverFirstNativeRef?.());
        expect(nativeSnapshot.generation).toBe(2);
        expect(nativeSnapshot.rows).toMatchObject([
          { key: 'wallet', title: 'Replacement', subtitle: 'latest' },
        ]);
        expect(nativeSnapshot.selection?.selectedKeys).toEqual(['wallet']);
      } finally {
        await act(async () => renderer?.unmount());
        mockNativeMethods.applySnapshot.mockReset();
        mockNativeMethods.applyPatches.mockReset();
        warning.mockRestore();
      }
    }
  );

  it('registers a settlement bridge only while a listener is present', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    mockWrapNativeCallbacks = true;
    const first = jest.fn();
    const second = jest.fn();
    const props = () => mockFontRenders.mock.calls.at(-1)?.[0];
    const payload = JSON.stringify({
      transitionId: 'first',
      status: 'completed',
      settledExpanded: true,
    });
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(<NativeList snapshot={snapshot} />);
    });
    const cleared = props()?.onStructuralTransitionSettled as {
      f: undefined;
    };
    expect(cleared).toEqual({ f: undefined });

    await act(async () =>
      renderer.update(
        <NativeList snapshot={snapshot} onStructuralTransitionSettled={first} />
      )
    );
    const bridge = props()?.onStructuralTransitionSettled as {
      f: (payloadJson: string) => void;
    };
    expect(bridge.f).toEqual(expect.any(Function));
    act(() => bridge.f(payload));
    expect(first).toHaveBeenCalledTimes(1);

    await act(async () =>
      renderer.update(
        <NativeList
          snapshot={snapshot}
          onStructuralTransitionSettled={second}
        />
      )
    );
    expect(props()?.onStructuralTransitionSettled).toBe(bridge);
    act(() => bridge.f(payload));
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    await act(async () => renderer.update(<NativeList snapshot={snapshot} />));
    expect(props()?.onStructuralTransitionSettled).toBe(cleared);
    expect(() => bridge.f('{invalid json')).not.toThrow();
    expect(second).toHaveBeenCalledTimes(1);

    await act(async () =>
      renderer.update(
        <NativeList
          snapshot={snapshot}
          onStructuralTransitionSettled={second}
        />
      )
    );
    expect(props()?.onStructuralTransitionSettled).toBe(bridge);
    expect(second).toHaveBeenCalledTimes(1);
    await act(async () => renderer.unmount());
    mockWrapNativeCallbacks = false;
  });

  it('patches owned selector value rows with an unchanged undefined segment field', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const input: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: Array.from({ length: 1000 }, (_, index) => ({
        type: 'identity' as const,
        key: `token-${index}`,
        title: `T${index}`,
        leading: { kind: 'icon' as const, name: 'CryptoCoinOutline' },
        subtitle: 'Price',
        trailing: [{ kind: 'value' as const, text: '$1.00' }],
      })),
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={input} />
        );
      });
      const callerRow = input.rows[500] as unknown as {
        subtitle: string | number;
      };
      callerRow.subtitle = 123;
      act(() =>
        ref.current?.applyPatches(
          Array.from({ length: 10 }, (_, index) => ({
            type: 'identity' as const,
            key: `token-${index * 10}`,
            changes: {
              subtitle: 'Price',
              subtitleSegments: undefined,
              trailing: [{ kind: 'value' as const, text: '$2.00' }],
            },
          }))
        )
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
      const patchJson = mockNativeMethods.applyPatches.mock
        .calls[0]?.[0] as string;
      expect(JSON.parse(patchJson)[0].changes).toEqual({
        subtitle: 'Price',
        trailing: [{ kind: 'value', text: '$2.00' }],
      });
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('isolates accepted patches from later caller mutations', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const input: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: [
        {
          type: 'identity',
          key: 'token',
          title: 'Token',
          leading: { kind: 'icon', name: 'CryptoCoinOutline' },
          subtitle: 'Price',
          trailing: [{ kind: 'value', text: '$1.00' }],
        },
      ],
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={input} />
        );
      });
      expect(Object.isFrozen(input)).toBe(false);
      const trailing = [{ kind: 'value' as const, text: '$2.00' }];
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'token', changes: { trailing } },
        ])
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
      (trailing[0] as { text: string | number }).text = 123;
      act(() =>
        ref.current?.applyPatches([
          {
            type: 'identity',
            key: 'token',
            changes: { subtitle: 'New price' },
          },
        ])
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(2);
      expect(
        JSON.parse(mockNativeMethods.applyPatches.mock.calls[1][0])
      ).toMatchObject([{ key: 'token', changes: { subtitle: 'New price' } }]);
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('does not freeze or retain caller selection arrays on an unowned fallback', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const input: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      selection: { mode: 'multiple', selectedKeys: [] },
      rows: [
        {
          type: 'identity',
          key: 'wallet',
          title: 'Wallet',
          leading: { kind: 'icon', name: 'WalletOutline' },
        },
      ],
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={input} />
        );
      });
      const selectedKeys = ['wallet'];
      ref.current?.reconcileSelection(selectedKeys);
      selectedKeys.push('missing');
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'wallet', changes: { subtitle: 'One' } },
        ])
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
      expect(Object.isFrozen(selectedKeys)).toBe(false);
      selectedKeys.push('still mutable');
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'wallet', changes: { title: 'Updated' } },
        ])
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('rejects unsafe cross-row patches without dispatch or partial acceptance', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const input: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'sectioned' },
      selection: { mode: 'multiple', selectedKeys: ['item'] },
      rows: [
        {
          type: 'sectionHeader',
          key: 'header-a',
          sectionKey: 'a',
          title: 'A',
          indexTitle: 'A',
        },
        {
          type: 'identity',
          key: 'item',
          sectionKey: 'a',
          title: 'Item',
          leading: { kind: 'icon', name: 'CryptoCoinOutline' },
        },
        {
          type: 'sectionHeader',
          key: 'header-b',
          sectionKey: 'b',
          title: 'B',
          indexTitle: 'B',
        },
      ],
    };
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={input} />
        );
      });
      act(() =>
        ref.current?.applyPatches([
          {
            type: 'sectionHeader',
            key: 'header-b',
            changes: { indexTitle: 'A' },
          } as unknown as RowPatch,
        ])
      );
      act(() =>
        ref.current?.applyPatches([
          {
            type: 'identity',
            key: 'item',
            changes: { groupId: 'group' },
          } as unknown as RowPatch,
        ])
      );
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'item', changes: { disabled: true } },
        ])
      );
      expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'item', changes: { subtitle: 'Valid' } },
        ])
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
    } finally {
      await act(async () => renderer?.unmount());
      warning.mockRestore();
    }
  });

  it('validates the captured accessor value used by the native snapshot', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    let reads = 0;
    const token = {
      type: 'identity' as const,
      key: 'accessor-token',
      title: 'Token',
      leading: { kind: 'icon' as const, name: 'CryptoCoinOutline' },
    };
    Object.defineProperty(token, 'subtitle', {
      enumerable: true,
      get: () => (reads++ === 0 ? 'Price' : 123),
    });
    const input: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: [token],
    };
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={input} />
        );
      });
      const initialJson = mockFontRenders.mock.calls.at(-1)?.[0].snapshotJson;
      expect(JSON.parse(initialJson).rows[0].subtitle).toBe('Price');
      expect(reads).toBe(1);

      let patchReads = 0;
      const changes = Object.defineProperty({}, 'subtitle', {
        enumerable: true,
        get: () => (patchReads++ === 0 ? 'Updated' : 123),
      }) as { subtitle: string };
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'accessor-token', changes },
        ])
      );
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
      expect(
        JSON.parse(mockNativeMethods.applyPatches.mock.calls[0][0])[0].changes
          .subtitle
      ).toBe('Updated');
      expect(patchReads).toBe(1);

      mockNativeMethods.applyPatches.mockClear();
      const throwing = Object.defineProperty({}, 'subtitle', {
        enumerable: true,
        get: () => {
          throw new Error('private payload');
        },
      }) as { subtitle: string };
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        act(() =>
          ref.current?.applyPatches([
            { type: 'identity', key: 'accessor-token', changes: throwing },
          ])
        );
        expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
        expect(JSON.stringify(warning.mock.calls)).not.toContain(
          'private payload'
        );
      } finally {
        warning.mockRestore();
      }
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it.each(['ios', 'android'])(
    'contains rejected production input on %s and keeps normalized native updates',
    async (platform) => {
      const environment = globalThis as typeof globalThis & {
        __DEV__: boolean;
      };
      const development = environment.__DEV__;
      const native = jest.requireMock('react-native') as {
        Platform: { OS: string };
      };
      const previousPlatform = native.Platform.OS;
      const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
      environment.__DEV__ = false;
      native.Platform.OS = platform;
      const { NativeList } = jest.requireActual(
        '../NativeList'
      ) as typeof import('../NativeList');
      const ref = createRef<NativeListRef>();
      const key = ` ${'k'.repeat(257)} `;
      const valid: NativeListSnapshot = {
        schemaVersion: 1,
        generation: 1,
        layout: { kind: 'linear' },
        rows: [
          {
            type: 'identity',
            key,
            title: 'T'.repeat(4097),
            leading: {
              kind: 'token',
              fallbackText: 'T',
              image: { uri: '', width: 32, height: 32 },
            },
            style: { title: { token: '$bodySm' } },
          },
        ],
      };
      const invalid = { ...valid, rows: [valid.rows[0], valid.rows[0]] };
      let renderer: TestRenderer.ReactTestRenderer | undefined;
      try {
        await act(async () => {
          renderer = TestRenderer.create(
            <NativeList ref={ref} snapshot={invalid} testID="validation-mode" />
          );
        });
        const latestSnapshot = () =>
          JSON.parse(
            mockFontRenders.mock.calls
              .filter(([props]) => props.testID === 'validation-mode')
              .slice(-1)[0][0].snapshotJson
          ) as NativeListSnapshot;
        expect(latestSnapshot().rows).toEqual([]);
        await act(async () => {
          renderer?.update(
            <NativeList ref={ref} snapshot={valid} testID="validation-mode" />
          );
        });
        expect(latestSnapshot().rows[0]).toMatchObject({
          key,
          style: { title: { fontSize: 12, lineHeight: 16 } },
          leading: { fallbackText: 'T' },
        });
        const acceptedJson = JSON.stringify(latestSnapshot());
        await act(async () => {
          renderer?.update(
            <NativeList ref={ref} snapshot={invalid} testID="validation-mode" />
          );
        });
        expect(JSON.stringify(latestSnapshot())).toBe(acceptedJson);
        expect(() =>
          ref.current?.applyPatches([
            {
              type: 'identity',
              key: 'missing-sensitive-key',
              changes: { title: 'Rejected' },
            },
          ])
        ).not.toThrow();
        expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
        ref.current?.applyPatches([
          {
            type: 'identity',
            key,
            changes: { style: { title: { token: '$bodyLg' } } },
          },
        ]);
        expect(
          JSON.parse(mockNativeMethods.applyPatches.mock.calls[0][0])
        ).toMatchObject([
          {
            key,
            changes: { style: { title: { fontSize: 16, lineHeight: 24 } } },
          },
        ]);
        expect(JSON.stringify(warning.mock.calls)).not.toContain(
          'missing-sensitive-key'
        );
      } finally {
        await act(async () => renderer?.unmount());
        environment.__DEV__ = development;
        native.Platform.OS = previousPlatform;
        warning.mockRestore();
      }
    }
  );

  it('forwards either edge style and disables it when cleared', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    let renderer: TestRenderer.ReactTestRenderer;
    const renderList = (effect?: ScrollEdgeEffect) => (
      <NativeList
        snapshot={snapshot}
        topOverlay={<React.Fragment />}
        topScrollEdgeEffect={effect}
      />
    );
    await act(async () => {
      renderer = TestRenderer.create(renderList(ScrollEdgeEffect.Hard));
    });
    expect(mockFontRenders.mock.calls.at(-1)?.[0].topScrollEdgeEffect).toBe(
      'hard'
    );
    await act(async () => renderer.update(renderList(ScrollEdgeEffect.Soft)));
    expect(mockFontRenders.mock.calls.at(-1)?.[0].topScrollEdgeEffect).toBe(
      'soft'
    );
    await act(async () => renderer.update(renderList()));
    expect(mockFontRenders.mock.calls.at(-1)?.[0].topScrollEdgeEffect).toBe(
      'none'
    );
    await act(async () => renderer.unmount());
  });

  it('keeps all start-column slot roots inside snapshot padding with a sidecar', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const padded: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: {
        kind: 'linear',
        contentPadding: 9,
        contentPaddingHorizontal: 12,
      },
      rows: [],
      disclosure: { expanded: false },
    };
    const renderList = (next: NativeListSnapshot) => (
      <NativeList
        testID="padded-sidecar-slots"
        snapshot={next}
        listHeader={<React.Fragment />}
        listEmpty={<React.Fragment />}
        listFooter={<React.Fragment />}
        listSidecar={<React.Fragment />}
        listExpandedContent={<React.Fragment />}
        listStructureToggle={<React.Fragment />}
        sidecarLayout={{ width: 400, gap: 24, maxContentWidth: 1140 }}
      />
    );
    const currentProps = () =>
      mockFontRenders.mock.calls
        .filter(([props]) => props.testID === 'padded-sidecar-slots')
        .at(-1)?.[0];
    const slots = () =>
      React.Children.toArray(currentProps()?.children) as React.ReactElement<{
        style: { start: number; end?: number; width?: number };
      }>[];
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(renderList(padded));
      });
      const assertInsets = (base: number, padding: number) => {
        for (const index of [0, 1, 2, 4, 5]) {
          expect(slots()[index].props.style.start).toBe(base + padding);
          expect(slots()[index].props.style.end).toBe(base + padding + 424);
        }
        expect(slots()[3].props.style).toEqual(
          expect.objectContaining({ start: 0, end: undefined, width: 400 })
        );
      };
      await act(async () =>
        currentProps()?.onLayout({ nativeEvent: { layout: { width: 800 } } })
      );
      assertInsets(0, 12);
      await act(async () =>
        currentProps()?.onLayout({ nativeEvent: { layout: { width: 1400 } } })
      );
      assertInsets(130, 12);
      await act(async () =>
        renderer.update(
          renderList({
            ...padded,
            layout: { kind: 'linear', contentPadding: 9 },
          })
        )
      );
      assertInsets(130, 9);
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('waits for newly mounted disclosure slots before sending only the latest structural command', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const settled = jest.fn();
    const ref = createRef<NativeListRef>();
    const base: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: [],
      disclosure: { expanded: false, expandedTrailingInset: 20 },
    };
    const command = (id: string): NativeListSnapshot => ({
      ...base,
      rows: [
        {
          type: 'identity',
          key: id,
          title: id,
          leading: { kind: 'icon', name: 'coin' },
        },
      ],
      disclosure: { expanded: true, expandedTrailingInset: 20 },
      selection: { mode: 'multiple', selectedKeys: [] },
      structuralTransition: { id },
    });
    const renderList = (next: NativeListSnapshot, withContent: boolean) => (
      <NativeList
        ref={ref}
        testID="disclosure-measurement"
        snapshot={next}
        listExpandedContent={withContent ? <React.Fragment /> : undefined}
        listStructureToggle={<React.Fragment />}
        onStructuralTransitionSettled={settled}
      />
    );
    const currentProps = () =>
      mockFontRenders.mock.calls
        .filter(([props]) => props.testID === 'disclosure-measurement')
        .at(-1)?.[0];
    const currentId = () =>
      (JSON.parse(currentProps()?.snapshotJson ?? '{}') as NativeListSnapshot)
        .structuralTransition?.id;
    const measure = async (index: number, height: number) => {
      const slots = React.Children.toArray(currentProps()?.children) as Array<{
        props: {
          children?: React.ReactNode;
          onLayout: (event: {
            nativeEvent: { layout: { height: number } };
          }) => void;
        };
      }>;
      const measurementView =
        index >= 4
          ? (React.Children.only(
              slots[index].props.children
            ) as (typeof slots)[number])
          : slots[index];
      await act(async () =>
        measurementView.props.onLayout({ nativeEvent: { layout: { height } } })
      );
    };
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(renderList(base, false));
    });
    await act(async () => renderer.update(renderList(command('old'), true)));
    expect(currentId()).toBeUndefined();
    act(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'old', changes: { title: 'old quote' } },
      ])
    );
    expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
    const latestCommand = command('latest');
    await act(async () => renderer.update(renderList(latestCommand, true)));
    act(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'latest', changes: { title: 'latest quote' } },
      ])
    );
    act(() => ref.current?.reconcileSelection(['latest']));
    expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
    expect(mockNativeMethods.reconcileSelection).not.toHaveBeenCalled();
    await measure(4, 0);
    expect(currentId()).toBeUndefined();
    await measure(5, 48);
    expect(currentId()).toBe('latest');
    expect(
      (JSON.parse(currentProps()?.snapshotJson) as NativeListSnapshot).rows[0]
    ).toMatchObject({ key: 'latest', title: 'latest quote' });
    expect(
      (JSON.parse(currentProps()?.snapshotJson) as NativeListSnapshot).selection
        ?.selectedKeys
    ).toEqual(['latest']);
    const committedJson = currentProps()?.snapshotJson;
    act(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'latest', changes: { title: 'newer quote' } },
      ])
    );
    expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
    await measure(2, 72);
    expect(currentProps()?.snapshotJson).toBe(committedJson);
    expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
    await act(async () => renderer.update(renderList(latestCommand, false)));
    expect(currentProps()?.snapshotJson).toBe(committedJson);
    expect(JSON.parse(currentProps()?.containerSlotHeightsJson)).toEqual([
      0, 0, 72, 0, 0, 48,
    ]);
    await act(async () =>
      currentProps()?.onStructuralTransitionSettled?.(
        JSON.stringify({
          transitionId: 'latest',
          status: 'completed',
          settledExpanded: true,
        })
      )
    );
    expect(settled).toHaveBeenCalledWith({
      transitionId: 'latest',
      status: 'completed',
      settledExpanded: true,
    });
    await act(async () => renderer.unmount());
  });

  it('keeps native slot roots stable when expanded content unmounts after settlement', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    mockRenderNativeChildren = true;
    const base: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: [],
      disclosure: { expanded: false, expandedTrailingInset: 20 },
    };
    const expanded: NativeListSnapshot = {
      ...base,
      disclosure: { expanded: true, expandedTrailingInset: 20 },
      structuralTransition: { id: 'expand' },
    };
    const collapsed: NativeListSnapshot = {
      ...base,
      structuralTransition: { id: 'collapse' },
    };
    const reexpanded: NativeListSnapshot = {
      ...expanded,
      structuralTransition: { id: 'reexpand' },
    };
    const toggleMount = jest.fn();
    const toggleUnmount = jest.fn();
    const ToggleProbe = () => {
      React.useEffect(() => {
        toggleMount();
        return () => toggleUnmount();
      }, []);
      return null;
    };
    const toggle = <ToggleProbe />;
    const content = <React.Fragment />;
    const renderList = (
      next: NativeListSnapshot,
      expandedContent?: React.ReactNode
    ) => (
      <NativeList
        testID="stable-disclosure-slots"
        snapshot={next}
        listExpandedContent={expandedContent}
        listStructureToggle={toggle}
      />
    );
    const currentProps = () =>
      mockFontRenders.mock.calls
        .filter(([props]) => props.testID === 'stable-disclosure-slots')
        .at(-1)?.[0];
    const currentId = () =>
      (JSON.parse(currentProps()?.snapshotJson ?? '{}') as NativeListSnapshot)
        .structuralTransition?.id;
    let renderer!: TestRenderer.ReactTestRenderer;
    const outerSlots = () =>
      renderer.root
        .findAllByType('div')
        .filter(
          (node) =>
            node.props.style?.position === 'absolute' &&
            node.props.style?.top === 0
        );
    const measureInner = async (index: number, height: number) => {
      const inner = outerSlots()[index].children[0];
      if (!inner || typeof inner === 'string')
        throw new Error('Disclosure slot measurement view is missing');
      await act(async () =>
        inner.props.onLayout({ nativeEvent: { layout: { height } } })
      );
      return inner.props.onLayout as (event: {
        nativeEvent: { layout: { height: number } };
      }) => void;
    };
    try {
      await act(async () => {
        renderer = TestRenderer.create(renderList(base));
      });
      const initialSlots = outerSlots();
      expect(initialSlots).toHaveLength(6);
      const expandedRoot = initialSlots[4];
      const toggleRoot = initialSlots[5];
      expect(toggleMount).toHaveBeenCalledTimes(1);

      await act(async () => renderer.update(renderList(expanded, content)));
      expect(outerSlots()[4] === expandedRoot).toBe(true);
      expect(outerSlots()[5] === toggleRoot).toBe(true);
      expect(toggleUnmount).not.toHaveBeenCalled();
      expect(currentId()).toBeUndefined();
      const staleExpandedLayout = await measureInner(4, 0);
      await measureInner(5, 48);
      expect(currentId()).toBe('expand');

      await act(async () => renderer.update(renderList(collapsed, content)));
      expect(currentId()).toBe('collapse');
      await act(async () => renderer.update(renderList(collapsed)));
      expect(outerSlots()[4] === expandedRoot).toBe(true);
      expect(outerSlots()[5] === toggleRoot).toBe(true);
      expect(toggleMount).toHaveBeenCalledTimes(1);
      expect(toggleUnmount).not.toHaveBeenCalled();

      await act(async () => renderer.update(renderList(reexpanded, content)));
      expect(currentId()).toBe('collapse');
      await measureInner(4, 0);
      expect(currentId()).toBe('reexpand');
      await act(async () =>
        staleExpandedLayout({ nativeEvent: { layout: { height: 777 } } })
      );
      expect(JSON.parse(currentProps()?.containerSlotHeightsJson)[4]).toBe(0);
    } finally {
      await act(async () => renderer?.unmount());
      mockRenderNativeChildren = false;
    }
  });

  it('revalidates slot and sidecar props without replaying an owned snapshot', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const ref = createRef<NativeListRef>();
    const linear: NativeListSnapshot = {
      schemaVersion: 1,
      generation: 1,
      layout: { kind: 'linear' },
      rows: [
        {
          type: 'identity',
          key: 'asset',
          title: 'Asset',
          leading: { kind: 'icon', name: 'coin' },
        },
      ],
    };
    const renderList = (
      sidecar?: React.ReactNode,
      layout?: { width: number; gap: number; maxContentWidth: number }
    ) => (
      <NativeList
        ref={ref}
        testID="slot-revalidation"
        snapshot={linear}
        listSidecar={sidecar}
        sidecarLayout={layout}
      />
    );
    const currentProps = () =>
      mockFontRenders.mock.calls
        .filter(([props]) => props.testID === 'slot-revalidation')
        .at(-1)?.[0];
    let renderer: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(renderList());
      });
      const originalJson = currentProps()?.snapshotJson;
      act(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'asset', changes: { title: 'Updated' } },
        ])
      );
      await act(async () => renderer.update(renderList(<React.Fragment />)));
      expect(warning).toHaveBeenCalledWith(
        expect.stringContaining('NativeList rejected invalid input')
      );
      expect(currentProps()?.snapshotJson).toBe(originalJson);
      const warningCount = warning.mock.calls.length;
      await act(async () =>
        renderer.update(
          renderList(undefined, {
            width: 300,
            gap: 8,
            maxContentWidth: 500,
          })
        )
      );
      expect(warning.mock.calls.length).toBeGreaterThan(warningCount);
      expect(currentProps()?.snapshotJson).toBe(originalJson);
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
      await act(async () => renderer.unmount());
    } finally {
      warning.mockRestore();
    }
  });

  it('updates both mounted lists from the runtime store without replaying snapshots', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const first = createRef<NativeListRef>();
    let renderer: TestRenderer.ReactTestRenderer;
    await act(async () => {
      configureNativeListFonts({ regular: 'First' });
      renderer = TestRenderer.create(
        <>
          <NativeList ref={first} testID="font-first" snapshot={snapshot} />
          <NativeList testID="font-second" snapshot={snapshot} />
        </>
      );
    });
    const latest = (id: string) =>
      mockFontRenders.mock.calls
        .map(([props]) => props)
        .filter((props) => props.testID === id)
        .at(-1);
    const originalSnapshot = latest('font-first').snapshotJson;
    expect(latest('font-first').fontFamiliesJson).toBe('{"regular":"First"}');
    expect(latest('font-second').fontFamiliesJson).toBe('{"regular":"First"}');
    act(() =>
      first.current?.applyPatches([
        { key: 'a-0', type: 'system', changes: { message: 'Patched' } },
      ])
    );
    mockNativeMethods.applySnapshot.mockClear();
    await act(async () => configureNativeListFonts({ bold: 'Changed' }));
    expect(latest('font-first').fontFamiliesJson).toBe('{"bold":"Changed"}');
    expect(latest('font-second').fontFamiliesJson).toBe('{"bold":"Changed"}');
    expect(latest('font-first').snapshotJson).toBe(originalSnapshot);
    expect(mockNativeMethods.applySnapshot).not.toHaveBeenCalled();
    expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
    const renders = mockFontRenders.mock.calls.length;
    await act(async () => configureNativeListFonts({ bold: 'Changed' }));
    expect(mockFontRenders).toHaveBeenCalledTimes(renders);
    await act(async () => renderer!.unmount());
    const unmountedRenders = mockFontRenders.mock.calls.length;
    await act(async () => configureNativeListFonts({}));
    expect(mockFontRenders).toHaveBeenCalledTimes(unmountedRenders);
  });

  it.each([true, false])(
    'consumes native container refresh separately from row actions (refresh callback: %s)',
    async (hasRefreshCallback) => {
      const { NativeList } = jest.requireActual(
        '../NativeList'
      ) as typeof import('../NativeList');
      const onRefresh = jest.fn();
      const onRowAction = jest.fn();
      await act(async () => {
        TestRenderer.create(
          <NativeList
            snapshot={snapshot}
            onRefresh={hasRefreshCallback ? onRefresh : undefined}
            onRowAction={onRowAction}
          />
        );
      });
      act(() => mockOnRowAction('{"actionKey":"nativeList.refresh"}'));
      expect(onRefresh).toHaveBeenCalledTimes(hasRefreshCallback ? 1 : 0);
      expect(onRowAction).not.toHaveBeenCalled();

      const rowAction = { rowKey: 'a-0', actionKey: 'nativeList.refresh' };
      act(() => mockOnRowAction(JSON.stringify(rowAction)));
      expect(onRowAction).toHaveBeenCalledWith(rowAction);
      expect(onRefresh).toHaveBeenCalledTimes(hasRefreshCallback ? 1 : 0);
    }
  );

  it('dispatches initial position and every RN-compatible scroll API', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    await act(async () => {
      TestRenderer.create(
        <NativeList
          ref={ref}
          snapshot={snapshot}
          initialScrollIndex={2}
          initialScrollViewPosition={0.5}
          initialScrollViewOffset={8}
        />
      );
    });

    expect(mockNativeMethods.scrollToIndex).toHaveBeenCalledWith(
      2,
      false,
      'start',
      0.5,
      8
    );

    act(() => {
      ref.current?.applySnapshot({ ...snapshot, generation: 2 });
      ref.current?.applyPatches([
        { key: 'a-0', type: 'system', changes: { message: 'Updated' } },
      ]);
      ref.current?.reconcileSelection(['a-0']);
      ref.current?.scrollToIndex(2, false, 'end');
      ref.current?.scrollToIndex({ index: 2, viewPosition: 0.25 });
      ref.current?.scrollToKey('b-0', false, 'center');
      ref.current?.scrollToKey({
        key: 'a-0',
        viewPosition: 0.75,
        viewOffset: 4,
      });
      ref.current?.scrollToItem({ item: rows[2], viewOffset: 12 });
      ref.current?.scrollToOffset({ offset: 320, animated: false });
      ref.current?.scrollToEnd({ animated: false });
      ref.current?.scrollToLocation({ sectionIndex: 1, itemIndex: 0 });
      ref.current?.setActionAnchorState({
        token: 'list:1:1:1',
        open: true,
      });
      ref.current?.setRefreshing(true);
    });

    expect(mockNativeMethods.applySnapshot).toHaveBeenCalledTimes(1);
    expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
    expect(mockNativeMethods.reconcileSelection).toHaveBeenCalledWith(
      '["a-0"]'
    );

    expect(mockNativeMethods.scrollToIndex).toHaveBeenNthCalledWith(
      2,
      2,
      false,
      'end',
      1,
      0
    );
    expect(mockNativeMethods.scrollToIndex).toHaveBeenNthCalledWith(
      3,
      2,
      true,
      'start',
      0.25,
      0
    );
    expect(mockNativeMethods.scrollToKey).toHaveBeenCalledWith(
      'b-0',
      false,
      'center',
      0.5,
      0
    );
    expect(mockNativeMethods.scrollToKey).toHaveBeenCalledWith(
      'a-0',
      true,
      'start',
      0.75,
      4
    );
    expect(mockNativeMethods.scrollToKey).toHaveBeenCalledWith(
      'a-0',
      true,
      'start',
      0,
      12
    );
    expect(mockNativeMethods.scrollToOffset).toHaveBeenCalledWith(320, false);
    expect(mockNativeMethods.scrollToEnd).toHaveBeenCalledWith(false);
    expect(mockNativeMethods.scrollToIndex).toHaveBeenNthCalledWith(
      4,
      4,
      true,
      'start',
      0,
      0
    );
    expect(mockNativeMethods.setRefreshing).toHaveBeenCalledWith(true);
    expect(mockNativeMethods.setActionAnchorState).toHaveBeenCalledWith(
      '{"token":"list:1:1:1","open":true}'
    );
  });

  it('reports invalid index and location requests', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const onScrollToIndexFailed = jest.fn();
    const ref = createRef<NativeListRef>();
    await act(async () => {
      TestRenderer.create(
        <NativeList
          ref={ref}
          snapshot={snapshot}
          onScrollToIndexFailed={onScrollToIndexFailed}
        />
      );
    });

    act(() => {
      ref.current?.scrollToIndex({ index: 99 });
      ref.current?.scrollToLocation({ sectionIndex: 9, itemIndex: 0 });
      ref.current?.scrollToLocation({ sectionIndex: 1, itemIndex: 1 });
      ref.current?.scrollToItem({
        item: { ...rows[2], key: 'missing' },
      });
    });

    expect(onScrollToIndexFailed).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ index: 99, reason: 'index-out-of-range' })
    );
    expect(onScrollToIndexFailed).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ reason: 'section-out-of-range' })
    );
    expect(onScrollToIndexFailed).toHaveBeenNthCalledWith(
      3,
      expect.objectContaining({ reason: 'item-out-of-range' })
    );
    expect(onScrollToIndexFailed).toHaveBeenNthCalledWith(
      4,
      expect.objectContaining({ reason: 'item-not-found' })
    );
  });

  it.each(['native', 'web'])(
    '%s scrolls to the moved item by key before the reordered snapshot is echoed',
    async (platform) => {
      const { NativeList } = jest.requireActual(
        platform === 'native' ? '../NativeList' : '../NativeList.web'
      ) as typeof import('../NativeList');
      const ref = createRef<NativeListRef>();
      const reorderRows: NativeListSnapshot['rows'] = ['a', 'b', 'c'].map(
        (key) => ({
          type: 'identity',
          key,
          title: key,
          leading: { kind: 'icon', name: 'wallet' },
          draggable: true,
        })
      );
      const onReorder = jest.fn(() => {
        ref.current?.scrollToItem({
          item: reorderRows[0],
          animated: false,
          viewPosition: 0.5,
          viewOffset: 12,
        });
      });
      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList
            ref={ref}
            snapshot={{
              ...snapshot,
              layout: { kind: 'linear' },
              capabilities: { reorderable: true },
              rows: reorderRows,
            }}
            onReorder={onReorder}
          />,
          { createNodeMock: () => ({ style: {} }) }
        );
      });
      const event = { key: 'a', fromIndex: 0, toIndex: 2 };
      if (platform === 'native') mockOnReorder(JSON.stringify(event));
      else {
        const { NativeListWebEngine } = jest.requireMock(
          '../web/NativeListWebEngine'
        ) as { NativeListWebEngine: jest.Mock };
        NativeListWebEngine.mock.calls[0][2].onReorder(event);
      }
      expect(onReorder).toHaveBeenCalledTimes(1);
      const methods = platform === 'native' ? mockNativeMethods : mockWebEngine;
      expect(methods.scrollToIndex).not.toHaveBeenCalled();
      if (platform === 'native')
        expect(methods.scrollToKey).toHaveBeenCalledWith(
          'a',
          false,
          'start',
          0.5,
          12
        );
      else
        expect(methods.scrollToKey).toHaveBeenCalledWith('a', {
          animated: false,
          alignment: 'start',
          viewPosition: 0.5,
          viewOffset: 12,
        });
      await act(async () => renderer.unmount());
    }
  );

  it('applies an initial stable key only once', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <NativeList
          ref={ref}
          snapshot={snapshot}
          initialScrollKey="b-0"
          initialScrollViewOffset={16}
        />
      );
    });
    expect(mockNativeMethods.scrollToKey).toHaveBeenCalledTimes(1);
    expect(mockNativeMethods.scrollToKey).toHaveBeenCalledWith(
      'b-0',
      false,
      'start',
      0,
      16
    );

    await act(async () => {
      renderer.update(
        <NativeList
          ref={ref}
          snapshot={{ ...snapshot, generation: 2 }}
          initialScrollKey="b-0"
          initialScrollViewOffset={16}
        />
      );
    });
    expect(mockNativeMethods.scrollToKey).toHaveBeenCalledTimes(1);
  });

  it('rejects invalid merged patches before dispatch and keeps the last valid snapshot', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    await act(async () => {
      TestRenderer.create(<NativeList ref={ref} snapshot={snapshot} />);
    });
    const selectedSnapshot: NativeListSnapshot = {
      ...snapshot,
      rows: [
        {
          type: 'identity',
          key: 'wallet',
          title: 'Wallet',
          leading: { kind: 'icon', name: 'wallet' },
        },
      ],
      selection: { mode: 'multiple', selectedKeys: ['wallet'] },
    };
    ref.current?.applySnapshot(selectedSnapshot);

    expect(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'wallet', changes: { disabled: true } },
      ])
    ).not.toThrow();
    expect(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'missing', changes: { title: 'Missing' } },
      ])
    ).not.toThrow();
    expect(() =>
      ref.current?.applyPatches([
        { type: 'system', key: 'wallet', changes: { message: 'Wrong type' } },
      ])
    ).not.toThrow();
    expect(() =>
      ref.current?.applySnapshot({
        ...selectedSnapshot,
        schemaVersion: 2,
      } as unknown as NativeListSnapshot)
    ).not.toThrow();
    expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
    expect(mockNativeMethods.applySnapshot).toHaveBeenCalledTimes(1);
    expect(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'wallet', changes: { title: 'Updated' } },
      ])
    ).not.toThrow();
    expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
  });

  it('retains patches and selection across equivalent prop renders and resets on a new snapshot', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    let renderer!: TestRenderer.ReactTestRenderer;
    const selectableSnapshot: NativeListSnapshot = {
      ...snapshot,
      rows: [
        {
          type: 'identity',
          key: 'wallet',
          title: 'Wallet',
          leading: { kind: 'icon', name: 'wallet' },
          disabled: true,
        },
      ],
      selection: { mode: 'multiple', selectedKeys: [] },
    };
    await act(async () => {
      renderer = TestRenderer.create(
        <NativeList ref={ref} snapshot={selectableSnapshot} />
      );
    });
    ref.current?.applyPatches([
      { type: 'identity', key: 'wallet', changes: { disabled: false } },
    ]);
    ref.current?.reconcileSelection(['wallet']);
    await act(async () => {
      renderer.update(
        <NativeList ref={ref} snapshot={{ ...selectableSnapshot }} />
      );
    });
    expect(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'wallet', changes: { disabled: true } },
      ])
    ).not.toThrow();

    await act(async () => {
      renderer.update(
        <NativeList
          ref={ref}
          snapshot={{ ...selectableSnapshot, generation: 2 }}
        />
      );
    });
    expect(() =>
      ref.current?.applyPatches([
        { type: 'identity', key: 'wallet', changes: { title: 'Unselected' } },
      ])
    ).not.toThrow();
  });

  it('validates patches against native selection deltas before calling the consumer', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const onSelectionDelta = jest.fn(() => {
      expect(() =>
        ref.current?.applyPatches([
          { type: 'identity', key: 'wallet', changes: { disabled: true } },
        ])
      ).not.toThrow();
    });
    await act(async () => {
      TestRenderer.create(
        <NativeList
          ref={ref}
          snapshot={{
            ...snapshot,
            rows: [
              {
                type: 'identity',
                key: 'wallet',
                title: 'Wallet',
                leading: { kind: 'icon', name: 'wallet' },
              },
            ],
            selection: { mode: 'multiple', selectedKeys: [] },
          }}
          onSelectionDelta={onSelectionDelta}
        />
      );
    });
    mockOnSelectionDelta(
      JSON.stringify({ addedKeys: ['wallet'], removedKeys: [], source: 'row' })
    );
    expect(onSelectionDelta).toHaveBeenCalledTimes(1);
    expect(mockNativeMethods.applyPatches).not.toHaveBeenCalled();
  });
});

describe('NativeList delivery order', () => {
  const tokenRow = (key: string, price: string) => ({
    type: 'identity' as const,
    key,
    title: key,
    leading: { kind: 'icon' as const, name: 'CryptoCoinOutline' },
    trailing: [{ kind: 'value' as const, text: price }],
  });
  const tokens = (
    order: readonly string[],
    prices: Record<string, string>
  ): NativeListSnapshot => ({
    schemaVersion: 1,
    generation: 1,
    layout: { kind: 'linear' },
    rows: order.map((key) => tokenRow(key, prices[key] ?? '')),
  });
  const currentSnapshotProp = () =>
    mockFontRenders.mock.calls.at(-1)?.[0].snapshotJson as string;
  const sequenceOf = (json: string) =>
    (JSON.parse(json) as { sequence?: number }).sequence;
  const plannedAgainst = (call: number) =>
    (
      JSON.parse(mockNativeMethods.applyPatches.mock.calls[call][0]) as {
        snapshotSequence?: number;
      }[]
    )[0]?.snapshotSequence;
  const reprice = (key: string, price: string): RowPatch[] => [
    {
      type: 'identity',
      key,
      changes: { trailing: [{ kind: 'value', text: price }] },
    },
  ];

  beforeEach(() => {
    jest.clearAllMocks();
    mockRenderNativeChildren = false;
    mockWrapNativeCallbacks = false;
    mockDelayFirstNativeRef = false;
    mockDeliverFirstNativeRef = undefined;
  });

  it('gives every snapshot it hands to the host a later sequence', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const prices = { ETH: '1', USDC: '2' };
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={tokens(['ETH', 'USDC'], prices)} />
        );
      });
      const first = sequenceOf(currentSnapshotProp());
      expect(first).toEqual(expect.any(Number));

      await act(async () => {
        renderer.update(
          <NativeList ref={ref} snapshot={tokens(['USDC', 'ETH'], prices)} />
        );
      });
      const reorderedProp = currentSnapshotProp();
      const second = sequenceOf(reorderedProp);
      expect(second).toBeGreaterThan(first as number);

      // An equal snapshot is the same delivery: the prop must not change, or
      // the host would apply it again.
      await act(async () => {
        renderer.update(
          <NativeList ref={ref} snapshot={tokens(['USDC', 'ETH'], prices)} />
        );
      });
      expect(currentSnapshotProp()).toBe(reorderedProp);

      act(() => ref.current?.applySnapshot(tokens(['ETH'], prices)));
      const imperative = sequenceOf(
        mockNativeMethods.applySnapshot.mock.calls.at(-1)?.[0] as string
      );
      expect(imperative).toBeGreaterThan(second as number);
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('names the snapshot each patch batch was planned against', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const prices = { ETH: '1', USDC: '2' };
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList ref={ref} snapshot={tokens(['ETH', 'USDC'], prices)} />
        );
      });
      act(() => ref.current?.applyPatches(reprice('USDC', '3')));
      expect(plannedAgainst(0)).toEqual(expect.any(Number));
      expect(plannedAgainst(0)).toBe(sequenceOf(currentSnapshotProp()));

      act(() => ref.current?.applySnapshot(tokens(['USDC', 'ETH'], prices)));
      act(() => ref.current?.applyPatches(reprice('USDC', '4')));
      expect(plannedAgainst(1)).toBe(
        sequenceOf(
          mockNativeMethods.applySnapshot.mock.calls.at(-1)?.[0] as string
        )
      );
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('names the new snapshot for a patch sent in the commit after the prop was replaced', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    // A consumer that plans patches itself: a reorder goes out as the prop,
    // the value that changed with it as a patch from a layout effect.
    function Consumer({
      snapshot: consumerSnapshot,
      patches,
    }: {
      snapshot: NativeListSnapshot;
      patches?: RowPatch[];
    }) {
      const listRef = React.useRef<NativeListRef>(null);
      React.useLayoutEffect(() => {
        if (patches) listRef.current?.applyPatches(patches);
      }, [patches]);
      return <NativeList ref={listRef} snapshot={consumerSnapshot} />;
    }
    const before = { ETH: '1', USDC: '2' };
    const reordered = tokens(['USDC', 'ETH'], before);
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <Consumer snapshot={tokens(['ETH', 'USDC'], before)} />
        );
      });
      const beforeReorder = sequenceOf(currentSnapshotProp());

      // One task: the reorder commits, then the patch follows at once.
      act(() => {
        renderer.update(<Consumer snapshot={reordered} />);
        renderer.update(
          <Consumer snapshot={reordered} patches={reprice('USDC', '3')} />
        );
      });

      const afterReorder = sequenceOf(currentSnapshotProp());
      expect(afterReorder).toBeGreaterThan(beforeReorder as number);
      expect(mockNativeMethods.applyPatches).toHaveBeenCalledTimes(1);
      expect(plannedAgainst(0)).toBe(afterReorder);
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('keeps the committed prop when a render with another snapshot is abandoned', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const never = new Promise<never>(() => {});
    function Hold({ active }: { active: boolean }) {
      if (active) throw never;
      return null;
    }
    function Tree({
      snapshot: treeSnapshot,
      hold,
    }: {
      snapshot: NativeListSnapshot;
      hold: boolean;
    }) {
      return (
        <React.Suspense fallback={null}>
          <NativeList ref={ref} snapshot={treeSnapshot} />
          <Hold active={hold} />
        </React.Suspense>
      );
    }
    const prices = { ETH: '1', USDC: '2' };
    const committed = tokens(['ETH', 'USDC'], prices);
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <Tree snapshot={committed} hold={false} />
        );
      });
      const committedProp = currentSnapshotProp();
      act(() => ref.current?.applyPatches(reprice('USDC', '3')));

      // A transition renders the list with another snapshot, then suspends,
      // so that render never commits.
      await act(async () => {
        React.startTransition(() => {
          renderer.update(
            <Tree snapshot={tokens(['USDC', 'ETH'], prices)} hold />
          );
        });
      });
      const abandonedProp = currentSnapshotProp();
      expect(sequenceOf(abandonedProp)).toBeGreaterThan(
        sequenceOf(committedProp) as number
      );

      await act(async () => {
        renderer.update(<Tree snapshot={committed} hold={false} />);
      });

      // An equal prop string: the host does not apply the snapshot again over
      // the patch it already presents.
      expect(currentSnapshotProp()).toBe(committedProp);
    } finally {
      await act(async () => renderer?.unmount());
    }
  });

  it('owns the sequence field when the caller snapshot carries one', async () => {
    const { NativeList } = jest.requireActual(
      '../NativeList'
    ) as typeof import('../NativeList');
    const ref = createRef<NativeListRef>();
    const prices = { ETH: '1', USDC: '2' };
    const withCallerSequence = (order: readonly string[]) =>
      ({ ...tokens(order, prices), sequence: 0 } as NativeListSnapshot);
    const sequenceFields = (json: string) => json.match(/"sequence":/g)?.length;
    let renderer!: TestRenderer.ReactTestRenderer;
    try {
      await act(async () => {
        renderer = TestRenderer.create(
          <NativeList
            ref={ref}
            snapshot={withCallerSequence(['ETH', 'USDC'])}
          />
        );
      });
      const prop = currentSnapshotProp();
      expect(sequenceFields(prop)).toBe(1);
      expect(sequenceOf(prop)).toBeGreaterThan(0);

      act(() =>
        ref.current?.applySnapshot(withCallerSequence(['USDC', 'ETH']))
      );
      const imperative = mockNativeMethods.applySnapshot.mock.calls.at(
        -1
      )?.[0] as string;
      expect(sequenceFields(imperative)).toBe(1);
      expect(sequenceOf(imperative)).toBeGreaterThan(
        sequenceOf(prop) as number
      );
    } finally {
      await act(async () => renderer?.unmount());
    }
  });
});
