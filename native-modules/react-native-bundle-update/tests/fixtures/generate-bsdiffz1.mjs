// Offline only. Pin the App producer in tests/README.md when refreshing the corpus.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

const { createBsdiffZ1Patch, applyBsdiffZ1Patch } = createRequire(
  import.meta.url
)(resolve(process.argv[2]));
const rows = [
  'name\tresult\tbaseSize\tbasePattern\ttargetSize\ttargetPattern\tpatch',
];
const encode = (bytes) => bytes.toString('base64') || '-';

function record(
  name,
  result,
  base,
  size,
  target,
  patch,
  baseSize = base.length
) {
  rows.push(
    [
      name,
      result,
      baseSize,
      encode(base),
      size,
      encode(target),
      encode(patch),
    ].join('\t')
  );
}

// Patterns let all readers reconstruct large byte strings without a PR full of blobs.
function app(name, from, to, length) {
  const base = Buffer.from(from);
  const target = Buffer.from(to);
  const oldBytes = Buffer.alloc(length ?? base.length, base);
  const expected = Buffer.alloc(length ?? target.length, target);
  const patch = createBsdiffZ1Patch(oldBytes, expected);
  assert.deepEqual(applyBsdiffZ1Patch(oldBytes, patch), expected, name);
  record(name, 'ok', base, expected.length, target, patch, oldBytes.length);
}

app('both-empty', '', '');
app('empty-base', '', 'first bundle');
app('empty-target', 'remove me', '');
app('single-byte', [255], [0]);
app('binary', [0, 255, 127, 128, 0], [255, 0, 128, 127, 0]);
app('unchanged', 'const flag = true;', 'const flag = true;');
app('append', 'function main() {}', 'function main() {}\nmain();');
app('prepend', 'export default main;', '// OTA\nexport default main;');
app(
  'delete-middle',
  'first_section_removed_last_section',
  'first_section_last_section'
);
app(
  'insert-middle',
  'first_section_last_section',
  'first_section_inserted_last_section'
);
app('replace', 'const enabled = false;', 'const enabled = true;');
app(
  'move-block',
  'abcdefghijklmnopqrst0123456789',
  '0123456789abcdefghijklmnopqrst'
);
app('utf8', '你好，世界！', '你好，OneKey！');
app('line-endings', 'first\r\nsecond\r\n', 'first\nsecond\n');
for (const size of [16383, 16384, 16385, 65535, 65536, 65537]) {
  app(`copy-${size}`, 'abcde', 'abcde', size);
  app(`replace-${size}`, [255], [0], size);
  app(`shift-${size}`, 'abcd123456789', '123456789abcd', size);
}

// Synthetic stream boundaries and single-fault fixtures. Keep inputs tiny even
// when testing oversized declarations. No SDK decoder supplies expected results.
const empty = Buffer.alloc(0);
const base = Buffer.from([1]);
const byte = Buffer.from([2]);
function triple(...values) {
  const data = Buffer.alloc(24);
  values.forEach((v, i) => {
    data.writeBigUInt64LE(BigInt(Math.abs(v)), i * 8);
    if (v < 0) data[i * 8 + 7] = 128;
  });
  return data;
}
function frame(size, [ctrl, diff, extra]) {
  const header = Buffer.alloc(32);
  header.write('BSDIFFZ1');
  header.writeBigUInt64LE(BigInt(ctrl.length), 8);
  header.writeBigUInt64LE(BigInt(diff.length), 16);
  header.writeBigUInt64LE(BigInt(size), 24);
  return Buffer.concat([header, ctrl, diff, extra]);
}
const compress = (...streams) => streams.map((bytes) => deflateSync(bytes));
const add = triple(1, 0, 0);
const copy = triple(0, 1, 0);
for (const count of [2047, 2048, 2049]) {
  const patch = frame(
    count,
    compress(Buffer.alloc(count * 24, add), Buffer.alloc(count, 2), empty)
  );
  record(
    `aligned-ctrl-${count}`,
    'ok',
    base,
    count,
    Buffer.from([3]),
    patch,
    count
  );
}
const streams = compress(add, byte, empty);
const valid = frame(1, streams);
record('byte-wrap', 'ok', Buffer.from([255]), 1, base, valid);
const reject = (name, patch, size = 1, result = 'corrupt') =>
  record(name, result, base, size, empty, patch);

reject('short-header', valid.subarray(0, 31));
reject(
  'wrong-magic',
  Buffer.concat([Buffer.from('BSDIFF40'), valid.subarray(8)])
);
reject('size-mismatch', valid, 2);
for (const [name, offset, value] of [
  ['ctrl-over-limit', 8, 64 * 1024 * 1024 + 1],
  ['diff-over-limit', 16, 64 * 1024 * 1024 + 1],
  ['target-over-limit', 24, 128 * 1024 * 1024 + 1],
  ['unsigned-size', 24, 2n ** 63n],
]) {
  const patch = Buffer.from(valid);
  patch.writeBigUInt64LE(BigInt(value), offset);
  reject(name, patch, 1, 'security');
}
const pastEnd = Buffer.from(valid);
pastEnd.writeBigUInt64LE(BigInt(valid.length), 8);
reject('offset-past-end', pastEnd);

for (const [index, label] of ['ctrl', 'diff', 'extra'].entries()) {
  const stream = streams[index];
  const badChecksum = Buffer.from(stream);
  badChecksum[badChecksum.length - 1] = (stream.at(-1) + 1) % 256;
  for (const [fault, replacement] of [
    ['empty', empty],
    ['bad-checksum', badChecksum],
    ['truncated', stream.subarray(0, -1)],
    ['trailing', Buffer.concat([stream, byte])],
    ['second-frame', Buffer.concat([stream, deflateSync(empty)])],
  ]) {
    const changed = [...streams];
    changed[index] = replacement;
    reject(`${label}-${fault}`, frame(1, changed));
  }
}
for (const [name, ctrl, diff, extra] of [
  ['partial-triple', add.subarray(0, 23), byte, empty],
  ['negative-add', triple(-1, 0, 0), byte, empty],
  ['negative-copy', triple(0, -1, 0), empty, byte],
  ['add-past-target', triple(2, 0, 0), byte, empty],
  ['copy-past-target', triple(0, 2, 0), empty, byte],
  ['seek-before-base', Buffer.concat([triple(0, 0, -1), add]), byte, empty],
  ['seek-past-base', Buffer.concat([triple(0, 0, 2), add]), byte, empty],
  ['add-past-base', Buffer.concat([triple(0, 0, 1), add]), byte, empty],
  ['missing-diff', add, empty, empty],
  ['missing-extra', copy, empty, empty],
  ['unused-diff', copy, byte, byte],
  ['unused-extra', add, byte, byte],
  ['short-output', empty, empty, empty],
]) {
  reject(name, frame(1, compress(ctrl, diff, extra)));
}
reject(
  'inflated-ctrl-limit',
  frame(1, compress(Buffer.alloc(409), byte, empty)),
  1,
  'security'
);
reject(
  'inflated-diff-limit',
  frame(1, compress(add, Buffer.alloc(2), empty)),
  1,
  'security'
);
reject(
  'inflated-extra-limit',
  frame(1, compress(copy, empty, Buffer.alloc(2))),
  1,
  'security'
);
reject(
  'zero-target-extra',
  frame(0, compress(empty, empty, byte)),
  0,
  'security'
);
console.log(rows.join('\n'));
