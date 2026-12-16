import type { ActivityRow, NativeListSnapshot } from '../models';
import {
  applyOwnedNativePatches,
  transformPatches,
  transformSnapshot,
} from '../transform';

const row: ActivityRow = {
  type: 'activity',
  key: 'record',
  title: 'Transfer',
  leading: { kind: 'icon', name: 'coin' },
};
const snapshot = (value: ActivityRow): NativeListSnapshot => ({
  schemaVersion: 1,
  generation: 0,
  layout: { kind: 'linear' },
  rows: [value],
});

test('legacy amounts remain valid and rich lines preserve explicit segments', () => {
  expect(() =>
    transformSnapshot(
      snapshot({ ...row, primaryAmount: '+1 ETH', secondaryAmount: '$2' })
    )
  ).not.toThrow();
  expect(() =>
    transformSnapshot(
      snapshot({
        ...row,
        presentation: 'table',
        amounts: [
          {
            key: 'receive',
            text: '+0.012 ETH',
            textSegments: [
              { text: '+0.0' },
              { text: '12', style: 'subscript' },
              { text: ' ETH' },
            ],
            tone: 'positive',
          },
        ],
        fee: { label: 'Fee', primary: '0.001 ETH', hidden: true },
        descriptionActionKey: 'open-address',
      })
    )
  ).not.toThrow();
});

test('activity accepts style.titleBadgeGap and preserves rich fields', () => {
  const accepted = transformSnapshot(
    snapshot({ ...row, style: { titleBadgeGap: 6 } })
  ).rows[0] as ActivityRow;
  expect(accepted.style).toEqual({ titleBadgeGap: 6 });
});

describe('descriptionActionStart', () => {
  // The caller that assembles the description states where its action text
  // starts. NativeList never reads that out of the displayed string.
  const labelled: ActivityRow = {
    ...row,
    amounts: [{ key: 'send', text: '-1 ETH' }],
    description: '08:48 • Router • V2',
    descriptionActionKey: 'open-address',
  };
  const patch = (changes: Record<string, unknown>) =>
    [{ type: 'activity', key: row.key, changes }] as never;

  test('accepts an offset anywhere in the description, both ends included', () => {
    for (const descriptionActionStart of [0, 8, labelled.description!.length])
      expect(() =>
        transformSnapshot(snapshot({ ...labelled, descriptionActionStart }))
      ).not.toThrow();
    // UTF-16 code units, as `String.prototype.length` counts them.
    const prefix = '🕘 08:48 • ';
    expect(prefix.length).toBe(11);
    expect(() =>
      transformSnapshot(
        snapshot({
          ...labelled,
          description: `${prefix}Router`,
          descriptionActionStart: prefix.length,
        })
      )
    ).not.toThrow();
  });

  test('a patch that replaces the description resets an offset it does not restate', () => {
    const initial = snapshot({ ...labelled, descriptionActionStart: 8 });
    const renamed = applyOwnedNativePatches(
      initial,
      patch({ description: 'Router • V2' })
    );
    expect(renamed.snapshot.rows[0]).toMatchObject({
      description: 'Router • V2',
    });
    expect(renamed.snapshot.rows[0]).not.toHaveProperty(
      'descriptionActionStart'
    );
    expect(JSON.parse(renamed.json)[0].changes).toEqual({
      description: 'Router • V2',
      descriptionActionStart: null,
    });

    const restated = applyOwnedNativePatches(
      initial,
      patch({ description: '09:10 • Router', descriptionActionStart: 8 })
    );
    expect(restated.snapshot.rows[0]).toMatchObject({
      description: '09:10 • Router',
      descriptionActionStart: 8,
    });

    // The same string again, or a patch of other fields, keeps the offset.
    const untouched = applyOwnedNativePatches(
      initial,
      patch({ description: labelled.description, title: 'Swap' })
    );
    expect(untouched.snapshot.rows[0]).toMatchObject({
      title: 'Swap',
      descriptionActionStart: 8,
    });
    expect(JSON.parse(untouched.json)[0].changes).not.toHaveProperty(
      'descriptionActionStart'
    );

    // Clearing the description clears the offset with it.
    const cleared = applyOwnedNativePatches(
      initial,
      patch({ description: null })
    );
    expect(cleared.snapshot.rows[0]).not.toHaveProperty('description');
    expect(cleared.snapshot.rows[0]).not.toHaveProperty(
      'descriptionActionStart'
    );
  });

  test.each([true, false])(
    'drops malformed offsets consistently in development=%s',
    (development) => {
      const environment = globalThis as typeof globalThis & {
        __DEV__: boolean;
      };
      const original = environment.__DEV__;
      environment.__DEV__ = development;
      try {
        for (const descriptionActionStart of [-1, 1.5, '8']) {
          const [accepted] = transformSnapshot(
            snapshot({ ...labelled, descriptionActionStart } as ActivityRow)
          ).rows;
          expect(accepted).toMatchObject({ description: labelled.description });
          expect(accepted).not.toHaveProperty('descriptionActionStart');
        }
        // Without a description there is nothing to offset into.
        expect(
          transformSnapshot(snapshot({ ...row, descriptionActionStart: 1 }))
            .rows[0]
        ).not.toHaveProperty('descriptionActionStart');
        expect(
          transformSnapshot(
            snapshot({ ...labelled, descriptionActionStart: 8 })
          ).rows[0]
        ).toMatchObject({ descriptionActionStart: 8 });
        expect(
          transformPatches(
            patch({ title: 'Swap', descriptionActionStart: -1 })
          )[0]?.changes
        ).toEqual({ title: 'Swap' });
      } finally {
        environment.__DEV__ = original;
      }
    }
  );
});
