import type {
  ActionRow,
  ActivityRow,
  ButtonGroupRow,
  DataRow,
  IdentityRow,
  MarketRow,
  MetricCardRow,
  NativeListSnapshot,
  NativeListTheme,
  RowModel,
  RowPatch,
} from '../models';
import {
  applyOwnedNativePatches,
  applyRowPatches,
  captureNativeListInput,
  ownValidatedNativeSnapshot,
  planNativeListPatches,
  serializePatches,
  serializeSnapshot,
  validatePatches,
  validateSnapshot,
} from '../validation';

const row = (key: string): IdentityRow => ({
  type: 'identity',
  key,
  leading: { kind: 'icon', name: 'coin' },
  title: key,
  trailing: [
    { kind: 'value', text: '$1.00' },
    { kind: 'checkbox', state: 'unchecked', target: { scope: 'row' } },
  ],
});

const marketRow = (key = 'market-btc'): MarketRow => ({
  type: 'market',
  key,
  variant: 'token',
  leading: {
    kind: 'token',
    image: {
      uri: 'https://example.com/btc.png',
      width: 32,
      height: 32,
    },
    networkImage: {
      uri: 'https://example.com/bitcoin.png',
      width: 16,
      height: 16,
    },
  },
  title: 'BTC',
  leadingAction: {
    kind: 'icon',
    name: 'StarOutline',
    actionKey: 'market.favorite',
    accessibilityLabel: 'Add to favorites',
  },
  subtitle: '$1.23B',
  subtitlePrefix: {
    text: 'Bitcoin',
    gap: 4,
    maxWidth: 120,
    style: { fontSize: 12, lineHeight: 16, fontWeight: 'regular' },
  },
  price: '$64,230.00',
  change: { text: '+2.40%', tone: 'positive' },
  badges: [
    {
      key: 'community',
      iconName: 'verified',
      tone: 'success',
      actionKey: 'market.communityInfo',
      accessibilityLabel: 'Community recognized',
      style: {
        fontSize: 10,
        fontWeight: 'regular',
        lineHeight: 16,
        height: 16,
        horizontalPadding: 4,
      },
    },
  ],
  pressActionKey: 'market.open',
  pressInActionKey: 'market.prewarm',
  longPressActionKey: 'market.menu',
  diagnostics: { imageBindActionKey: 'market.imageBind' },
});

const snapshot = (
  rows: readonly RowModel[] = [row('btc'), row('eth')]
): NativeListSnapshot => ({
  schemaVersion: 1,
  generation: 1,
  layout: { kind: 'linear' },
  rows,
  selection: { mode: 'multiple', selectedKeys: [], rowPressToggles: true },
});

describe.each([true, false])(
  'Web identity options in development=%s',
  (development) => {
    const env = globalThis as typeof globalThis & { __DEV__: boolean };
    const original = env.__DEV__;
    beforeEach(() => {
      env.__DEV__ = development;
    });
    afterEach(() => {
      env.__DEV__ = original;
    });

    const image = {
      uri: 'https://example.com/token.png',
      width: 16,
      height: 16,
    };
    const group: IdentityRow = {
      ...row('group'),
      style: { leadingInset: 24, leadingActionSize: 16 },
      leading: {
        kind: 'token',
        fallbackText: 'T',
        fallbackTextSize: 22,
        fallbackTextBackgroundColor: '#112233',
      },
      trailing: [
        {
          kind: 'button',
          label: 'Swap',
          actionKey: 'swap',
          disabled: true,
          hoverActionKey: 'help',
        },
      ],
      subtitle: 'Balance',
      hoverSubtitle: { text: '1 token', images: [image] },
    };

    it('retains identity styles, fallback, hover images and disabled help', () => {
      expect(validateSnapshot(snapshot([group])).rows[0]).toMatchObject(group);
    });

    it('rejects invalid decorations in development and drops them in production', () => {
      for (const images of [
        Array(5).fill(image),
        [{ ...image, uri: 'unsupported:bad' }],
      ]) {
        const invalid = snapshot([
          { ...group, hoverSubtitle: { text: 'Group', images } },
        ]);
        if (development)
          expect(() => validateSnapshot(invalid)).toThrow(/hoverSubtitle/);
        else
          expect(validateSnapshot(invalid).rows[0]).not.toHaveProperty(
            'hoverSubtitle'
          );
      }
      const invalid = snapshot([
        { ...group, style: { leadingInset: 129, leadingActionSize: 11 } },
      ]);
      if (development)
        expect(() => validateSnapshot(invalid)).toThrow(/leadingInset/);
      else
        expect(validateSnapshot(invalid).rows[0].style).not.toHaveProperty(
          'leadingActionSize'
        );
    });
  }
);

describe.each([true, false])(
  'account avatar image URIs in development=%s',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    let original: boolean;
    beforeEach(() => {
      original = environment.__DEV__;
      environment.__DEV__ = development;
    });
    afterEach(() => {
      environment.__DEV__ = original;
    });

    const account = (uri: string): IdentityRow => ({
      ...row('account'),
      leading: {
        kind: 'account',
        image: { uri, width: 32, height: 32 },
        fallbackIcon: { name: 'CrossedSmallSolid' },
      },
    });

    it.each([
      'onekey-avatar://blockie/v1/testaccount0',
      `onekey-avatar://blockie/v1/${encodeURIComponent('account/with spaces')}`,
      'onekey-avatar://other/v1/account',
      'onekey-avatar://blockie/v2/account',
      'onekey-avatar://blockie/v1/',
      'onekey-avatar://blockie/v1/account/extra',
      'onekey-avatar://blockie/v1/account?query',
      'onekey-avatar://blockie/v1/account#fragment',
      'onekey-avatar://files/folder/avatar.png?size=32#preview',
      'ONEKEY-AVATAR://files/avatar.png',
      'onekey-avatar:folder/avatar.png',
    ])('preserves %s in snapshots and row patches', (uri) => {
      const value = account(uri);
      expect(validateSnapshot(snapshot([value])).rows[0]).toMatchObject({
        leading: value.leading,
      });
      expect(
        validatePatches([
          {
            type: 'identity',
            key: value.key,
            changes: { leading: value.leading },
          },
        ])[0]!.changes
      ).toMatchObject({ leading: value.leading });
    });

    it.each([
      // eslint-disable-next-line no-script-url -- Exercise executable URI rejection.
      'javascript:alert(1)',
      'onekey-avatar-other://files/avatar.png',
      'android.resource-other://example/drawable/avatar',
      'ftp://example.com/avatar.png',
    ])('rejects %s in snapshots and row patches', (uri) => {
      const value = account(uri);
      const validateRow = () => validateSnapshot(snapshot([value])).rows[0];
      const validatePatch = () =>
        validatePatches([
          {
            type: 'identity',
            key: value.key,
            changes: { leading: value.leading },
          },
        ])[0]!.changes;
      if (development) {
        expect(validateRow).toThrow('unsupported image URI');
        expect(validatePatch).toThrow('unsupported image URI');
      } else {
        expect(validateRow()).not.toHaveProperty('leading.image');
        expect(validatePatch()).not.toHaveProperty('leading.image');
      }
    });
  }
);

describe.each([true, false])(
  'mobile wallet image URIs in development=%s',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    it.each([
      'android.resource://so.onekey.app.wallet/drawable/wallet_avatar_bear',
      'ANDROID.RESOURCE://so.onekey.app.wallet/drawable/wallet_avatar_bear',
      'http://localhost:8081/assets/wallet/avatar.png',
      'https://example.com/wallet/avatar.png',
      'file:///android_asset/wallet/avatar.png',
      'file:///var/mobile/Containers/Bundle/Application/test/app.app/avatar.png',
      'content://media/external/images/media/1',
      'asset:/wallet/avatar.png',
      'res://drawable/wallet_avatar_bear',
      'ph://test-photo/L0/001',
      'assets-library://asset/asset.JPG?id=test-photo&ext=JPG',
      'data:image/png;base64,iVBORw0KGgo=',
      'wallet_avatar_bear',
      '/assets/wallet/avatar.png',
    ])('preserves %s in snapshots and row patches', (uri) => {
      const original = environment.__DEV__;
      environment.__DEV__ = development;
      try {
        const leading: IdentityRow['leading'] = {
          kind: 'wallet',
          image: {
            uri,
            width: 40,
            height: 40,
            fallbackUri: uri,
            fallbackUris: [uri],
          },
        };
        const initial = snapshot([row('wallet')]);
        expect(
          validateSnapshot(snapshot([{ ...row('wallet'), leading }])).rows[0]
        ).toMatchObject({ leading });
        const patches: RowPatch[] = [
          { type: 'identity', key: 'wallet', changes: { leading } },
        ];
        expect(validatePatches(patches)[0]!.changes).toMatchObject({ leading });
        expect(applyRowPatches(initial, patches).rows[0]).toMatchObject({
          leading,
        });
      } finally {
        environment.__DEV__ = original;
      }
    });
  }
);

describe.each([true, false])(
  'identity title image protocol in development=%s',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const titleImage: NonNullable<IdentityRow['titleImage']> = {
      image: { uri: 'https://example.com/issuer.png', width: 14, height: 14 },
      accessibilityLabel: 'Issuer',
      hoverActionKey: 'issuer-info',
    };
    it('serializes and replaces title images without losing omitted patch data', () => {
      const original = environment.__DEV__;
      environment.__DEV__ = development;
      try {
        const initial = snapshot([{ ...row('stock'), titleImage }]);
        expect(
          JSON.parse(serializeSnapshot(initial)).rows[0].titleImage
        ).toEqual(titleImage);
        const unchanged = applyRowPatches(initial, [
          { type: 'identity', key: 'stock', changes: { title: 'New title' } },
        ]);
        expect(unchanged.rows[0]).toMatchObject({ titleImage });
        const replacement = {
          image: { ...titleImage.image, uri: 'https://example.com/next.png' },
        };
        const patched = applyRowPatches(initial, [
          {
            type: 'identity',
            key: 'stock',
            changes: { titleImage: replacement },
          },
        ]);
        expect(patched.rows[0]).toMatchObject({ titleImage: replacement });
        expect(
          (patched.rows[0] as IdentityRow).titleImage?.hoverActionKey
        ).toBeUndefined();
        expect(
          planNativeListPatches(initial, snapshot([row('stock')]))
        ).toBeUndefined();
      } finally {
        environment.__DEV__ = original;
      }
    });
    it('rejects malformed image descriptors in snapshots and patches', () => {
      const original = environment.__DEV__;
      environment.__DEV__ = development;
      try {
        const invalid = [
          {},
          { image: null },
          { ...titleImage, image: { ...titleImage.image, width: 0 } },
          {
            ...titleImage,
            image: { ...titleImage.image, width: 0.5, height: 0.5 },
          },
          {
            ...titleImage,
            image: { ...titleImage.image, width: 41, height: 41 },
          },
          { ...titleImage, image: { ...titleImage.image, height: 15 } },
          { ...titleImage, hoverActionKey: '' },
          { ...titleImage, accessibilityLabel: 3 },
        ];
        for (const descriptor of invalid) {
          const value = descriptor as unknown as IdentityRow['titleImage'];
          const validate = () =>
            validateSnapshot(
              snapshot([{ ...row('stock'), titleImage: value }])
            );
          if (development) expect(validate).toThrow();
          else expect(validate().rows).toHaveLength(1);
          const validatePatch = () =>
            validatePatches([
              {
                type: 'identity',
                key: 'stock',
                changes: { titleImage: value },
              },
            ]);
          if (development) expect(validatePatch).toThrow();
          else expect(validatePatch).not.toThrow();
        }
      } finally {
        environment.__DEV__ = original;
      }
    });
  }
);

describe.each([true, false])(
  'identity title segments protocol in development=%s',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const titleSegments: NonNullable<IdentityRow['titleSegments']> = [
      {
        text: 'Wallet',
        tone: 'secondary',
        fontWeight: 'regular',
        shrink: true,
      },
      { text: ' / ', tone: 'secondary', fontWeight: 'regular' },
      { text: 'Account #1', maxWidthRatio: 0.7 },
    ];
    const titleLeadingIcon = { name: 'BookOpenOutline', tintColor: '#8D8D8D' };
    const recipient = (patch: Partial<IdentityRow> = {}): IdentityRow => ({
      ...row('recipient'),
      title: 'Wallet / Account #1',
      titleSegments,
      titleLeadingIcon,
      ...patch,
    });
    const inMode = (run: () => void) => {
      const original = environment.__DEV__;
      environment.__DEV__ = development;
      try {
        run();
      } finally {
        environment.__DEV__ = original;
      }
    };

    it('serializes runs and the leading icon and keeps them through other patches', () => {
      inMode(() => {
        const initial = snapshot([recipient()]);
        const serialized = JSON.parse(serializeSnapshot(initial)).rows[0];
        expect(serialized.titleSegments).toEqual(titleSegments);
        expect(serialized.titleLeadingIcon).toEqual(titleLeadingIcon);
        const unchanged = applyRowPatches(initial, [
          {
            type: 'identity',
            key: 'recipient',
            changes: { subtitle: '0x1234...5678' },
          },
        ]);
        expect(unchanged.rows[0]).toMatchObject({
          titleSegments,
          titleLeadingIcon,
        });
        const replacement = [{ text: 'Account #2' }];
        const patched = applyRowPatches(initial, [
          {
            type: 'identity',
            key: 'recipient',
            changes: { titleSegments: replacement },
          },
        ]);
        expect((patched.rows[0] as IdentityRow).titleSegments).toEqual(
          replacement
        );
      });
    });

    it('rejects malformed runs and icons in development and drops them in production', () => {
      inMode(() => {
        const invalidRuns: unknown[] = [
          [],
          [{ text: '' }],
          [{ text: '   ' }],
          [{ text: 'a', tone: 'info' }],
          [{ text: 'a', fontWeight: 'bold' }],
          [{ text: 'a', shrink: 'yes' }],
          [{ text: 'a', maxWidthRatio: 0 }],
          [{ text: 'a', maxWidthRatio: 1.5 }],
          [
            { text: 'a', shrink: true },
            { text: 'b', shrink: true },
          ],
          [{ text: 'a', color: '#000000' }],
          Array.from({ length: 5 }, (_, index) => ({ text: `${index}` })),
          // A hole, which `forEach` would skip.
          Object.assign(new Array(2), { 1: { text: 'Wallet' } }),
        ];
        for (const runs of invalidRuns) {
          const value = runs as IdentityRow['titleSegments'];
          const validate = () =>
            validateSnapshot(snapshot([recipient({ titleSegments: value })]));
          if (development) expect(validate).toThrow();
          else
            expect(
              (validate().rows[0] as IdentityRow).titleSegments
            ).toBeUndefined();
        }
        const invalidIcons: unknown[] = [
          { name: '' },
          { name: 'BookOpenOutline', tintColor: 'gray' },
          { name: 'BookOpenOutline', accessibilityLabel: 3 },
          { name: 'BookOpenOutline', size: 20 },
        ];
        for (const icon of invalidIcons) {
          const value = icon as IdentityRow['titleLeadingIcon'];
          const validate = () =>
            validateSnapshot(
              snapshot([recipient({ titleLeadingIcon: value })])
            );
          if (development) expect(validate).toThrow();
          else
            expect(
              (validate().rows[0] as IdentityRow).titleLeadingIcon
            ).toBeUndefined();
        }
      });
    });

    it('rejects a malformed decoration in a standalone patch in development', () => {
      inMode(() => {
        if (!development) return;
        const invalidChanges: Record<string, unknown>[] = [
          { titleSegments: [{ text: '   ' }] },
          { titleLeadingIcon: { name: '' } },
        ];
        for (const changes of invalidChanges) {
          const patches = [
            { type: 'identity', key: 'recipient', changes },
          ] as unknown as readonly RowPatch[];
          expect(() => validatePatches(patches)).toThrow();
          expect(() => serializePatches(patches)).toThrow();
        }
      });
    });

    it('clears a decoration whose patch replacement is invalid in production', () => {
      inMode(() => {
        const initial = ownValidatedNativeSnapshot(
          validateSnapshot(snapshot([recipient(), row('untouched')]))
        );
        const invalidChanges: Record<string, unknown>[] = [
          { titleSegments: [] },
          { titleSegments: [{ text: '   ' }] },
          {
            title: 'Wallet / Account #2',
            titleSegments: [{ text: 'Account #2', tone: 'info' }],
          },
          { titleLeadingIcon: { name: '' } },
          { titleLeadingIcon: { name: 'BookOpenOutline', tintColor: 'gray' } },
        ];
        for (const changes of invalidChanges) {
          const patches = [
            { type: 'identity', key: 'recipient', changes },
          ] as unknown as readonly RowPatch[];
          if (development) {
            expect(() => applyOwnedNativePatches(initial, patches)).toThrow();
            continue;
          }
          const expected = [
            {
              type: 'identity',
              key: 'recipient',
              changes: Object.fromEntries(
                Object.entries(changes).map(([field, value]) => [
                  field,
                  field === 'title' ? value : null,
                ])
              ),
            },
          ];
          expect(validatePatches(patches)).toEqual(expected);
          const accepted = applyOwnedNativePatches(initial, patches);
          expect(JSON.parse(accepted.json)).toEqual(expected);
          const patched = accepted.snapshot.rows[0] as IdentityRow;
          expect(patched.title).toBe(changes.title ?? 'Wallet / Account #1');
          for (const [field, value] of [
            ['titleSegments', titleSegments],
            ['titleLeadingIcon', titleLeadingIcon],
          ] as const) {
            if (field in changes) expect(patched).not.toHaveProperty(field);
            else expect(patched[field]).toEqual(value);
          }
          expect(accepted.snapshot.rows[1]).toBe(initial.rows[1]);
          expect(initial.rows[0]).toMatchObject({
            titleSegments,
            titleLeadingIcon,
          });
        }
      });
    });

    it('rejects runs with title highlights or the wallet sidebar in development', () => {
      inMode(() => {
        const invalid: IdentityRow[] = [
          recipient({ titleMatch: [{ start: 0, end: 6 }] }),
          recipient({
            presentation: 'walletSidebar',
            titleLeadingIcon: undefined,
          }),
          recipient({
            presentation: 'walletSidebar',
            titleSegments: undefined,
          }),
        ];
        for (const identity of invalid) {
          const validate = () => validateSnapshot(snapshot([identity]));
          if (development) expect(validate).toThrow();
          else expect(validate().rows).toHaveLength(1);
        }
      });
    });
  }
);

describe('public NativeList patch planner', () => {
  it('shares an empty batch for equal JSON values regardless of property order or omitted undefined', () => {
    const oldRow = row('btc');
    const previous = snapshot([oldRow]);
    const equal = snapshot([
      {
        ...oldRow,
        leading: {
          name: 'coin',
          tintColor: undefined,
          kind: 'icon',
        },
      },
    ]);
    expect(planNativeListPatches(previous, equal)).toBe(
      planNativeListPatches(previous, previous)
    );
    expect(planNativeListPatches(previous, equal)).toEqual([]);
    expect(planNativeListPatches(previous, { ...previous })).toBe(
      planNativeListPatches(previous, previous)
    );
    expect(
      planNativeListPatches(previous, { ...previous, generation: 2 })
    ).toBeUndefined();
  });

  it('plans only present identity and non-asset dataRow value changes', () => {
    const identity = { ...row('btc'), subtitle: '$1', trailing: undefined };
    const data: DataRow = {
      type: 'dataRow',
      key: 'data',
      columns: [
        { key: 'asset', text: 'BTC' },
        { key: 'balance', text: '$1' },
      ],
    };
    const nextIdentity = {
      ...identity,
      subtitle: '$2',
      trailing: [{ kind: 'value' as const, text: '$2' }],
    };
    const nextData: DataRow = {
      ...data,
      columns: [data.columns[0], { key: 'balance', text: '$2' }],
    };
    const previous = snapshot([identity, data]);
    const next = snapshot([nextIdentity, nextData]);
    expect(planNativeListPatches(previous, next)).toBeUndefined();
    const withExistingTrailing = snapshot([
      { ...identity, trailing: [{ kind: 'value', text: '$1' }] },
      data,
    ]);
    expect(planNativeListPatches(withExistingTrailing, next)).toEqual([
      {
        type: 'identity',
        key: 'btc',
        changes: {
          subtitle: '$2',
          subtitleSegments: undefined,
          trailing: nextIdentity.trailing,
        },
      },
      {
        type: 'dataRow',
        key: 'data',
        changes: { columns: nextData.columns, trailing: undefined },
      },
    ]);
    expect(previous.rows[0]).toBe(identity);
    expect(next.rows[0]).toBe(nextIdentity);
  });

  it('requires a snapshot for top-level, row identity, asset and optional-field changes', () => {
    const identity = { ...row('btc'), subtitle: '$1' };
    const data: DataRow = {
      type: 'dataRow',
      key: 'data',
      columns: [
        { key: 'asset', text: 'BTC' },
        { key: 'balance', text: '$1' },
      ],
    };
    const previous = snapshot([identity, data]);
    expect(
      planNativeListPatches(previous, { ...previous, generation: 2 })
    ).toBeUndefined();
    expect(
      planNativeListPatches(previous, {
        ...previous,
        selection: { mode: 'multiple', selectedKeys: ['btc'] },
      })
    ).toBeUndefined();
    expect(
      planNativeListPatches(previous, {
        ...previous,
        listStyle: { groupCornerRadius: 8 },
      })
    ).toBeUndefined();
    expect(
      planNativeListPatches(previous, {
        ...previous,
        fixedFooter: {
          type: 'action',
          key: 'footer',
          title: 'Done',
          actionKey: 'done',
        },
      })
    ).toBeUndefined();
    expect(
      planNativeListPatches(previous, {
        ...previous,
        rows: [identity, { ...data, key: 'other' }],
      })
    ).toBeUndefined();
    expect(
      planNativeListPatches(previous, {
        ...previous,
        rows: [
          identity,
          {
            ...data,
            columns: [{ key: 'asset', text: 'ETH' }, data.columns[1]],
          },
        ],
      })
    ).toBeUndefined();
    expect(
      planNativeListPatches(previous, {
        ...previous,
        rows: [{ ...identity, subtitle: undefined }, data],
      })
    ).toBeUndefined();
  });

  it('uses array order and rejects changed metadata in one batch', () => {
    const identity = {
      ...row('btc'),
      subtitle: '$1',
      subtitleSegments: [{ text: 'first' }, { text: 'second' }],
    };
    const previous = snapshot([identity, row('eth')]);
    expect(
      planNativeListPatches(previous, snapshot([row('eth'), identity]))
    ).toBeUndefined();
    expect(
      planNativeListPatches(
        previous,
        snapshot([
          {
            ...identity,
            subtitleSegments: [...identity.subtitleSegments].reverse(),
          },
          row('eth'),
        ])
      )
    ).toEqual([
      {
        type: 'identity',
        key: 'btc',
        changes: {
          subtitle: '$1',
          subtitleSegments: [...identity.subtitleSegments].reverse(),
          trailing: identity.trailing,
        },
      },
    ]);
    expect(
      planNativeListPatches(
        previous,
        snapshot([
          { ...identity, subtitle: '$2' },
          { ...row('eth'), title: 'Changed metadata' },
        ])
      )
    ).toBeUndefined();
  });
});

describe('native owned snapshot patch boundary', () => {
  it.each([
    [true, 'identity'],
    [true, 'dataRow'],
    [false, 'identity'],
    [false, 'dataRow'],
  ] as const)(
    'matches full validation in dev=%s for %s value patches',
    (development, family) => {
      const environment = globalThis as typeof globalThis & {
        __DEV__: boolean;
      };
      const previous = environment.__DEV__;
      environment.__DEV__ = development;
      try {
        const image = {
          uri: development ? 'https://example.com/token.png' : ' ',
          width: 32,
          height: 32,
        };
        const base: IdentityRow | DataRow =
          family === 'identity'
            ? {
                ...row('token'),
                subtitle: 'Old price',
                leading: { kind: 'token', image },
                style: { subtitle: { token: '$bodySm' } },
              }
            : {
                type: 'dataRow',
                key: 'token',
                leading: { kind: 'token', image },
                columns: [
                  { key: 'asset', text: 'Token' },
                  { key: 'value', text: '$1' },
                ],
                style: { columns: { token: '$bodyLg' } },
              };
        const patches: RowPatch[] = [
          family === 'identity'
            ? {
                type: 'identity',
                key: 'token',
                changes: {
                  subtitle: 'New price',
                  subtitleSegments: undefined,
                  trailing: [{ kind: 'value', text: '$2' }],
                },
              }
            : {
                type: 'dataRow',
                key: 'token',
                changes: {
                  columns: [
                    { key: 'asset', text: 'Token' },
                    { key: 'value', text: '$2' },
                  ],
                  trailing: undefined,
                },
              },
        ];
        const owned = ownValidatedNativeSnapshot(
          validateSnapshot(
            captureNativeListInput(snapshot([base, row('untouched')]))
          )
        );
        const accepted = applyOwnedNativePatches(owned, patches);
        const full = applyRowPatches(owned, patches);
        expect(JSON.stringify(accepted.snapshot)).toBe(JSON.stringify(full));
        expect(accepted.json).toBe(serializePatches(patches));
        expect(accepted.snapshot.rows[1]).toBe(owned.rows[1]);
        if (family === 'identity') {
          expect(
            Object.hasOwn(accepted.snapshot.rows[0], 'subtitleSegments')
          ).toBe(false);
        }
        expect(JSON.stringify(accepted.snapshot)).not.toContain('$bodySm');
        expect(JSON.stringify(accepted.snapshot)).not.toContain('$bodyLg');
        if (!development) {
          expect(
            (accepted.snapshot.rows[0] as IdentityRow | DataRow).leading
          ).not.toHaveProperty('image');
        }
      } finally {
        environment.__DEV__ = previous;
      }
    }
  );

  it('does not inspect unchanged rows for selector-shaped undefined fields', () => {
    const owned = ownValidatedNativeSnapshot(
      validateSnapshot(
        captureNativeListInput(
          snapshot(
            Array.from({ length: 1000 }, (_, index) => row(`token-${index}`))
          )
        )
      )
    );
    const unchanged = owned.rows[500];
    const entries = jest.spyOn(Object, 'entries');
    try {
      const accepted = applyOwnedNativePatches(owned, [
        {
          type: 'identity',
          key: 'token-0',
          changes: {
            subtitle: 'Price',
            subtitleSegments: undefined,
            trailing: [{ kind: 'value', text: '$2' }],
          },
        },
      ]);
      expect(accepted.snapshot.rows[500]).toBe(unchanged);
      expect(accepted.json).not.toContain('subtitleSegments');
      expect(
        entries.mock.calls.filter(([value]) => value === unchanged)
      ).toHaveLength(0);
    } finally {
      entries.mockRestore();
    }
  });

  it.each(['absent', 'own undefined', 'defined'] as const)(
    'preserves full patch semantics when subtitleSegments starts %s',
    (initial) => {
      const base: IdentityRow =
        initial === 'own undefined'
          ? { ...row('token'), subtitleSegments: undefined }
          : initial === 'defined'
          ? { ...row('token'), subtitleSegments: [{ text: 'Old' }] }
          : row('token');
      const owned = ownValidatedNativeSnapshot(
        validateSnapshot(captureNativeListInput(snapshot([base, row('other')])))
      );
      const patches: RowPatch[] = [
        {
          type: 'identity',
          key: 'token',
          changes: { subtitleSegments: undefined },
        },
      ];
      const unchanged = owned.rows[1];
      const entries = jest.spyOn(Object, 'entries');
      let accepted: ReturnType<typeof applyOwnedNativePatches>;
      let unchangedReads = 0;
      try {
        accepted = applyOwnedNativePatches(owned, patches);
        unchangedReads = entries.mock.calls.filter(
          ([value]) => value === unchanged
        ).length;
      } finally {
        entries.mockRestore();
      }
      const full = applyRowPatches(owned, patches);
      expect(accepted.json).toBe(serializePatches(patches));
      expect(JSON.stringify(accepted.snapshot)).toBe(JSON.stringify(full));
      expect(Object.hasOwn(accepted.snapshot.rows[0], 'subtitleSegments')).toBe(
        Object.hasOwn(full.rows[0], 'subtitleSegments')
      );
      expect(unchangedReads).toBe(0);
      if (initial === 'defined')
        expect(accepted.snapshot.rows[0]).toMatchObject({
          subtitleSegments: [{ text: 'Old' }],
        });
    }
  );

  it('captures plain data without losing sharing, sparse arrays, or null prototypes', () => {
    const shared = { text: 'value' };
    const sparse = new Array<string | undefined>(3);
    sparse[0] = 'first';
    sparse[2] = undefined;
    const special = new Array<string>(2);
    Object.defineProperty(special, '0', {
      value: 'non-enumerable',
      configurable: true,
    });
    const arrayPrototype = Object.create(Array.prototype);
    arrayPrototype[1] = 'inherited';
    Object.setPrototypeOf(special, arrayPrototype);
    const nullPrototype = Object.assign(Object.create(null), { value: null });
    const caller = {
      first: shared,
      second: shared,
      sparse,
      special,
      nullPrototype,
      missing: undefined,
    };
    const captured = captureNativeListInput(caller);
    expect(captured).not.toBe(caller);
    expect(captured.first).toBe(captured.second);
    expect(captured.first).not.toBe(shared);
    expect(captured.sparse).toHaveLength(3);
    expect(1 in captured.sparse).toBe(false);
    expect(2 in captured.sparse).toBe(true);
    expect(captured.special[0]).toBe('non-enumerable');
    expect(captured.special[1]).toBe('inherited');
    expect(Object.hasOwn(captured.special, '1')).toBe(true);
    expect(Object.getPrototypeOf(captured.nullPrototype)).toBe(null);
    expect(captured.nullPrototype.value).toBeNull();
    expect('missing' in captured).toBe(true);
  });

  it('matches public full patch semantics for owned value rows', () => {
    const base = ownValidatedNativeSnapshot(
      validateSnapshot(captureNativeListInput(snapshot([row('btc')])))
    );
    const patches: RowPatch[] = [
      {
        type: 'identity',
        key: 'btc',
        changes: {
          subtitle: 'Price',
          trailing: [{ kind: 'value', text: '$2' }],
        },
      },
    ];
    const accepted = applyOwnedNativePatches(base, patches);
    const full = applyRowPatches(base, patches);
    expect(JSON.stringify(accepted.snapshot)).toBe(JSON.stringify(full));
    expect(accepted.json).toBe(serializePatches(patches));
    expect(Object.isFrozen(accepted.snapshot)).toBe(true);
    expect(Object.isFrozen(accepted.snapshot.rows[0])).toBe(true);
    expect(base.rows[0]).toEqual(row('btc'));
  });

  it('fully validates unowned baselines and rejected batches leave owned rows intact', () => {
    const input = snapshot([row('btc'), row('eth')]);
    const owned = ownValidatedNativeSnapshot(
      validateSnapshot(captureNativeListInput(input))
    );
    const before = JSON.stringify(owned);
    expect(() =>
      applyOwnedNativePatches(owned, [
        { type: 'identity', key: 'btc', changes: { subtitle: 'Valid' } },
        { type: 'identity', key: 'absent', changes: { subtitle: 'Invalid' } },
      ])
    ).toThrow();
    expect(JSON.stringify(owned)).toBe(before);

    const unowned = captureNativeListInput(input);
    (
      unowned.rows[1] as unknown as { subtitle: string | number }
    ).subtitle = 123;
    expect(() =>
      applyOwnedNativePatches(unowned, [
        { type: 'identity', key: 'btc', changes: { subtitle: 'Valid' } },
      ])
    ).toThrow('rows[1].subtitle');

    const validUnowned = captureNativeListInput(input);
    const fallback = applyOwnedNativePatches(validUnowned, [
      { type: 'identity', key: 'btc', changes: { title: 'Updated' } },
    ]);
    expect(Object.isFrozen(validUnowned.rows[1])).toBe(false);
    (validUnowned.rows[1] as unknown as { title: string }).title =
      'Caller mutation';
    expect((fallback.snapshot.rows[1] as IdentityRow).title).toBe('eth');
  });
});

describe('NativeList model validation', () => {
  it('validates one-shot structural transitions and title-adjacent data column icons', () => {
    const withIcons: RowModel = {
      type: 'dataRow',
      key: 'asset',
      columns: [
        {
          key: 'asset',
          text: 'ETH',
          titleIcon: { name: 'GasSolid' },
          secondaryTitleIcon: {
            name: 'TicketOutline',
            hoverActionKey: 'asset.receiptHelp',
          },
        },
        { key: 'balance', text: '1.00' },
      ],
    };
    const valid = {
      ...snapshot([withIcons]),
      structuralTransition: {
        id: 'show-more-1',
        durationMs: 220,
        anchorKey: 'asset',
      },
    } as const;
    expect(JSON.parse(serializeSnapshot(valid)).structuralTransition).toEqual(
      valid.structuralTransition
    );
    expect(() =>
      validateSnapshot({
        ...valid,
        structuralTransition: { ...valid.structuralTransition, durationMs: -1 },
      })
    ).toThrow('durationMs');
    expect(() =>
      validateSnapshot({
        ...valid,
        rows: [
          {
            ...withIcons,
            columns: [
              { ...withIcons.columns[0], titleIcon: { name: '' } },
              withIcons.columns[1],
            ],
          },
        ],
      } as NativeListSnapshot)
    ).toThrow('titleIcon.name');
  });

  it('accepts a web leading badge only as text with two hex colors', () => {
    const badge = {
      text: 'Unverified',
      textColor: '#8a6d00',
      backgroundColor: '#fff4cc80',
    };
    const withBadge = (webLeadingBadge: unknown) =>
      ({
        type: 'dataRow',
        key: 'asset',
        columns: [
          { key: 'asset', text: 'XMR' },
          { key: 'balance', text: '1.00', webLeadingBadge },
        ],
      } as unknown as DataRow);
    expect(
      JSON.parse(serializeSnapshot(snapshot([withBadge(badge)]))).rows[0]
        .columns[1].webLeadingBadge
    ).toEqual(badge);
    const malformed: readonly (readonly [unknown, string])[] = [
      ['Unverified', 'columns[1].webLeadingBadge'],
      [{ ...badge, text: ' ' }, 'webLeadingBadge.text'],
      [{ ...badge, text: 'x'.repeat(4097) }, 'webLeadingBadge.text'],
      [{ ...badge, textColor: 'red' }, 'webLeadingBadge.textColor'],
      [
        { text: badge.text, textColor: badge.textColor },
        'webLeadingBadge.backgroundColor',
      ],
      [{ ...badge, actionKey: 'verify' }, 'webLeadingBadge.actionKey'],
    ];
    for (const [invalid, path] of malformed) {
      expect(() => validateSnapshot(snapshot([withBadge(invalid)]))).toThrow(
        path
      );
      expect(() =>
        validatePatches([
          {
            type: 'dataRow',
            key: 'asset',
            changes: { columns: withBadge(invalid).columns },
          },
        ])
      ).toThrow(path);
    }
  });

  it('validates native disclosure targets independently of transition ids', () => {
    const disclosed = {
      ...snapshot([]),
      disclosure: { expanded: false, expandedTrailingInset: 20 },
    } as const;
    expect(JSON.parse(serializeSnapshot(disclosed)).disclosure).toEqual(
      disclosed.disclosure
    );
    expect(() =>
      validateSnapshot({
        ...disclosed,
        disclosure: { expanded: 'yes' },
      } as unknown as NativeListSnapshot)
    ).toThrow('disclosure.expanded');
    for (const inset of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        validateSnapshot({
          ...disclosed,
          disclosure: { expanded: true, expandedTrailingInset: inset },
        })
      ).toThrow('expandedTrailingInset');
    }
  });

  it('accepts complete recipient addresses and inline warnings on snapshot and patch paths', () => {
    const recipient: IdentityRow = {
      ...row('recipient'),
      subtitle: 'bc1qverylongaddresswithmemoandwrappedcontent',
      subtitleLines: 0,
      contentHeight: 'auto',
      longPressActionKey: 'recipient.menu',
      leading: {
        kind: 'wallet',
        fallbackText: 'A',
        fallbackTextColor: '#ffffff',
        backgroundColor: '#000000',
      },
    };
    const warning: RowModel = {
      type: 'message',
      key: 'warning',
      title: '',
      body: 'Unverified token warning',
      bodyLines: 0,
      presentation: 'inlineWarning',
      time: '',
    };
    expect(validateSnapshot(snapshot([recipient, warning])).rows).toHaveLength(
      2
    );
    expect(
      applyRowPatches(snapshot([recipient, warning]), [
        {
          type: 'identity',
          key: 'recipient',
          changes: {
            subtitleLines: 0,
            contentHeight: 'auto',
            longPressActionKey: 'open.menu',
          },
        },
        {
          type: 'message',
          key: 'warning',
          changes: { bodyLines: 0, presentation: 'inlineWarning' },
        },
      ]).rows
    ).toMatchObject([
      {
        subtitleLines: 0,
        contentHeight: 'auto',
        longPressActionKey: 'open.menu',
      },
      { bodyLines: 0, presentation: 'inlineWarning' },
    ]);
    expect(() =>
      validateSnapshot(
        snapshot([
          { ...recipient, contentHeight: 'fixed' } as unknown as IdentityRow,
        ])
      )
    ).toThrow('contentHeight');
    expect(() =>
      validateSnapshot(
        snapshot([{ ...recipient, subtitleLines: 3 } as unknown as IdentityRow])
      )
    ).toThrow('subtitleLines');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...recipient,
            leading: { kind: 'wallet', fallbackTextColor: 'white' },
          },
        ])
      )
    ).toThrow('fallbackTextColor');
    expect(() =>
      validateSnapshot(
        snapshot([
          { ...warning, presentation: 'dialog' } as unknown as RowModel,
        ])
      )
    ).toThrow('presentation');
  });
  it('validates DeFi button groups and explicit help without imposing an action count', () => {
    const group: ButtonGroupRow = {
      type: 'buttonGroup',
      key: 'actions',
      buttons: Array.from({ length: 40 }, (_, index) => ({
        key: `action-${index}`,
        label: `Action ${index}`,
        actionKey: `press-${index}`,
      })),
    };
    const heading: RowModel = {
      type: 'sectionHeader',
      key: 'heading',
      sectionKey: 'position',
      title: 'Pool',
      leadingBadge: { key: 'staking', text: 'Staking', tone: 'success' },
      value: '$1',
      valueHelp: {
        actionKey: 'price-help',
        presentation: 'popover',
        underline: 'dashed',
      },
      style: { valuePlacement: 'afterTitle', titleDecoration: 'none' },
    };
    const asset: IdentityRow = {
      ...row('asset'),
      trailing: [
        {
          kind: 'valuePair',
          primary: '--',
          secondary: '1 ETH',
          primaryHelp: { actionKey: 'missing-price', presentation: 'tooltip' },
        },
      ],
    };
    expect(
      validateSnapshot(snapshot([heading, asset, group])).rows
    ).toHaveLength(3);
    expect(() =>
      validateSnapshot({
        ...snapshot([heading]),
        theme: { successBackground: 'not-a-color' },
      } as unknown as NativeListSnapshot)
    ).toThrow('theme.successBackground');
    expect(() =>
      validateSnapshot(snapshot([{ ...group, buttons: [] }]))
    ).toThrow('buttons');
    expect(() =>
      validateSnapshot(
        snapshot([
          { ...group, buttons: [group.buttons[0]!, group.buttons[0]!] },
        ])
      )
    ).toThrow('duplicate button key');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...group,
            buttons: [{ ...group.buttons[0]!, loading: 'yes' }],
          } as unknown as ButtonGroupRow,
        ])
      )
    ).toThrow('loading');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...heading,
            valueHelp: {
              actionKey: 'price-help',
              underline: 'dashed',
            },
          } as unknown as RowModel,
        ])
      )
    ).toThrow('presentation');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...asset,
            trailing: [
              {
                kind: 'valuePair',
                primary: '--',
                secondary: '1 ETH',
                primaryHelp: {
                  actionKey: 'missing-price',
                  presentation: 'hover',
                },
              },
            ],
          } as unknown as RowModel,
        ])
      )
    ).toThrow('presentation');
    expect(
      applyRowPatches(snapshot([group]), [
        {
          type: 'buttonGroup',
          key: 'actions',
          changes: {
            buttons: [
              {
                key: 'withdraw',
                label: 'Withdraw',
                actionKey: 'withdraw',
                loading: true,
              },
            ],
          },
        },
      ]).rows[0]
    ).toMatchObject({ buttons: [{ loading: true }] });
  });
  it('serializes Activity hideLeading in snapshots and patches and rejects non-booleans', () => {
    const activity: ActivityRow = {
      type: 'activity',
      key: 'tx',
      leading: { kind: 'icon', name: 'ArrowTopOutline' },
      title: 'Send',
      amounts: [{ key: 'send', text: '-1 ETH' }],
      hideLeading: true,
    };
    expect(
      JSON.parse(serializeSnapshot(snapshot([activity]))).rows[0].hideLeading
    ).toBe(true);
    const patch: RowPatch = {
      type: 'activity',
      key: 'tx',
      changes: { hideLeading: false },
    };
    expect(JSON.parse(serializePatches([patch]))[0].changes.hideLeading).toBe(
      false
    );
    expect(
      applyRowPatches(snapshot([activity]), [patch]).rows[0]
    ).toMatchObject({
      hideLeading: false,
      leading: activity.leading,
      amounts: activity.amounts,
    });
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...activity,
            hideLeading: 'false',
          } as unknown as ActivityRow,
        ])
      )
    ).toThrow('hideLeading');
    expect(() =>
      validatePatches([
        {
          type: 'activity',
          key: 'tx',
          changes: { hideLeading: 1 },
        } as unknown as RowPatch,
      ])
    ).toThrow('hideLeading');
  });
  it('keeps identity button, title icon and leading width through snapshots and patches', () => {
    const identity: IdentityRow = {
      ...row('risk'),
      titleIcon: {
        name: 'GasSolid',
        tintColor: '#888888',
        hoverActionKey: 'native-token-info',
      },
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
            image: { uri: 'https://example.com/n.png', width: 16, height: 16 },
            fallbackIcon: { name: 'GlobusOutline' },
          },
        ],
      },
      trailing: [
        {
          kind: 'button',
          label: 'Show',
          actionKey: 'show',
          backgroundColor: '#111111',
        },
      ],
      style: { leadingContentMaxWidthRatio: 0.6 },
    };
    const parsed = JSON.parse(
      serializeSnapshot({
        ...snapshot([identity]),
        theme: {
          background: '#ffffff',
          rowBackground: '#ffffff',
          rowSelectedBackground: '#eeeeee',
          rowHoverBackground: '#dddddd',
          primaryText: '#111111',
          secondaryText: '#222222',
          separator: '#333333',
          accent: '#444444',
          positive: '#555555',
          negative: '#666666',
        },
      })
    );
    expect(parsed.rows[0]).toMatchObject({
      titleIcon: { name: 'GasSolid', hoverActionKey: 'native-token-info' },
      trailing: [{ kind: 'button', actionKey: 'show' }],
      style: { leadingContentMaxWidthRatio: 0.6 },
      leading: {
        fallbackIcon: { size: 28 },
        overlays: [{ fallbackIcon: { name: 'GlobusOutline' } }],
      },
    });
    expect(parsed.theme.rowHoverBackground).toBe('#dddddd');
    expect(
      validatePatches([
        {
          type: 'identity',
          key: identity.key,
          changes: {
            titleIcon: {
              name: 'GasSolid',
              hoverActionKey: 'native-token-info',
            },
            trailing: [{ kind: 'button', label: 'Hide', actionKey: 'hide' }],
            style: { leadingContentMaxWidthRatio: 1 },
          },
        },
      ])
    ).toHaveLength(1);
    for (const invalid of [
      {
        ...identity,
        trailing: [{ kind: 'button', label: '', actionKey: 'show' }],
      },
      {
        ...identity,
        trailing: [{ kind: 'button', label: 'Show', actionKey: '' }],
      },
      {
        ...identity,
        trailing: [
          {
            kind: 'button',
            label: 'Show',
            actionKey: 'show',
            textColor: 'red',
          },
        ],
      },
      { ...identity, titleIcon: { name: '' } },
      { ...identity, titleIcon: { name: 'GasSolid', hoverActionKey: '' } },
      { ...identity, style: { leadingContentMaxWidthRatio: 0 } },
      {
        ...identity,
        leading: {
          kind: 'token',
          overlays: [
            { position: 'bottomRight', text: 'E', fontWeight: 'heavy' },
          ],
        },
      },
      {
        ...identity,
        leading: {
          kind: 'token',
          fallbackIcon: { name: 'CryptoCoinOutline', size: -1 },
        },
      },
      {
        ...identity,
        leading: {
          kind: 'token',
          fallbackIcon: { name: 'CryptoCoinOutline', backgroundColor: 'red' },
        },
      },
      {
        ...identity,
        leading: {
          kind: 'token',
          overlays: [
            {
              position: 'bottomRight',
              fallbackIcon: { name: 'GlobusOutline' },
            },
          ],
        },
      },
      {
        ...identity,
        trailing: [{ kind: 'icon', name: 'EditOutline', buttonStyle: 'other' }],
      },
    ]) {
      expect(() =>
        validateSnapshot(snapshot([invalid as IdentityRow]))
      ).toThrow();
    }
    expect(() =>
      validatePatches([
        {
          type: 'identity',
          key: identity.key,
          changes: {
            trailing: [{ kind: 'button', label: '', actionKey: 'show' }],
          },
        } as RowPatch,
      ])
    ).toThrow('label');
    expect(() =>
      validatePatches([
        {
          type: 'identity',
          key: identity.key,
          changes: { titleIcon: { name: 'GasSolid', hoverActionKey: '' } },
        },
      ])
    ).toThrow('hoverActionKey');
    expect(() =>
      validateSnapshot({
        ...snapshot([identity]),
        theme: { rowHoverBackground: 'red' } as NativeListSnapshot['theme'],
      })
    ).toThrow('rowHoverBackground');
  });
  it('accepts the bounded Market row, verified glyph, styles, and states', () => {
    const styled: MarketRow = {
      ...marketRow(),
      style: {
        horizontalPadding: 20,
        verticalPadding: 12,
        leadingGap: 14,
        titleBadgeGap: 4,
        titleBadgeLayout: 'inline',
        trailingGap: 8,
        contentTrailingGap: 12,
        subtitleTrailingPadding: 8,
        image: {
          width: 32,
          height: 32,
          shape: 'circle',
          contentFit: 'cover',
        },
        title: {
          fontSize: 16,
          fontWeight: 'medium',
          lineHeight: 24,
          lines: 1,
          alignment: 'start',
        },
        change: { fontSize: 14, fontWeight: 'medium', lineHeight: 20 },
        changeWidth: 80,
        lineGap: 4,
        changeHeight: 32,
        changeCornerRadius: 8,
      },
    };
    const states: RowModel[] = [
      styled,
      {
        type: 'system',
        key: 'loading',
        variant: 'loading',
        presentation: 'market',
      },
      {
        type: 'system',
        key: 'empty',
        variant: 'noMatch',
        presentation: 'market',
        message: 'No assets',
      },
      {
        type: 'system',
        key: 'error',
        variant: 'retry',
        presentation: 'market',
        message: 'Try again',
        actionKey: 'market.retry',
        actionText: 'Retry',
      },
      { type: 'system', key: 'end', variant: 'end', presentation: 'market' },
      {
        type: 'system',
        key: 'skeleton',
        variant: 'loading',
        loadingStyle: 'skeleton',
      },
      {
        type: 'system',
        key: 'spinner',
        variant: 'loading',
        loadingStyle: 'spinner',
      },
    ];
    expect(validateSnapshot(snapshot(states)).rows).toEqual(states);
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            type: 'system',
            key: 'invalid',
            variant: 'loading',
            loadingStyle: 'unknown',
          } as unknown as RowModel,
        ])
      )
    ).toThrow('loadingStyle');
  });

  it('rejects blank or malformed Market icon badges and out-of-range styles', () => {
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            leadingAction: {
              kind: 'icon',
              name: 'StarOutline',
              actionKey: '',
            },
          },
        ])
      )
    ).toThrow('leadingAction');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            badges: [{ key: 'bad', iconName: '   ' }],
          } as unknown as MarketRow,
        ])
      )
    ).toThrow('iconName');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            badges: [
              {
                key: 'bad-tint',
                iconName: 'Clock247Outline',
                tintColor: 'green',
              },
            ],
          } as unknown as MarketRow,
        ])
      )
    ).toThrow('tintColor');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            badges: [
              { key: 'bad-size', iconName: 'Clock247Outline', iconSize: 0 },
            ],
          } as unknown as MarketRow,
        ])
      )
    ).toThrow('iconSize');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            badges: [
              {
                key: 'both',
                iconName: 'Clock247Outline',
                icon: {
                  uri: 'https://example.com/issuer.png',
                  width: 14,
                  height: 14,
                },
              },
            ],
          } as unknown as MarketRow,
        ])
      )
    ).toThrow('cannot be combined with iconName');
    const namedBadgeRow: MarketRow = {
      ...marketRow(),
      badges: [
        {
          key: 'always-open',
          iconName: 'Clock247Outline',
          tintColor: '#218358',
          iconSize: 16,
          accessibilityLabel: '24/7',
        },
      ],
    };
    const namedTableRow: MarketRow = {
      ...marketRow(),
      key: 'market-aapl',
      webTable: {
        columns: [{ key: 'name', width: 240 }],
        cells: [
          {
            key: 'name',
            kind: 'asset',
            leading: marketRow().leading,
            title: { text: 'Apple Inc.' },
            badges: [
              {
                key: 'always-open',
                iconName: 'Clock247Outline',
                tintColor: '#218358',
                iconSize: 16,
                accessibilityLabel: '24/7',
              },
            ],
          },
        ],
      },
    };
    expect(
      validateSnapshot(snapshot([namedBadgeRow, namedTableRow])).rows
    ).toEqual([namedBadgeRow, namedTableRow]);
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const previousDev = environment.__DEV__;
    environment.__DEV__ = false;
    try {
      const sanitized = validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            badges: [
              {
                key: 'always-open',
                iconName: 'Clock247Outline',
                tintColor: '#218358',
                iconSize: 16,
              },
              {
                key: 'malformed-extras',
                iconName: 'Clock247Outline',
                icon: {
                  uri: 'https://example.com/issuer.png',
                  width: 14,
                  height: 14,
                },
                tintColor: 'not-a-hex',
                iconSize: 999,
              },
            ],
          } as unknown as MarketRow,
        ])
      );
      expect((sanitized.rows[0] as MarketRow).badges).toEqual([
        {
          key: 'always-open',
          iconName: 'Clock247Outline',
          tintColor: '#218358',
          iconSize: 16,
        },
        {
          key: 'malformed-extras',
          iconName: 'Clock247Outline',
        },
      ]);
    } finally {
      environment.__DEV__ = previousDev;
    }
    expect(() =>
      validateSnapshot(
        snapshot([{ ...marketRow(), style: { changeWidth: 240 } } as MarketRow])
      )
    ).toThrow('changeWidth');
    expect(() =>
      validateSnapshot(
        snapshot([{ ...marketRow(), style: { lineGap: 17 } } as MarketRow])
      )
    ).toThrow('lineGap');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            style: { titleBadgeLayout: 'stacked' },
          } as unknown as MarketRow,
        ])
      )
    ).toThrow('titleBadgeLayout');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            subtitlePrefix: { text: 'Bitcoin', maxWidth: 321 },
          },
        ])
      )
    ).toThrow('subtitlePrefix.maxWidth');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            badges: [
              {
                key: 'oversized',
                text: 'DEX',
                style: { height: 65 },
              },
            ],
          },
        ])
      )
    ).toThrow('badges[0].style.height');
  });

  it('accepts amount plus checkbox on identity rows', () => {
    expect(validateSnapshot(snapshot())).toBeDefined();
  });

  it('accepts only the supported identity presentations', () => {
    expect(
      validateSnapshot(
        snapshot([
          {
            ...row('wallet'),
            presentation: 'walletSidebar',
            draggable: true,
          },
        ])
      ).rows[0]
    ).toMatchObject({ presentation: 'walletSidebar', draggable: true });
    expect(
      validateSnapshot(
        snapshot([{ ...row('account'), presentation: 'accountSelector' }])
      ).rows[0]
    ).toMatchObject({ presentation: 'accountSelector' });
    expect(
      validateSnapshot(
        snapshot([{ ...row('network'), presentation: 'networkSelector' }])
      ).rows[0]
    ).toMatchObject({ presentation: 'networkSelector' });
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...row('invalid-wallet'),
            presentation: 'unsupported',
          } as unknown as IdentityRow,
        ])
      )
    ).toThrow('presentation');
  });

  it('accepts a deterministic hardware wallet group', () => {
    const parent = {
      ...row('hardware'),
      presentation: 'walletSidebar' as const,
    };
    const child = {
      ...row('hidden-1'),
      presentation: 'walletSidebar' as const,
    };
    expect(
      validateSnapshot(
        snapshot([
          {
            type: 'walletGroup',
            key: parent.key,
            parent,
            children: [child],
            draggable: true,
          },
        ])
      ).rows[0]
    ).toMatchObject({ type: 'walletGroup', key: 'hardware' });
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            type: 'walletGroup',
            key: parent.key,
            parent,
            children: [],
            draggable: true,
          },
        ])
      )
    ).toThrow('must contain at least one child wallet');
  });

  it('accepts the account-selector action presentation', () => {
    const action: ActionRow = {
      type: 'action',
      key: 'add-account',
      presentation: 'accountSelector',
      title: 'Add account',
      actionKey: 'account.add',
    };
    expect(validateSnapshot(snapshot([action])).rows[0]).toMatchObject({
      presentation: 'accountSelector',
    });
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...action,
            presentation: 'unsupported',
          } as unknown as ActionRow,
        ])
      )
    ).toThrow('presentation');
  });

  it('accepts only the network-selector section-header presentation', () => {
    const header = {
      type: 'sectionHeader',
      key: 'assets',
      sectionKey: 'assets',
      presentation: 'networkSelector',
      title: 'Networks with assets',
    } as const;
    expect(validateSnapshot(snapshot([header])).rows[0]).toMatchObject({
      presentation: 'networkSelector',
    });
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...header,
            presentation: 'unsupported',
          } as unknown as RowModel,
        ])
      )
    ).toThrow('presentation');
  });

  it('accepts the metric-card contract in grid snapshots', () => {
    const metric: MetricCardRow = {
      type: 'metricCard',
      key: 'balance',
      title: 'Portfolio Value',
      value: '$13.66',
      trend: 'Total P&L +$8.00',
      trendTone: 'positive',
      visual: { kind: 'icon', name: 'ChartTrendingUpOutline' },
    };
    expect(
      validateSnapshot({
        ...snapshot([metric]),
        layout: { kind: 'grid', gridColumns: 2 },
      }).rows[0]
    ).toEqual(metric);
  });

  it('accepts source-backed activity and performance metric cards', () => {
    const metrics: MetricCardRow[] = [
      {
        type: 'metricCard',
        key: 'activity',
        variant: 'activity',
        title: 'ACTIVITY',
        value: '',
        metrics: [
          { key: 'volume', label: 'Volume', value: '$5.13K' },
          {
            key: 'most-traded',
            label: 'Most Traded',
            value: 'BTC',
            visual: {
              kind: 'token',
              image: {
                uri: 'https://uni.onekey-asset.com/static/hyperliquid/BTC.png',
                width: 16,
                height: 16,
              },
              fallbackText: 'BTC',
              backgroundColor: '#FFFFFF',
            },
          },
          { key: 'fees', label: 'Fees Paid', value: '$1.50' },
          { key: 'deposits', label: 'Net Deposits', value: '$13.66' },
          { key: 'trades', label: 'Total Trades', value: '3' },
        ],
      },
      {
        type: 'metricCard',
        key: 'performance',
        variant: 'performance',
        title: 'PERFORMANCE',
        value: '',
        progress: 0.5,
        metrics: [
          { key: 'win-rate', label: 'Win Rate', value: '50.0%' },
          { key: 'profit-factor', label: 'Profit Factor', value: '4.00' },
          { key: 'avg-win', label: 'Avg Win', value: '$20.00' },
          { key: 'avg-loss', label: 'Avg Loss', value: '-$5.00' },
        ],
      },
    ];

    const serialized = serializeSnapshot(snapshot(metrics));
    const rows = JSON.parse(serialized).rows;
    expect(rows[0].metrics).toHaveLength(5);
    expect(rows[0].metrics[1]).toMatchObject({
      value: 'BTC',
      visual: {
        kind: 'token',
        image: {
          uri: 'https://uni.onekey-asset.com/static/hyperliquid/BTC.png',
          width: 16,
          height: 16,
        },
      },
    });
    expect(rows[1]).toMatchObject({ variant: 'performance', progress: 0.5 });
  });

  it('accepts the test-suite matrix of four layouts and ten row models', () => {
    const rows: RowModel[] = [
      row('identity'),
      {
        type: 'rail',
        key: 'rail',
        visual: { kind: 'token', fallbackText: 'BTC' },
        title: 'BTC',
        badge: { key: 'price', text: '80,922.00', tone: 'success' },
        draggable: true,
      },
      {
        type: 'activity',
        key: 'activity',
        leading: { kind: 'token', fallbackText: 'ETH' },
        title: 'Send',
        status: 'Pending',
        footerActions: [{ key: 'speed-up', label: 'Speed up' }],
      },
      {
        type: 'message',
        key: 'message',
        title: 'Sent',
        body: 'Wallet 2 / EVM #1 0x5618...b4b7 sent 0.012 USDG',
        bodyLines: 3,
        time: '1 day ago',
      },
      {
        type: 'dataRow',
        key: 'data',
        columns: [
          {
            key: 'asset',
            text: 'BTC',
            secondaryText: 'Bitcoin $4.35B',
            weight: 3,
          },
          {
            key: 'price',
            text: '80,922.00',
            secondaryText: '+4.45%',
            secondaryTone: 'positive',
            alignment: 'end',
          },
        ],
      },
      {
        type: 'mediaTile',
        key: 'media',
        variant: 'gallery',
        image: {
          uri: 'https://example.com/nft.png',
          width: 640,
          height: 640,
        },
        title: 'Lido Withdrawal NFT…',
        subtitle: 'Lido: stETH Withdrawal NFT',
      },
      {
        type: 'metricCard',
        key: 'metric',
        variant: 'performance',
        title: 'PERFORMANCE',
        value: '',
        progress: 0.5,
        metrics: [
          { key: 'win-rate', label: 'Win Rate', value: '50.0%' },
          { key: 'profit-factor', label: 'Profit Factor', value: '4.00' },
        ],
      },
      {
        type: 'sectionHeader',
        key: 'header',
        sectionKey: 'assets',
        title: 'Networks with assets',
      },
      {
        type: 'action',
        key: 'action',
        title: 'Custom token',
        actionKey: 'token.custom',
      },
      {
        type: 'system',
        key: 'system',
        variant: 'retry',
        message: 'Search failed for other networks',
        actionKey: 'search.retry',
      },
    ];

    expect(rows.map((item) => item.type)).toEqual([
      'identity',
      'rail',
      'activity',
      'message',
      'dataRow',
      'mediaTile',
      'metricCard',
      'sectionHeader',
      'action',
      'system',
    ]);

    const layouts: NativeListSnapshot['layout'][] = [
      { kind: 'linear' },
      { kind: 'sectioned', stickyHeaders: true },
      { kind: 'grid', gridColumns: 2 },
      { kind: 'table' },
    ];
    layouts.forEach((layout) => {
      expect(validateSnapshot({ ...snapshot(rows), layout }).rows).toHaveLength(
        10
      );
    });
  });

  it('keeps rowPressedBackground optional and serializes it when configured', () => {
    const legacyTheme: NativeListTheme = {
      background: '#F7F7F7',
      rowBackground: '#FFFFFF',
      rowSelectedBackground: '#EAF2FF',
      primaryText: '#111111',
      secondaryText: '#6B7280',
      separator: '#E5E7EB',
      accent: '#2F6BFF',
      positive: '#15803D',
      negative: '#DC2626',
    };
    expect(
      validateSnapshot({ ...snapshot(), theme: legacyTheme }).theme
        ?.rowPressedBackground
    ).toBeUndefined();

    const serialized = serializeSnapshot({
      ...snapshot(),
      theme: { ...legacyTheme, rowPressedBackground: '#FFD6A5' },
    });
    expect(JSON.parse(serialized).theme.rowPressedBackground).toBe('#FFD6A5');
  });

  it('preserves source layout padding and spacing semantics', () => {
    const serialized = serializeSnapshot({
      ...snapshot(),
      layout: {
        kind: 'linear',
        contentPadding: 20,
        contentPaddingHorizontal: 20,
        contentPaddingTop: 0,
        contentPaddingBottom: 20,
        itemSpacing: 16,
      },
    });
    expect(JSON.parse(serialized).layout).toMatchObject({
      contentPaddingHorizontal: 20,
      contentPaddingTop: 0,
      contentPaddingBottom: 20,
      itemSpacing: 16,
    });
    expect(() =>
      validateSnapshot({
        ...snapshot(),
        layout: { kind: 'linear', contentPaddingTop: -1 },
      })
    ).toThrow('contentPaddingTop');
  });

  it('accepts history headers and caps message bodies at three lines', () => {
    const history: RowModel = {
      type: 'sectionHeader',
      key: 'history-header',
      sectionKey: 'history-2026-09-03',
      variant: 'history',
      title: '09/03/2026',
    };
    expect(validateSnapshot(snapshot([history])).rows[0]).toEqual(history);
    expect(
      validatePatches([
        {
          type: 'sectionHeader',
          key: 'history-header',
          changes: { variant: 'history' },
        },
      ])
    ).toHaveLength(1);

    const invalidMessage = {
      type: 'message',
      key: 'message-four-lines',
      title: 'Sent',
      body: 'Body',
      bodyLines: 4,
      time: '1 day ago',
    } as unknown as RowModel;
    expect(() => validateSnapshot(snapshot([invalidMessage]))).toThrow(
      'bodyLines'
    );
  });

  it('preserves no-match and end as distinct system states', () => {
    const states: RowModel[] = [
      {
        type: 'system',
        key: 'no-match',
        variant: 'noMatch',
        message: 'No matching tokens found on Ethereum',
      },
      { type: 'system', key: 'end', variant: 'end' },
    ];
    expect(JSON.parse(serializeSnapshot(snapshot(states))).rows).toEqual(
      states
    );
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            type: 'system',
            key: 'unknown-system',
            variant: 'unknown',
          } as unknown as RowModel,
        ])
      )
    ).toThrow('variant');
  });

  it('accepts the fixed summary-header template and validates its action', () => {
    const summary: RowModel = {
      type: 'sectionHeader',
      key: 'network-summary',
      sectionKey: 'network-summary',
      variant: 'summary',
      title: '2 networks selected',
      value: 'Select all',
      valueActionKey: 'selection.all',
    };
    const serialized = serializeSnapshot(snapshot([summary]));
    expect(JSON.parse(serialized).rows[0]).toMatchObject({
      variant: 'summary',
      valueActionKey: 'selection.all',
    });

    expect(() =>
      validateSnapshot(
        snapshot([{ ...summary, variant: 'custom' } as unknown as RowModel])
      )
    ).toThrow('variant');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...summary,
            checkbox: { kind: 'checkbox', state: 'unchecked' },
          },
        ])
      )
    ).toThrow('summary headers');
  });

  it('accepts an indexed vertical sectioned snapshot', () => {
    const indexedRows: RowModel[] = [
      {
        type: 'sectionHeader',
        key: 'section-a',
        sectionKey: 'a',
        indexTitle: 'A',
        title: 'A',
      },
      row('account-a'),
      {
        type: 'sectionHeader',
        key: 'section-b',
        sectionKey: 'b',
        indexTitle: 'B',
        title: 'B',
      },
      row('account-b'),
    ];
    const indexed = validateSnapshot({
      ...snapshot(indexedRows),
      layout: { kind: 'sectioned', stickyHeaders: true },
      capabilities: {
        sectionIndex: {
          enabled: true,
          hapticsEnabled: false,
          centeredInWindow: true,
        },
      },
    });

    expect(indexed.capabilities?.sectionIndex).toEqual({
      enabled: true,
      hapticsEnabled: false,
      centeredInWindow: true,
    });
  });

  it('rejects invalid section-index configuration and titles', () => {
    const header: RowModel = {
      type: 'sectionHeader',
      key: 'section-a',
      sectionKey: 'a',
      indexTitle: 'A',
      title: 'A',
    };
    expect(() =>
      validateSnapshot({
        ...snapshot([header]),
        capabilities: { sectionIndex: { enabled: true } },
      })
    ).toThrow('requires a vertical sectioned layout');
    expect(() =>
      validateSnapshot({
        ...snapshot([header]),
        layout: { kind: 'sectioned', orientation: 'horizontal' },
        capabilities: { sectionIndex: { enabled: true } },
      })
    ).toThrow('requires a vertical sectioned layout');
    expect(() =>
      validateSnapshot({
        ...snapshot([header]),
        layout: { kind: 'sectioned' },
        capabilities: {
          sectionIndex: {
            enabled: true,
            centeredInWindow: 'true' as unknown as boolean,
          },
        },
      })
    ).toThrow('sectionIndex.centeredInWindow');
    expect(() =>
      validateSnapshot({
        ...snapshot([
          header,
          {
            ...header,
            key: 'section-a-duplicate',
            sectionKey: 'a-duplicate',
            indexTitle: 'A\u030A',
          },
          {
            ...header,
            key: 'section-a-ring',
            sectionKey: 'a-ring',
            indexTitle: '\u00C5',
          },
        ]),
        layout: { kind: 'sectioned' },
      })
    ).toThrow('duplicate index title');
    expect(() =>
      validateSnapshot({
        ...snapshot([{ ...header, indexTitle: ' A ' }]),
        layout: { kind: 'sectioned' },
      })
    ).toThrow('leading or trailing whitespace');
    expect(() =>
      validateSnapshot({
        ...snapshot([{ ...header, indexTitle: '123456789' }]),
        layout: { kind: 'sectioned' },
      })
    ).toThrow('8 Unicode code points');
  });

  it('preserves OneKey palette tokens and semantic trailing icons', () => {
    const themed = serializeSnapshot({
      ...snapshot([
        {
          ...row('eth'),
          trailing: [
            {
              kind: 'icon',
              name: 'MinusCircleOutline',
              tintColor: '#CE2C31',
              actionKey: 'token.remove',
            },
          ],
        },
      ]),
      theme: {
        background: '#FFFFFF',
        rowBackground: '#FFFFFF',
        rowSelectedBackground: '#F0F0F0',
        rowPressedBackground: '#E8E8E8',
        subduedBackground: '#F9F9F9',
        strongBackground: '#F0F0F0',
        primaryText: '#202020',
        secondaryText: '#646464',
        disabledText: '#8D8D8D',
        icon: '#646464',
        iconSubdued: '#8D8D8D',
        separator: '#E0E0E0',
        accent: '#108303',
        positive: '#218358',
        negative: '#CE2C31',
        criticalBackground: '#E5484D',
        inverseBackground: '#202020',
        inverseText: '#FCFCFC',
      },
    });
    const parsed = JSON.parse(themed);
    expect(parsed.theme.strongBackground).toBe('#F0F0F0');
    expect(parsed.rows[0].trailing[0]).toEqual(
      expect.objectContaining({
        kind: 'icon',
        name: 'MinusCircleOutline',
        actionKey: 'token.remove',
      })
    );
  });

  it.each([' btc', 'btc ', '\tbtc\n', '\u00a0btc\u3000'])(
    'preserves surrounding whitespace in opaque keys: %j',
    (key) => {
      const initial = {
        ...snapshot([row(key), row('btc')]),
        selection: {
          mode: 'multiple' as const,
          selectedKeys: [key],
          rowPressToggles: true,
        },
      };
      expect(validateSnapshot(initial)).toBe(initial);
      expect(JSON.parse(serializeSnapshot(initial)).rows[0].key).toBe(key);
      const next = applyRowPatches(initial, [
        { type: 'identity', key, changes: { title: 'Updated' } },
      ]);
      expect(next.rows[0]).toMatchObject({ key, title: 'Updated' });
      expect(next.rows[1]).toBe(initial.rows[1]);
      expect(next.selection?.selectedKeys).toEqual([key]);
      expect(() => validateSnapshot(snapshot([row(key), row(key)]))).toThrow(
        'duplicate key'
      );
    }
  );

  it.each(['', ' ', '\t\n', '\u00a0\u3000', 'x'.repeat(257)])(
    'rejects blank or oversized keys: %j',
    (key) => {
      expect(() => validateSnapshot(snapshot([row(key)]))).toThrow(
        'rows[0].key'
      );
      expect(() =>
        validatePatches([
          { type: 'identity', key, changes: { title: 'Updated' } },
        ])
      ).toThrow('patches[0].key');
    }
  );

  it('preserves the 256-code-unit key limit with surrounding whitespace', () => {
    const key = ` ${'x'.repeat(254)} `;
    expect(validateSnapshot(snapshot([row(key)])).rows[0]?.key).toBe(key);
  });

  it('rejects duplicate stable keys', () => {
    expect(() => validateSnapshot(snapshot([row('btc'), row('btc')]))).toThrow(
      'duplicate key'
    );
  });

  it('rejects an unknown row type before renderer lookup', () => {
    const unknown = {
      type: 'unknown',
      key: 'unknown-row',
    } as unknown as RowModel;

    expect(() => validateSnapshot(snapshot([unknown]))).toThrow(
      'rows[0].type: is not supported'
    );
  });

  it('rejects accessory and badge counts above their hard caps', () => {
    const invalid = row('btc') as unknown as {
      trailing: unknown[];
      badges: unknown[];
    };
    invalid.trailing = [
      { kind: 'value', text: '1' },
      { kind: 'value', text: '2' },
      { kind: 'value', text: '3' },
    ];
    invalid.badges = [
      { key: '1', text: '1' },
      { key: '2', text: '2' },
      { key: '3', text: '3' },
    ];
    expect(() =>
      validateSnapshot(snapshot([invalid as unknown as IdentityRow]))
    ).toThrow('supports at most');
  });

  it('requires contiguous group positions', () => {
    const grouped: IdentityRow[] = [
      { ...row('a'), groupId: 'g', groupPosition: 'first' },
      { ...row('b'), groupId: 'g', groupPosition: 'last' },
      row('break'),
      { ...row('c'), groupId: 'g', groupPosition: 'single' },
    ];
    expect(() => validateSnapshot(snapshot(grouped))).toThrow(
      'must be contiguous'
    );
  });

  it('validates OneKeyImage descriptors and header values', () => {
    const invalidUri: IdentityRow = {
      ...row('bad-uri'),
      leading: {
        kind: 'image',
        image: { uri: '   ', width: 40, height: 40 },
      },
    };
    expect(validateSnapshot(snapshot([invalidUri])).rows[0]).toMatchObject({
      leading: { kind: 'token' },
    });

    const invalidOverscan: IdentityRow = {
      ...row('bad-overscan'),
      leading: {
        kind: 'image',
        image: {
          uri: 'https://example.com/image.png',
          width: 40,
          height: 40,
          overscan: 5,
        },
      },
    };
    expect(() => validateSnapshot(snapshot([invalidOverscan]))).toThrow(
      'overscan'
    );

    const invalidHeader = {
      ...row('bad-header'),
      leading: {
        kind: 'image',
        image: {
          uri: 'https://example.com/image.png',
          width: 40,
          height: 40,
          headers: { Authorization: 123 },
        },
      },
    } as unknown as IdentityRow;
    expect(() => validateSnapshot(snapshot([invalidHeader]))).toThrow(
      'headers'
    );
  });

  it('preserves image overlays and semantic value-pair tones', () => {
    const tokenWithNetwork: IdentityRow = {
      ...row('token-with-network'),
      leading: {
        kind: 'token',
        image: {
          uri: 'https://example.com/token.png',
          width: 40,
          height: 40,
        },
        networkImage: {
          uri: 'https://example.com/network.png',
          width: 16,
          height: 16,
        },
        cornerIcon: {
          name: 'ErrorSolid',
          tintColor: '#CE2C31',
          backgroundColor: '#FFFFFF',
        },
      },
      trailing: [
        {
          kind: 'valuePair',
          primary: '$902,617.17',
          secondary: '+4.32%',
          secondaryTone: 'positive',
        },
        {
          kind: 'menu',
          actionKey: 'token.menu',
        },
      ],
    };
    const media: RowModel = {
      type: 'mediaTile',
      key: 'critter-ywin',
      variant: 'gallery',
      image: { uri: 'https://example.com/nft.png', width: 160, height: 160 },
      networkImage: {
        uri: 'https://example.com/solana.png',
        width: 14,
        height: 14,
      },
      title: 'Critter Ywin',
      subtitle: '-',
    };
    const serialized = serializeSnapshot(snapshot([tokenWithNetwork, media]));
    const parsed = JSON.parse(serialized);
    expect(parsed.rows[0].leading.networkImage).toMatchObject({
      uri: 'https://example.com/network.png',
      width: 16,
      height: 16,
    });
    expect(parsed.rows[0].leading.cornerIcon).toEqual({
      name: 'ErrorSolid',
      tintColor: '#CE2C31',
      backgroundColor: '#FFFFFF',
    });
    expect(parsed.rows[0].trailing[0].secondaryTone).toBe('positive');
    expect(parsed.rows[0].trailing[1]).toEqual({
      kind: 'menu',
      actionKey: 'token.menu',
    });
    expect(parsed.rows[1].networkImage.uri).toBe(
      'https://example.com/solana.png'
    );
  });

  it('accepts reserved and error media image states without invented images', () => {
    const mediaRows: RowModel[] = [
      {
        type: 'mediaTile',
        key: 'reserved-nft',
        variant: 'gallery',
        imageState: 'empty',
        title: 'Lido Withdrawal NFT...',
      },
      {
        type: 'mediaTile',
        key: 'failed-nft',
        variant: 'gallery',
        imageState: 'error',
        title: '-',
      },
    ];
    expect(JSON.parse(serializeSnapshot(snapshot(mediaRows))).rows).toEqual(
      mediaRows
    );
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            type: 'mediaTile',
            key: 'missing-image',
            variant: 'gallery',
            title: 'Missing image',
          } as RowModel,
        ])
      )
    ).toThrow('image');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            type: 'mediaTile',
            key: 'invalid-image-state',
            variant: 'gallery',
            imageState: 'loading',
            title: 'Invalid image state',
          } as unknown as RowModel,
        ])
      )
    ).toThrow('imageState');
  });

  it('rejects unsupported value-pair tones', () => {
    const invalid = {
      ...row('invalid-tone'),
      trailing: [
        {
          kind: 'valuePair',
          primary: '$3,836.97',
          secondary: '+4.32%',
          secondaryTone: 'gain',
        },
      ],
    } as unknown as IdentityRow;
    expect(() => validateSnapshot(snapshot([invalid]))).toThrow(
      'secondaryTone'
    );
  });

  it('accepts medium only for a value-pair primary font weight', () => {
    const pair = {
      kind: 'valuePair' as const,
      primary: '$3.00',
      secondary: '1 ETH',
      primaryFontWeight: 'medium' as const,
    };
    expect(
      JSON.parse(
        serializeSnapshot(
          snapshot([
            {
              ...row('weighted-pair'),
              trailing: [pair],
            },
          ])
        )
      ).rows[0].trailing[0].primaryFontWeight
    ).toBe('medium');
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...row('invalid-weight'),
            trailing: [{ ...pair, primaryFontWeight: 'regular' }],
          } as unknown as IdentityRow,
        ])
      )
    ).toThrow('primaryFontWeight');
  });

  it('validates independent segmented value-pair lines in snapshots and patches', () => {
    const pair = {
      kind: 'valuePair' as const,
      primary: '0.001',
      secondary: '$0.01',
      primaryTextSegments: [
        { text: '0.00' },
        { text: '1', style: 'subscript' as const },
      ],
      secondaryTextSegments: [
        { text: '$0.0' },
        { text: '1', style: 'subscript' as const },
      ],
    };
    const item = { ...row('segmented-pair'), trailing: [pair] };
    expect(
      JSON.parse(serializeSnapshot(snapshot([item]))).rows[0].trailing[0]
    ).toMatchObject(pair);
    const patch: RowPatch = {
      type: 'identity',
      key: item.key,
      changes: {
        revision: 2,
        trailing: [{ ...pair, primaryTextSegments: [] }],
      },
    };
    expect(
      JSON.parse(serializePatches([patch]))[0].changes.trailing[0]
        .primaryTextSegments
    ).toEqual([]);
    expect(applyRowPatches(snapshot([item]), [patch]).rows[0]).toMatchObject({
      trailing: [{ ...pair, primaryTextSegments: [] }],
    });
    for (const field of [
      'primaryTextSegments',
      'secondaryTextSegments',
    ] as const) {
      for (const invalid of [
        null,
        {},
        [{ text: 4 }],
        [{ text: '1', style: 'super' }],
        Array.from({ length: 65 }, () => ({ text: '1' })),
        [{ text: 'x'.repeat(4097) }],
        [{ text: 'x'.repeat(2049) }, { text: 'x'.repeat(2049) }],
      ]) {
        const malformed = { ...pair, [field]: invalid };
        expect(() =>
          validateSnapshot(
            snapshot([
              {
                ...item,
                trailing: [malformed],
              } as unknown as IdentityRow,
            ])
          )
        ).toThrow(field);
        expect(() =>
          validatePatches([
            {
              type: 'identity',
              key: item.key,
              changes: { revision: 3, trailing: [malformed] },
            } as unknown as RowPatch,
          ])
        ).toThrow(field);
      }
    }
  });

  it('rejects selection of disabled and structural rows', () => {
    const disabled = { ...row('disabled'), disabled: true };
    expect(() =>
      validateSnapshot({
        ...snapshot([disabled]),
        selection: { mode: 'single', selectedKeys: ['disabled'] },
      })
    ).toThrow('not selectable');
  });

  it('validates empty-state and fixed-footer descriptors', () => {
    const invalid = {
      type: 'system',
      key: 'space',
      variant: 'spacer',
      height: 513,
    } as const;
    expect(() =>
      validateSnapshot({ ...snapshot([]), emptyState: invalid })
    ).toThrow('emptyState.height');
    expect(() =>
      validateSnapshot({ ...snapshot(), fixedFooter: invalid })
    ).toThrow('fixedFooter.height');
  });
});

describe('NativeList patches', () => {
  it('applies a Market quote patch without replacing its image descriptor', () => {
    const initial = snapshot([marketRow()]);
    const leading =
      initial.rows[0]?.type === 'market' ? initial.rows[0].leading : undefined;
    const next = applyRowPatches(initial, [
      {
        type: 'market',
        key: 'market-btc',
        changes: {
          revision: 2,
          price: '$64,240.00',
          change: { text: '+2.41%', tone: 'positive' },
        },
      },
    ]);
    expect(next.rows[0]).toMatchObject({
      revision: 2,
      price: '$64,240.00',
      change: { text: '+2.41%', tone: 'positive' },
    });
    expect(next.rows[0]?.type === 'market' && next.rows[0].leading).toBe(
      leading
    );
  });

  it('applies a keyed batch without changing row order or untouched identity', () => {
    const initial = snapshot();
    const patches: RowPatch[] = [
      {
        type: 'identity',
        key: 'eth',
        changes: { subtitle: 'Updated', revision: 2 },
      },
    ];
    const next = applyRowPatches(initial, patches);
    expect(next.rows.map((item) => item.key)).toEqual(['btc', 'eth']);
    expect(next.rows[0]).toBe(initial.rows[0]);
    expect(next.rows[1]).toMatchObject({
      key: 'eth',
      subtitle: 'Updated',
      revision: 2,
    });
  });

  it('rejects duplicate patch keys and type mismatches', () => {
    const patch: RowPatch = {
      type: 'identity',
      key: 'btc',
      changes: { title: 'BTC' },
    };
    expect(validatePatches([patch, patch])).toHaveLength(1);
    const mismatch = {
      type: 'rail',
      key: 'btc',
      changes: { title: 'BTC' },
    } as RowPatch;
    expect(() => applyRowPatches(snapshot(), [mismatch])).toThrow(
      'does not match row type'
    );
  });

  it('rejects invalid image descriptors before sending a patch', () => {
    const patch = {
      type: 'identity',
      key: 'btc',
      changes: {
        leading: {
          kind: 'image',
          image: {
            uri: 'https://example.com/image.png',
            width: 0,
            height: 40,
          },
        },
      },
    } as RowPatch;
    expect(() => validatePatches([patch])).toThrow('width and height');
  });

  it('validates and applies metric-card patches', () => {
    const metric: MetricCardRow = {
      type: 'metricCard',
      key: 'balance',
      title: 'Total balance',
      value: '$100',
    };
    const initial = snapshot([metric]);
    const patch: RowPatch = {
      type: 'metricCard',
      key: 'balance',
      changes: { value: '$120', trend: '+20%', trendTone: 'positive' },
    };
    expect(applyRowPatches(initial, [patch]).rows[0]).toMatchObject({
      value: '$120',
      trend: '+20%',
      trendTone: 'positive',
    });
  });

  it('validates message body-line patches against the source cap', () => {
    const initial = snapshot([
      {
        type: 'message',
        key: 'notification',
        title: 'Sent',
        body: 'Wallet 2 / EVM #1 sent 0.012 USDG',
        time: '1 day ago',
      },
    ]);
    const patch: RowPatch = {
      type: 'message',
      key: 'notification',
      changes: { bodyLines: 3 },
    };
    expect(applyRowPatches(initial, [patch]).rows[0]).toMatchObject({
      bodyLines: 3,
    });
    expect(() =>
      validatePatches([
        {
          type: 'message',
          key: 'notification',
          changes: { bodyLines: 4 },
        } as unknown as RowPatch,
      ])
    ).toThrow('bodyLines');
  });
});

describe('NativeList production validation', () => {
  const environment = globalThis as typeof globalThis & { __DEV__: boolean };
  const development = environment.__DEV__;
  beforeEach(() => {
    environment.__DEV__ = false;
  });
  afterEach(() => {
    environment.__DEV__ = development;
  });

  it('drops a malformed web leading badge and keeps the data row', () => {
    const badge = {
      text: 'Unverified',
      textColor: '#8a6d00',
      backgroundColor: '#fff4cc',
    };
    const columns = (webLeadingBadge: unknown) =>
      [
        { key: 'asset', text: 'XMR' },
        { key: 'balance', text: '1.00', webLeadingBadge },
      ] as unknown as DataRow['columns'];
    const balance = (webLeadingBadge: unknown) => {
      const [accepted] = validateSnapshot(
        snapshot([
          { type: 'dataRow', key: 'asset', columns: columns(webLeadingBadge) },
        ])
      ).rows;
      return (accepted as DataRow).columns[1];
    };
    expect(balance({ ...badge, actionKey: 'verify', style: {} })).toEqual({
      key: 'balance',
      text: '1.00',
      webLeadingBadge: badge,
    });
    for (const malformed of [
      'Unverified',
      { ...badge, text: ' ' },
      { ...badge, textColor: 'red' },
      { text: badge.text, textColor: badge.textColor },
    ])
      expect(balance(malformed)).toEqual({ key: 'balance', text: '1.00' });
    const [patch] = validatePatches([
      {
        type: 'dataRow',
        key: 'asset',
        changes: { columns: columns({ ...badge, backgroundColor: 'yellow' }) },
      },
    ]);
    expect(patch?.changes).toEqual({
      columns: [
        { key: 'asset', text: 'XMR' },
        { key: 'balance', text: '1.00' },
      ],
    });
  });

  it('sanitizes production decorations while retaining essential action checks', () => {
    const invalid = {
      ...row('risk'),
      secondaryTitleIcon: { name: 'TicketSolid', tintColor: 'red' },
      trailing: [
        { kind: 'button', label: 'Show', actionKey: 'show', textColor: 'red' },
      ],
      style: { leadingContentMaxWidthRatio: 2 },
    } as unknown as IdentityRow;
    const accepted = validateSnapshot(snapshot([invalid]));
    expect(accepted.rows[0]).toMatchObject({
      secondaryTitleIcon: { name: 'TicketSolid' },
      trailing: [{ kind: 'button', label: 'Show', actionKey: 'show' }],
    });
    expect(accepted.rows[0]).not.toHaveProperty('secondaryTitleIcon.tintColor');
    expect(accepted.rows[0]).not.toHaveProperty(
      'style.leadingContentMaxWidthRatio'
    );
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...row('risk'),
            trailing: [{ kind: 'button', label: 'Show', actionKey: '' }],
          },
        ])
      )
    ).toThrow('actionKey');
    expect(
      applyOwnedNativePatches(ownValidatedNativeSnapshot(accepted), [
        {
          type: 'identity',
          key: 'risk',
          changes: {
            trailing: [{ kind: 'button', label: 'Show', actionKey: '' }],
          },
        },
      ]).patches
    ).toEqual([]);
  });

  it('keeps production identity and text without enforcing display budgets', () => {
    const key = ` ${'k'.repeat(257)} `;
    const input = snapshot([
      {
        ...row(key),
        title: 'T'.repeat(4097),
        style: { title: { token: '$bodySm' } },
      },
    ]);
    const next = validateSnapshot(input);
    expect(next.rows[0]).toMatchObject({
      key,
      title: input.rows[0].type === 'identity' ? input.rows[0].title : '',
      style: { title: { fontSize: 12, lineHeight: 16 } },
    });
    expect(input.rows[0]).toMatchObject({
      style: { title: { token: '$bodySm' } },
    });
  });

  it.each([
    { ...row('account'), presentation: 'accountSelector', height: 56 },
    marketRow(),
  ] as const)('rejects missing required $type leading visuals', (validRow) => {
    const input = snapshot([validRow]);
    expect(validateSnapshot(input)).toEqual(input);
    const invalidRow = { ...validRow };
    Reflect.deleteProperty(invalidRow, 'leading');
    expect(() => validateSnapshot(snapshot([invalidRow as RowModel]))).toThrow(
      'rows[0].leading'
    );
  });

  it('normalizes absent images and patch typography before serialization', () => {
    const input = snapshot([
      {
        ...row('image'),
        leading: {
          kind: 'token',
          fallbackText: 'I',
          image: { uri: ' ', width: 32, height: 32 },
        },
      },
    ]);
    expect(validateSnapshot(input).rows[0]).toMatchObject({
      leading: { fallbackText: 'I' },
    });
    const patches: RowPatch[] = [
      {
        type: 'identity',
        key: 'image',
        changes: {
          style: { title: { token: '$bodyLg' } },
          leading: { kind: 'token', image: { uri: '', width: 32, height: 32 } },
        },
      },
    ];
    expect(validatePatches(patches)[0]).toMatchObject({
      changes: {
        style: { title: { fontSize: 16, lineHeight: 24 } },
        leading: { kind: 'token' },
      },
    });
    expect(
      applyRowPatches(validateSnapshot(input), patches).rows[0]
    ).toMatchObject({ style: { title: { fontSize: 16 } } });
  });

  it('allows display index titles and empty patch no-ops', () => {
    const headers: RowModel[] = ['a', 'b'].map((key) => ({
      type: 'sectionHeader',
      key,
      sectionKey: key,
      indexTitle: ' Same title ',
      title: key,
    }));
    expect(validateSnapshot(snapshot(headers)).rows).toHaveLength(2);
    expect(
      validatePatches([{ type: 'identity', key: 'a', changes: {} }])
    ).toEqual([]);
  });

  it('keeps empty image patches consistent with their native JSON payload', () => {
    const initial = snapshot([
      {
        type: 'mediaTile',
        key: 'media',
        variant: 'gallery',
        title: 'Image',
        image: { uri: 'https://example.com/image.png', width: 32, height: 32 },
      },
    ]);
    const patches: RowPatch[] = [
      {
        type: 'mediaTile',
        key: 'media',
        changes: { image: { uri: '', width: 32, height: 32 } },
      },
    ];
    const nativePatches = JSON.parse(serializePatches(patches)) as RowPatch[];
    expect(serializeSnapshot(applyRowPatches(initial, patches))).toBe(
      serializeSnapshot(applyRowPatches(initial, nativePatches))
    );
  });

  it('still rejects duplicate identities, unserializable input and invalid renderer shapes', () => {
    expect(() =>
      validateSnapshot(snapshot([row('same'), row('same')]))
    ).toThrow('duplicate');
    expect(() =>
      validateSnapshot(snapshot([{ ...row('x'), height: Number.NaN }]))
    ).toThrow('finite');
    expect(() =>
      validateSnapshot(
        snapshot([{ ...row('x'), type: 'unknown' } as unknown as RowModel])
      )
    ).toThrow('supported');
    expect(
      validateSnapshot(
        snapshot([{ ...row('x'), trailing: [null] } as unknown as RowModel])
      ).rows[0]
    ).toMatchObject({ trailing: [] });
    const baseline = validateSnapshot(snapshot());
    expect(
      applyRowPatches(baseline, [
        { type: 'identity', key: 'missing', changes: { title: 'No' } },
      ])
    ).toBe(baseline);
  });

  it('retains complete assertions in development', () => {
    environment.__DEV__ = true;
    expect(() => validateSnapshot(snapshot([row('k'.repeat(257))]))).toThrow(
      '256'
    );
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...row('x'),
            leading: {
              kind: 'token',
              image: { uri: '', width: 32, height: 32 },
            },
          },
        ])
      )
    ).not.toThrow();
    expect(
      validatePatches([{ type: 'identity', key: 'x', changes: {} }])
    ).toEqual([]);
  });
});

describe('NativeList style contract', () => {
  const styled = (style: unknown): NativeListSnapshot =>
    snapshot([{ ...row('btc'), style } as RowModel]);

  it('resolves a typography token to numbers before serialization', () => {
    const [first] = validateSnapshot(
      styled({ title: { token: '$bodyLg' }, horizontalPadding: 16 })
    ).rows;
    expect((first as IdentityRow).style).toEqual({
      title: { fontSize: 16, lineHeight: 24, fontWeight: 'regular' },
      horizontalPadding: 16,
    });
    expect(
      serializeSnapshot(styled({ title: { token: '$bodyLg' } }))
    ).not.toContain('$bodyLg');
  });

  it('lets an explicit value override the token it resolves', () => {
    const [first] = validateSnapshot(
      styled({ title: { token: '$bodyLg', fontSize: 15 } })
    ).rows;
    expect((first as IdentityRow).style?.title).toEqual({
      fontSize: 15,
      lineHeight: 24,
      fontWeight: 'regular',
    });
  });

  it('keeps snapshot identity when nothing needs resolving', () => {
    const input = snapshot();
    expect(validateSnapshot(input)).toBe(input);
  });

  it('rejects a style key the template does not declare', () => {
    expect(() => validateSnapshot(styled({ price: { fontSize: 12 } }))).toThrow(
      'is not a style key of the "identity" template'
    );
  });

  it.each(['horizontal', 'vertical'] as const)(
    'keeps the %s identity trailing direction in snapshots and patches',
    (trailingDirection) => {
      const style = { trailingDirection, trailingGap: 8 };
      expect(validateSnapshot(styled(style)).rows[0]).toMatchObject({ style });
      expect(
        validatePatches([
          { type: 'identity', key: 'btc', changes: { style } },
        ])[0]
      ).toMatchObject({ changes: { style } });
    }
  );

  it('rejects invalid or out-of-template trailing directions', () => {
    expect(() =>
      validateSnapshot(styled({ trailingDirection: 'diagonal' }))
    ).toThrow('style.trailingDirection: must be horizontal or vertical');
    expect(() =>
      validatePatches([
        {
          type: 'dataRow',
          key: 'btc',
          changes: { style: { trailingDirection: 'vertical' } },
        },
      ] as unknown as RowPatch[])
    ).toThrow('style.trailingDirection');
  });

  it.each([
    ['title', null],
    ['title', 'large'],
    ['title', []],
    ['image', null],
    ['image', 32],
    ['image', []],
  ])('rejects malformed nested %s styles', (field, value) => {
    expect(() => validateSnapshot(styled({ [field]: value }))).toThrow(
      `style.${field}: must be an object`
    );
  });

  it('rejects arbitrary nested layout styles in snapshots and patches', () => {
    for (const style of [
      { title: { position: 'absolute' } },
      { image: { transform: 'scale(2)' } },
      { subtitle: { color: 123 } },
    ]) {
      expect(() => validateSnapshot(styled(style))).toThrow('style.');
      expect(() =>
        validatePatches([
          { type: 'identity', key: 'btc', changes: { style } },
        ] as unknown as RowPatch[])
      ).toThrow('style.');
    }
  });

  it('rejects an unknown token and out-of-range metrics', () => {
    expect(() =>
      validateSnapshot(styled({ title: { token: '$displayXl' } }))
    ).toThrow('token');
    expect(() => validateSnapshot(styled({ title: { fontSize: 72 } }))).toThrow(
      'fontSize'
    );
    expect(() => validateSnapshot(styled({ lineGap: 17 }))).toThrow('lineGap');
  });

  it.each(['red', '#abc', 'rgb(1, 2, 3)', '$text', '#123456789'])(
    'rejects nonportable style color %s',
    (color) => {
      expect(() => validateSnapshot(styled({ title: { color } }))).toThrow(
        'must be #RRGGBB or #RRGGBBAA'
      );
    }
  );

  it.each(['#123456', '#aAbBcC80'])(
    'accepts shared style color %s',
    (color) => {
      expect(() =>
        validateSnapshot(styled({ title: { color } }))
      ).not.toThrow();
    }
  );

  it('rejects box parameters for template parts that do not exist, including patches', () => {
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            type: 'rail',
            key: 'r',
            title: 'Rail',
            style: { lineGap: 3 },
          } as unknown as RowModel,
        ])
      )
    ).toThrow('style.lineGap');
    expect(() =>
      validatePatches([
        {
          type: 'sectionHeader',
          key: 'h',
          changes: { style: { image: { width: 20 } } },
        } as unknown as RowPatch,
      ])
    ).toThrow('style.image');
    expect(() =>
      validatePatches([
        {
          type: 'dataRow',
          key: 'd',
          changes: { style: { trailingGap: 4 } },
        } as unknown as RowPatch,
      ])
    ).toThrow('style.trailingGap');
  });

  it('validates and resolves a style carried by a patch', () => {
    const patches = validatePatches([
      {
        type: 'identity',
        key: 'btc',
        changes: { style: { subtitle: { token: '$bodySm' } } },
      } as unknown as RowPatch,
    ]);
    expect(
      (patches[0] as unknown as { changes: { style: { subtitle: unknown } } })
        .changes.style.subtitle
    ).toEqual({ fontSize: 12, lineHeight: 16, fontWeight: 'regular' });
    expect(() =>
      validatePatches([
        {
          type: 'identity',
          key: 'btc',
          changes: { style: { change: {} } },
        } as unknown as RowPatch,
      ])
    ).toThrow('is not a style key of the "identity" template');
  });

  it('accepts list chrome and rejects anything outside it', () => {
    const withChrome = (listStyle: unknown): NativeListSnapshot =>
      ({ ...snapshot(), listStyle } as NativeListSnapshot);
    expect(
      validateSnapshot(
        withChrome({
          separator: { inset: 16, color: '#E0E0E0' },
          groupCornerRadius: 8,
        })
      ).listStyle
    ).toEqual({
      separator: { inset: 16, color: '#E0E0E0' },
      groupCornerRadius: 8,
    });
    expect(() =>
      validateSnapshot(withChrome({ separator: { inset: 65 } }))
    ).toThrow('separator.inset');
    expect(() =>
      validateSnapshot(withChrome({ groupCornerRadius: 41 }))
    ).toThrow('groupCornerRadius');
    // Chrome the platforms cannot all honour is rejected rather than ignored.
    expect(() => validateSnapshot(withChrome({ pullToRefresh: {} }))).toThrow(
      'is not a list style key'
    );
    expect(() =>
      validateSnapshot(withChrome({ separator: { thickness: 2 } }))
    ).toThrow('is not a separator style key');
  });

  it('accepts the group outline and rejects malformed values', () => {
    const withChrome = (listStyle: unknown): NativeListSnapshot =>
      ({ ...snapshot(), listStyle } as NativeListSnapshot);
    expect(
      validateSnapshot(
        withChrome({ groupBorderWidth: 0.5, groupBorderColor: '#0000001F' })
      ).listStyle
    ).toEqual({ groupBorderWidth: 0.5, groupBorderColor: '#0000001F' });
    expect(() =>
      validateSnapshot(withChrome({ groupBorderWidth: 5 }))
    ).toThrow('groupBorderWidth');
    expect(() =>
      validateSnapshot(withChrome({ groupBorderColor: 'red' }))
    ).toThrow('listStyle.groupBorderColor: must be #RRGGBB or #RRGGBBAA');
  });

  it('validates the trailing badge accessory', () => {
    const withTrailing = (trailing: unknown): NativeListSnapshot =>
      ({
        ...snapshot(),
        rows: [
          {
            type: 'identity',
            key: 'badge',
            leading: { kind: 'token' },
            title: 'Address',
            trailing,
          },
        ],
      } as unknown as NativeListSnapshot);
    expect(() =>
      validateSnapshot(
        withTrailing([
          {
            kind: 'badge',
            text: 'PermitSingle',
            textColor: '#0D74CE',
            backgroundColor: '#E6F4FE',
          },
        ])
      )
    ).not.toThrow();
    expect(() =>
      validateSnapshot(withTrailing([{ kind: 'badge', text: ' ' }]))
    ).toThrow('text: must be non-blank');
    expect(() =>
      validateSnapshot(
        withTrailing([{ kind: 'badge', text: 'A', textColor: 'blue' }])
      )
    ).toThrow('textColor: must be #RRGGBB or #RRGGBBAA');
    expect(() =>
      validateSnapshot(
        withTrailing([{ kind: 'badge', text: 'A', actionKey: 'press' }])
      )
    ).toThrow('is not a badge key');
  });

  it('validates the separator color with the shared row color format', () => {
    const withChrome = (listStyle: unknown): NativeListSnapshot =>
      ({ ...snapshot(), listStyle } as NativeListSnapshot);
    expect(
      validateSnapshot(withChrome({ separator: { color: '#11223344' } }))
        .listStyle
    ).toEqual({ separator: { color: '#11223344' } });
    for (const color of ['red', '#fff', 'rgba(0,0,0,0.1)', '#1122334', 42]) {
      expect(() =>
        validateSnapshot(withChrome({ separator: { color } }))
      ).toThrow('listStyle.separator.color: must be #RRGGBB or #RRGGBBAA');
    }
  });

  it('accepts every style key sent by the app Market list builder', () => {
    // Mirrors TOKEN_ROW_STYLE, rowStyleForChange, subtitle prefixes and the
    // token/perps badge styles in app-monorepo marketNativeListRows.ts.
    const style = {
      horizontalPadding: 20,
      verticalPadding: 12,
      leadingGap: 14,
      lineGap: 4,
      titleBadgeGap: 4,
      titleBadgeLayout: 'inline',
      trailingGap: 8,
      image: {
        width: 32,
        height: 32,
        shape: 'circle',
        cornerRadius: 16,
        contentFit: 'cover',
      },
      title: {
        fontSize: 16,
        fontWeight: 'medium',
        lineHeight: 24,
        lines: 1,
        alignment: 'start',
      },
      subtitle: {
        fontSize: 12,
        fontWeight: 'regular',
        lineHeight: 16,
        lines: 1,
        alignment: 'start',
      },
      price: {
        fontSize: 16,
        fontWeight: 'medium',
        lineHeight: 24,
        lines: 1,
        alignment: 'end',
      },
      change: {
        fontSize: 13,
        fontWeight: 'medium',
        lineHeight: 20,
        lines: 1,
        alignment: 'center',
      },
      changeWidth: 80,
      changeHeight: 32,
      changeCornerRadius: 8,
    } as const;
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            style,
            badges: [
              {
                key: 'stock-source',
                icon: {
                  uri: 'https://example.com/s.png',
                  width: 14,
                  height: 14,
                },
                style: { height: 14 },
                tone: 'neutral',
              },
              {
                key: 'leverage',
                text: '10x',
                tone: 'info',
                style: {
                  fontSize: 10,
                  fontWeight: 'regular',
                  lineHeight: 16,
                  height: 16,
                  horizontalPadding: 6,
                },
              },
            ],
          } as MarketRow,
        ])
      )
    ).not.toThrow();
  });

  it('keeps the Market style surface intact', () => {
    const [first] = validateSnapshot(
      snapshot([
        {
          ...marketRow(),
          style: { title: { token: '$headingSm' }, changeWidth: 80 },
        } as MarketRow,
      ])
    ).rows;
    expect((first as MarketRow).style?.title).toEqual({
      fontSize: 16,
      lineHeight: 24,
      fontWeight: 'medium',
    });
    expect((first as MarketRow).style?.changeWidth).toBe(80);
  });
});

describe('row container and text layout contract', () => {
  const style = {
    container: {
      height: 120.5,
      backgroundColor: '#12345678',
      opacity: 0.8,
      cornerRadius: 9,
      borderWidth: 1.5,
      borderColor: '#654321',
      contentVerticalAlignment: 'top' as const,
    },
    title: {
      lines: 3 as const,
      truncate: 'clip' as const,
      alignment: 'end' as const,
      verticalAlignment: 'bottom' as const,
      offsetY: -2,
    },
  };

  it('round-trips the same nested surface through snapshots and whole-style replacement patches', () => {
    const base = {
      ...row('text-layout'),
      height: 80,
      backgroundColor: '#FFFFFF',
      opacity: 0.4,
      style,
    };
    expect(
      JSON.parse(serializeSnapshot(snapshot([base]))).rows[0].style
    ).toEqual(style);
    expect(
      validatePatches([{ key: base.key, type: 'identity', changes: { style } }])
    ).toHaveLength(1);
    const cleared = applyRowPatches(snapshot([base]), [
      { key: base.key, type: 'identity', changes: { style: {} } },
    ]);
    expect(cleared.rows[0]).toMatchObject({
      style: {},
      height: 80,
      backgroundColor: '#FFFFFF',
      opacity: 0.4,
    });
  });

  it.each([
    ['container', { width: 120 }],
    ['container', { height: -1 }],
    ['container', { height: 4097 }],
    ['container', { height: NaN }],
    ['container', { height: Infinity }],
    ['container', { opacity: 1.1 }],
    ['container', { borderWidth: -1 }],
    ['container', { backgroundColor: 'red' }],
    ['container', { contentVerticalAlignment: 'stretch' }],
    ['title', { lines: 4 }],
    ['title', { lines: 1.5 }],
    ['title', { truncate: 'middle' }],
    ['title', { verticalAlignment: 'baseline' }],
    ['title', { offsetY: 9 }],
  ])('rejects invalid %s on snapshot and patch paths', (field, value) => {
    const invalid = { [field as string]: value };
    expect(() =>
      validateSnapshot(
        snapshot([{ ...row('invalid'), style: invalid } as IdentityRow])
      )
    ).toThrow('style');
    expect(() =>
      validatePatches([
        {
          key: 'invalid',
          type: 'identity',
          changes: { style: invalid },
        } as RowPatch,
      ])
    ).toThrow('style');
  });
});

describe('declared nested style and line-limit boundaries', () => {
  it.each([
    'color',
    'lines',
    'truncate',
    'alignment',
    'verticalAlignment',
    'offsetY',
    'token',
  ])(
    'rejects undeclared Market badge property %s in snapshots and patches',
    (key) => {
      const values: Record<string, unknown> = {
        color: '#123456',
        lines: 2,
        truncate: 'clip',
        alignment: 'end',
        verticalAlignment: 'top',
        offsetY: 1,
        token: '$bodySm',
      };
      const badges = [
        { key: 'badge', text: 'Badge', style: { [key]: values[key] } },
      ];
      expect(() =>
        validateSnapshot(snapshot([{ ...marketRow(), badges } as MarketRow]))
      ).toThrow('Market badge style key');
      expect(() =>
        validatePatches([
          { key: 'market', type: 'market', changes: { badges } } as RowPatch,
        ])
      ).toThrow('Market badge style key');
    }
  );
  it.each([1.5, NaN, Infinity])(
    'rejects non-integral message bodyLines %s on both update paths',
    (bodyLines) => {
      const message = {
        type: 'message',
        key: 'message',
        title: 'Title',
        body: 'Body',
        time: 'Now',
        bodyLines,
      } as RowModel;
      expect(() => validateSnapshot(snapshot([message]))).toThrow('bodyLines');
      expect(() =>
        validatePatches([
          {
            key: 'message',
            type: 'message',
            changes: { bodyLines },
          } as RowPatch,
        ])
      ).toThrow('bodyLines');
    }
  );
});

describe('Web Market table presentation contract', () => {
  const tableRow = (key = 'table'): MarketRow => ({
    ...marketRow(key),
    webTable: {
      columns: [{ key: 'price', width: 120 }],
      cells: [{ key: 'price', kind: 'text', primary: [{ text: '$42' }] }],
    },
  });

  it('accepts complete Web tables without adding fields to ordinary Market rows', () => {
    const ordinary = marketRow();
    expect(ordinary.webTable).toBeUndefined();
    expect(() =>
      validateSnapshot(snapshot([ordinary, tableRow()]))
    ).not.toThrow();
    expect(serializeSnapshot(snapshot([ordinary]))).not.toContain('webTable');
  });

  it('rejects mismatched columns, non-finite widths, and undeclared cell fields', () => {
    const base = tableRow();
    const invalid = [
      { columns: [{ key: 'other' }], cells: base.webTable!.cells },
      {
        columns: [{ key: 'price', width: Infinity }],
        cells: base.webTable!.cells,
      },
      {
        columns: base.webTable!.columns,
        cells: [
          {
            key: 'price',
            kind: 'text',
            primary: [{ text: '$42' }],
            renderItem: 'unsupported',
          },
        ],
      },
    ];
    for (const webTable of invalid) {
      expect(() =>
        validateSnapshot({
          ...snapshot(),
          rows: [{ ...base, webTable }],
        } as NativeListSnapshot)
      ).toThrow();
    }
  });

  it('rejects the entire late-invalid table patch batch', () => {
    const initial = snapshot([tableRow('a'), tableRow('b')]);
    const before = serializeSnapshot(initial);
    expect(() =>
      applyRowPatches(initial, [
        {
          type: 'market',
          key: 'a',
          changes: {
            price: '$43',
            webTable: {
              columns: [{ key: 'price', width: 120 }],
              cells: [
                { key: 'price', kind: 'text', primary: [{ text: '$43' }] },
              ],
            },
          },
        },
        { type: 'market', key: 'b', changes: { price: '$44' } },
      ])
    ).toThrow();
    expect(serializeSnapshot(initial)).toBe(before);
  });

  it('validates every ordered fallback URI without truncating the chain', () => {
    const base = marketRow();
    const leading = {
      kind: 'token' as const,
      image: {
        uri: 'https://example.com/first.png',
        width: 32,
        height: 32,
        fallbackUris: [
          'https://example.com/second.png',
          'https://example.com/third.png',
        ],
      },
    };
    const serialized = serializeSnapshot(snapshot([{ ...base, leading }]));
    const decoded = JSON.parse(serialized) as { rows: readonly MarketRow[] };
    const decodedLeading = decoded.rows[0]!.leading;
    if (decodedLeading.kind !== 'token')
      throw new Error('Expected token leading');
    expect(decodedLeading.image?.fallbackUris).toEqual(
      leading.image.fallbackUris
    );
    expect(() =>
      validateSnapshot(
        snapshot([
          {
            ...base,
            leading: {
              ...leading,
              image: { ...leading.image, fallbackUris: ['valid', 3] },
            },
          },
        ] as unknown as readonly RowModel[])
      )
    ).toThrow();
  });
});

describe('native Market metric columns', () => {
  const price = { key: 'price', text: '$64,230.00', alignment: 'end' as const };
  const change = {
    key: 'change',
    text: '+2.40%',
    tone: 'positive' as const,
    alignment: 'end' as const,
  };
  const volume = {
    key: 'volume',
    text: '$1.23B',
    secondaryText: '24h',
    alignment: 'end' as const,
  };

  it('keeps ordinary Market rows compact and accepts two or three text metrics', () => {
    expect(serializeSnapshot(snapshot([marketRow()]))).not.toContain('metrics');
    for (const metrics of [
      [price, change],
      [price, change, volume],
    ]) {
      const row = marketRow();
      const next = validateSnapshot(snapshot([{ ...row, metrics }]));
      expect((next.rows[0] as MarketRow).metrics).toEqual(metrics);
      expect((next.rows[0] as MarketRow).badges).toEqual(row.badges);
      expect((next.rows[0] as MarketRow).leadingAction).toEqual(
        row.leadingAction
      );
    }
  });

  it('rejects invalid count, duplicate keys, and unsupported decoration', () => {
    const invalid = [
      [price],
      [price, change, volume, volume],
      [price, { ...change, key: 'price' }],
      [{ ...price, key: '' }, change],
      [{ ...price, weight: 4 }, change],
      [{ ...price, titleIcon: { name: 'SearchOutline' } }, change],
    ];
    for (const metrics of invalid) {
      expect(() =>
        validateSnapshot(snapshot([{ ...marketRow(), metrics } as MarketRow]))
      ).toThrow();
      expect(() =>
        validatePatches([
          {
            type: 'market',
            key: 'market-btc',
            changes: { metrics },
          } as RowPatch,
        ])
      ).toThrow();
    }
  });

  it('patches two to three metrics and uses a full snapshot to return to compact', () => {
    const initial = snapshot([{ ...marketRow(), metrics: [price, change] }]);
    const patched = applyRowPatches(initial, [
      {
        type: 'market',
        key: 'market-btc',
        changes: { metrics: [price, change, volume], price: '$64,231.00' },
      },
    ]);
    expect((patched.rows[0] as MarketRow).metrics).toEqual([
      price,
      change,
      volume,
    ]);
    expect((patched.rows[0] as MarketRow).price).toBe('$64,231.00');
    expect(
      validateSnapshot(snapshot([marketRow()])).rows[0]
    ).not.toHaveProperty('metrics');
  });

  it('rejects malformed metric shape and null removal in development and production', () => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const previous = environment.__DEV__;
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const development of [true, false]) {
        environment.__DEV__ = development;
        for (const metrics of [
          null,
          [price],
          [price, { ...change, key: 'price' }],
          [price, { key: 'change' }],
          [price, { ...change, textSegments: 'bad' }],
          [price, { ...change, textSegments: [null] }],
        ]) {
          expect(() =>
            validateSnapshot(
              snapshot([{ ...marketRow(), metrics } as MarketRow])
            )
          ).toThrow();
          const validate = () =>
            validatePatches([
              {
                type: 'market',
                key: 'market-btc',
                changes: { metrics },
              } as RowPatch,
            ]);
          if (development) expect(validate).toThrow();
          else expect(validate()).toEqual([]);
        }
      }
    } finally {
      environment.__DEV__ = previous;
      warning.mockRestore();
    }
  });

  it('keeps MetricCard values intact in production while trimming only Market decorations', () => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const previous = environment.__DEV__;
    environment.__DEV__ = false;
    try {
      const card: MetricCardRow = {
        type: 'metricCard',
        key: 'activity',
        variant: 'activity',
        title: 'ACTIVITY',
        value: '',
        metrics: [
          {
            key: 'volume',
            label: 'Volume',
            value: '$5K',
            visual: { kind: 'icon', name: 'ChartTrendingUpOutline' },
          },
          { key: 'fees', label: 'Fees', value: '$2' },
        ],
      };
      const accepted = validateSnapshot(snapshot([card]));
      expect((accepted.rows[0] as MetricCardRow).metrics).toEqual(card.metrics);
      const nextMetrics: MetricCardRow['metrics'] = [
        {
          key: 'volume',
          label: 'Volume',
          value: '$6K',
          visual: { kind: 'icon', name: 'ChartTrendingUpOutline' },
        },
        { key: 'fees', label: 'Fees', value: '$3' },
      ];
      const patched = applyRowPatches(accepted, [
        {
          type: 'metricCard',
          key: 'activity',
          changes: { metrics: nextMetrics },
        },
      ]);
      expect((patched.rows[0] as MetricCardRow).metrics).toEqual(nextMetrics);

      const withIcon = [
        { ...price, titleIcon: { name: 'SearchOutline' } },
        change,
      ];
      const market = validateSnapshot(
        snapshot([{ ...marketRow(), metrics: withIcon } as MarketRow])
      );
      expect((market.rows[0] as MarketRow).metrics?.[0]).toEqual(price);
      const marketPatch = validatePatches([
        {
          type: 'market',
          key: 'market-btc',
          changes: { metrics: withIcon },
        } as RowPatch,
      ]);
      expect(
        (marketPatch[0] as Extract<RowPatch, { type: 'market' }>).changes
          .metrics?.[0]
      ).toEqual(price);
    } finally {
      environment.__DEV__ = previous;
    }
  });
});

describe('native row context menu', () => {
  const environment = globalThis as typeof globalThis & { __DEV__: boolean };
  const menu: NonNullable<MarketRow['contextMenu']> = {
    title: 'BTC',
    actions: [
      {
        actionKey: 'market.moveToTop',
        title: 'Move to top',
        iosSystemImage: 'arrow.up.to.line',
        icon: 'AlignTopOutline',
        disabled: true,
      },
      {
        actionKey: 'market.remove',
        title: 'Remove from watchlist',
        iosSystemImage: 'star.slash',
        icon: 'DeleteOutline',
        destructive: true,
      },
    ],
  };
  const withEnvironment = (development: boolean, run: () => void) => {
    const previous = environment.__DEV__;
    environment.__DEV__ = development;
    try {
      run();
    } finally {
      environment.__DEV__ = previous;
    }
  };
  type ContentRow = Extract<RowModel, { contextMenu?: unknown }>;
  const contentRows: readonly ContentRow[] = [
    row('identity'),
    {
      type: 'rail',
      key: 'rail',
      visual: { kind: 'token', fallbackText: 'BTC' },
      title: 'BTC',
    },
    {
      type: 'activity',
      key: 'activity',
      leading: { kind: 'token', fallbackText: 'ETH' },
      title: 'Send',
    },
    {
      type: 'message',
      key: 'message',
      title: 'Sent',
      body: 'Body',
      time: '1 day ago',
    },
    {
      type: 'dataRow',
      key: 'data',
      columns: [
        { key: 'asset', text: 'BTC' },
        { key: 'price', text: '80,922.00' },
      ],
    },
    {
      type: 'mediaTile',
      key: 'media',
      variant: 'gallery',
      imageState: 'empty',
      title: 'NFT',
    },
    { type: 'metricCard', key: 'metric', title: 'PNL', value: '1' },
    marketRow('market'),
  ];
  const otherRows: readonly RowModel[] = [
    {
      type: 'sectionHeader',
      key: 'header',
      sectionKey: 'assets',
      title: 'Assets',
    },
    { type: 'action', key: 'action', title: 'Add', actionKey: 'add' },
    {
      type: 'buttonGroup',
      key: 'buttons',
      buttons: [{ key: 'a', label: 'A', actionKey: 'a' }],
    },
    { type: 'system', key: 'system', variant: 'end' },
  ];

  it.each(
    contentRows.flatMap((item) =>
      [true, false].map((development) => ({ item, development }))
    )
  )(
    'accepts and patches the menu of a $item.type row (development=$development)',
    ({ item, development }) =>
      withEnvironment(development, () => {
        const withMenu: ContentRow = { ...item, contextMenu: menu };
        const next = validateSnapshot(snapshot([withMenu]));
        expect((next.rows[0] as ContentRow).contextMenu).toEqual(menu);
        const [patch] = validatePatches([
          {
            type: item.type,
            key: item.key,
            changes: { contextMenu: menu },
          } as RowPatch,
        ]);
        expect(patch?.changes).toEqual({ contextMenu: menu });
        const cleared = applyRowPatches(snapshot([withMenu]), [
          {
            type: item.type,
            key: item.key,
            changes: { contextMenu: null },
          } as RowPatch,
        ]);
        expect(cleared.rows[0]).not.toHaveProperty('contextMenu');
      })
  );

  it.each(otherRows)('does not accept a menu on a $type row', (item) => {
    const withMenu = { ...item, contextMenu: menu } as unknown as RowModel;
    withEnvironment(true, () =>
      expect(() => validateSnapshot(snapshot([withMenu]))).toThrow()
    );
    withEnvironment(false, () =>
      expect(validateSnapshot(snapshot([withMenu])).rows[0]).not.toHaveProperty(
        'contextMenu'
      )
    );
  });

  it.each([true, false])(
    'keeps a valid menu beside the long-press key (development=%s)',
    (development) =>
      withEnvironment(development, () => {
        const next = validateSnapshot(
          snapshot([{ ...marketRow(), contextMenu: menu }])
        );
        expect((next.rows[0] as MarketRow).contextMenu).toEqual(menu);
        expect((next.rows[0] as MarketRow).longPressActionKey).toBe(
          'market.menu'
        );
        expect(
          validateSnapshot(snapshot([marketRow()])).rows[0]
        ).not.toHaveProperty('contextMenu');
      })
  );

  it('rejects malformed menus in development', () =>
    withEnvironment(true, () => {
      const action = menu.actions[1]!;
      for (const contextMenu of [
        { actions: [] },
        {
          actions: Array.from({ length: 9 }, (_, index) => ({
            ...action,
            actionKey: `a${index}`,
          })),
        },
        { actions: [action, action] },
        { actions: [{ ...action, actionKey: ' ' }] },
        { actions: [{ ...action, title: ' ' }] },
        { actions: [{ ...action, destructive: 'yes' }] },
        { actions: [{ ...action, iosSystemImage: '' }] },
        { actions: [{ ...action, icon: ' ' }] },
        { actions: [{ ...action, systemImage: 'star' }] },
        { actions: [action], subtitle: 'x' },
      ]) {
        expect(() =>
          validateSnapshot(
            snapshot([{ ...marketRow(), contextMenu } as unknown as MarketRow])
          )
        ).toThrow();
        expect(() =>
          validatePatches([
            {
              type: 'market',
              key: 'market-btc',
              changes: { contextMenu },
            } as unknown as RowPatch,
          ])
        ).toThrow();
      }
    }));

  it('keeps only valid unique entries in production and drops an empty menu', () =>
    withEnvironment(false, () => {
      const action = menu.actions[1]!;
      const next = validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            contextMenu: {
              actions: [
                action,
                { ...action, title: 'Duplicate' },
                { ...action, actionKey: 'market.blank', title: ' ' },
                { ...action, actionKey: 'market.flag', destructive: 'yes' },
                ...Array.from({ length: 10 }, (_, index) => ({
                  actionKey: `market.extra${index}`,
                  title: `Extra ${index}`,
                })),
              ],
            },
          } as unknown as MarketRow,
        ])
      );
      const actions = (next.rows[0] as MarketRow).contextMenu?.actions ?? [];
      expect(actions).toHaveLength(8);
      expect(actions[0]).toEqual(action);
      expect(actions[1]).toEqual({
        actionKey: 'market.flag',
        title: action.title,
        iosSystemImage: action.iosSystemImage,
        icon: action.icon,
      });
      const dropped = validateSnapshot(
        snapshot([
          {
            ...marketRow(),
            contextMenu: { actions: [{ ...action, title: '' }] },
          },
        ])
      );
      expect(dropped.rows[0]).not.toHaveProperty('contextMenu');
    }));
});

describe.each([true, false])(
  'canonical input and partial patches (development=%s)',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    let original: boolean;
    const titleImage = {
      image: { uri: 'https://example.com/logo.png', width: 14, height: 14 },
    };
    beforeEach(() => {
      original = environment.__DEV__;
      environment.__DEV__ = development;
    });
    afterEach(() => {
      environment.__DEV__ = original;
    });
    const owned = (rows: readonly RowModel[]) =>
      ownValidatedNativeSnapshot(validateSnapshot(snapshot(rows)));
    const table = (price: string) => ({
      columns: [{ key: 'price', width: 100 }],
      cells: [
        { key: 'price', kind: 'text' as const, primary: [{ text: price }] },
      ],
    });
    const quote = (key: string) => ({
      ...marketRow(key),
      webTable: table('$64,230.00'),
    });
    const replay = (initial: NativeListSnapshot, json: string) => {
      const copy = JSON.parse(JSON.stringify(initial)) as {
        rows: Record<string, unknown>[];
      };
      const patches = JSON.parse(json) as {
        key: string;
        changes: Record<string, unknown>;
      }[];
      patches.forEach((patch) => {
        const target = copy.rows.find((value) => value.key === patch.key)!;
        Object.entries(patch.changes).forEach(([key, value]) => {
          if (value === null) delete target[key];
          else target[key] = value;
        });
      });
      return copy;
    };

    it('normalizes empty image wrappers before strict validation and sends explicit removals', () => {
      const empty = { image: { ...titleImage.image, uri: '   ' } };
      const normalized = validateSnapshot(
        snapshot([{ ...row('btc'), titleImage: empty }])
      );
      expect(normalized.rows[0]).not.toHaveProperty('titleImage');
      const initial = owned([{ ...row('btc'), titleImage }]);
      const accepted = applyOwnedNativePatches(initial, [
        { type: 'identity', key: 'btc', changes: { titleImage: empty } },
      ]);
      expect(accepted.snapshot.rows[0]).not.toHaveProperty('titleImage');
      expect(JSON.parse(accepted.json)[0].changes).toEqual({
        titleImage: null,
      });
      expect(replay(initial, accepted.json)).toEqual(
        JSON.parse(JSON.stringify(accepted.snapshot))
      );
    });

    it('distinguishes explicit null removals from omitted and undefined changes', () => {
      const initial = owned([
        {
          ...row('btc'),
          titleImage,
          titleIcon: { name: 'InfoSolid' },
          subtitle: 'Old',
        },
      ]);
      const retained = applyOwnedNativePatches(initial, [
        {
          type: 'identity',
          key: 'btc',
          changes: { title: 'New', subtitle: undefined, titleImage: undefined },
        },
      ]);
      expect(retained.snapshot.rows[0]).toMatchObject({
        title: 'New',
        subtitle: 'Old',
        titleImage,
      });
      expect(JSON.parse(retained.json)[0].changes).toEqual({ title: 'New' });
      const noOp = applyOwnedNativePatches(initial, [
        { type: 'identity', key: 'btc', changes: { subtitle: undefined } },
      ]);
      expect(noOp.snapshot).toBe(initial);
      expect(noOp.patches).toEqual([]);
      const cleared = applyOwnedNativePatches(initial, [
        {
          type: 'identity',
          key: 'btc',
          changes: { titleImage: null, titleIcon: null, subtitle: null },
        },
      ]);
      expect(cleared.snapshot.rows[0]).not.toHaveProperty('titleImage');
      expect(cleared.snapshot.rows[0]).not.toHaveProperty('titleIcon');
      expect(cleared.snapshot.rows[0]).not.toHaveProperty('subtitle');
      expect(replay(initial, cleared.json)).toEqual(
        JSON.parse(JSON.stringify(cleared.snapshot))
      );
    });

    it('treats headers as a string dictionary in snapshots and patches', () => {
      const image = {
        ...titleImage.image,
        headers: {
          width: 'small',
          height: '10',
          start: '0',
          count: '1',
          key: '   ',
          padding: 'x',
          end: 'z',
        },
      };
      const initial = owned([{ ...row('btc'), titleImage: { image } }]);
      expect(initial.rows[0]).toMatchObject({ titleImage: { image } });
      const next = applyOwnedNativePatches(initial, [
        { type: 'identity', key: 'btc', changes: { titleImage: { image } } },
      ]);
      expect(next.snapshot.rows[0]).toMatchObject({ titleImage: { image } });
    });

    it('rejects missing core snapshot fields and never silently removes a row', () => {
      for (const invalid of [
        { ...row('eth'), title: undefined },
        { ...row('btc') },
        { ...row('eth'), key: undefined },
      ]) {
        expect(() =>
          validateSnapshot(
            snapshot([
              row('btc'),
              invalid as unknown as IdentityRow,
              row('sol'),
            ])
          )
        ).toThrow();
      }
      expect(() =>
        validateSnapshot(
          snapshot([
            {
              type: 'walletGroup',
              key: 'wallet',
              parent: row('wrong-parent'),
              children: [],
            },
          ])
        )
      ).toThrow();
    });

    it('clears stale subtitle overlays in either direction and preserves explicit pairs', () => {
      const initial = owned([
        {
          ...row('btc'),
          subtitle: 'Old',
          subtitleSegments: [{ text: 'Old segment' }],
        },
      ]);
      for (const changes of [
        { subtitle: 'Plain' },
        { subtitleSegments: [{ text: 'New segment' }] },
        { subtitle: '$1', subtitleSegments: [{ text: 'first' }] },
        { subtitleSegments: [] },
      ]) {
        const accepted = applyOwnedNativePatches(initial, [
          { type: 'identity', key: 'btc', changes },
        ]);
        expect(replay(initial, accepted.json)).toEqual(
          JSON.parse(JSON.stringify(accepted.snapshot))
        );
        if ('subtitle' in changes && !('subtitleSegments' in changes))
          expect(accepted.snapshot.rows[0]).not.toHaveProperty(
            'subtitleSegments'
          );
        if (!('subtitle' in changes) && changes.subtitleSegments?.length)
          expect(accepted.snapshot.rows[0]).not.toHaveProperty('subtitle');
      }
    });

    it('enforces base-price synchronization and table coupling while isolating production failures', () => {
      const initial = owned([quote('btc'), quote('eth'), quote('sol')]);
      const changes: readonly RowPatch[] = [
        {
          type: 'market',
          key: 'btc',
          changes: { price: '$2', webTable: table('$2') },
        },
        { type: 'market', key: 'eth', changes: { price: '$3' } },
        {
          type: 'market',
          key: 'sol',
          changes: { price: '$4', webTable: table('$4') },
        },
      ];
      if (development)
        expect(() => applyOwnedNativePatches(initial, changes)).toThrow(
          'webTable'
        );
      else {
        const accepted = applyOwnedNativePatches(initial, changes);
        expect(accepted.patches.map((patch) => patch.key)).toEqual([
          'btc',
          'sol',
        ]);
        expect(accepted.snapshot.rows[1]).toBe(initial.rows[1]);
        expect(replay(initial, accepted.json)).toEqual(
          JSON.parse(JSON.stringify(accepted.snapshot))
        );
      }
      const missingPrice = [
        {
          type: 'market',
          key: 'btc',
          changes: { priceSegments: [{ text: '2', style: 'subscript' }] },
        },
      ] as const;
      if (development)
        expect(() => applyOwnedNativePatches(initial, missingPrice)).toThrow(
          'price'
        );
      else
        expect(applyOwnedNativePatches(initial, missingPrice).snapshot).toBe(
          initial
        );
      const overlay = owned([
        {
          ...marketRow('btc'),
          priceSegments: [
            { text: '$0.0' },
            { text: '4', style: 'subscript' },
            { text: '42' },
          ],
        },
      ]);
      const updated = applyOwnedNativePatches(overlay, [
        { type: 'market', key: 'btc', changes: { price: '$0.01' } },
      ]);
      expect(updated.snapshot.rows[0]).toMatchObject({ price: '$0.01' });
      expect(JSON.parse(updated.json)[0].changes).toEqual({
        price: '$0.01',
        priceSegments: null,
      });
      for (const segments of [[], null]) {
        const cleared = applyOwnedNativePatches(overlay, [
          { type: 'market', key: 'btc', changes: { priceSegments: segments } },
        ]);
        expect(cleared.snapshot.rows[0]).not.toHaveProperty('priceSegments');
        expect(cleared.snapshot.rows[0]).toMatchObject({ price: '$64,230.00' });
      }
      const paired = applyOwnedNativePatches(overlay, [
        {
          type: 'market',
          key: 'btc',
          changes: {
            price: '$0.000001',
            priceSegments: [
              { text: '$0.0' },
              { text: '5', style: 'subscript' },
              { text: '1' },
            ],
          },
        },
      ]);
      expect(paired.snapshot.rows[0]).toMatchObject({ price: '$0.000001' });
    });

    it('merges repeated-key changes before validating one atomic target', () => {
      const initial = owned([marketRow('btc')]);
      const accepted = applyOwnedNativePatches(initial, [
        {
          type: 'market',
          key: 'btc',
          changes: { priceSegments: [{ text: '$2' }] },
        },
        { type: 'market', key: 'btc', changes: { price: '$2' } },
      ]);
      expect(accepted.patches).toHaveLength(1);
      expect(accepted.snapshot.rows[0]).toMatchObject({
        price: '$2',
        priceSegments: [{ text: '$2' }],
      });
    });

    it('does not read unmodified row content while validating a patch', () => {
      let reads = 0;
      const unchanged = row('eth');
      Object.defineProperty(unchanged, 'title', {
        enumerable: true,
        get() {
          reads += 1;
          return 'ETH';
        },
      });
      const initial = ownValidatedNativeSnapshot(
        snapshot([row('btc'), unchanged])
      );
      reads = 0;
      const accepted = applyOwnedNativePatches(initial, [
        { type: 'identity', key: 'btc', changes: { titleImage } },
      ]);
      expect(reads).toBe(0);
      expect(accepted.snapshot.rows[1]).toBe(initial.rows[1]);
    });

    it('contains production decoration errors but preserves financial and actionable controls', () => {
      const invalid = {
        ...row('btc'),
        titleImage: {
          ...titleImage,
          image: { ...titleImage.image, width: 48, height: 20 },
        },
        titleIcon: { name: 'InfoSolid', tintColor: 'bad-color' },
        trailing: [
          {
            kind: 'valuePair',
            primary: '$1',
            secondary: '1 BTC',
            primaryFontWeight: 'bold',
          },
        ],
      } as unknown as IdentityRow;
      if (development)
        expect(() => validateSnapshot(snapshot([invalid]))).toThrow();
      else {
        const accepted = validateSnapshot(snapshot([invalid]));
        expect(accepted.rows[0]).toMatchObject({
          titleImage: { image: { width: 20, height: 20 } },
          titleIcon: { name: 'InfoSolid' },
          trailing: [{ kind: 'valuePair', primary: '$1', secondary: '1 BTC' }],
        });
        expect(accepted.rows[0]).not.toHaveProperty('titleIcon.tintColor');
        expect(accepted.rows[0]).not.toHaveProperty(
          'trailing.0.primaryFontWeight'
        );
      }
      expect(() =>
        validateSnapshot(
          snapshot([
            {
              ...row('btc'),
              trailing: [{ kind: 'button', label: 'Send', actionKey: '' }],
            },
          ])
        )
      ).toThrow();
    });
  }
);

it('isolates a failed production coupled group without dropping unrelated rows', () => {
  const environment = globalThis as typeof globalThis & { __DEV__: boolean };
  const original = environment.__DEV__;
  environment.__DEV__ = false;
  try {
    const initial = ownValidatedNativeSnapshot(
      validateSnapshot(
        snapshot([
          { ...row('a'), groupId: 'coupled', groupPosition: 'first' },
          { ...row('b'), groupId: 'coupled', groupPosition: 'last' },
          row('independent'),
        ])
      )
    );
    const accepted = applyOwnedNativePatches(initial, [
      { type: 'identity', key: 'a', changes: { title: 'Rejected with group' } },
      {
        type: 'identity',
        key: 'b',
        changes: { trailing: [{ kind: 'valuePair', primary: '$2' }] },
      } as unknown as RowPatch,
      {
        type: 'identity',
        key: 'independent',
        changes: { title: 'Accepted independently' },
      },
      { type: 'identity', key: 'missing', changes: { title: 'Unknown' } },
    ]);
    expect(accepted.patches.map((patch) => patch.key)).toEqual(['independent']);
    expect(accepted.snapshot.rows[0]).toBe(initial.rows[0]);
    expect(accepted.snapshot.rows[1]).toBe(initial.rows[1]);
    expect(accepted.snapshot.rows[2]).toMatchObject({
      title: 'Accepted independently',
    });
  } finally {
    environment.__DEV__ = original;
  }
});

it('sanitizes optional production styles and images without changing valid style dimensions', () => {
  const environment = globalThis as typeof globalThis & { __DEV__: boolean };
  const original = environment.__DEV__;
  environment.__DEV__ = false;
  try {
    const result = validateSnapshot(
      snapshot([
        {
          ...row('styled'),
          titleImage: {
            image: { uri: 'ftp://invalid', width: 14, height: 14 },
          },
          titleIcon: 123,
          style: {
            container: { cornerRadius: 12, backgroundColor: 'invalid' },
            image: { width: 28, height: 28 },
            title: {
              fontSize: 'invalid',
              color: 'invalid',
              token: '$bodySm',
              extra: { width: 'metadata' },
            },
          },
        } as unknown as IdentityRow,
      ])
    );
    expect(result.rows[0]).not.toHaveProperty('titleImage');
    expect(result.rows[0]).not.toHaveProperty('titleIcon');
    expect(result.rows[0]).toMatchObject({
      style: {
        container: { cornerRadius: 12 },
        image: { width: 28, height: 28 },
        title: { fontSize: 12, lineHeight: 16 },
      },
    });
    const cleared = validateSnapshot(
      snapshot([{ ...row('styled'), style: false } as unknown as IdentityRow])
    );
    expect(cleared.rows[0]).not.toHaveProperty('style');
  } finally {
    environment.__DEV__ = original;
  }
});

it('clears an existing production title image when its replacement cannot be sanitized', () => {
  const environment = globalThis as typeof globalThis & { __DEV__: boolean };
  const original = environment.__DEV__;
  environment.__DEV__ = false;
  try {
    const titleImage = {
      image: { uri: 'https://example.com/old.png', width: 14, height: 14 },
      hoverActionKey: 'old-help',
    };
    const initial = ownValidatedNativeSnapshot(
      validateSnapshot(
        snapshot([{ ...row('stock'), titleImage }, row('untouched')])
      )
    );
    for (const replacement of [
      { image: { uri: 'ftp://invalid', width: 14, height: 14 } },
      {},
      { image: null },
      { image: { uri: 'https://example.com/new.png', width: 0, height: 14 } },
    ]) {
      const patches = [
        {
          type: 'identity',
          key: 'stock',
          changes: { titleImage: replacement },
        },
      ] as unknown as readonly RowPatch[];
      expect(validatePatches(patches)).toEqual([
        { type: 'identity', key: 'stock', changes: { titleImage: null } },
      ]);
      const accepted = applyOwnedNativePatches(initial, patches);
      expect(accepted.snapshot.rows[0]).not.toHaveProperty('titleImage');
      expect(JSON.parse(accepted.json)).toEqual([
        { type: 'identity', key: 'stock', changes: { titleImage: null } },
      ]);
      expect(accepted.snapshot.rows[1]).toBe(initial.rows[1]);
      expect(initial.rows[0]).toMatchObject({ titleImage });
    }
  } finally {
    environment.__DEV__ = original;
  }
});

describe.each([true, false])(
  'bounded tables in development=%s',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    const columns = Array.from({ length: 7 }, (_, n) => ({
      key: 'col-' + n,
      text: String(n),
    }));
    const compact: DataRow = {
      type: 'dataRow',
      key: 'tx',
      columns: columns.slice(0, 2),
    };
    const original = environment.__DEV__;
    beforeEach(() => {
      environment.__DEV__ = development;
    });
    afterEach(() => {
      environment.__DEV__ = original;
    });
    it('requires nonblank spoken text when a subscript line relies on the generated label', () => {
      const subscript = [{ text: '5', style: 'subscript' as const }];
      const detail = {
        ...compact,
        tableColumns: [
          { ...columns[0], secondaryTextSegments: subscript },
          columns[1],
        ],
      };
      for (const accessibilityLabel of [undefined, '  ']) {
        const validate = () =>
          validateSnapshot(snapshot([{ ...detail, accessibilityLabel }]));
        if (development) expect(validate).toThrow(/secondaryText/);
        else expect(validate().rows[0]).toEqual(detail);
      }
      expect(() =>
        validateSnapshot(
          snapshot([{ ...detail, accessibilityLabel: 'Complete balance' }])
        )
      ).not.toThrow();
      const blankPrimary = {
        ...detail,
        tableColumns: [
          { ...columns[0], text: '  ', textSegments: subscript },
          columns[1],
        ],
      };
      const validatePrimary = () => validateSnapshot(snapshot([blankPrimary]));
      if (development) expect(validatePrimary).toThrow(/tableColumns.*text/);
      else expect(validatePrimary().rows[0]).toEqual(blankPrimary);
      expect(() =>
        validateSnapshot(
          snapshot([
            {
              ...detail,
              tableColumns: [
                {
                  ...columns[0],
                  secondaryText: '0.000001 ETH',
                  secondaryTextSegments: subscript,
                },
                columns[1],
              ],
            },
          ])
        )
      ).not.toThrow();
    });

    it('checks spoken text after merging table and label patches', () => {
      const detail = { ...compact, tableColumns: columns.slice(0, 2) };
      const before = snapshot([detail]);
      const tableColumns = [
        {
          ...columns[0],
          secondaryTextSegments: [{ text: '5', style: 'subscript' as const }],
        },
        columns[1],
      ];
      const patch: RowPatch = {
        type: 'dataRow',
        key: detail.key,
        changes: { tableColumns },
      };
      const applyWithoutLabel = () => applyRowPatches(before, [patch]);
      if (development) expect(applyWithoutLabel).toThrow(/secondaryText/);
      else expect(applyWithoutLabel().rows[0]).toMatchObject({ tableColumns });

      const withLabel = applyRowPatches(before, [
        patch,
        {
          type: 'dataRow',
          key: detail.key,
          changes: { accessibilityLabel: 'Complete balance' },
        },
      ]);
      expect(withLabel.rows[0]).toMatchObject({
        tableColumns,
        accessibilityLabel: 'Complete balance',
      });

      const clearLabel: RowPatch = {
        type: 'dataRow',
        key: detail.key,
        changes: { accessibilityLabel: null },
      };
      const applyClear = () => applyRowPatches(withLabel, [clearLabel]);
      if (development) expect(applyClear).toThrow(/secondaryText/);
      else expect(applyClear().rows[0]).toEqual({ ...detail, tableColumns });

      const completeColumns = [
        { ...tableColumns[0], secondaryText: '0.000001 ETH' },
        columns[1],
      ];
      const completed = applyRowPatches(withLabel, [
        clearLabel,
        {
          type: 'dataRow',
          key: detail.key,
          changes: { tableColumns: completeColumns },
        },
      ]);
      expect(completed.rows[0].accessibilityLabel).toBeUndefined();
      expect(completed.rows[0]).toMatchObject({
        tableColumns: completeColumns,
      });
    });

    it('clears blank table labels in snapshots and label-only wire patches', () => {
      const detail = { ...compact, tableColumns: columns.slice(0, 2) };
      expect(
        validateSnapshot(snapshot([{ ...detail, accessibilityLabel: '  ' }]))
          .rows[0]
      ).toEqual(detail);
      const before = snapshot([{ ...detail, accessibilityLabel: 'Override' }]);
      const result = applyOwnedNativePatches(before, [
        {
          type: 'dataRow',
          key: detail.key,
          changes: { accessibilityLabel: '  ' },
        },
      ]);
      expect(result.snapshot.rows[0]).toEqual(detail);
      expect(JSON.parse(result.json)[0].changes).toEqual({
        accessibilityLabel: null,
      });
    });

    it('keeps displayable table data in production snapshots and wire patches', () => {
      const base = { ...compact, tableColumns: columns.slice(0, 2) };
      const long = 'x'.repeat(4096);
      const malformed = {
        ...columns[0],
        text: long + 'x',
        unknown: 'discard',
        leading: { kind: 'token' as const, unknown: true },
        actionKey: 'copy',
        accessibilityLabel: '  ',
        textSegments: Array.from({ length: 65 }, () => ({ text: 'x' })),
        secondaryTextSegments: [{ text: long.slice(1) }, { text: 'yz' }],
      };
      const changes = {
        tableColumns: [malformed, columns[1]],
        style: { columnGap: 72 },
      };
      const validate = () =>
        validateSnapshot(snapshot([{ ...base, ...changes }, row('other')]));
      const apply = () =>
        applyOwnedNativePatches(snapshot([base]), [
          { type: 'dataRow', key: base.key, changes },
        ]);
      if (development) {
        for (const field of [
          { unknown: true },
          { leading: { kind: 'token' as const, unknown: true } },
          { actionKey: 'copy', accessibilityLabel: '' },
          { text: long + 'x' },
          { textSegments: malformed.textSegments },
          { secondaryTextSegments: malformed.secondaryTextSegments },
        ]) {
          expect(() =>
            validateSnapshot(
              snapshot([
                {
                  ...base,
                  tableColumns: [{ ...columns[0], ...field }, columns[1]],
                },
              ])
            )
          ).toThrow();
        }
        expect(() =>
          validateSnapshot(snapshot([{ ...base, style: changes.style }]))
        ).toThrow(/columnGap/);
        expect(apply).toThrow();
      } else {
        const expected = {
          tableColumns: [
            {
              key: columns[0].key,
              text: long,
              leading: { kind: 'token' },
              textSegments: malformed.textSegments.slice(0, 64),
              secondaryTextSegments: [{ text: long.slice(1) }, { text: 'y' }],
            },
            columns[1],
          ],
          style: { columnGap: 64 },
        };
        expect(validate().rows).toEqual([
          { ...base, ...expected },
          row('other'),
        ]);
        const result = apply();
        expect(result.snapshot.rows[0]).toEqual({ ...base, ...expected });
        expect(JSON.parse(result.json)[0].changes).toEqual(expected);
        expect(malformed.text.length).toBe(4097);
        const runs = [{ text: 'x'.repeat(4095) + '💰', style: 'subscript' }];
        const withoutPlainText = { key: columns[0].key, textSegments: runs };
        const raw = [
          withoutPlainText,
          columns[1],
        ] as unknown as DataRow['tableColumns'];
        const accepted = validateSnapshot(
          snapshot([{ ...base, tableColumns: raw }])
        );
        expect(accepted.rows[0]).toMatchObject({
          tableColumns: [
            {
              key: columns[0].key,
              text: '',
              textSegments: [{ text: 'x'.repeat(4095), style: 'subscript' }],
            },
            columns[1],
          ],
        });
      }
    });

    it('updates visible quotes while retaining the inactive Web presentation', () => {
      const selector = {
        ...marketRow(),
        tableColumns: columns,
        webTable: {
          columns: [{ key: 'price', width: 80 }],
          cells: [
            { key: 'price', kind: 'text' as const, primary: [{ text: '$1' }] },
          ],
        },
      };
      const next = {
        ...selector,
        price: '$2',
        tableColumns: [{ ...columns[0], text: '$2' }, ...columns.slice(1)],
      };
      const before = validateSnapshot(snapshot([selector]));
      const after = validateSnapshot(snapshot([next]));
      const patches = planNativeListPatches(before, after);
      expect(patches).toHaveLength(1);
      expect(applyRowPatches(before, patches!).rows).toEqual(after.rows);
    });

    it.each(['inline', 'below'] as const)(
      'clears table buttons while retaining %s placement',
      (actionPlacement) => {
        const first = { ...columns[0], actionPlacement };
        const action = {
          name: 'Copy3Outline',
          actionKey: 'copy',
          accessibilityLabel: 'Copy',
        };
        const before = validateSnapshot(
          snapshot([{
            ...compact,
            tableColumns: [{ ...first, actions: [action] }, columns[1]],
          }])
        );
        const tableColumns = [{ ...first, actions: [] }, columns[1]];
        const result = applyOwnedNativePatches(before, [
          { type: 'dataRow', key: compact.key, changes: { tableColumns } },
        ]);
        expect(result.snapshot.rows[0]).toMatchObject({ tableColumns });
        expect(JSON.parse(result.json)[0].changes.tableColumns).toEqual(
          tableColumns
        );
      }
    );

    it('requires a table patch array before normalizing nested images', () => {
      const before = snapshot([
        {
          ...compact,
          tableColumns: [
            { ...columns[0], actionKey: 'copy', accessibilityLabel: 'Copy' },
            columns[1],
          ],
        },
      ]);
      const apply = () =>
        applyRowPatches(before, [
          {
            type: 'dataRow',
            key: compact.key,
            // @ts-expect-error Malformed input at the JSON boundary.
            changes: { tableColumns: { uri: '', width: 24, height: 24 } },
          },
        ]);
      if (development) expect(apply).toThrow(/tableColumns/);
      else expect(apply().rows).toEqual(before.rows);
    });

    it.each([
      {
        scenario: 'array-valued icon placement',
        extra: {
          actions: [
            {
              name: 'Copy3Outline',
              actionKey: 'copy',
              accessibilityLabel: 'Copy',
            },
          ],
          // Malformed input from a JSON snapshot or wire patch.
          actionPlacement: ['inline'] as unknown as 'inline',
        },
        retained: {
          actions: [
            {
              name: 'Copy3Outline',
              actionKey: 'copy',
              accessibilityLabel: 'Copy',
            },
          ],
        },
        devError: /actionPlacement/,
      },
      {
        scenario: 'duplicate icon actions',
        extra: {
          actions: [
            {
              name: 'Copy3Outline',
              actionKey: 'copy',
              accessibilityLabel: 'Copy',
            },
            {
              name: 'OpenOutline',
              actionKey: 'copy',
              accessibilityLabel: 'Open',
            },
          ],
        },
        retained: {
          actions: [
            {
              name: 'Copy3Outline',
              actionKey: 'copy',
              accessibilityLabel: 'Copy',
            },
          ],
        },
        devError: /duplicate action key/,
      },
      {
        scenario: 'image-like column metadata',
        extra: {
          uri: '',
          height: 24,
          leading: {
            kind: 'token' as const,
            image: { uri: '', width: 24, height: 24 },
          },
        },
        retained: { leading: { kind: 'token' } },
        devError: /table column field/,
      },
      {
        scenario: 'empty runs at the segment limit',
        extra: {
          textSegments: [
            ...Array.from({ length: 64 }, () => ({ text: '' })),
            { text: '$42' },
          ],
          secondaryTextSegments: [{ text: '', style: 'subscript' as const }],
        },
        retained: {},
        devError: /64 segments/,
      },
    ])(
      'preserves table values for $scenario in snapshots and wire patches',
      ({ extra, retained, devError }) => {
        const initial = { ...columns[0], width: 80 };
        const updated = { ...initial, text: '$42', secondaryText: 'USD' };
        const tableColumns = [{ ...updated, ...extra }, columns[1]];
        const before = snapshot([
          { ...compact, tableColumns: [initial, columns[1]] },
        ]);
        const validate = () =>
          validateSnapshot(snapshot([{ ...compact, tableColumns }]));
        const apply = () =>
          applyOwnedNativePatches(before, [
            { type: 'dataRow', key: compact.key, changes: { tableColumns } },
          ]);
        if (development) {
          expect(validate).toThrow(devError);
          expect(apply).toThrow(devError);
        } else {
          const expected = [{ ...updated, ...retained }, columns[1]];
          expect(validate().rows[0]).toEqual({
            ...compact,
            tableColumns: expected,
          });
          const result = apply();
          expect(result.snapshot.rows[0]).toEqual({
            ...compact,
            tableColumns: expected,
          });
          expect(JSON.parse(result.json)).toEqual([
            {
              type: 'dataRow',
              key: compact.key,
              changes: { tableColumns: expected },
            },
          ]);
        }
      }
    );

    it('normalizes unavailable cell images identically in snapshots and patches', () => {
      const before = validateSnapshot(
        snapshot([{ ...compact, tableColumns: columns.slice(0, 2) }])
      );
      for (const uri of development
        ? ['']
        : ['', 'ftp://example.org/coin.png']) {
        const tableColumns = [
          {
            ...columns[0],
            text: 'updated',
            leading: {
              kind: 'token' as const,
              image: { uri, width: 24, height: 24 },
            },
          },
          columns[1],
        ];
        const expected = validateSnapshot(
          snapshot([{ ...compact, tableColumns }])
        );
        expect(
          applyRowPatches(before, [
            { key: compact.key, type: 'dataRow', changes: { tableColumns } },
          ]).rows
        ).toEqual(expected.rows);
      }
    });

    it('rejects nameless icons and bounds both formatted lines', () => {
      const invalidIcon = {
        ...compact,
        tableColumns: [
          { ...columns[0], leading: { kind: 'icon' as const, name: '  ' } },
          columns[1],
        ],
      };
      if (development)
        expect(() => validateSnapshot(snapshot([invalidIcon]))).toThrow();
      else
        expect(validateSnapshot(snapshot([invalidIcon])).rows[0]).toMatchObject(
          {
            tableColumns: [{ leading: { kind: 'token' } }, columns[1]],
          }
        );
    });

    it('bounds detail and selector columns separately and rejects duplicate identities', () => {
      const detail = { ...compact, tableColumns: columns.slice(0, 6) };
      const selector = { ...marketRow(), tableColumns: columns };
      expect(validateSnapshot(snapshot([detail, selector])).rows).toEqual([
        detail,
        selector,
      ]);
      expect(() =>
        validateSnapshot(snapshot([{ ...detail, tableColumns: columns }]))
      ).toThrow();
      expect(() =>
        validateSnapshot(
          snapshot([{ ...selector, tableColumns: [...columns, columns[0]] }])
        )
      ).toThrow();
      expect(() =>
        validateSnapshot(
          snapshot([{ ...detail, tableColumns: [columns[0], columns[0]] }])
        )
      ).toThrow();
    });
    it('validates table geometry and patches selector prices with their fallback', () => {
      const selector = {
        ...marketRow(),
        tableColumns: columns,
        style: { columnGap: 4 },
      };
      expect(() =>
        validateSnapshot(
          snapshot([
            {
              ...selector,
              tableColumns: [{ ...columns[0], width: 0 }, columns[1]],
            },
          ])
        )
      ).toThrow();
      const next = {
        ...selector,
        price: '$101',
        tableColumns: columns.map((col, i) =>
          i === 2 ? { ...col, text: '$101' } : col
        ),
      };
      const before = snapshot([selector]);
      const after = snapshot([next]);
      const patches = planNativeListPatches(before, after)!;
      expect(patches).toHaveLength(1);
      expect(applyRowPatches(before, patches).rows).toEqual(after.rows);
    });
    it('patches values and requires structural snapshots for widths and reorder', () => {
      const detail = { ...compact, tableColumns: columns.slice(0, 6) };
      const before = snapshot([detail]);
      const changed = detail.tableColumns.map((col, i) =>
        i === 3 ? { ...col, text: '$37' } : col
      );
      const after = snapshot([
        {
          ...detail,
          tableColumns: changed,
          columns: [columns[0], { ...columns[1], text: '$37' }],
        },
      ]);
      const patches = planNativeListPatches(before, after)!;
      expect(patches).toHaveLength(1);
      expect(applyRowPatches(before, patches).rows).toEqual(after.rows);
      for (const structural of [
        changed.slice().reverse(),
        changed.map((col) => ({ ...col, width: 42 })),
      ]) {
        expect(
          planNativeListPatches(
            before,
            snapshot([{ ...detail, tableColumns: structural }])
          )
        ).toBeUndefined();
      }
    });
  }
);

describe.each([true, false])(
  'list-level theme and list style in development=%s',
  (development) => {
    const environment = globalThis as typeof globalThis & { __DEV__: boolean };
    let original: boolean;
    beforeEach(() => {
      original = environment.__DEV__;
      environment.__DEV__ = development;
    });
    afterEach(() => {
      environment.__DEV__ = original;
    });

    const theme: NativeListTheme = {
      background: '#191919',
      rowBackground: '#191919',
      rowSelectedBackground: '#ffffff1b',
      subduedBackground: '#191919',
      primaryText: '#ffffffed',
      secondaryText: '#ffffffaf',
      separator: '#ffffff22',
      accent: '#ffffffed',
      positive: '#46fea5d4',
      negative: '#ff9592',
    };

    it('keeps every valid theme color, including the separator', () => {
      // Rows use `separator` as a boolean; the theme uses it as a color.
      expect(validateSnapshot({ ...snapshot(), theme }).theme).toEqual(theme);
    });

    it('keeps a valid list style separator and group corner radius', () => {
      const listStyle = {
        groupCornerRadius: 12,
        separator: { inset: 16, color: '#ffffff22' },
      };
      expect(
        validateSnapshot({ ...snapshot(), theme, listStyle }).listStyle
      ).toEqual(listStyle);
    });

    if (!development) {
      it('keeps a named text color on a dark list in production', () => {
        // Web resolves a missing text color to its dark default, which would
        // hide the titles on this background.
        const dark = {
          ...theme,
          rowBackground: '#111111',
          primaryText: 'white',
          accent: 'rgba(255, 255, 255, 0.93)',
          separator: 'rgba(255, 255, 255, 0.13)',
        };
        expect(validateSnapshot({ ...snapshot(), theme: dark }).theme).toEqual(
          dark
        );
      });

      it('still omits a background that is not hex in production', () => {
        const accepted = validateSnapshot({
          ...snapshot(),
          theme: { ...theme, subduedBackground: 'red' },
        });
        expect(accepted.theme).toEqual({
          ...theme,
          subduedBackground: undefined,
        });
        expect(accepted.theme).not.toHaveProperty('subduedBackground');
        expect(accepted.theme?.separator).toBe('#ffffff22');
      });

      it('omits list style values outside their bounds in production', () => {
        const listStyle = {
          groupCornerRadius: 41,
          separator: { inset: -1, color: 'red' },
        };
        expect(
          validateSnapshot({ ...snapshot(), theme, listStyle }).listStyle
        ).toEqual({ separator: {} });
      });
    }
  }
);
