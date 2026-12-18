import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';

import {
  FirmwareArtifactNode,
  FirmwareArtifactNodeError,
  NodeRangeDownloadCode,
  NodeRangeDownloadError,
  classifyNodeError,
  downloadNodeFile,
} from '@onekeyfe/react-native-range-downloader/node';

const packageName = '@onekeyfe/react-native-range-downloader';
const require = createRequire(import.meta.url);
const binaryUrl = 'https://downloads.example.test/file.bin';
const firmwareUrl = 'https://common.onekey-asset.com/test-firmware.bin';

function scratch(t) {
  const root = mkdtempSync(join(tmpdir(), 'onekey-range-node-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function response(url, status, body, headers = {}) {
  return {
    url,
    response: Object.assign(Readable.from([body]), {
      statusCode: status,
      headers: { 'content-length': String(body.length), ...headers },
    }),
  };
}

function rangeResponse(url, data, start, end) {
  return response(url, 206, data.subarray(start, end + 1), {
    'content-range': `bytes ${start}-${end}/${data.length}`,
    etag: '"fixture"',
  });
}

test('the CommonJS entry exposes the same Node services as ESM', () => {
  const commonjs = require(`${packageName}/node`);
  assert.equal(typeof commonjs.downloadNodeFile, 'function');
  assert.equal(typeof commonjs.FirmwareArtifactNode, 'function');
  assert.equal(typeof commonjs.NodeRangeDownloadError, 'function');
});

test('Node downloads retry HTTP 503 errors from a transport using the other entry point', async (t) => {
  const commonjs = require(`${packageName}/node`);
  const data = Buffer.from('download across module formats');

  for (const [format, download, TransportError] of [
    ['esm', downloadNodeFile, commonjs.NodeRangeDownloadError],
    ['commonjs', commonjs.downloadNodeFile, NodeRangeDownloadError],
  ]) {
    const targetPath = join(scratch(t), `${format}.bin`);
    const attempts = { probe: 0, transfer: 0 };
    await download({
      url: binaryUrl,
      targetPath,
      identity: format,
      expectedSha256: sha256(data),
      expectedBytes: data.length,
      async transport(url, headers) {
        const isProbe = headers.Range === 'bytes=0-0';
        const phase = isProbe ? 'probe' : 'transfer';
        if (++attempts[phase] === 1) {
          throw new TransportError(NodeRangeDownloadCode.httpError, 503);
        }
        return isProbe
          ? rangeResponse(url, data, 0, 0)
          : response(url, 200, data);
      },
    });
    assert.deepEqual(attempts, { probe: 2, transfer: 2 });
    assert.deepEqual(readFileSync(targetPath), data);
  }
});

test('parallel HTTP 416 re-probes when the transport throws from the other module format', async (t) => {
  const commonjs = require(`${packageName}/node`);
  const data = Buffer.alloc(3 * 1024 * 1024, 7);
  const oldUrl = 'https://downloads.example.test/stale.bin';
  const newUrl = 'https://downloads.example.test/current.bin';

  for (const [format, download, TransportError] of [
    ['esm', downloadNodeFile, commonjs.NodeRangeDownloadError],
    ['commonjs', commonjs.downloadNodeFile, NodeRangeDownloadError],
  ]) {
    const targetPath = join(scratch(t), `${format}.bin`);
    let probes = 0;
    let staleRequests = 0;
    let currentRequests = 0;
    await download({
      url: binaryUrl,
      targetPath,
      identity: format,
      expectedSha256: sha256(data),
      async transport(url, headers) {
        if (headers.Range === 'bytes=0-0') {
          probes += 1;
          if (probes === 1) {
            return response(oldUrl, 206, Buffer.of(0), {
              'content-range': `bytes 0-0/${data.length + 8}`,
              etag: '"stale"',
            });
          }
          return rangeResponse(newUrl, data, 0, 0);
        }
        if (url === oldUrl) {
          staleRequests += 1;
          assert.equal(headers['If-Range'], '"stale"');
          throw new TransportError(NodeRangeDownloadCode.httpError, 416);
        }
        assert.equal(url, newUrl);
        assert.equal(headers['If-Range'], '"fixture"');
        currentRequests += 1;
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
        return rangeResponse(url, data, Number(start), Number(end));
      },
    });
    assert.equal(probes, 2);
    assert.equal(staleRequests, 8);
    assert.equal(currentRequests, 8);
    assert.deepEqual(readFileSync(targetPath), data);
  }
});

test('structured errors preserve known codes and only valid numeric HTTP statuses', () => {
  const commonjs = require(`${packageName}/node`);
  const foreign = new commonjs.NodeRangeDownloadError(NodeRangeDownloadCode.httpError, 404);
  const normalized = classifyNodeError(foreign);
  assert.ok(normalized instanceof NodeRangeDownloadError);
  assert.equal(normalized.code, NodeRangeDownloadCode.httpError);
  assert.equal(normalized.httpStatus, 404);

  for (const httpStatus of ['503', 99, 600, 503.5, Infinity]) {
    const error = classifyNodeError({ code: NodeRangeDownloadCode.httpError, httpStatus });
    assert.equal(error.code, NodeRangeDownloadCode.httpError);
    assert.equal(error.httpStatus, undefined);
  }
  const networkError = classifyNodeError({ code: NodeRangeDownloadCode.networkError, httpStatus: 503 });
  assert.equal(networkError.code, NodeRangeDownloadCode.networkError);
  assert.equal(networkError.httpStatus, undefined);
  assert.equal(classifyNodeError({ code: 'OTHER', httpStatus: 503 }).code, NodeRangeDownloadCode.unknown);
  assert.equal(classifyNodeError({
    get code() {
      throw new Error('code unavailable');
    },
  }).code, NodeRangeDownloadCode.unknown);
});

test('shipped declarations resolve through both strict NodeNext conditions', (t) => {
  const root = scratch(t);
  const manifest = require.resolve(`${packageName}/package.json`);
  const installed = join(root, 'node_modules', packageName);
  mkdirSync(installed, { recursive: true });
  cpSync(manifest, join(installed, 'package.json'));
  cpSync(join(dirname(manifest), 'lib'), join(installed, 'lib'), {
    recursive: true,
  });

  const nodeTypes = dirname(require.resolve('@types/node/package.json'));
  const undiciTypes = dirname(
    require.resolve('undici-types/package.json', { paths: [nodeTypes] })
  );
  cpSync(nodeTypes, join(root, 'node_modules/@types/node'), { recursive: true });
  cpSync(undiciTypes, join(root, 'node_modules/undici-types'), { recursive: true });

  const usage = `
    const options: INodeDownloadOptions = {
      url: 'https://example.test/download',
      targetPath: 'example.bin',
      identity: 'example',
    };
    const download = downloadNodeFile(options);
    const store: IFirmwareArtifactAdapter = new FirmwareArtifactNode({ rootPath: '.' });
  `;
  const esm = join(root, 'consumer.mts');
  const cjs = join(root, 'consumer.cts');
  writeFileSync(esm, `
    import {
      downloadNodeFile, FirmwareArtifactNode,
      type INodeDownloadOptions, type IFirmwareArtifactAdapter,
    } from '${packageName}/node';
    ${usage}
  `);
  writeFileSync(cjs, `
    import api = require('${packageName}/node');
    const { downloadNodeFile, FirmwareArtifactNode } = api;
    type INodeDownloadOptions = api.INodeDownloadOptions;
    type IFirmwareArtifactAdapter = api.IFirmwareArtifactAdapter;
    ${usage}
  `);

  execFileSync(process.execPath, [
    require.resolve('typescript/bin/tsc'),
    '--module', 'NodeNext', '--lib', 'ES2022', '--types', 'node',
    '--strict', '--verbatimModuleSyntax', '--noEmit', esm, cjs,
  ], { cwd: root, stdio: 'pipe' });
});

test('the Node downloader assembles eight ranges and reuses the verified file', async (t) => {
  const data = Buffer.alloc(3 * 1024 * 1024);
  for (let i = 0; i < data.length; i += 1) data[i] = i % 251;
  const targetPath = join(scratch(t), 'artifact.bin');
  const requests = [];
  const options = {
    url: binaryUrl,
    targetPath,
    identity: 'eight-ranges',
    expectedSha256: sha256(data),
    expectedBytes: data.length,
    async transport(url, headers) {
      requests.push(headers.Range);
      const match = /^bytes=(\d+)-(\d+)$/.exec(headers.Range);
      assert.ok(match);
      return rangeResponse(url, data, Number(match[1]), Number(match[2]));
    },
  };
  assert.deepEqual(await downloadNodeFile(options), { filePath: targetPath, totalBytes: data.length });
  assert.equal(requests.length, 9);
  assert.equal(requests[0], 'bytes=0-0');
  assert.deepEqual(readFileSync(targetPath), data);

  await downloadNodeFile(options);
  assert.equal(requests.length, 9);
});

for (const mode of ['single', 'parallel']) {
  for (const failureMode of ['none', 'ENOSPC', 'zero']) {
    test(`${mode} short writes preserve accurate progress and checkpoints (${failureMode})`, async (t) => {
      const size = mode === 'parallel' ? 3 * 1024 * 1024 : 64;
      const data = Buffer.alloc(size);
      for (let i = 0; i < size; i += 1) data[i] = i % 251;
      const targetPath = join(scratch(t), 'short-write.bin');
      const requests = [];
      let progress;
      let writesAtStart = 0;
      const originalWrite = fs.writeSync;
      const write = t.mock.method(
        fs,
        'writeSync',
        (fd, bytes, offset, length, position) => {
          if (!Buffer.isBuffer(bytes) || typeof position !== 'number') {
            return originalWrite(fd, bytes, offset, length, position);
          }
          if (position < 16) {
            writesAtStart += 1;
            if (position === 8 && failureMode === 'ENOSPC') {
              throw Object.assign(new Error('Fixture disk full'), {
                code: 'ENOSPC',
              });
            }
            if (position === 8 && failureMode === 'zero') return 0;
            length = Math.min(4, length);
          }
          return originalWrite(fd, bytes, offset, length, position);
        }
      );
      const options = {
        url: binaryUrl,
        targetPath,
        identity: mode,
        expectedSha256: sha256(data),
        expectedBytes: size,
        onProgress: (event) => {
          progress = event;
        },
        async transport(url, headers) {
          if (headers.Range === 'bytes=0-0')
            return rangeResponse(url, data, 0, 0);
          requests.push(headers.Range);
          if (!headers.Range)
            return response(url, 200, data, { etag: '"fixture"' });
          const [, start, end] = /^bytes=(\d+)-(\d*)$/.exec(headers.Range);
          return rangeResponse(
            url,
            data,
            Number(start),
            end ? Number(end) : size - 1
          );
        },
      };
      if (failureMode === 'none') {
        await downloadNodeFile(options);
        assert.equal(writesAtStart, 4);
      } else {
        await assert.rejects(downloadNodeFile(options), {
          code: 'STORAGE_ERROR',
        });
        assert.equal(writesAtStart, 3);
        assert.equal(existsSync(targetPath), false);
        const partialPath = `${targetPath}.partial`;
        const checkpoint = JSON.parse(
          readFileSync(`${partialPath}.progress.json`, 'utf8')
        );
        assert.equal(checkpoint.mode, mode);
        assert.equal(checkpoint.parts[0].done, 8);
        assert.equal(
          progress.transferred,
          checkpoint.parts.reduce((sum, part) => sum + part.done, 0)
        );
        assert.deepEqual(
          readFileSync(partialPath).subarray(0, 8),
          data.subarray(0, 8)
        );
        write.mock.restore();
        requests.length = 0;
        await downloadNodeFile(options);
        const end = mode === 'parallel' ? checkpoint.parts[0].end : '';
        assert.deepEqual(requests, [`bytes=8-${end}`]);
      }
      assert.equal(progress.transferred, size);
      assert.deepEqual(readFileSync(targetPath), data);
    });
  }
}

test('cancelling a single stream retains the bytes for a later Range request', async (t) => {
  const data = Buffer.from('resume at the last verified offset');
  const targetPath = join(scratch(t), 'resumable.bin');
  const options = {
    url: binaryUrl,
    targetPath,
    identity: 'single-resume',
    expectedSha256: sha256(data),
    expectedBytes: data.length,
  };
  const controller = new AbortController();
  const prefixLength = 8;
  await assert.rejects(
    downloadNodeFile({
      ...options,
      signal: controller.signal,
      onProgress: ({ transferred }) => {
        if (transferred === prefixLength) controller.abort();
      },
      async transport(url, headers) {
        if (headers.Range === 'bytes=0-0') return rangeResponse(url, data, 0, 0);
        return response(url, 200, data.subarray(0, prefixLength), {
          'content-length': String(data.length),
          etag: '"fixture"',
        });
      },
    }),
    (error) => error instanceof NodeRangeDownloadError && error.code === 'CANCELLED'
  );
  assert.deepEqual(readFileSync(`${targetPath}.partial`), data.subarray(0, prefixLength));

  await downloadNodeFile({
    ...options,
    async transport(url, headers) {
      if (headers.Range === 'bytes=0-0') return rangeResponse(url, data, 0, 0);
      assert.equal(headers.Range, `bytes=${prefixLength}-`);
      assert.equal(headers['If-Range'], '"fixture"');
      return rangeResponse(url, data, prefixLength, data.length - 1);
    },
  });
  assert.deepEqual(readFileSync(targetPath), data);
});

test('single-stream HTTP 416 retains partial bytes and resumes at offset when refreshed metadata matches', async (t) => {
  const data = Buffer.from('resume preserved when validator matches');
  const targetPath = join(scratch(t), 'preserved-resume.bin');
  const controller = new AbortController();
  const prefix = data.subarray(0, 8);
  const options = {
    url: binaryUrl,
    targetPath,
    identity: 'preserved-resume',
    expectedSha256: sha256(data),
    expectedBytes: data.length,
  };
  await assert.rejects(downloadNodeFile({
    ...options,
    signal: controller.signal,
    onProgress: ({ transferred }) => {
      if (transferred === prefix.length) controller.abort();
    },
    async transport(url, headers) {
      if (headers.Range === 'bytes=0-0') return rangeResponse(url, data, 0, 0);
      return response(url, 200, prefix, { 'content-length': String(data.length), etag: '"fixture"' });
    },
  }), { code: 'CANCELLED' });

  let probes = 0;
  let resumed = 0;
  const transfers = [];
  await downloadNodeFile({
    ...options,
    async transport(url, headers) {
      if (headers.Range === 'bytes=0-0') {
        probes += 1;
        assert.deepEqual(readFileSync(`${targetPath}.partial`), prefix);
        return rangeResponse(url, data, 0, 0);
      }
      transfers.push(headers.Range);
      resumed += 1;
      assert.equal(headers['If-Range'], '"fixture"');
      if (resumed === 1) {
        return response(url, 416, Buffer.alloc(0), {
          'content-range': `bytes */${data.length}`,
          'retry-after': '0',
        });
      }
      return rangeResponse(url, data, prefix.length, data.length - 1);
    },
  });
  assert.equal(probes, 2);
  assert.deepEqual(transfers, [`bytes=${prefix.length}-`, `bytes=${prefix.length}-`]);
  assert.deepEqual(readFileSync(targetPath), data);
});

for (const change of ['etag', 'size']) {
  test(`single-stream HTTP 416 resets from byte zero only after a confirmed ${change} change`, async (t) => {
    const data = Buffer.from('updated artifact payload after change');
    const oldData = Buffer.alloc(change === 'size' ? 64 : data.length, 65);
    const offset = change === 'size' ? 48 : 12;
    const targetPath = join(scratch(t), `reset-${change}.bin`);
    const partialPath = `${targetPath}.partial`;
    const manifestPath = `${partialPath}.progress.json`;
    const options = {
      url: binaryUrl,
      targetPath,
      identity: `reset-${change}`,
      expectedSha256: sha256(data),
    };
    writeFileSync(partialPath, oldData.subarray(0, offset));
    writeFileSync(
      manifestPath,
      JSON.stringify({
        identity: options.identity,
        url: options.url,
        size: oldData.length,
        etag: '"v1"',
        checksum: `:${options.expectedSha256}`,
        mode: 'single',
        parts: [{ start: 0, end: oldData.length - 1, done: offset }],
      })
    );

    let probes = 0;
    const transfers = [];
    await downloadNodeFile({
      ...options,
      async transport(url, headers) {
        if (headers.Range === 'bytes=0-0') {
          probes += 1;
          const size = probes === 1 ? oldData.length : data.length;
          const etag = change === 'etag' && probes > 1 ? '"v2"' : '"v1"';
          return response(url, 206, Buffer.of(0), {
            'content-range': `bytes 0-0/${size}`,
            etag,
          });
        }
        transfers.push(headers.Range);
        if (headers.Range) {
          return response(url, 416, Buffer.alloc(0), { 'retry-after': '0' });
        }
        return response(url, 200, data, {
          etag: change === 'etag' ? '"v2"' : '"v1"',
        });
      },
    });
    assert.equal(probes, 2);
    assert.deepEqual(transfers, [`bytes=${offset}-`, undefined]);
    assert.deepEqual(readFileSync(targetPath), data);
  });
}

test('bounded repeated single-stream HTTP 416 failures retain partial and manifest on disk', async (t) => {
  const data = Buffer.from('bounded 416 keeps partial bytes');
  const targetPath = join(scratch(t), 'bounded-416.bin');
  const partialPath = `${targetPath}.partial`;
  const manifestPath = `${partialPath}.progress.json`;
  const offset = 10;
  const options = {
    url: binaryUrl,
    targetPath,
    identity: 'bounded-416',
    expectedSha256: sha256(data),
  };
  const manifestRaw = JSON.stringify({
    identity: options.identity,
    url: options.url,
    size: data.length,
    etag: '"v1"',
    checksum: `:${options.expectedSha256}`,
    mode: 'single',
    parts: [{ start: 0, end: data.length - 1, done: offset }],
  });
  writeFileSync(partialPath, data.subarray(0, offset));
  writeFileSync(manifestPath, manifestRaw);

  let resumed = 0;
  await assert.rejects(
    downloadNodeFile({
      ...options,
      async transport(url, headers) {
        if (headers.Range === 'bytes=0-0') {
          return response(url, 206, Buffer.of(0), {
            'content-range': `bytes 0-0/${data.length}`,
            etag: '"v1"',
          });
        }
        resumed += 1;
        return response(url, 416, Buffer.alloc(0), { 'retry-after': '0' });
      },
    }),
    (error) =>
      error instanceof NodeRangeDownloadError &&
      error.code === NodeRangeDownloadCode.httpError &&
      error.httpStatus === 416
  );
  assert.equal(resumed, 4);
  assert.deepEqual(readFileSync(partialPath), data.subarray(0, offset));
  assert.equal(readFileSync(manifestPath, 'utf8'), manifestRaw);
  assert.equal(existsSync(targetPath), false);
});

test('single-stream HTTP 416 with failed metadata refresh retains partial and manifest on disk', async (t) => {
  const data = Buffer.from('failed probe after 416 keeps bytes');
  const targetPath = join(scratch(t), 'failed-probe-416.bin');
  const partialPath = `${targetPath}.partial`;
  const manifestPath = `${partialPath}.progress.json`;
  const offset = 10;
  const options = {
    url: binaryUrl,
    targetPath,
    identity: 'failed-probe-416',
    expectedSha256: sha256(data),
  };
  writeFileSync(partialPath, data.subarray(0, offset));
  writeFileSync(
    manifestPath,
    JSON.stringify({
      identity: options.identity,
      url: options.url,
      size: data.length,
      etag: '"v1"',
      checksum: `:${options.expectedSha256}`,
      mode: 'single',
      parts: [{ start: 0, end: data.length - 1, done: offset }],
    })
  );

  let probes = 0;
  await assert.rejects(
    downloadNodeFile({
      ...options,
      async transport(url, headers) {
        if (headers.Range === 'bytes=0-0') {
          probes += 1;
          if (probes === 1) {
            return response(url, 206, Buffer.of(0), {
              'content-range': `bytes 0-0/${data.length}`,
              etag: '"v1"',
            });
          }
          return response(url, 404, Buffer.alloc(0));
        }
        return response(url, 416, Buffer.alloc(0), { 'retry-after': '0' });
      },
    }),
    (error) =>
      error instanceof NodeRangeDownloadError &&
      error.code === NodeRangeDownloadCode.httpError &&
      error.httpStatus === 404
  );
  assert.equal(probes, 2);
  assert.deepEqual(readFileSync(partialPath), data.subarray(0, offset));
  assert.equal(existsSync(manifestPath), true);
});

test('the firmware store retains its download constraints and reader/cache lifecycle', async (t) => {
  const data = Buffer.from('firmware fixture');
  const requests = [];
  const store = new FirmwareArtifactNode({
    rootPath: join(scratch(t), 'firmware-artifacts'),
    async fetch(url, options) {
      requests.push({ url, options });
      return new Response(data, { status: 200 });
    },
  });
  const transactionId = 'firmware-test';
  const { leaseRef } = await store.createLease(transactionId);
  const input = {
    taskId: 'download-1',
    transactionId,
    leaseRef,
    artifactId: 'firmware-1',
    url: firmwareUrl,
    route: { routeType: 'domain' },
    overallDeadlineSeconds: 5,
    maxBytes: data.length,
    expectedSize: data.length,
    expectedSha256: sha256(data),
  };

  const received = await store.download(input);
  assert.deepEqual(received, {
    artifactRef: `fw:${sha256(data)}`,
    size: data.length,
    sha256: sha256(data),
    expectedSha256Verified: true,
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, firmwareUrl);
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.credentials, 'omit');
  assert.equal(requests[0].options.headers['Accept-Encoding'], 'identity');

  const { readerId, size } = await store.open(received.artifactRef);
  assert.deepEqual(Buffer.from(await store.read({ readerId, offset: 0, length: size })), data);
  await store.close(readerId);
  await store.download(input);
  assert.equal(requests.length, 1);
  await store.releaseLease({ leaseRef, disposition: 'completed' });
  await assert.rejects(
    store.download({ ...input, url: 'https://unlisted.example.test/file.bin' }),
    (error) => error instanceof FirmwareArtifactNodeError && error.code === 'ARTIFACT_INVALID_INPUT'
  );
});
