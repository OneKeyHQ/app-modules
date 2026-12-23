import assert from 'node:assert/strict';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  applyBsdiffZ1Patch,
  applyBsdiffZ1PatchToFile,
  BsPatchError,
} from '@onekeyfe/react-native-bundle-update/node';

const fixture = new URL('../fixtures/bsdiffz1.tsv', import.meta.url);
const rows = readFileSync(fixture, 'utf8').trimEnd().split(/\r?\n/).slice(1);

function expand(size, pattern) {
  if (size === 0) return Buffer.alloc(0);
  const bytes = Buffer.from(pattern, 'base64');
  assert.ok(bytes.length > 0);
  return Buffer.alloc(size, bytes);
}

test('BSDIFFZ1 shared vectors', { timeout: 30000 }, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bsdiffz1-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const names = new Set();
  const counts = { ok: 0, corrupt: 0, security: 0 };
  for (const row of rows) {
    const fields = row.split('\t');
    assert.equal(fields.length, 7);
    const [
      name,
      result,
      baseSize,
      basePattern,
      targetSize,
      targetPattern,
      encoded,
    ] = fields;
    assert.ok(name && !names.has(name), name);
    names.add(name);
    assert.ok(Object.hasOwn(counts, result), name);
    counts[result] += 1;

    await t.test(name, async () => {
      const base = expand(Number(baseSize), basePattern);
      const patch = Buffer.from(encoded, 'base64');
      const options = { expectedNewSize: Number(targetSize) };
      const old = join(dir, 'old');
      const delta = join(dir, 'patch');
      const output = join(dir, `out-${names.size}`);
      writeFileSync(old, base);
      writeFileSync(delta, patch);
      const memory = () => applyBsdiffZ1Patch(base, patch, options);
      const file = () => applyBsdiffZ1PatchToFile(old, delta, output, options);
      if (result === 'ok') {
        const expected = expand(options.expectedNewSize, targetPattern);
        assert.deepEqual(memory(), expected);
        assert.equal(await file(), expected.length);
        assert.deepEqual(readFileSync(output), expected);
      } else {
        const matches = (error) =>
          error instanceof BsPatchError && error.kind === result;
        assert.throws(memory, matches);
        await assert.rejects(file(), matches);
        assert.equal(existsSync(output), false);
      }
    });
  }
  assert.deepEqual(counts, { ok: 36, corrupt: 32, security: 8 });
});
