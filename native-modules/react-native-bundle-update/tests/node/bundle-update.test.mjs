import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createHash } from 'node:crypto';
import fs, {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import https from 'node:https';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { deflateRawSync, deflateSync } from 'node:zlib';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import AdmZip from 'adm-zip';
import {
  createCleartextMessage,
  generateKey,
  readPrivateKey,
  sign,
} from 'openpgp';
import {
  applyBsdiffZ1Patch,
  applyBsdiffZ1PatchToFile,
  BsPatchError,
  BundleUpdateNode,
  BundleUpdateNodeError,
  DIFF_DOWNLOAD_DIR_NAME,
  DIFF_STAGING_DIR_NAME,
  downloadNodeFile,
  PATCH_ALGORITHM_BSDIFF_ZLIB_1,
} from '@onekeyfe/react-native-bundle-update/node';

const appVersion = '6.8.0';
const bundleVersion = '42';
const downloadUrl = 'https://fixtures.invalid/full.zip';
const diffDownloadUrl = 'https://fixtures.invalid/diff.zip';
const outputName = `${appVersion}-${bundleVersion}`;
const keys = generateKey({
  type: 'ecc',
  curve: 'p256',
  userIDs: [{ name: 'OTA Test Fixture' }],
});

test('the legacy download entry preserves typed errors from an injected response body', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-range-transport-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const data = Buffer.from('typed transport fixture');
  const error = new BundleUpdateNodeError({
    code: 'SECURITY_REJECTED',
    step: 'download',
  });
  let requests = 0;
  await assert.rejects(
    downloadNodeFile({
      url: downloadUrl,
      targetPath: join(root, 'bundle.zip'),
      identity: 'transport-body-error',
      expectedSha256: hash('sha256', data),
      async transport(url, headers) {
        requests += 1;
        if (headers.Range === 'bytes=0-0') {
          return fixtureResponse(url, 200, data);
        }
        const body = Readable.from((async function* () {
          yield data.subarray(0, 1);
          throw error;
        })());
        return {
          url,
          response: Object.assign(body, {
            statusCode: 200,
            headers: { 'content-length': String(data.length) },
          }),
        };
      },
    }),
    hasCode('SECURITY_REJECTED', 'download')
  );
  assert.equal(requests, 2);
});

function hash(algorithm, value) {
  return createHash(algorithm).update(value).digest('hex');
}

function zip(files) {
  const archive = new AdmZip();
  for (const [name, data] of Object.entries(files)) {
    archive.addFile(name, Buffer.from(data));
  }
  return archive.toBuffer();
}

async function signDigest(fileName, data, targetBundleVersion = bundleVersion) {
  const { privateKey } = await keys;
  return sign({
    message: await createCleartextMessage({
      text: JSON.stringify({
        fileName,
        appType: 'electron',
        appVersion,
        bundleVersion: targetBundleVersion,
        sha256: hash('sha256', data),
      }),
    }),
    signingKeys: await readPrivateKey({ armoredKey: privateKey }),
  });
}

async function fixture(
  t,
  {
    base = true,
    transport,
    diffStatus = 200,
    logger,
    hostVersion = appVersion,
    targetBundleVersion = bundleVersion,
  } = {}
) {
  const root = mkdtempSync(join(tmpdir(), 'bundle-update-node-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const builtInBuildDir = join(root, 'built-in', 'build');
  const bundleDir = join(
    root,
    'onekey-bundle',
    `${appVersion}-${targetBundleVersion}`
  );
  const diffDir = join(root, 'onekey-bundle-download', DIFF_DOWNLOAD_DIR_NAME);
  const metadataPath = join(bundleDir, 'metadata.json');

  const html = '<html>version 42</html>';
  const asset = 'unchanged asset';
  const nestedMetadata = JSON.stringify({ language: 'en' });
  const metadata = JSON.stringify({
    'index.html': hash('sha512', html),
    'assets/metadata.json': hash('sha512', nestedMetadata),
    'assets/reused.txt': hash('sha512', asset),
  });
  const manifest = JSON.stringify({
    schemaVersion: 1,
    patchAlgorithm: PATCH_ALGORITHM_BSDIFF_ZLIB_1,
    appType: 'electron',
    appVersion,
    baseAppVersion: appVersion,
    targetBundleVersion,
    hashAlgorithm: 'sha512',
    targetMetadataSha256: hash('sha256', metadata),
    changedFiles: {
      'index.html': hash('sha512', html),
      'assets/metadata.json': hash('sha512', nestedMetadata),
    },
    reusedFiles: { 'assets/reused.txt': hash('sha512', asset) },
    patchedFiles: {},
    deletedFiles: [],
  });

  const full = zip({
    'metadata.json': metadata,
    'build/index.html': html,
    'build/assets/metadata.json': nestedMetadata,
    'build/assets/reused.txt': asset,
  });
  const diff = zip({
    'diff-manifest.json': manifest,
    'metadata.json': metadata,
    'build/index.html': html,
    'build/assets/metadata.json': nestedMetadata,
  });
  if (base) {
    const baseAsset = join(builtInBuildDir, 'assets/reused.txt');
    mkdirSync(dirname(baseAsset), { recursive: true });
    writeFileSync(baseAsset, asset);
  }

  const calls = [];
  const progress = [];
  let installed;
  let fallbacks = [];
  let restarts = 0;
  const { publicKey } = await keys;
  const options = {
    userDataDir: () => root,
    appVersion: () => hostVersion,
    buildNumber: () => '1',
    builtInBuildDir: () => builtInBuildDir,
    publicKey,
    logger,
    restart: () => {
      restarts += 1;
    },
    store: {
      getUpdateBundleData: () => installed,
      getFallbackUpdateBundleData: () => fallbacks,
      setUpdateBundleData: (data) => {
        installed = data;
      },
      setFallbackUpdateBundleData: (data) => {
        fallbacks = data;
      },
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {
        installed = undefined;
      },
    },
    onProgress: (event) => progress.push(event),
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url, headers, signal) => {
          calls.push(url);
          const data = url === downloadUrl ? full : diff;
          if (transport) return transport(url, headers, signal, data);
          return fixtureResponse(
            url,
            url === diffDownloadUrl ? diffStatus : 200,
            data
          );
        },
      }),
  };

  const params = {
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', full),
    fileSize: full.length,
    signature: await signDigest('metadata.json', metadata, targetBundleVersion),
    diffDownloadUrl,
    diffSha256: hash('sha256', diff).toUpperCase(),
    diffFileSize: diff.length,
    diffSignature: await signDigest(
      'diff-manifest.json',
      manifest,
      targetBundleVersion
    ),
  };

  return {
    root,
    bundleDir,
    diffDir,
    metadataPath,
    full,
    diff,
    metadata,
    asset,
    nestedMetadata,
    calls,
    progress,
    params,
    store: options.store,
    makeClient: (overrides = {}) => new BundleUpdateNode({ ...options, ...overrides }),
    getInstalled: () => installed,
    getRestarts: () => restarts,
  };
}

function fixtureResponse(url, statusCode, data) {
  const response = Readable.from([data]);
  response.statusCode = statusCode;
  response.headers = { 'content-length': String(data.length) };
  return { url, response };
}

function hasCode(code, step) {
  return (error) => {
    assert.equal(error.data?.updateError?.code, code);
    assert.equal(error.data?.updateError?.step, step);
    return true;
  };
}

test('ESM and CommonJS can load the Node updater without a React Native runtime', () => {
  const require = createRequire(import.meta.url);
  const commonjs = require('@onekeyfe/react-native-bundle-update/node');
  assert.equal(typeof BundleUpdateNode, 'function');
  assert.equal(typeof commonjs.BundleUpdateNode, 'function');
  assert.equal(commonjs.DIFF_STAGING_DIR_NAME, DIFF_STAGING_DIR_NAME);
});

test('downloads, verifies and installs the signed full archive', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const { diffDownloadUrl: _diffUrl, ...fullParams } = f.params;
  const result = await client.downloadBundle(fullParams);
  await client.verifyBundle(result);
  await client.downloadBundleASC(result);
  await client.verifyBundleASC(result);
  await client.installBundle(result);

  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/metadata.json'), 'utf8'),
    f.nestedMetadata
  );
  assert.equal(f.getInstalled().bundleVersion, bundleVersion);
  assert.equal(f.getRestarts(), 1);
  assert.ok(
    f.progress.some(
      (event) => event.bundleVersion === bundleVersion && event.percent === 100
    )
  );
  assert.ok(f.calls.every((url) => url === downloadUrl));
});

test('reconstructs from built-in assets and verifies the persisted trust anchor after restart', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  await client.verifyBundle(result);
  const abandoned = join(
    f.root,
    'onekey-bundle',
    DIFF_STAGING_DIR_NAME,
    'abandoned'
  );
  mkdirSync(abandoned, { recursive: true });

  await f.makeClient().verifyBundleASC(result);
  assert.equal(existsSync(abandoned), false);
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'utf8'),
    f.asset
  );
  await f.makeClient().verifyBundle({
    latestVersion: appVersion,
    bundleVersion,
    sha256: f.params.sha256,
  });
  assert.ok(f.calls.every((url) => url === diffDownloadUrl));
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/metadata.json'), 'utf8'),
    f.nestedMetadata
  );

  writeFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'tampered');
  await assert.rejects(
    client.installBundle(result),
    hasCode('INTEGRITY_FAILED', 'install')
  );
  assert.equal(f.getInstalled(), undefined);
});

test('long release names verify through diff and full staging and allow a promotion backup', async (t) => {
  const targetBundleVersion = '1'.repeat(220);
  const f = await fixture(t, { targetBundleVersion });
  const client = f.makeClient();
  const stagingRoot = join(dirname(f.bundleDir), DIFF_STAGING_DIR_NAME);
  const abandoned = join(stagingRoot, '6.7.0-previous-staging');
  mkdirSync(abandoned, { recursive: true });
  const rename = t.mock.method(fs, 'renameSync');

  // Start from managed archives so this test exercises ASC staging independently
  // of the downloader's temporary filenames.
  const name = `${appVersion}-${targetBundleVersion}`;
  const diffPath = join(f.diffDir, `${name}.diff.zip`);
  mkdirSync(f.diffDir, { recursive: true });
  writeFileSync(diffPath, f.diff);
  writeFileSync(
    `${diffPath}.meta.json`,
    JSON.stringify({ ...f.params, appVersion })
  );
  await client.verifyBundleASC(f.params);
  assert.deepEqual(f.calls, []);
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'utf8'),
    f.asset
  );
  assert.equal(existsSync(abandoned), false);

  writeFileSync(join(client.getDownloadDir(), `${name}.zip`), f.full);
  await client.verifyBundleASC(f.params);
  assert.deepEqual(f.calls, []);
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);

  const names = rename.mock.calls
    .filter(
      ({ arguments: [from, to] }) =>
        dirname(from) === stagingRoot && to === f.bundleDir
    )
    .map(({ arguments: [from] }) => basename(from));
  const digest = hash('sha256', `${appVersion}\0${targetBundleVersion}`);
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
  for (const name of names) {
    assert.match(name, new RegExp(`^${digest}-[0-9a-f]{32}$`));
  }
  assert.ok(
    rename.mock.calls.some(
      ({ arguments: [from, to] }) =>
        from === f.bundleDir && to === join(stagingRoot, `${names[1]}.backup`)
    )
  );
  assert.deepEqual(fs.readdirSync(stagingRoot), []);
});

test('persists a failed full fallback and resumes it after restart', async (t) => {
  let canDownloadFull = false;
  const f = await fixture(t, {
    base: false,
    transport: async (url, _headers, _signal, data) => {
      if (url === downloadUrl && !canDownloadFull) {
        return fixtureResponse(url, 403, data);
      }
      return fixtureResponse(url, 200, data);
    },
  });

  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('HTTP_ERROR', 'verifyASC')
  );
  const descriptor = join(f.diffDir, `${outputName}.diff.zip.meta.json`);
  assert.equal(
    JSON.parse(readFileSync(descriptor, 'utf8')).fallbackRequired,
    true
  );
  assert.equal(existsSync(join(f.diffDir, `${outputName}.diff.zip`)), false);

  canDownloadFull = true;
  await f.makeClient().verifyBundleASC({
    latestVersion: appVersion,
    bundleVersion,
    sha256: f.params.sha256,
    signature: f.params.signature,
  });
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'utf8'),
    f.asset
  );
});

test('rejects a replayed metadata signature as the diff signature without full fallback', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffSignature: f.params.signature,
  });

  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('INTEGRITY_FAILED', 'verifyASC')
  );
  assert.equal(existsSync(f.bundleDir), false);
  assert.ok(f.calls.every((url) => url === diffDownloadUrl));
});

test('clearDownload cancels a live transport before removing the download directory', async (t) => {
  let begin;
  const transportEntered = new Promise((resolve) => {
    begin = resolve;
  });
  const f = await fixture(t, {
    transport: async (_url, _headers, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener(
          'abort',
          () => reject(new DOMException('Cancelled', 'AbortError')),
          { once: true }
        );
        begin();
      }),
  });
  const client = f.makeClient();
  const result = client.downloadBundle(f.params);
  await transportEntered;
  const verification = assert.rejects(result, hasCode('CANCELLED', 'download'));
  await client.clearDownload();
  await verification;
  assert.equal(client.isDownloading, false);
  assert.equal(existsSync(join(f.root, 'onekey-bundle-download')), false);
});

test('cleanup times out without deleting a live writer and can retry', async (t) => {
  let begin;
  let cancelled;
  let finish;
  const entered = new Promise((resolve) => {
    begin = resolve;
  });
  const aborted = new Promise((resolve) => {
    cancelled = resolve;
  });
  const f = await fixture(t);
  const client = f.makeClient({
    download: ({ signal, targetPath }) =>
      new Promise((resolve) => {
        mkdirSync(dirname(targetPath), { recursive: true });
        writeFileSync(targetPath, 'in progress');
        finish = resolve;
        signal.addEventListener('abort', cancelled, { once: true });
        begin();
      }),
  });
  const download = assert.rejects(
    client.downloadBundle(f.params),
    hasCode('CANCELLED', 'download')
  );
  await entered;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const cleanup = assert.rejects(
    client.clearDownload(),
    hasCode('TIMEOUT', 'cleanup')
  );
  await aborted;
  t.mock.timers.tick(65_000);
  await cleanup;
  assert.equal(client.isDownloading, true);
  assert.equal(existsSync(join(f.root, 'onekey-bundle-download')), true);
  finish();
  await download;
  await client.clearDownload();
  assert.equal(existsSync(join(f.root, 'onekey-bundle-download')), false);
});

test('shipped declarations typecheck in strict ESM and CommonJS NodeNext consumers', (t) => {
  const require = createRequire(import.meta.url);
  const packageDir = fileURLToPath(new URL('../../', import.meta.url));
  const temp = mkdtempSync(join(tmpdir(), 'bundle-update-nodenext-'));
  t.after(() => rmSync(temp, { recursive: true, force: true }));

  const installed = join(
    temp,
    'node_modules/@onekeyfe/react-native-bundle-update'
  );
  mkdirSync(installed, { recursive: true });
  cpSync(join(packageDir, 'package.json'), join(installed, 'package.json'));
  cpSync(join(packageDir, 'lib'), join(installed, 'lib'), { recursive: true });
  const rangePackageName = '@onekeyfe/react-native-range-downloader';
  const rangeManifest = require.resolve(`${rangePackageName}/package.json`);
  const installedRange = join(temp, 'node_modules', rangePackageName);
  mkdirSync(installedRange, { recursive: true });
  cpSync(rangeManifest, join(installedRange, 'package.json'));
  cpSync(join(dirname(rangeManifest), 'lib'), join(installedRange, 'lib'), {
    recursive: true,
  });
  // Keep unrelated dependencies from ancestor workspaces out of module resolution.
  const nodeTypes = dirname(require.resolve('@types/node/package.json'));
  const undiciTypes = dirname(
    require.resolve('undici-types/package.json', { paths: [nodeTypes] })
  );
  cpSync(nodeTypes, join(temp, 'node_modules/@types/node'), {
    recursive: true,
  });
  cpSync(undiciTypes, join(temp, 'node_modules/undici-types'), {
    recursive: true,
  });

  const esm = join(temp, 'consumer.mts');
  const commonjs = join(temp, 'consumer.cts');
  const usage = `
    declare const options: IBundleUpdateNodeOptions;
    const updater = new BundleUpdateNode(options);
    const progress: boolean = updater.isDownloading;
    const download: typeof downloadNodeFile = options.download ?? downloadNodeFile;
    const verify: Promise<void> = updater.verifyBundle(undefined);
  `;
  writeFileSync(
    esm,
    `import {
      BundleUpdateNode,
      downloadNodeFile,
      type IBundleUpdateNodeOptions,
    } from '@onekeyfe/react-native-bundle-update/node';\n${usage}`
  );
  writeFileSync(
    commonjs,
    `import api = require('@onekeyfe/react-native-bundle-update/node');
    const { BundleUpdateNode, downloadNodeFile } = api;
    type IBundleUpdateNodeOptions = api.IBundleUpdateNodeOptions;
    ${usage}`
  );

  execFileSync(
    process.execPath,
    [
      require.resolve('typescript/bin/tsc'),
      '--module',
      'NodeNext',
      '--lib',
      'ES2022',
      '--types',
      'node',
      '--strict',
      '--skipLibCheck',
      'false',
      '--verbatimModuleSyntax',
      '--noEmit',
      esm,
      commonjs,
    ],
    { cwd: temp, encoding: 'utf8', stdio: ['ignore', 'inherit', 'inherit'] }
  );
});

test('verifyBundle checks the full ZIP while install checks the extracted manifest', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  rmSync(join(f.bundleDir, 'build/assets/metadata.json'));

  await client.verifyBundle(result);
  await assert.rejects(
    client.installBundle(result),
    hasCode('INTEGRITY_FAILED', 'install')
  );
  assert.equal(f.getInstalled(), undefined);
});

test(
  'verifyASC and ordinary download join the same full fallback transfer',
  { timeout: 5000 },
  async (t) => {
    let notifyStarted;
    let releaseFull;
    const fullStarted = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    const fullCanComplete = new Promise((resolve) => {
      releaseFull = resolve;
    });
    const f = await fixture(t, {
      base: false,
      transport: async (url, _headers, _signal, data) => {
        if (url === downloadUrl) {
          notifyStarted();
          await fullCanComplete;
        }
        return fixtureResponse(url, 200, data);
      },
    });
    const client = f.makeClient();
    const diff = await client.downloadBundle(f.params);
    const verify = client.verifyBundleASC(diff);
    await fullStarted;
    const download = client.downloadBundle(f.params);
    const duplicateVerify = client.verifyBundleASC(diff);
    releaseFull();

    const [result] = await Promise.all([download, verify, duplicateVerify]);
    assert.equal(result.diffSha256, undefined);
    assert.equal(f.calls.filter((url) => url === downloadUrl).length, 2);
    assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
  }
);

test(
  'clearBundle waits for joined full fallback callers before removing managed files',
  { timeout: 5000 },
  async (t) => {
    let notifyStarted;
    let notifyAborted;
    let releaseTransport;
    const fullStarted = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    const fullAborted = new Promise((resolve) => {
      notifyAborted = resolve;
    });
    const afterAbort = new Promise((resolve) => {
      releaseTransport = resolve;
    });
    const f = await fixture(t, {
      base: false,
      transport: async (url, _headers, signal, data) => {
        if (url === downloadUrl) {
          signal.addEventListener('abort', notifyAborted, { once: true });
          notifyStarted();
          await afterAbort;
          throw new DOMException('Cancelled', 'AbortError');
        }
        return fixtureResponse(url, 200, data);
      },
    });
    const client = f.makeClient();
    const diff = await client.downloadBundle(f.params);
    const verify = assert.rejects(
      client.verifyBundleASC(diff),
      hasCode('CANCELLED', 'verifyASC')
    );
    await fullStarted;
    const download = assert.rejects(
      client.downloadBundle(f.params),
      hasCode('CANCELLED', 'download')
    );
    const clearing = client.clearBundle();
    await fullAborted;
    assert.equal(existsSync(f.diffDir), true);
    assert.equal(client.isDownloading, true);
    releaseTransport();

    await Promise.all([verify, download, clearing]);
    assert.equal(f.calls.filter((url) => url === downloadUrl).length, 1);
    assert.equal(client.isDownloading, false);
    assert.equal(existsSync(join(f.root, 'onekey-bundle-download')), false);
    assert.equal(existsSync(join(f.root, 'onekey-bundle')), false);
  }
);

test('the default HTTPS transport classifies a malformed redirect location', async (t) => {
  const f = await fixture(t);
  t.mock.method(https, 'get', (_url, _options, callback) => {
    const response = Readable.from([]);
    response.statusCode = 302;
    response.headers = { location: 'https://fixtures.invalid:invalid-port/' };
    const request = new EventEmitter();
    request.setTimeout = () => request;
    queueMicrotask(() => callback(response));
    return request;
  });
  await assert.rejects(
    downloadNodeFile({
      url: downloadUrl,
      targetPath: join(f.root, 'archive.zip'),
      identity: 'redirect-fixture',
      expectedSha256: f.params.sha256,
    }),
    hasCode('SECURITY_REJECTED', 'download')
  );
});

test(
  'verifyASC persists retry state when joining an ordinary full download',
  { timeout: 5000 },
  async (t) => {
    let notifyStarted;
    let notifyFallback;
    let releaseFull;
    const fullStarted = new Promise((resolve) => {
      notifyStarted = resolve;
    });
    const fallbackEntered = new Promise((resolve) => {
      notifyFallback = resolve;
    });
    const fullCanFinish = new Promise((resolve) => {
      releaseFull = resolve;
    });
    let fullStatus = 403;
    const f = await fixture(t, {
      base: false,
      logger: {
        info: () => {},
        error: () => {},
        warn: (source) => {
          if (source === 'bundle-verifyASC') notifyFallback();
        },
      },
      transport: async (url, _headers, _signal, data) => {
        if (url === diffDownloadUrl) return fixtureResponse(url, 200, data);
        notifyStarted();
        await fullCanFinish;
        return fixtureResponse(url, fullStatus, data);
      },
    });
    const client = f.makeClient();
    const diff = await client.downloadBundle(f.params);
    const download = assert.rejects(
      client.downloadBundle({ ...f.params, diffDownloadUrl: undefined }),
      hasCode('HTTP_ERROR', 'download')
    );
    await fullStarted;
    const verify = assert.rejects(
      client.verifyBundleASC(diff),
      hasCode('HTTP_ERROR', 'verifyASC')
    );
    await fallbackEntered;

    const descriptor = join(f.diffDir, `${outputName}.diff.zip.meta.json`);
    assert.equal(
      JSON.parse(readFileSync(descriptor, 'utf8')).fallbackRequired,
      true
    );
    releaseFull();
    await Promise.all([download, verify]);
    assert.equal(f.calls.filter((url) => url === downloadUrl).length, 1);

    fullStatus = 200;
    await f.makeClient().verifyBundleASC({
      latestVersion: appVersion,
      bundleVersion,
      sha256: f.params.sha256,
      signature: f.params.signature,
    });
    assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
  }
);

test('stale ASC fallback preserves a newer diff for the same full release', async (t) => {
  const replacementUrl = 'https://fixtures.invalid/replacement-diff.zip';
  let client;
  let replacementArchive;
  let replacementDownload;
  const f = await fixture(t, {
    base: false,
    logger: {
      info: () => {},
      error: () => {},
      warn: (source) => {
        if (source === 'bundle-verifyASC' && !replacementDownload) {
          replacementDownload = client.downloadBundle({
            ...f.params,
            diffDownloadUrl: replacementUrl,
            diffSha256: hash('sha256', replacementArchive),
            diffFileSize: replacementArchive.length,
          });
        }
      },
    },
    transport: async (url, _headers, _signal, data) => {
      if (!replacementArchive) {
        const archive = new AdmZip(data);
        archive.addZipComment('Replacement copy of the signed diff');
        replacementArchive = archive.toBuffer();
      }
      return fixtureResponse(
        url,
        200,
        url === replacementUrl ? replacementArchive : data
      );
    },
  });
  client = f.makeClient();
  const original = await client.downloadBundle(f.params);
  await assert.rejects(
    client.verifyBundleASC(original),
    hasCode('INCOMPATIBLE', 'verifyASC')
  );
  const replacement = await replacementDownload;
  assert.notEqual(replacement.diffSha256, original.diffSha256);
  const archive = join(f.diffDir, `${outputName}.diff.zip`);
  assert.deepEqual(readFileSync(archive), replacementArchive);
  const descriptor = JSON.parse(readFileSync(`${archive}.meta.json`, 'utf8'));
  assert.equal(descriptor.sha256, original.sha256);
  assert.equal(descriptor.diffSha256, replacement.diffSha256);
  assert.equal(descriptor.fallbackRequired, false);

  const source = join(f.root, 'built-in/build/assets/reused.txt');
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, f.asset);
  await client.verifyBundleASC(replacement);
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
  assert.equal(f.calls.includes(downloadUrl), false);
});

test(
  'a terminal ASC failure preserves a completed newer diff',
  { timeout: 5000 },
  async (t) => {
    const replacementUrl = 'https://fixtures.invalid/replacement-diff.zip';
    let replacementArchive;
    const f = await fixture(t, {
      transport: async (url, _headers, _signal, data) => {
        if (url === diffDownloadUrl && !replacementArchive) {
          const archive = new AdmZip(data);
          archive.addZipComment('Replacement copy of the signed diff');
          replacementArchive = archive.toBuffer();
        }
        return fixtureResponse(
          url,
          200,
          url === replacementUrl ? replacementArchive : data
        );
      },
    });
    const client = f.makeClient();
    const original = await client.downloadBundle(f.params);
    let notifyVerificationStarted;
    let allowVerificationToFail;
    const verificationStarted = new Promise((resolve) => {
      notifyVerificationStarted = resolve;
    });
    const verificationCanFail = new Promise((resolve) => {
      allowVerificationToFail = resolve;
    });
    const readSignature = client.readMetadataFileSha256.bind(client);
    const signatureReader = t.mock.method(
      client,
      'readMetadataFileSha256',
      async (signature, expected) => {
        await readSignature(signature, expected);
        notifyVerificationStarted();
        await verificationCanFail;
        return '';
      }
    );
    const rejected = assert.rejects(
      client.verifyBundleASC(original),
      hasCode('INTEGRITY_FAILED', 'verifyASC')
    );
    await verificationStarted;
    const replacement = await client.downloadBundle({
      ...f.params,
      diffDownloadUrl: replacementUrl,
      diffSha256: hash('sha256', replacementArchive),
      diffFileSize: replacementArchive.length,
    });
    assert.notEqual(replacement.diffSha256, original.diffSha256);
    allowVerificationToFail();
    await rejected;
    signatureReader.mock.restore();

    const archive = join(f.diffDir, `${outputName}.diff.zip`);
    assert.deepEqual(readFileSync(archive), replacementArchive);
    const descriptor = JSON.parse(readFileSync(`${archive}.meta.json`, 'utf8'));
    assert.equal(descriptor.diffSha256, replacement.diffSha256);
    assert.equal(descriptor.fallbackRequired, false);
    await client.verifyBundleASC(replacement);
    assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
    assert.equal(f.calls.includes(downloadUrl), false);
  }
);

test('an existing stale full ZIP is replaced before download reports success', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const fullArchive = join(client.getDownloadDir(), `${outputName}.zip`);
  writeFileSync(fullArchive, zip({ 'build/index.html': 'Previous release' }));

  await assert.rejects(
    client.verifyBundle(f.params),
    hasCode('INTEGRITY_FAILED', 'verifyPackage')
  );

  const result = await client.downloadBundle(f.params);
  assert.equal(result.diffSha256, undefined);
  assert.ok(f.calls.length > 0);
  assert.ok(f.calls.every((url) => url === downloadUrl));
  await client.verifyBundle(result);
  await client.verifyBundleASC(result);
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);

  const networkCalls = f.calls.length;
  await client.downloadBundle(f.params);
  assert.equal(f.calls.length, networkCalls);
});

test('diff package verification requires its archive and checks an existing target tree', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  await client.verifyBundle(result);

  mkdirSync(f.bundleDir);
  await assert.rejects(
    client.verifyBundle(result),
    hasCode('PACKAGE_MISSING', 'verifyPackage')
  );
  rmSync(f.bundleDir, { recursive: true });

  await client.verifyBundleASC(result);
  await client.verifyBundle(result);
  rmSync(join(f.diffDir, `${outputName}.diff.zip`));
  await assert.rejects(
    client.verifyBundle(result),
    hasCode('PACKAGE_MISSING', 'verifyPackage')
  );
});

test('lists and prunes numeric releases without splitting hyphenated bundle versions', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const current = `${appVersion}-41-diff`;
  const stale = '6.7.0-40-previous';
  const extractRoot = dirname(f.bundleDir);
  const downloadRoot = client.getDownloadDir();
  for (const name of [current, stale]) {
    mkdirSync(join(extractRoot, name), { recursive: true });
  }
  mkdirSync(f.diffDir, { recursive: true });
  const artifacts = (prefix) => [
    join(downloadRoot, `${prefix}.zip`),
    join(downloadRoot, `${prefix}.zip.partial.progress.json`),
    join(downloadRoot, `${prefix}.zip.partial.progress.json.tmp`),
    join(f.diffDir, `${prefix}.diff.zip`),
    join(f.diffDir, `${prefix}.diff.zip.meta.json`),
  ];
  for (const artifact of [...artifacts(current), ...artifacts(stale)]) {
    writeFileSync(artifact, '');
  }
  assert.deepEqual(
    new Set(await client.listLocalBundles()),
    new Set([
      { appVersion: '6.7.0', bundleVersion: '40-previous' },
      { appVersion, bundleVersion: '41-diff' },
    ])
  );
  assert.equal(await client.pruneStaleAppVersionBundles(), 1);
  assert.deepEqual(await client.listLocalBundles(), [
    { appVersion, bundleVersion: '41-diff' },
  ]);
  assert.equal(existsSync(join(extractRoot, current)), true);
  for (const artifact of artifacts(current))
    assert.equal(existsSync(artifact), true);
  for (const artifact of artifacts(stale))
    assert.equal(existsSync(artifact), false);
});

for (const hostVersion of ['', ' \t\n']) {
  test(`stale pruning is a no-op with host version ${JSON.stringify(
    hostVersion
  )}`, async (t) => {
    const f = await fixture(t, { hostVersion });
    const client = f.makeClient();
    const extractRoot = dirname(f.bundleDir);
    const downloadRoot = join(f.root, 'onekey-bundle-download');
    const active = {
      appVersion: '6.7.0',
      bundleVersion: 'active',
      signature: 'active',
    };
    const fallback = {
      appVersion: '6.7.0',
      bundleVersion: 'previous',
      signature: 'fallback',
    };
    f.store.setUpdateBundleData(active);
    f.store.setFallbackUpdateBundleData([fallback]);
    const getActive = t.mock.method(f.store, 'getUpdateBundleData');
    const getFallbacks = t.mock.method(f.store, 'getFallbackUpdateBundleData');
    const setFallbacks = t.mock.method(f.store, 'setFallbackUpdateBundleData');

    assert.equal(await client.pruneStaleAppVersionBundles(), 0);
    assert.equal(existsSync(extractRoot), false);
    assert.equal(existsSync(downloadRoot), false);

    const files = [
      join(extractRoot, '6.7.0-active', 'metadata.json'),
      join(extractRoot, '6.7.0-previous', 'metadata.json'),
      join(extractRoot, DIFF_STAGING_DIR_NAME, 'abandoned', 'metadata.json'),
      join(downloadRoot, '6.7.0-previous.zip'),
      join(downloadRoot, '6.7.0-previous.zip.partial'),
      join(f.diffDir, '6.7.0-previous.diff.zip'),
      join(f.diffDir, '6.7.0-previous.diff.zip.meta.json'),
    ];
    for (const file of files) {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, 'fixture');
    }
    const before = fs.readdirSync(f.root, { recursive: true }).sort();

    assert.equal(await client.pruneStaleAppVersionBundles(), 0);
    assert.deepEqual(
      fs.readdirSync(f.root, { recursive: true }).sort(),
      before
    );
    for (const file of files) {
      assert.equal(readFileSync(file, 'utf8'), 'fixture');
    }
    assert.equal(getActive.mock.callCount(), 0);
    assert.equal(getFallbacks.mock.callCount(), 0);
    assert.equal(setFallbacks.mock.callCount(), 0);
    assert.deepEqual(f.getInstalled(), active);
    assert.deepEqual(f.store.getFallbackUpdateBundleData(), [fallback]);
  });
}

test('stored and sidecar pairs take precedence over legacy names', async (t) => {
  const hostVersion = 'host-current';
  const f = await fixture(t, { hostVersion });
  const client = f.makeClient();
  const previousHost = `${hostVersion}-archive`;
  const active = { appVersion: previousHost, bundleVersion: '38-active' };
  const fallback = { appVersion: previousHost, bundleVersion: '39' };
  const recorded = { appVersion: previousHost, bundleVersion: '40.diff' };
  const disputed = { appVersion: previousHost, bundleVersion: '41' };
  const name = (identity) => `${identity.appVersion}-${identity.bundleVersion}`;
  const extractRoot = dirname(f.bundleDir);
  for (const identity of [active, fallback, recorded, disputed]) {
    mkdirSync(join(extractRoot, name(identity)), { recursive: true });
  }
  const oldFullZip = join(client.getDownloadDir(), `${name(recorded)}.zip`);
  writeFileSync(oldFullZip, '');
  f.store.setUpdateBundleData({ ...active, signature: f.params.signature });
  f.store.setFallbackUpdateBundleData(
    [fallback, disputed].map((identity) => ({
      ...identity,
      signature: f.params.signature,
    }))
  );
  const writeDescriptor = (identity) => {
    const descriptor = join(f.diffDir, `${name(identity)}.diff.zip.meta.json`);
    writeFileSync(
      descriptor,
      JSON.stringify({
        ...identity,
        downloadUrl,
        sha256: f.params.sha256,
        diffSha256: f.params.diffSha256,
      })
    );
    return descriptor;
  };
  mkdirSync(f.diffDir, { recursive: true });
  const oldDescriptor = writeDescriptor(recorded);
  const conflictingDescriptor = writeDescriptor({
    appVersion: hostVersion,
    bundleVersion: 'archive-41',
  });

  assert.deepEqual(
    new Set(await client.listLocalBundles()),
    new Set([active, fallback, recorded])
  );
  assert.equal(await client.pruneStaleAppVersionBundles(), 2);
  for (const file of [
    oldFullZip,
    oldDescriptor,
    join(extractRoot, name(fallback)),
    join(extractRoot, name(recorded)),
  ]) {
    assert.equal(existsSync(file), false);
  }
  for (const file of [
    conflictingDescriptor,
    join(extractRoot, name(active)),
    join(extractRoot, name(disputed)),
  ]) {
    assert.equal(existsSync(file), true);
  }
  assert.deepEqual(f.store.getFallbackUpdateBundleData(), [
    { ...disputed, signature: f.params.signature },
  ]);
  assert.equal(await client.pruneStaleAppVersionBundles(), 0);
  assert.deepEqual(await client.listLocalBundles(), [active]);
});

test('invalid and symlinked descriptors cannot decide a cache identity', async (t) => {
  const hostVersion = 'host-current';
  const f = await fixture(t, { hostVersion });
  const client = f.makeClient();
  const extractRoot = dirname(f.bundleDir);
  const downloadRoot = client.getDownloadDir();
  mkdirSync(f.diffDir, { recursive: true });
  const mismatched = `${hostVersion}-archive-40`;
  const linked = `${hostVersion}-archive-41`;
  const unknown = 'unknown-host-42';
  const descriptorData = JSON.stringify({
    appVersion: `${hostVersion}-archive`,
    bundleVersion: '41',
    downloadUrl,
    sha256: f.params.sha256,
    diffSha256: f.params.diffSha256,
  });
  const externalDescriptor = join(f.root, 'external-descriptor.json');
  writeFileSync(externalDescriptor, descriptorData);
  writeFileSync(
    join(f.diffDir, `${mismatched}.diff.zip.meta.json`),
    descriptorData
  );
  symlinkSync(
    externalDescriptor,
    join(f.diffDir, `${linked}.diff.zip.meta.json`)
  );
  for (const name of [mismatched, linked, unknown]) {
    mkdirSync(join(extractRoot, name), { recursive: true });
    writeFileSync(join(downloadRoot, `${name}.zip`), '');
  }
  assert.deepEqual(
    new Set(await client.listLocalBundles()),
    new Set([
      { appVersion: hostVersion, bundleVersion: 'archive-40' },
      { appVersion: hostVersion, bundleVersion: 'archive-41' },
      { appVersion: 'unknown-host', bundleVersion: '42' },
    ])
  );
  assert.equal(await client.pruneStaleAppVersionBundles(), 0);
  for (const name of [mismatched, linked, unknown]) {
    assert.equal(existsSync(join(downloadRoot, `${name}.zip`)), true);
  }
});

test('diff reconstruction discovers a cached source with a hyphenated bundle version', async (t) => {
  const f = await fixture(t, { base: false });
  const client = f.makeClient();
  const source = join(
    dirname(f.bundleDir),
    `${appVersion}-41-local`,
    'build/assets/reused.txt'
  );
  mkdirSync(dirname(source), { recursive: true });
  writeFileSync(source, f.asset);
  const result = await client.downloadBundle(f.params);
  await client.verifyBundleASC(result);
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'utf8'),
    f.asset
  );
  assert.equal(f.calls.includes(downloadUrl), false);
});

test('diff transport errors follow the shared fallback contract', () => {
  const { isRetryableUpdateError } = createRequire(import.meta.url)(
    '../../lib/commonjs/node/errors.js'
  );
  const rows = readFileSync(
    new URL('../fixtures/diff-transport.tsv', import.meta.url),
    'utf8'
  ).trim().split(/\r?\n/).slice(1);
  assert.equal(rows.length, 13);
  for (const row of rows) {
    const [code, status, , expected] = row.split('\t');
    assert.equal(
      isRetryableUpdateError({ code, httpStatus: Number(status) })
        ? 'Transient' : 'TransportUnavailable',
      expected,
      row
    );
  }
});

test('retryable HTTP errors preserve the partial diff for the next download', async (t) => {
  let interrupted = false;
  let recovered = false;
  let resumed = false;
  const f = await fixture(t, {
    transport: async (url, headers, _signal, data) => {
      assert.equal(url, diffDownloadUrl);
      if (!headers.Range || headers.Range === 'bytes=0-0') {
        if (headers.Range || recovered) return fixtureResponse(url, 200, data);
        interrupted = true;
        const result = fixtureResponse(url, 200, data);
        result.response = Readable.from(
          (async function* () {
            yield data.subarray(0, 10);
            await nextTurn();
            throw Object.assign(new Error('Fixture transfer interrupted'), {
              code: 'ECONNRESET',
            });
          })()
        );
        result.response.statusCode = 200;
        result.response.headers = { 'content-length': String(data.length) };
        return result;
      }
      assert.equal(headers.Range, 'bytes=10-');
      if (!recovered) {
        const result = fixtureResponse(url, 503, Buffer.alloc(0));
        result.response.headers['retry-after'] = '0';
        return result;
      }
      resumed = true;
      const result = fixtureResponse(url, 206, data.subarray(10));
      result.response.headers['content-range'] =
        `bytes 10-${data.length - 1}/${data.length}`;
      return result;
    },
  });
  const client = f.makeClient();
  await assert.rejects(client.downloadBundle(f.params), (error) => {
    hasCode('HTTP_ERROR', 'download')(error);
    assert.equal(error.data.updateError.httpStatus, 503);
    return true;
  });
  assert.equal(interrupted, true);
  const partial = join(f.diffDir, `${outputName}.diff.zip.partial`);
  assert.equal(readFileSync(partial).length, 10);
  assert.equal(existsSync(`${partial}.progress.json`), true);
  recovered = true;
  const result = await f.makeClient().downloadBundle(f.params);
  assert.equal(resumed, true);
  assert.equal(result.diffDownloadUrl, diffDownloadUrl);
});

test('extract-only cleanup cancels ASC before it can publish and retains the archive', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({ ...f.params, diffDownloadUrl: undefined });
  await client.verifyBundleASC(result);
  await client.installBundle(result);
  const installed = f.getInstalled();
  const downloadRequests = f.calls.length;
  await client.clearBundleExtract();
  assert.equal(existsSync(f.bundleDir), false);
  const archive = join(client.getDownloadDir(), `${outputName}.zip`);
  let announceHash;
  const hashing = new Promise((resolve) => { announceHash = resolve; });
  const originalRead = fs.createReadStream;
  const reader = t.mock.method(fs, 'createReadStream', (filePath, options) => {
    if (filePath !== archive) return originalRead(filePath, options);
    const stream = new Readable({ read() {}, signal: options.signal });
    announceHash(stream);
    return stream;
  });

  const verification = assert.rejects(client.verifyBundleASC(result), hasCode('CANCELLED', 'verifyASC'));
  const stream = await hashing;
  await client.clearBundleExtract();
  await verification;
  assert.equal(stream.destroyed, true);
  assert.equal(existsSync(f.bundleDir), false);
  assert.equal(existsSync(archive), true);

  reader.mock.restore();
  await client.verifyBundleASC(result);
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
  assert.equal(f.calls.length, downloadRequests);
  assert.deepEqual(f.getInstalled(), installed);
  assert.equal(f.getRestarts(), 1);
});

test('full ASC restores a missing fallback tree but rejects damaged and linked trees', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  await client.installBundle(result);
  const retained = [f.getInstalled()];
  const active = { ...retained[0], bundleVersion: '43' };
  f.store.setFallbackUpdateBundleData(retained);
  f.store.setUpdateBundleData(active);
  const downloadRequests = f.calls.length;
  await client.clearBundleExtract();
  await client.verifyBundleASC(result);
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'utf8'),
    f.asset
  );
  assert.deepEqual(f.getInstalled(), active);
  assert.deepEqual(f.store.getFallbackUpdateBundleData(), retained);
  assert.equal(f.calls.length, downloadRequests);

  rmSync(f.metadataPath);
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('PACKAGE_MISSING', 'verifyASC')
  );
  assert.equal(existsSync(f.metadataPath), false);

  rmSync(f.bundleDir, { recursive: true });
  symlinkSync(join(f.root, 'missing-target'), f.bundleDir, 'dir');
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
  assert.equal(fs.lstatSync(f.bundleDir).isSymbolicLink(), true);
});

test('a signed full bundle accepts an empty asset encoded as a stored deflate block', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const metadata = JSON.stringify({ 'empty.txt': hash('sha512', Buffer.alloc(0)) });
  const archive = new AdmZip();
  archive.addFile('metadata.json', Buffer.from(metadata));
  const entry = archive.addFile('build/empty.txt', Buffer.alloc(0));
  const compressed = deflateRawSync(Buffer.alloc(0), { level: 0 });
  assert.equal(compressed.length, 5);
  entry.header.method = 8;
  entry.header.compressedSize = compressed.length;
  entry.getCompressedData = () => compressed;
  const bytes = archive.toBuffer();
  writeFileSync(join(client.getDownloadDir(), `${outputName}.zip`), bytes);

  await client.verifyBundleASC({
    latestVersion: appVersion,
    bundleVersion,
    sha256: hash('sha256', bytes),
    signature: await signDigest('metadata.json', metadata),
  });
  assert.equal(readFileSync(join(f.bundleDir, 'build/empty.txt')).length, 0);
});

test('explicit extract cleanup reports a storage failure before clearing the active bundle', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const active = { appVersion, bundleVersion, signature: f.params.signature };
  f.store.setUpdateBundleData(active);
  const retained = [{ ...active, bundleVersion: "41" }];
  f.store.setFallbackUpdateBundleData(retained);
  mkdirSync(f.bundleDir, { recursive: true });
  const originalRemove = fs.rmSync;
  const rm = t.mock.method(fs, 'rmSync', (target, options) => {
    if (target === dirname(f.bundleDir)) {
      throw Object.assign(new Error('Fixture directory busy'), {
        code: 'EBUSY',
      });
    }
    return originalRemove(target, options);
  });
  const storageFailure = hasCode('STORAGE_ERROR', 'cleanup');
  await assert.rejects(client.clearBundleExtract(), storageFailure);
  await assert.rejects(client.clearBundle(), storageFailure);
  await assert.rejects(client.clearAllJSBundleData(), storageFailure);
  assert.deepEqual(f.getInstalled(), active);
  assert.deepEqual(await client.getFallbackUpdateBundleData(), retained);
  assert.equal(existsSync(f.bundleDir), true);
  rm.mock.restore();
  await client.clearAllJSBundleData();
  assert.equal(existsSync(f.bundleDir), false);
  assert.equal(f.getInstalled(), undefined);
  assert.deepEqual(await client.getFallbackUpdateBundleData(), []);
});

test('installs and commits the fallback list when evicted-directory cleanup fails', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  const previous = ['38', '39', '40', '41'].map((version) => ({
    appVersion,
    bundleVersion: version,
    signature: f.params.signature,
  }));
  f.store.setUpdateBundleData(previous[3]);
  f.store.setFallbackUpdateBundleData(previous.slice(0, 3));
  const evicted = join(dirname(f.bundleDir), `${appVersion}-38`);
  mkdirSync(evicted);
  const originalRemove = fs.rmSync;
  let stateAtEviction;
  t.mock.method(fs, 'rmSync', (target, options) => {
    if (target === evicted) {
      stateAtEviction = [
        f.getInstalled(),
        f.store.getFallbackUpdateBundleData(),
      ];
      throw Object.assign(new Error('Fixture directory busy'), {
        code: 'EBUSY',
      });
    }
    return originalRemove(target, options);
  });
  await client.installBundle(result);
  assert.equal(f.getInstalled()?.bundleVersion, bundleVersion);
  assert.deepEqual(f.store.getFallbackUpdateBundleData(), previous.slice(1));
  assert.deepEqual(stateAtEviction, [f.getInstalled(), previous.slice(1)]);
  assert.equal(f.getRestarts(), 1);
  assert.equal(existsSync(evicted), true);
});

test('installation keeps the latest distinct fallbacks and removes every unambiguous eviction', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  const storeEntry = (version) => ({
    appVersion,
    bundleVersion: version,
    signature: f.params.signature,
  });
  const directory = (version) =>
    join(dirname(f.bundleDir), `${appVersion}-${version}`);
  const [a, b, c, oldest, nextOldest] = ['39', '40', '41', '37', '38'].map(
    storeEntry
  );
  const recentA = {
    ...a,
    signature: await signDigest('metadata.json', f.metadata, a.bundleVersion),
  };
  cpSync(f.bundleDir, directory(a.bundleVersion), { recursive: true });
  for (const entry of [b, c, oldest, nextOldest]) {
    mkdirSync(directory(entry.bundleVersion));
  }
  f.store.setUpdateBundleData(c);
  f.store.setFallbackUpdateBundleData([oldest, nextOldest, a, b, recentA]);

  await client.installBundle(result);
  assert.deepEqual(f.store.getFallbackUpdateBundleData(), [b, recentA, c]);
  for (const entry of [oldest, nextOldest]) {
    assert.equal(existsSync(directory(entry.bundleVersion)), false);
  }
  assert.equal(
    readFileSync(join(directory(a.bundleVersion), 'metadata.json'), 'utf8'),
    f.metadata
  );
  assert.equal(f.getRestarts(), 1);
  await client.installBundle({ ...recentA, latestVersion: appVersion });
  assert.deepEqual(f.getInstalled(), recentA);
  assert.equal(f.getRestarts(), 2);
});

test('fallback eviction preserves shared active and retained directory names', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const retainedVersion = 'a-41';
  const dir = join(dirname(f.bundleDir), `${appVersion}-${retainedVersion}`);
  const retained = {
    appVersion,
    bundleVersion: retainedVersion,
    signature: f.params.signature,
  };
  const alias = {
    ...retained,
    appVersion: `${appVersion}-a`,
    bundleVersion: '41',
  };
  const older = { ...retained, bundleVersion: '39' };
  const previous = { ...retained, bundleVersion: '40' };
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'keep'), 'retained');
  const activeVersion = 'a-42';
  const activeDir = join(
    dirname(f.bundleDir),
    `${appVersion}-${activeVersion}`
  );
  const activeAlias = { ...alias, bundleVersion: '42' };
  const sidecarVersion = 'b-38';
  const sidecarName = `${appVersion}-${sidecarVersion}`;
  const sidecarDir = join(dirname(f.bundleDir), sidecarName);
  const sidecarEntry = { ...retained, bundleVersion: sidecarVersion };
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  cpSync(f.bundleDir, activeDir, { recursive: true });
  mkdirSync(sidecarDir);
  writeFileSync(join(sidecarDir, 'keep'), 'sidecar');
  writeFileSync(
    join(f.diffDir, `${sidecarName}.diff.zip.meta.json`),
    JSON.stringify({
      appVersion: `${appVersion}-b`,
      bundleVersion: '38',
      downloadUrl,
      sha256: f.params.sha256,
      diffSha256: f.params.diffSha256,
    })
  );
  const signature = await signDigest(
    'metadata.json',
    f.metadata,
    activeVersion
  );
  f.store.setUpdateBundleData(previous);
  f.store.setFallbackUpdateBundleData([
    alias,
    activeAlias,
    sidecarEntry,
    older,
    retained,
  ]);

  await client.installBundle({
    latestVersion: appVersion,
    bundleVersion: activeVersion,
    signature,
  });
  assert.deepEqual(f.store.getFallbackUpdateBundleData(), [
    older,
    retained,
    previous,
  ]);
  assert.equal(readFileSync(join(dir, 'keep'), 'utf8'), 'retained');
  assert.equal(readFileSync(join(sidecarDir, 'keep'), 'utf8'), 'sidecar');
  assert.equal(
    readFileSync(join(activeDir, 'metadata.json'), 'utf8'),
    f.metadata
  );
  assert.equal(f.getRestarts(), 1);
});

test(
  'concurrent installs record the active bundle in verification completion order',
  { timeout: 5000 },
  async (t) => {
    const f = await fixture(t);
    const client = f.makeClient();
    const bundles = await Promise.all(
      ['40', '41', '42'].map(async (version) => {
        const directory = join(
          dirname(f.bundleDir),
          `${appVersion}-${version}`
        );
        const html = `<html>version ${version}</html>`;
        const metadata = JSON.stringify({ 'index.html': hash('sha512', html) });
        mkdirSync(join(directory, 'build'), { recursive: true });
        writeFileSync(join(directory, 'build/index.html'), html);
        writeFileSync(join(directory, 'metadata.json'), metadata);
        return {
          latestVersion: appVersion,
          bundleVersion: version,
          signature: await signDigest('metadata.json', metadata, version),
        };
      })
    );
    const [first, second, last] = bundles;
    await client.installBundle(first);

    let announceVerified;
    let allowCommit;
    const lastVerified = new Promise((resolve) => {
      announceVerified = resolve;
    });
    const lastCanCommit = new Promise((resolve) => {
      allowCommit = resolve;
    });
    const readSignature = client.readMetadataFileSha256.bind(client);
    t.mock.method(
      client,
      'readMetadataFileSha256',
      async (signature, expected) => {
        const digest = await readSignature(signature, expected);
        if (expected.bundleVersion === last.bundleVersion) {
          announceVerified();
          await lastCanCommit;
        }
        return digest;
      }
    );

    const installLast = client.installBundle(last);
    await lastVerified;
    assert.equal(f.getInstalled()?.bundleVersion, first.bundleVersion);
    await client.installBundle(second);
    assert.equal(f.getInstalled()?.bundleVersion, second.bundleVersion);
    allowCommit();
    await installLast;
    assert.equal(f.getInstalled()?.bundleVersion, last.bundleVersion);
    assert.deepEqual(
      f.store.getFallbackUpdateBundleData().map((entry) => entry.bundleVersion),
      [first.bundleVersion, second.bundleVersion]
    );
    assert.equal(f.getRestarts(), 3);
  }
);

test('failed full ASC verification preserves the prior cached bundle', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  const originalHtml = readFileSync(
    join(f.bundleDir, 'build/index.html'),
    'utf8'
  );
  const invalid = zip({
    'metadata.json': f.metadata,
    'build/index.html': 'HTML has a different digest',
    'build/assets/metadata.json': f.nestedMetadata,
    'build/assets/reused.txt': f.asset,
  });
  writeFileSync(join(client.getDownloadDir(), `${outputName}.zip`), invalid);
  await assert.rejects(
    client.verifyBundleASC({
      ...result,
      sha256: hash('sha256', invalid),
    }),
    hasCode('INTEGRITY_FAILED', 'verifyASC')
  );
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/index.html'), 'utf8'),
    originalHtml
  );
  assert.deepEqual(
    fs.readdirSync(join(dirname(f.bundleDir), DIFF_STAGING_DIR_NAME)),
    []
  );
});

test('both archive verification operations reject oversize ZIPs and can be cancelled while hashing', async (t) => {
  for (const [method, step] of [
    ['verifyBundle', 'verifyPackage'],
    ['verifyBundleASC', 'verifyASC'],
  ]) {
    await t.test(method, async (subtest) => {
      const f = await fixture(subtest);
      const client = f.makeClient();
      const archive = join(client.getDownloadDir(), `${outputName}.zip`);
      writeFileSync(archive, 'archive');
      truncateSync(archive, 2 * 1024 * 1024 * 1024 + 1);
      await assert.rejects(
        client[method](f.params),
        hasCode('SECURITY_REJECTED', step)
      );
      truncateSync(archive, 1);

      let announceHash;
      const hashing = new Promise((resolve) => {
        announceHash = resolve;
      });
      const originalRead = fs.createReadStream;
      const streamSpy = subtest.mock.method(
        fs,
        'createReadStream',
        (filePath, options) => {
          if (filePath !== archive) return originalRead(filePath, options);
          assert.equal(options.highWaterMark, 64 * 1024);
          const stream = new Readable({ read() {}, signal: options.signal });
          announceHash(stream);
          return stream;
        }
      );
      const verification = assert.rejects(
        client[method](f.params),
        hasCode('CANCELLED', step)
      );
      const stream = await hashing;
      await client.clearDownload();
      await verification;
      assert.equal(stream.destroyed, true);
      assert.equal(existsSync(archive), false);
      assert.equal(existsSync(f.bundleDir), false);
      streamSpy.mock.restore();
    });
  }
});

test('a fresh 200 replaces a partial with the new response headers after If-Range', async (t) => {
  const f = await fixture(t);
  const targetPath = join(f.root, 'archive.zip');
  const contents = Buffer.from(
    'New response with the expected release payload'
  );
  const partial = `${targetPath}.partial`;
  const identity = 'fresh-if-range';
  const expectedSha256 = hash('sha256', contents);
  writeFileSync(partial, 'old bytes from a different response');
  writeFileSync(
    `${partial}.progress.json`,
    JSON.stringify({
      identity,
      url: downloadUrl,
      size: contents.length,
      etag: '"old"',
      checksum: `:${expectedSha256}`,
      mode: 'single',
      parts: [{ start: 0, end: contents.length - 1, done: 10 }],
    })
  );

  let requests = 0;
  await downloadNodeFile({
    url: downloadUrl,
    targetPath,
    identity,
    expectedSha256,
    expectedBytes: contents.length,
    transport: async (url, headers) => {
      requests += 1;
      if (requests === 1) {
        const result = fixtureResponse(url, 200, contents);
        assert.equal(headers.Range, 'bytes=0-0');
        result.response.headers.etag = '"old"';
        return result;
      }
      if (requests === 2) {
        assert.equal(headers.Range, 'bytes=10-');
        assert.equal(headers['If-Range'], '"old"');
        const response = Readable.from(
          (async function* () {
            yield contents.subarray(0, 6);
            await nextTurn();
            throw Object.assign(new Error('Fixture transfer interrupted'), {
              code: 'ECONNRESET',
            });
          })()
        );
        response.statusCode = 200;
        response.headers = {
          'content-length': String(contents.length),
          'etag': '"new"',
        };
        return { url, response };
      }
      assert.equal(headers.Range, 'bytes=6-');
      assert.equal(headers['If-Range'], '"new"');
      const result = fixtureResponse(url, 206, contents.subarray(6));
      result.response.headers.etag = '"new"';
      result.response.headers['content-range'] =
        `bytes 6-${contents.length - 1}/${contents.length}`;
      return result;
    },
  });
  assert.equal(requests, 3);
  assert.deepEqual(readFileSync(targetPath), contents);
});

test('probe and single-stream retries honor the server delay and the 60-second cap', async (t) => {
  const f = await fixture(t);
  const now = new Date('2026-11-20T12:00:00Z');
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now });
  const contents = Buffer.from('Retried release payload');
  const statuses = [];
  const download = downloadNodeFile({
    url: downloadUrl,
    targetPath: join(f.root, 'archive.zip'),
    identity: 'retry-after',
    expectedSha256: hash('sha256', contents),
    transport: async (url, headers) => {
      const probe = headers.Range === 'bytes=0-0';
      statuses.push(probe ? 'probe' : 'single');
      if (statuses.length === 1) {
        const result = fixtureResponse(url, 429, Buffer.alloc(0));
        result.response.headers['retry-after'] = '500';
        return result;
      }
      if (statuses.length === 3) {
        const result = fixtureResponse(url, 503, Buffer.alloc(0));
        result.response.headers['retry-after'] = new Date(
          Date.now() + 4_000
        ).toUTCString();
        return result;
      }
      return fixtureResponse(url, 200, contents);
    },
  });
  await nextTurn();
  t.mock.timers.tick(59_999);
  await nextTurn();
  assert.deepEqual(statuses, ['probe']);
  t.mock.timers.tick(1);
  await nextTurn();
  assert.deepEqual(statuses, ['probe', 'probe', 'single']);
  t.mock.timers.tick(3_999);
  await nextTurn();
  assert.equal(statuses.length, 3);
  t.mock.timers.tick(1);
  await download;
  assert.deepEqual(statuses, ['probe', 'probe', 'single', 'single']);
});

test('the last transient probe honors Retry-After before a full-stream request', async (t) => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const contents = Buffer.from('Full response after probe throttling');
  let probes = 0;
  let singles = 0;
  const download = downloadNodeFile({
    url: downloadUrl,
    targetPath: join(f.root, 'archive.zip'),
    identity: 'probe-fallback-delay',
    expectedSha256: hash('sha256', contents),
    transport: async (url, headers) => {
      if (headers.Range === 'bytes=0-0') {
        probes += 1;
        const result = fixtureResponse(url, 503, Buffer.alloc(0));
        result.response.headers['retry-after'] = probes === 4 ? '5' : '0';
        return result;
      }
      singles += 1;
      return fixtureResponse(url, 200, contents);
    },
  });
  for (let retry = 0; retry < 3; retry += 1) {
    await nextTurn();
    t.mock.timers.tick(0);
  }
  await nextTurn();
  assert.equal(probes, 4);
  t.mock.timers.tick(4_999);
  await nextTurn();
  assert.equal(singles, 0);
  t.mock.timers.tick(1);
  await download;
  assert.equal(singles, 1);
});

function failDescriptorRename(t, descriptor) {
  const originalRename = fs.renameSync;
  return t.mock.method(fs, 'renameSync', (from, target) => {
    if (target === descriptor) {
      throw Object.assign(new Error('Fixture descriptor busy'), {
        code: 'EBUSY',
      });
    }
    return originalRename(from, target);
  });
}

test('diff ASC keeps the staged bundle private when the verified descriptor cannot be written', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  const descriptor = join(f.diffDir, `${outputName}.diff.zip.meta.json`);
  const rename = failDescriptorRename(t, descriptor);
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('STORAGE_ERROR', 'verifyASC')
  );
  assert.equal(existsSync(f.bundleDir), false);
  assert.equal(existsSync(join(f.diffDir, `${outputName}.diff.zip`)), true);
  assert.equal(f.calls.includes(downloadUrl), false);
  assert.equal(
    JSON.parse(readFileSync(descriptor, 'utf8')).signature,
    undefined
  );
  rename.mock.restore();
  await client.verifyBundleASC(result);
  assert.equal(
    JSON.parse(readFileSync(descriptor, 'utf8')).signature,
    result.signature
  );
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
});

test('a staged diff without its descriptor is rejected before fallback', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  rmSync(join(f.diffDir, `${outputName}.diff.zip.meta.json`));
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('INTEGRITY_FAILED', 'verifyASC')
  );
  assert.equal(f.calls.includes(downloadUrl), false);
});

test('a diff download requires its descriptor and retains the archive on write failure', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const archive = join(f.diffDir, `${outputName}.diff.zip`);
  const descriptor = `${archive}.meta.json`;
  const rename = failDescriptorRename(t, descriptor);
  await assert.rejects(
    client.downloadBundle(f.params),
    hasCode('STORAGE_ERROR', 'download')
  );
  assert.equal(
    hash('sha256', readFileSync(archive)),
    f.params.diffSha256.toLowerCase()
  );
  assert.equal(existsSync(descriptor), false);
  assert.equal(f.calls.includes(downloadUrl), false);
  const transfers = f.calls.length;
  rename.mock.restore();
  const result = await client.downloadBundle(f.params);
  assert.equal(result.diffDownloadUrl, diffDownloadUrl);
  assert.equal(f.calls.length, transfers);
  assert.equal(existsSync(descriptor), true);
});

test('full fallback preserves the diff until the fallback descriptor is committed', async (t) => {
  const f = await fixture(t, { base: false });
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  const archive = join(f.diffDir, `${outputName}.diff.zip`);
  const descriptor = `${archive}.meta.json`;
  const rename = failDescriptorRename(t, descriptor);
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('STORAGE_ERROR', 'verifyASC')
  );
  assert.equal(existsSync(archive), true);
  assert.equal(
    JSON.parse(readFileSync(descriptor, 'utf8')).fallbackRequired,
    false
  );
  assert.equal(f.calls.includes(downloadUrl), false);
  rename.mock.restore();
  const diff = await client.downloadBundle(f.params);
  assert.equal(diff.diffDownloadUrl, diffDownloadUrl);
  await client.verifyBundleASC(diff);
  assert.equal(
    JSON.parse(readFileSync(descriptor, 'utf8')).fallbackRequired,
    true
  );
  assert.equal(existsSync(archive), false);
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
});

test('download deadline covers stalled transport, response body and final digest', async (t) => {
  for (const phase of [
    'transport',
    'body',
    'body iterator',
    'digest',
    'caller abort',
  ]) {
    await t.test(phase, { timeout: 5000 }, async (subtest) => {
      const f = await fixture(subtest);
      subtest.mock.timers.enable({ apis: ['setTimeout'] });
      const controller = new AbortController();
      const contents = Buffer.from('A release with a valid hash');
      const targetPath = join(f.root, 'archive.zip');
      let entered;
      const waiting = new Promise((resolve) => {
        entered = resolve;
      });
      let readStream;
      if (phase === 'digest') {
        subtest.mock.method(fs, 'createReadStream', (_path, options) => {
          readStream = new Readable({ read() {}, signal: options.signal });
          entered();
          return readStream;
        });
      }
      const verification = assert.rejects(
        downloadNodeFile({
          url: downloadUrl,
          targetPath,
          identity: 'deadline',
          signal: controller.signal,
          expectedSha256: hash('sha256', contents),
          transport: async (url, headers) => {
            if (phase === 'transport' || phase === 'caller abort') {
              entered();
              return new Promise(() => {});
            }
            if (phase === 'body' && !headers.Range) {
              readStream = new Readable({
                read() {
                  entered();
                },
              });
              readStream.statusCode = 200;
              readStream.headers = {
                'content-length': String(contents.length),
              };
              return { url, response: readStream };
            }
            if (phase === 'body iterator' && !headers.Range) {
              readStream = {
                statusCode: 200,
                headers: { 'content-length': String(contents.length) },
                destroy() {
                  this.destroyed = true;
                },
                [Symbol.asyncIterator]: () => ({
                  next: () => {
                    entered();
                    return new Promise(() => {});
                  },
                }),
              };
              return { url, response: readStream };
            }
            return fixtureResponse(url, 200, contents);
          },
        }),
        hasCode(phase === 'caller abort' ? 'CANCELLED' : 'TIMEOUT', 'download')
      );
      await waiting;
      if (phase === 'caller abort') controller.abort();
      else subtest.mock.timers.tick(15 * 60_000);
      await verification;
      assert.equal(existsSync(targetPath), false);
      if (readStream) assert.equal(readStream.destroyed, true);
    });
  }
});

test('downloadBundle persists fallbackRequired across restarts when diff fails and full download is interrupted', async (t) => {
  let canDownloadFull = false;
  const f = await fixture(t, {
    transport: async (url, _headers, _signal, data) => {
      if (url === diffDownloadUrl) {
        return fixtureResponse(url, 404, data);
      }
      if (url === downloadUrl && !canDownloadFull) {
        return fixtureResponse(url, 403, data);
      }
      return fixtureResponse(url, 200, data);
    },
  });

  await assert.rejects(
    f.makeClient().downloadBundle(f.params),
    hasCode('HTTP_ERROR', 'download')
  );
  const descriptorPath = join(f.diffDir, `${outputName}.diff.zip.meta.json`);
  assert.equal(existsSync(descriptorPath), true);
  assert.equal(
    JSON.parse(readFileSync(descriptorPath, 'utf8')).fallbackRequired,
    true
  );
  const diffCallsBeforeRestart = f.calls.filter(
    (url) => url === diffDownloadUrl
  ).length;
  assert.ok(diffCallsBeforeRestart > 0);

  canDownloadFull = true;
  const resumed = await f.makeClient().downloadBundle(f.params);
  assert.equal(resumed.diffDownloadUrl, undefined);
  assert.equal(
    f.calls.filter((url) => url === diffDownloadUrl).length,
    diffCallsBeforeRestart
  );
});

test('verifyBundleASC resumes persisted full fallback even if params.diffSha256 changed on retry', async (t) => {
  let canDownloadFull = false;
  const f = await fixture(t, {
    base: false,
    transport: async (url, _headers, _signal, data) => {
      if (url === downloadUrl && !canDownloadFull) {
        return fixtureResponse(url, 503, data);
      }
      return fixtureResponse(url, 200, data);
    },
  });

  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('HTTP_ERROR', 'verifyASC')
  );

  canDownloadFull = true;
  await f.makeClient().verifyBundleASC({
    ...result,
    diffSha256: 'f'.repeat(64),
  });
  assert.equal(
    readFileSync(join(f.bundleDir, 'build/assets/reused.txt'), 'utf8'),
    f.asset
  );
});

function fullAscPath(f) {
  return join(
    dirname(f.bundleDir),
    '.asc',
    basename(f.bundleDir),
    hash('sha256', f.metadata) + '.asc'
  );
}

async function verifyFull(f, client = f.makeClient()) {
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.verifyBundleASC(result);
  return result;
}

test('a full ASC survives a process restart before install and download cleanup', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  await verifyFull(f, client);
  await client.clearDownload();
  assert.equal(f.getInstalled(), undefined);
  // The new process receives no release signature, store entries or network.
  const { publicKey } = await keys;
  execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
    import { BundleUpdateNode } from '@onekeyfe/react-native-bundle-update/node';
    import { readFileSync } from 'node:fs';
    const { root, publicKey, appVersion, bundleVersion } = JSON.parse(readFileSync(0, 'utf8'));
    const client = new BundleUpdateNode({
      userDataDir: () => root,
      appVersion: () => appVersion,
      publicKey,
      store: { getUpdateBundleData: () => undefined, getFallbackUpdateBundleData: () => [] },
    });
    await client.verifyExtractedBundle(appVersion, bundleVersion);
  `,
    ],
    {
      input: JSON.stringify({
        root: f.root,
        publicKey,
        appVersion,
        bundleVersion,
      }),
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      timeout: 10000,
    }
  );
  const file = fullAscPath(f);
  assert.equal(readFileSync(file, 'utf8'), f.params.signature);
  if (process.platform !== 'win32')
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.deepEqual(await f.makeClient().listLocalBundles(), [
    { appVersion, bundleVersion },
  ]);
  await client.clearBundleExtract();
  assert.equal(existsSync(file), false);
});

test('a stored full ASC is a signature candidate, never a cached verification result', async (t) => {
  const f = await fixture(t);
  await verifyFull(f);
  const verify = (signature) =>
    f.makeClient().verifyExtractedBundle(appVersion, bundleVersion, signature);
  const invalid = hasCode('INTEGRITY_FAILED', 'verifyPackage');
  await assert.rejects(verify(f.params.diffSignature), invalid);
  const file = fullAscPath(f);
  for (const bad of [
    'invalid',
    f.params.diffSignature,
    await signDigest('metadata.json', f.metadata, 'wrong-version'),
  ]) {
    writeFileSync(file, bad);
    await assert.rejects(verify(), invalid);
  }
  writeFileSync(file, f.params.signature);
  writeFileSync(join(f.bundleDir, 'build/index.html'), 'changed');
  await assert.rejects(verify(), invalid);
  await verifyFull(f);
  writeFileSync(f.metadataPath, '{}');
  await assert.rejects(verify(), invalid);
  writeFileSync(f.metadataPath, f.metadata);
  rmSync(file);
  await assert.rejects(verify(), invalid);
  await verify(f.params.signature);
});

test('full ASC publication rejects links and oversized records, and handles storage errors', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await verifyFull(f, client);
  const file = fullAscPath(f);
  const verify = () =>
    f.makeClient().verifyExtractedBundle(appVersion, bundleVersion);
  truncateSync(file, 65537);
  await assert.rejects(verify(), hasCode('SECURITY_REJECTED', 'verifyPackage'));
  rmSync(file);
  symlinkSync(f.metadataPath, file);
  await assert.rejects(verify(), hasCode('SECURITY_REJECTED', 'verifyPackage'));
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
  assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
  rmSync(file);
  await client.clearBundleExtract();
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (src, dst) => {
    if (dst === file)
      throw Object.assign(new Error('write failed'), { code: 'ENOSPC' });
    return rename(src, dst);
  });
  await assert.rejects(
    client.verifyBundleASC(result),
    hasCode('STORAGE_ERROR', 'verifyASC')
  );
  assert.equal(existsSync(f.bundleDir), false);
  assert.deepEqual(fs.readdirSync(dirname(file)), []);
});

test('only successful signed verification publishes a full ASC', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle({
    ...f.params,
    diffDownloadUrl: undefined,
  });
  await client.downloadBundleASC(result);
  assert.equal(existsSync(fullAscPath(f)), false);
  await assert.rejects(
    client.verifyBundleASC({ ...result, signature: f.params.diffSignature }),
    hasCode('INTEGRITY_FAILED', 'verifyASC')
  );
  assert.equal(existsSync(fullAscPath(f)), false);
  await f
    .makeClient({ isDevelopmentVerificationOverrideEnabled: () => true })
    .verifyBundleASC(result);
  assert.equal(existsSync(fullAscPath(f)), false);
  await assert.rejects(
    f.makeClient().verifyExtractedBundle(appVersion, bundleVersion),
    hasCode('INTEGRITY_FAILED', 'verifyPackage')
  );
});

test('a diff fallback persists the verified full signature and stale pruning removes it', async (t) => {
  const f = await fixture(t, { base: false });
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  await client.verifyBundleASC(result);
  assert.ok(f.calls.includes(downloadUrl));
  await client.clearDownload();
  await f.makeClient().verifyExtractedBundle(appVersion, bundleVersion);
  const newer = f.makeClient({ appVersion: () => '99.0.0' });
  assert.equal(await newer.pruneStaleAppVersionBundles(), 1);
  assert.equal(existsSync(fullAscPath(f)), false);
});

test('verifyExtractedBundle re-verifies a reconstructed diff bundle after restart using its persisted descriptor signature', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const result = await client.downloadBundle(f.params);
  await client.verifyBundleASC(result);

  // Fresh instance before installBundle: recovers verified signature from .diff.zip.meta.json.
  const restarted = f.makeClient();
  await restarted.verifyExtractedBundle(appVersion, bundleVersion);

  // Tampering with the persisted signature in .diff.zip.meta.json still fails closed.
  const descriptorPath = join(f.diffDir, `${outputName}.diff.zip.meta.json`);
  const descriptor = JSON.parse(readFileSync(descriptorPath, 'utf8'));
  writeFileSync(
    descriptorPath,
    JSON.stringify({ ...descriptor, signature: f.params.diffSignature })
  );
  await assert.rejects(
    f.makeClient().verifyExtractedBundle(appVersion, bundleVersion),
    hasCode('INTEGRITY_FAILED', 'verifyPackage')
  );
});

function encodeUInt64LE(value) {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(BigInt(value), 0);
  return b;
}

function encodeSignMag64LE(value) {
  const big = BigInt(value);
  const mag = big < 0n ? -big : big;
  const raw = big < 0n ? mag | (1n << 63n) : mag;
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(raw, 0);
  return b;
}

function buildTestBsdiffZ1({
  triples,
  diffBytes,
  extraBytes,
  newSize,
  ctrlSuffix = Buffer.alloc(0),
  diffSuffix = Buffer.alloc(0),
  extraSuffix = Buffer.alloc(0),
}) {
  const ctrlRaw = Buffer.concat(
    triples.flatMap(([a, c, s]) => [
      encodeSignMag64LE(a),
      encodeSignMag64LE(c),
      encodeSignMag64LE(s),
    ])
  );
  const ctrlComp = Buffer.concat([deflateSync(ctrlRaw, { level: 9 }), ctrlSuffix]);
  const diffComp = Buffer.concat([deflateSync(diffBytes, { level: 9 }), diffSuffix]);
  const extraComp = Buffer.concat([deflateSync(extraBytes, { level: 9 }), extraSuffix]);
  return Buffer.concat([
    Buffer.from('BSDIFFZ1', 'ascii'),
    encodeUInt64LE(ctrlComp.length),
    encodeUInt64LE(diffComp.length),
    encodeUInt64LE(newSize),
    ctrlComp,
    diffComp,
    extraComp,
  ]);
}

test('BSDIFFZ1 decoder streams files, enforces header newSize upfront, and rejects trailing bytes or second zlib frames', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bspatch-node-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const oldBytes = Buffer.alloc(140_000);
  for (let i = 0; i < oldBytes.length; i += 1) {
    oldBytes[i] = (i * 31 + 7) & 0xff;
  }
  const prefixDiff = Buffer.alloc(70_000);
  for (let i = 0; i < prefixDiff.length; i += 1) {
    prefixDiff[i] = i % 5 === 0 ? 3 : 0;
  }
  const extraBytes = Buffer.from('--NODE-STREAM-INSERT--', 'utf8');
  const suffixStart = 20_000;
  const suffixLen = 65_000;
  const suffixDiff = Buffer.alloc(suffixLen);
  for (let i = 0; i < suffixLen; i += 1) {
    suffixDiff[i] = i % 7 === 0 ? 1 : 0;
  }

  const expectedNew = Buffer.alloc(prefixDiff.length + extraBytes.length + suffixLen);
  for (let i = 0; i < prefixDiff.length; i += 1) {
    expectedNew[i] = (oldBytes[i] + prefixDiff[i]) & 0xff;
  }
  extraBytes.copy(expectedNew, prefixDiff.length);
  for (let i = 0; i < suffixLen; i += 1) {
    expectedNew[prefixDiff.length + extraBytes.length + i] =
      (oldBytes[suffixStart + i] + suffixDiff[i]) & 0xff;
  }

  const validPatch = buildTestBsdiffZ1({
    triples: [
      [prefixDiff.length, extraBytes.length, suffixStart - prefixDiff.length],
      [suffixLen, 0, 0],
    ],
    diffBytes: Buffer.concat([prefixDiff, suffixDiff]),
    extraBytes,
    newSize: expectedNew.length,
  });

  // 1. In-memory and streaming file-to-file roundtrip
  assert.deepEqual(
    applyBsdiffZ1Patch(oldBytes, validPatch, { expectedNewSize: expectedNew.length }),
    expectedNew
  );
  const oldPath = join(dir, 'old.bin');
  const patchPath = join(dir, 'patch.bsdiff');
  const outPath = join(dir, 'out.bin');
  writeFileSync(oldPath, oldBytes);
  writeFileSync(patchPath, validPatch);
  const written = await applyBsdiffZ1PatchToFile(oldPath, patchPath, outPath, {
    expectedNewSize: expectedNew.length,
  });
  assert.equal(written, expectedNew.length);
  assert.deepEqual(readFileSync(outPath), expectedNew);

  // 2. Upfront header newSize mismatch fails before creating output file
  const mismatchOut = join(dir, 'mismatch.bin');
  await assert.rejects(
    applyBsdiffZ1PatchToFile(oldPath, patchPath, mismatchOut, {
      expectedNewSize: expectedNew.length + 1,
    }),
    (err) => err instanceof BsPatchError && err.kind === 'corrupt'
  );
  assert.equal(existsSync(mismatchOut), false);

  // 3. Reject trailing garbage and concatenated second zlib frame on ctrl, diff, and extra
  const junk = Buffer.from('garbage');
  const secondFrame = deflateSync(Buffer.from('second-frame'));
  const tamperedCases = [
    buildTestBsdiffZ1({ triples: [[1, 0, 0]], diffBytes: Buffer.from([0]), extraBytes: Buffer.alloc(0), newSize: 1, ctrlSuffix: junk }),
    buildTestBsdiffZ1({ triples: [[1, 0, 0]], diffBytes: Buffer.from([0]), extraBytes: Buffer.alloc(0), newSize: 1, ctrlSuffix: secondFrame }),
    buildTestBsdiffZ1({ triples: [[1, 0, 0]], diffBytes: Buffer.from([0]), extraBytes: Buffer.alloc(0), newSize: 1, diffSuffix: junk }),
    buildTestBsdiffZ1({ triples: [[1, 0, 0]], diffBytes: Buffer.from([0]), extraBytes: Buffer.alloc(0), newSize: 1, diffSuffix: secondFrame }),
    buildTestBsdiffZ1({ triples: [[1, 0, 0]], diffBytes: Buffer.from([0]), extraBytes: Buffer.alloc(0), newSize: 1, extraSuffix: junk }),
    buildTestBsdiffZ1({ triples: [[1, 0, 0]], diffBytes: Buffer.from([0]), extraBytes: Buffer.alloc(0), newSize: 1, extraSuffix: secondFrame }),
  ];
  for (let i = 0; i < tamperedCases.length; i += 1) {
    assert.throws(
      () => applyBsdiffZ1Patch(Buffer.from([42]), tamperedCases[i]),
      (err) => err instanceof BsPatchError && err.kind === 'corrupt',
      `in-memory tampered case ${i}`
    );
    const badPatchFile = join(dir, `bad-${i}.bsdiff`);
    const badOutFile = join(dir, `bad-out-${i}.bin`);
    writeFileSync(badPatchFile, tamperedCases[i]);
    await assert.rejects(
      applyBsdiffZ1PatchToFile(oldPath, badPatchFile, badOutFile),
      (err) => err instanceof BsPatchError && err.kind === 'corrupt',
      `file tampered case ${i}`
    );
  }

  // 4. Zlib bomb exceeds newSize limit -> security error
  const bombPatch = buildTestBsdiffZ1({
    triples: [[1, 0, 0]],
    diffBytes: Buffer.alloc(2048),
    extraBytes: Buffer.alloc(0),
    newSize: 1,
  });
  assert.throws(
    () => applyBsdiffZ1Patch(Buffer.from([42]), bombPatch),
    (err) => err instanceof BsPatchError && err.kind === 'security'
  );

  // 5. Empty target (newSize === 0) and empty source (oldSize === 0) roundtrips
  const emptyTargetPatch = buildTestBsdiffZ1({
    triples: [],
    diffBytes: Buffer.alloc(0),
    extraBytes: Buffer.alloc(0),
    newSize: 0,
  });
  assert.deepEqual(
    applyBsdiffZ1Patch(oldBytes, emptyTargetPatch, { expectedNewSize: 0 }),
    Buffer.alloc(0)
  );
  const emptyPatchPath = join(dir, 'empty-target.bsdiff');
  const emptyOutPath = join(dir, 'empty-target.bin');
  writeFileSync(emptyPatchPath, emptyTargetPatch);
  assert.equal(
    await applyBsdiffZ1PatchToFile(oldPath, emptyPatchPath, emptyOutPath, {
      expectedNewSize: 0,
    }),
    0
  );
  assert.equal(readFileSync(emptyOutPath).length, 0);

  const emptyTargetBomb = buildTestBsdiffZ1({
    triples: [],
    diffBytes: Buffer.from([1]),
    extraBytes: Buffer.alloc(0),
    newSize: 0,
  });
  assert.throws(
    () => applyBsdiffZ1Patch(oldBytes, emptyTargetBomb, { expectedNewSize: 0 }),
    (err) => err instanceof BsPatchError && err.kind === 'security'
  );

  // 6. Regression: corrupt diff or extra stream emitted asynchronously before iterator.next()
  // must reject cleanly with BsPatchError('corrupt') without uncaughtException and clean up destination.
  const buildCorruptStreamPatch = (corruptStream) => {
    const triples = corruptStream === 'diff' ? [[0, 10, 0]] : [[10, 0, 0]];
    const ctrlRaw = Buffer.alloc(24);
    ctrlRaw.writeBigUInt64LE(BigInt(triples[0][0]), 0);
    ctrlRaw.writeBigUInt64LE(BigInt(triples[0][1]), 8);
    ctrlRaw.writeBigUInt64LE(BigInt(triples[0][2]), 16);
    const ctrlComp = deflateSync(ctrlRaw);
    const corruptBytes = Buffer.from([0xff, 0xfe, 0xfd, 0xfc, 0x00, 0x01, 0x02, 0x03]);
    const diffComp =
      corruptStream === 'diff' ? corruptBytes : deflateSync(Buffer.alloc(10));
    const extraComp =
      corruptStream === 'extra' ? corruptBytes : deflateSync(Buffer.alloc(10));
    const header = Buffer.alloc(32);
    header.write('BSDIFFZ1', 0, 8, 'ascii');
    header.writeBigUInt64LE(BigInt(ctrlComp.length), 8);
    header.writeBigUInt64LE(BigInt(diffComp.length), 16);
    header.writeBigUInt64LE(10n, 24);
    return Buffer.concat([header, ctrlComp, diffComp, extraComp]);
  };

  let uncaught = null;
  const onUncaught = (err) => {
    uncaught = err;
  };
  process.on('uncaughtException', onUncaught);
  try {
    for (const which of ['diff', 'extra']) {
      const corruptPatchPath = join(dir, `corrupt-${which}.bsdiff`);
      const corruptOutPath = join(dir, `corrupt-${which}.out`);
      writeFileSync(corruptPatchPath, buildCorruptStreamPatch(which));
      await assert.rejects(
        () =>
          applyBsdiffZ1PatchToFile(oldPath, corruptPatchPath, corruptOutPath, {
            expectedNewSize: 10,
          }),
        (err) => err instanceof BsPatchError && err.kind === 'corrupt'
      );
      assert.equal(existsSync(corruptOutPath), false);
    }
    // Give event loop a turn to ensure no delayed unhandled error fires
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(uncaught, null);
  } finally {
    process.removeListener('uncaughtException', onUncaught);
  }
});

test('BundleUpdateNode reconstructs BSDIFFZ1 patchedFiles and cleans .patches before verification', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-bsdiff-e2e-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const builtInBuildDir = join(root, 'built-in', 'build');
  const bundleDir = join(root, 'onekey-bundle', outputName);

  const oldChunk = Buffer.from('console.log("hello world from v1");\n'.repeat(200), 'utf8');
  const newChunk = Buffer.from(
    'console.log("hello world from v2!");\n'.repeat(200) + '// patched\n',
    'utf8'
  );
  const diffBytes = Buffer.alloc(oldChunk.length);
  for (let i = 0; i < oldChunk.length; i += 1) {
    diffBytes[i] = (newChunk[i] - oldChunk[i]) & 0xff;
  }
  const extraBytes = newChunk.subarray(oldChunk.length);
  const patchBytes = buildTestBsdiffZ1({
    triples: [[oldChunk.length, extraBytes.length, 0]],
    diffBytes,
    extraBytes,
    newSize: newChunk.length,
  });

  const reusedAsset = Buffer.from('unchanged-static-asset', 'utf8');
  const html = Buffer.from('<html>v2</html>', 'utf8');

  mkdirSync(join(builtInBuildDir, 'static'), { recursive: true });
  writeFileSync(join(builtInBuildDir, 'app.oldhash.js'), oldChunk);
  writeFileSync(join(builtInBuildDir, 'static/icon.png'), reusedAsset);

  const metadata = JSON.stringify({
    'index.html': hash('sha512', html),
    'app.newhash.js': hash('sha512', newChunk),
    'static/icon.png': hash('sha512', reusedAsset),
  });
  const manifest = JSON.stringify({
    schemaVersion: 1,
    patchAlgorithm: PATCH_ALGORITHM_BSDIFF_ZLIB_1,
    appType: 'electron',
    appVersion,
    baseAppVersion: appVersion,
    targetBundleVersion: bundleVersion,
    hashAlgorithm: 'sha512',
    targetMetadataSha256: hash('sha256', metadata),
    changedFiles: { 'index.html': hash('sha512', html) },
    reusedFiles: { 'static/icon.png': hash('sha512', reusedAsset) },
    patchedFiles: {
      'app.newhash.js': {
        hash: hash('sha512', newChunk),
        basePath: 'app.oldhash.js',
        baseSha256: hash('sha256', oldChunk),
        baseSize: oldChunk.length,
        patchPath: '.patches/p0000.bsdiff',
        patchSha256: hash('sha256', patchBytes),
        patchSize: patchBytes.length,
        targetSize: newChunk.length,
      },
    },
    deletedFiles: ['app.oldhash.js'],
  });

  const fullArchive = zip({
    'metadata.json': metadata,
    'build/index.html': html,
    'build/app.newhash.js': newChunk,
    'build/static/icon.png': reusedAsset,
  });
  const diffArchive = zip({
    'diff-manifest.json': manifest,
    'metadata.json': metadata,
    'build/index.html': html,
    '.patches/p0000.bsdiff': patchBytes,
  });

  const { publicKey } = await keys;
  const testLogger = { info() {}, warn() {}, error() {} };
  let installed;
  let fallbacks = [];
  const client = new BundleUpdateNode({
    userDataDir: () => root,
    appVersion: () => appVersion,
    buildNumber: () => '1',
    builtInBuildDir: () => builtInBuildDir,
    publicKey,
    logger: testLogger,
    restart: () => {},
    store: {
      getUpdateBundleData: () => installed,
      getFallbackUpdateBundleData: () => fallbacks,
      setUpdateBundleData: (d) => { installed = d; },
      setFallbackUpdateBundleData: (d) => { fallbacks = d; },
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => { installed = undefined; },
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) =>
          fixtureResponse(url, 200, url === downloadUrl ? fullArchive : diffArchive),
      }),
  });

  const params = {
    latestVersion: appVersion,
    bundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullArchive),
    fileSize: fullArchive.length,
    signature: await signDigest('metadata.json', metadata, bundleVersion),
    diffDownloadUrl,
    diffSha256: hash('sha256', diffArchive),
    diffFileSize: diffArchive.length,
    diffSignature: await signDigest('diff-manifest.json', manifest, bundleVersion),
  };

  const dl = await client.downloadBundle(params);
  await client.verifyBundleASC(dl);
  assert.equal(existsSync(join(bundleDir, '.patches')), false);
  assert.deepEqual(readFileSync(join(bundleDir, 'build/app.newhash.js')), newChunk);
  assert.deepEqual(readFileSync(join(bundleDir, 'build/static/icon.png')), reusedAsset);

  // Corrupt patch triggers automatic full-bundle fallback
  const badPatch = Buffer.concat([patchBytes, Buffer.from('tail')]);
  const badManifest = JSON.stringify({
    ...JSON.parse(manifest),
    patchedFiles: {
      'app.newhash.js': {
        ...JSON.parse(manifest).patchedFiles['app.newhash.js'],
        patchSha256: hash('sha256', badPatch),
        patchSize: badPatch.length,
      },
    },
  });
  const badDiffArchive = zip({
    'diff-manifest.json': badManifest,
    'metadata.json': metadata,
    'build/index.html': html,
    '.patches/p0000.bsdiff': badPatch,
  });
  const calls = [];
  const fallbackRoot = mkdtempSync(join(tmpdir(), 'bundle-bsdiff-fb-'));
  t.after(() => rmSync(fallbackRoot, { recursive: true, force: true }));
  const fallbackClient = new BundleUpdateNode({
    userDataDir: () => fallbackRoot,
    appVersion: () => appVersion,
    buildNumber: () => '1',
    builtInBuildDir: () => builtInBuildDir,
    publicKey,
    logger: testLogger,
    restart: () => {},
    store: {
      getUpdateBundleData: () => undefined,
      getFallbackUpdateBundleData: () => [],
      setUpdateBundleData: () => {},
      setFallbackUpdateBundleData: () => {},
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {},
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) => {
          calls.push(url);
          return fixtureResponse(url, 200, url === downloadUrl ? fullArchive : badDiffArchive);
        },
      }),
  });
  const fbParams = {
    ...params,
    diffSha256: hash('sha256', badDiffArchive),
    diffFileSize: badDiffArchive.length,
    diffSignature: await signDigest('diff-manifest.json', badManifest, bundleVersion),
  };
  const fbDl = await fallbackClient.downloadBundle(fbParams);
  await fallbackClient.verifyBundleASC(fbDl);
  assert.deepEqual([...new Set(calls)], [diffDownloadUrl, downloadUrl]);
  assert.deepEqual(
    readFileSync(join(fallbackRoot, 'onekey-bundle', outputName, 'build/app.newhash.js')),
    newChunk
  );

  // Signed full bundle containing build/metadata.json must NOT be rejected as an archive-root control file
  const buildMetadataRoot = mkdtempSync(join(tmpdir(), 'bundle-build-meta-'));
  t.after(() => rmSync(buildMetadataRoot, { recursive: true, force: true }));
  const nestedPayloadMeta = JSON.stringify({ app: 'payload-metadata' });
  const rootMetaWithBuildMeta = JSON.stringify({
    'index.html': hash('sha512', html),
    'metadata.json': hash('sha512', nestedPayloadMeta),
  });
  const fullWithBuildMeta = zip({
    'metadata.json': rootMetaWithBuildMeta,
    'build/index.html': html,
    'build/metadata.json': nestedPayloadMeta,
  });
  const buildMetaClient = new BundleUpdateNode({
    userDataDir: () => buildMetadataRoot,
    appVersion: () => appVersion,
    buildNumber: () => '1',
    builtInBuildDir: () => builtInBuildDir,
    publicKey,
    logger: testLogger,
    restart: () => {},
    store: {
      getUpdateBundleData: () => undefined,
      getFallbackUpdateBundleData: () => [],
      setUpdateBundleData: () => {},
      setFallbackUpdateBundleData: () => {},
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {},
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) => fixtureResponse(url, 200, fullWithBuildMeta),
      }),
  });
  const buildMetaDl = await buildMetaClient.downloadBundle({
    latestVersion: appVersion,
    bundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullWithBuildMeta),
    fileSize: fullWithBuildMeta.length,
    signature: await signDigest('metadata.json', rootMetaWithBuildMeta, bundleVersion),
  });
  await buildMetaClient.verifyBundleASC(buildMetaDl);
  assert.equal(
    readFileSync(join(buildMetadataRoot, 'onekey-bundle', outputName, 'build/metadata.json'), 'utf8'),
    nestedPayloadMeta
  );
});

test('applyBsdiffZ1PatchToFile loops on partial fs.writeSync and fails cleanly on zero-progress write', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'bspatch-partial-write-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const oldBytes = Buffer.from('0123456789abcdef'.repeat(40), 'utf8');
  const newBytes = Buffer.from('0123456789ABCDEF'.repeat(40) + '--EXTRA-TAIL--', 'utf8');
  const diffBytes = Buffer.alloc(oldBytes.length);
  for (let i = 0; i < oldBytes.length; i += 1) {
    diffBytes[i] = (newBytes[i] - oldBytes[i]) & 0xff;
  }
  const extraBytes = newBytes.subarray(oldBytes.length);
  const patchBytes = buildTestBsdiffZ1({
    triples: [[oldBytes.length, extraBytes.length, 0]],
    diffBytes,
    extraBytes,
    newSize: newBytes.length,
  });
  const oldPath = join(dir, 'old.bin');
  const patchPath = join(dir, 'p.bsdiff');
  const outPath = join(dir, 'out.bin');
  writeFileSync(oldPath, oldBytes);
  writeFileSync(patchPath, patchBytes);

  const origWriteSync = fs.writeSync;
  t.after(() => {
    fs.writeSync = origWriteSync;
  });

  // 1. Partial writes (max 7 bytes per writeSync call) must still write complete output
  let partialCalls = 0;
  fs.writeSync = (fd, buf, offset = 0, length = buf.length) => {
    partialCalls += 1;
    return origWriteSync(fd, buf, offset, Math.min(7, length));
  };
  const written = await applyBsdiffZ1PatchToFile(oldPath, patchPath, outPath, {
    expectedNewSize: newBytes.length,
  });
  assert.equal(written, newBytes.length);
  assert.ok(partialCalls > 20);
  assert.deepEqual(readFileSync(outPath), newBytes);

  // 2. Zero-progress writeSync throws BsPatchError('corrupt') and cleans up output file
  const failOutPath = join(dir, 'fail-out.bin');
  fs.writeSync = () => 0;
  await assert.rejects(
    () =>
      applyBsdiffZ1PatchToFile(oldPath, patchPath, failOutPath, {
        expectedNewSize: newBytes.length,
      }),
    (err) => err instanceof BsPatchError && err.kind === 'corrupt'
  );
  assert.equal(existsSync(failOutPath), false);
});

test('Electron diff verifyBundleASC emits structured [ota-diff-perf] telemetry on success and fallback without leaking paths or hashes', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-diff-perf-telemetry-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const { publicKey } = await keys;
  const baseBundleVersion = '30382001';
  const targetBundleVersion = '30382002';
  const builtInDir = join(root, 'builtin-build');
  mkdirSync(builtInDir, { recursive: true });
  const reusedPayload = Buffer.from('reused-desktop-asset-content-v1'.repeat(32), 'utf8');
  const oldChunk = Buffer.from('desktop-main-chunk-old-'.repeat(64), 'utf8');
  const newChunk = Buffer.from('desktop-main-chunk-new-'.repeat(64) + '-tail', 'utf8');
  const changedPayload = Buffer.from('console.log("changed-v2");', 'utf8');
  writeFileSync(join(builtInDir, 'asset.js'), reusedPayload);
  writeFileSync(join(builtInDir, 'main.bundle.js'), oldChunk);

  const diffBytes = Buffer.alloc(oldChunk.length);
  for (let i = 0; i < oldChunk.length; i += 1) {
    diffBytes[i] = (newChunk[i] - oldChunk[i]) & 0xff;
  }
  const extraBytes = newChunk.subarray(oldChunk.length);
  const patchBytes = buildTestBsdiffZ1({
    triples: [[oldChunk.length, extraBytes.length, 0]],
    diffBytes,
    extraBytes,
    newSize: newChunk.length,
  });

  const targetMetaObj = {
    'asset.js': hash('sha512', reusedPayload),
    'main.bundle.js': hash('sha512', newChunk),
    'changed.js': hash('sha512', changedPayload),
  };
  const targetMetaStr = JSON.stringify(targetMetaObj);
  const diffManifestObj = {
    schemaVersion: 1,
    patchAlgorithm: 'bsdiff-zlib-1',
    appType: 'electron',
    appVersion,
    baseAppVersion: appVersion,
    targetBundleVersion,
    targetMetadataSha256: hash('sha256', Buffer.from(targetMetaStr, 'utf8')),
    hashAlgorithm: 'sha512',
    changedFiles: { 'changed.js': targetMetaObj['changed.js'] },
    reusedFiles: { 'asset.js': targetMetaObj['asset.js'] },
    patchedFiles: {
      'main.bundle.js': {
        hash: targetMetaObj['main.bundle.js'],
        basePath: 'main.bundle.js',
        baseSha256: hash('sha256', oldChunk),
        baseSize: oldChunk.length,
        patchPath: '.patches/p0000.bsdiff',
        patchSha256: hash('sha256', patchBytes),
        patchSize: patchBytes.length,
        targetSize: newChunk.length,
      },
    },
    deletedFiles: [],
  };
  const diffManifestStr = JSON.stringify(diffManifestObj);
  const diffZip = zip({
    'metadata.json': targetMetaStr,
    'diff-manifest.json': diffManifestStr,
    'build/changed.js': changedPayload,
    '.patches/p0000.bsdiff': patchBytes,
  });
  const fullZip = zip({
    'metadata.json': targetMetaStr,
    'build/asset.js': reusedPayload,
    'build/main.bundle.js': newChunk,
    'build/changed.js': changedPayload,
  });

  const infoLogs = [];
  const logger = {
    info: (...args) => infoLogs.push(args.map(String).join(' ')),
    warn: () => {},
    error: () => {},
  };
  const metaSig = await signDigest('metadata.json', targetMetaStr, targetBundleVersion);
  const diffSig = await signDigest('diff-manifest.json', diffManifestStr, targetBundleVersion);

  const client = new BundleUpdateNode({
    userDataDir: () => join(root, 'userData-ok'),
    appVersion: () => appVersion,
    buildNumber: () => baseBundleVersion,
    publicKey,
    builtInBuildDir: () => builtInDir,
    logger,
    restart: () => {},
    store: {
      getUpdateBundleData: () => undefined,
      getFallbackUpdateBundleData: () => [],
      setUpdateBundleData: () => {},
      setFallbackUpdateBundleData: () => {},
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {},
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) =>
          fixtureResponse(url, 200, url === diffDownloadUrl ? diffZip : fullZip),
      }),
  });

  const dl = await client.downloadBundle({
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullZip),
    fileSize: fullZip.length,
    signature: metaSig,
    diffDownloadUrl,
    diffSha256: hash('sha256', diffZip),
    diffFileSize: diffZip.length,
    diffSignature: diffSig,
  });
  await client.verifyBundleASC(dl);

  const perfLines = infoLogs.filter((line) => line.startsWith('[ota-diff-perf] '));
  assert.equal(perfLines.length, 1);
  const perfLine = perfLines[0];
  assert.equal(perfLine.includes(root), false, 'perf log must not contain filesystem path');
  assert.equal(perfLine.includes(targetMetaObj['asset.js']), false, 'perf log must not contain sha512 hash');
  assert.equal(perfLine.includes(hash('sha256', oldChunk)), false, 'perf log must not contain sha256 hash');
  const perf = JSON.parse(perfLine.slice('[ota-diff-perf] '.length));
  assert.equal(perf.platform, 'electron');
  assert.equal(perf.outcome, 'success');
  assert.equal(perf.fallback, false);
  assert.equal(perf.errorCode, 'none');
  assert.equal(perf.workers, 1);
  assert.ok(perf.totalMs >= 0);
  assert.equal(perf.counts.changed, 1);
  assert.equal(perf.counts.reused, 1);
  assert.equal(perf.counts.patched, 1);
  assert.equal(perf.counts.reuseHitBuiltin, 1);
  assert.equal(perf.counts.patchBaseHitBuiltin, 1);
  assert.ok(perf.counts.digestCalls >= 4);
  assert.ok(perf.resources.cpuUserMs >= 0);
  assert.ok(perf.resources.rssEndKb > 0);

  // Fallback path: empty builtInDir causes diff reuse miss -> falls back to full bundle and logs fallback=true
  const emptyBuiltinDir = join(root, 'empty-builtin');
  mkdirSync(emptyBuiltinDir, { recursive: true });
  const fallbackLogs = [];
  const fallbackClient = new BundleUpdateNode({
    userDataDir: () => join(root, 'userData-fallback'),
    appVersion: () => appVersion,
    buildNumber: () => baseBundleVersion,
    publicKey,
    builtInBuildDir: () => emptyBuiltinDir,
    logger: {
      info: (...args) => fallbackLogs.push(args.map(String).join(' ')),
      warn: () => {},
      error: () => {},
    },
    restart: () => {},
    store: {
      getUpdateBundleData: () => undefined,
      getFallbackUpdateBundleData: () => [],
      setUpdateBundleData: () => {},
      setFallbackUpdateBundleData: () => {},
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {},
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) =>
          fixtureResponse(url, 200, url === diffDownloadUrl ? diffZip : fullZip),
      }),
  });
  const dlFallback = await fallbackClient.downloadBundle({
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullZip),
    fileSize: fullZip.length,
    signature: metaSig,
    diffDownloadUrl,
    diffSha256: hash('sha256', diffZip),
    diffFileSize: diffZip.length,
    diffSignature: diffSig,
  });
  await fallbackClient.verifyBundleASC(dlFallback);

  const fallbackPerfLines = fallbackLogs.filter((line) => line.startsWith('[ota-diff-perf] '));
  assert.equal(fallbackPerfLines.length, 1);
  const fallbackPerf = JSON.parse(fallbackPerfLines[0].slice('[ota-diff-perf] '.length));
  assert.equal(fallbackPerf.platform, 'electron');
  assert.equal(fallbackPerf.outcome, 'fallback');
  assert.equal(fallbackPerf.fallback, true);
  assert.equal(fallbackPerf.errorCode, 'package_missing');
  assert.equal(fallbackPerfLines[0].includes(root), false);
});

test('Desktop diff case-sensitivity probe uses updater-owned file (not archive METADATA.JSON) and fails closed when probe is inconclusive', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-diff-case-probe-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const { publicKey } = await keys;
  const baseBundleVersion = '30382010';
  const targetBundleVersion = '30382011';
  const payloadLower = Buffer.from('lower-case-asset-v1', 'utf8');
  const payloadUpper = Buffer.from('UPPER-CASE-ASSET-V1', 'utf8');
  const targetMetaObj = {
    'asset.js': hash('sha512', payloadLower),
    'ASSET.js': hash('sha512', payloadUpper),
  };
  const targetMetaStr = JSON.stringify(targetMetaObj);
  const diffManifestObj = {
    schemaVersion: 1,
    patchAlgorithm: 'bsdiff-zlib-1',
    appType: 'electron',
    appVersion,
    baseAppVersion: appVersion,
    targetBundleVersion,
    targetMetadataSha256: hash('sha256', Buffer.from(targetMetaStr, 'utf8')),
    hashAlgorithm: 'sha512',
    changedFiles: {
      'asset.js': targetMetaObj['asset.js'],
      'ASSET.js': targetMetaObj['ASSET.js'],
    },
    reusedFiles: {},
    patchedFiles: {},
    deletedFiles: [],
  };
  const diffManifestStr = JSON.stringify(diffManifestObj);
  // Include an extra METADATA.JSON entry to verify the probe never relies on archive-controlled filenames.
  const diffZip = zip({
    'metadata.json': targetMetaStr,
    'METADATA.JSON': targetMetaStr,
    'diff-manifest.json': diffManifestStr,
    'build/asset.js': payloadLower,
    'build/ASSET.js': payloadUpper,
  });
  const fullZip = zip({
    'metadata.json': targetMetaStr,
    'build/asset.js': payloadLower,
    'build/ASSET.js': payloadUpper,
  });

  const metaSig = await signDigest('metadata.json', targetMetaStr, targetBundleVersion);
  const diffSig = await signDigest('diff-manifest.json', diffManifestStr, targetBundleVersion);

  const makeClient = (subDir) =>
    new BundleUpdateNode({
      userDataDir: () => join(root, subDir),
      appVersion: () => appVersion,
      buildNumber: () => baseBundleVersion,
      publicKey,
      restart: () => {},
      store: {
        getUpdateBundleData: () => undefined,
        getFallbackUpdateBundleData: () => [],
        setUpdateBundleData: () => {},
        setFallbackUpdateBundleData: () => {},
        setNativeBuildNumber: () => {},
        setNativeVersion: () => {},
        clearUpdateBundleData: () => {},
      },
      download: (request) =>
        downloadNodeFile({
          ...request,
          transport: async (url) =>
            fixtureResponse(url, 200, url === diffDownloadUrl ? diffZip : fullZip),
        }),
    });

  // Detect host FS case sensitivity independently with our own temp probe.
  const hostProbeLower = join(root, 'host-case-probe-a');
  writeFileSync(hostProbeLower, '1');
  const hostIsCaseInsensitive = existsSync(join(root, 'host-case-probe-A'));

  const client1 = makeClient('ud-normal');
  const dl1 = await client1.downloadBundle({
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullZip),
    fileSize: fullZip.length,
    signature: metaSig,
    diffDownloadUrl,
    diffSha256: hash('sha256', diffZip),
    diffFileSize: diffZip.length,
    diffSignature: diffSig,
  });
  if (hostIsCaseInsensitive) {
    await assert.rejects(
      () => client1.verifyBundleASC(dl1),
      hasCode('SECURITY_REJECTED', 'verifyASC')
    );
  } else {
    await client1.verifyBundleASC(dl1);
    assert.deepEqual(
      readFileSync(join(root, 'ud-normal', 'onekey-bundle', `${appVersion}-${targetBundleVersion}`, 'build/asset.js')),
      payloadLower
    );
    assert.deepEqual(
      readFileSync(join(root, 'ud-normal', 'onekey-bundle', `${appVersion}-${targetBundleVersion}`, 'build/ASSET.js')),
      payloadUpper
    );
  }

  // When the updater-owned probe cannot be created (inconclusive), case folding must stay enabled fail-safe.
  const origOpenSync = fs.openSync;
  t.after(() => {
    fs.openSync = origOpenSync;
  });
  let probeAttempted = false;
  fs.openSync = (filePath, flags, mode) => {
    if (typeof filePath === 'string' && basename(filePath).startsWith('.ota-case-probe-')) {
      probeAttempted = true;
      const err = new Error('EACCES: probe blocked');
      err.code = 'EACCES';
      throw err;
    }
    return origOpenSync(filePath, flags, mode);
  };

  const client2 = makeClient('ud-inconclusive');
  const dl2 = await client2.downloadBundle({
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullZip),
    fileSize: fullZip.length,
    signature: metaSig,
    diffDownloadUrl,
    diffSha256: hash('sha256', diffZip),
    diffFileSize: diffZip.length,
    diffSignature: diffSig,
  });
  await assert.rejects(
    () => client2.verifyBundleASC(dl2),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
  assert.equal(probeAttempted, true);
});

test('desktop diff rejects file/directory prefix collision when a-b sorts between a and a/c', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-update-prefix-trap-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const { publicKey } = await keys;
  const targetBundleVersion = '20260402';
  const payloadA = Buffer.from('file-a');
  const payloadAB = Buffer.from('file-a-b');
  const payloadAC = Buffer.from('file-a-c');
  const targetMetaObj = {
    a: hash('sha512', payloadA),
    'a-b': hash('sha512', payloadAB),
    'a/c': hash('sha512', payloadAC),
  };
  const targetMetaStr = JSON.stringify(targetMetaObj);
  const diffManifestObj = {
    schemaVersion: 1,
    patchAlgorithm: 'bsdiff-zlib-1',
    appType: 'electron',
    appVersion,
    baseAppVersion: appVersion,
    targetBundleVersion,
    targetMetadataSha256: hash('sha256', Buffer.from(targetMetaStr, 'utf8')),
    hashAlgorithm: 'sha512',
    changedFiles: {
      a: targetMetaObj.a,
      'a-b': targetMetaObj['a-b'],
    },
    reusedFiles: {
      'a/c': targetMetaObj['a/c'],
    },
    patchedFiles: {},
    deletedFiles: [],
  };
  const diffManifestStr = JSON.stringify(diffManifestObj);
  const diffZip = zip({
    'metadata.json': targetMetaStr,
    'diff-manifest.json': diffManifestStr,
    'build/a': payloadA,
    'build/a-b': payloadAB,
  });
  const fullZip = zip({
    'metadata.json': targetMetaStr,
    'build/a': payloadA,
  });
  const metaSig = await signDigest('metadata.json', targetMetaStr, targetBundleVersion);
  const diffSig = await signDigest('diff-manifest.json', diffManifestStr, targetBundleVersion);

  const client = new BundleUpdateNode({
    userDataDir: () => join(root, 'ud'),
    appVersion: () => appVersion,
    buildNumber: () => '1',
    publicKey,
    restart: () => {},
    store: {
      getUpdateBundleData: () => undefined,
      getFallbackUpdateBundleData: () => [],
      setUpdateBundleData: () => {},
      setFallbackUpdateBundleData: () => {},
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {},
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) =>
          fixtureResponse(url, 200, url === diffDownloadUrl ? diffZip : fullZip),
      }),
  });

  const dl = await client.downloadBundle({
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullZip),
    fileSize: fullZip.length,
    signature: metaSig,
    diffDownloadUrl,
    diffSha256: hash('sha256', diffZip),
    diffFileSize: diffZip.length,
    diffSignature: diffSig,
  });
  await assert.rejects(
    () => client.verifyBundleASC(dl),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
});

test('desktop diff rejects NFC vs NFD Unicode filename and directory collisions', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-update-nfc-nfd-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const { publicKey } = await keys;
  const targetBundleVersion = '20260403';
  const payloadFile = Buffer.from('cafe-file');
  const payloadChild = Buffer.from('cafe-icon');
  const nfcPath = 'assets/caf\u00E9';
  const nfdChildPath = 'assets/cafe\u0301/icon.png';
  const targetMetaObj = {
    [nfcPath]: hash('sha512', payloadFile),
    [nfdChildPath]: hash('sha512', payloadChild),
  };
  const targetMetaStr = JSON.stringify(targetMetaObj);
  const diffManifestObj = {
    schemaVersion: 1,
    patchAlgorithm: 'bsdiff-zlib-1',
    appType: 'electron',
    appVersion,
    baseAppVersion: appVersion,
    targetBundleVersion,
    targetMetadataSha256: hash('sha256', Buffer.from(targetMetaStr, 'utf8')),
    hashAlgorithm: 'sha512',
    changedFiles: {
      [nfcPath]: targetMetaObj[nfcPath],
    },
    reusedFiles: {
      [nfdChildPath]: targetMetaObj[nfdChildPath],
    },
    patchedFiles: {},
    deletedFiles: [],
  };
  const diffManifestStr = JSON.stringify(diffManifestObj);
  const diffZip = zip({
    'metadata.json': targetMetaStr,
    'diff-manifest.json': diffManifestStr,
    [`build/${nfcPath}`]: payloadFile,
  });
  const fullZip = zip({
    'metadata.json': targetMetaStr,
    [`build/${nfcPath}`]: payloadFile,
  });
  const metaSig = await signDigest('metadata.json', targetMetaStr, targetBundleVersion);
  const diffSig = await signDigest('diff-manifest.json', diffManifestStr, targetBundleVersion);

  const client = new BundleUpdateNode({
    userDataDir: () => join(root, 'ud'),
    appVersion: () => appVersion,
    buildNumber: () => '1',
    publicKey,
    restart: () => {},
    store: {
      getUpdateBundleData: () => undefined,
      getFallbackUpdateBundleData: () => [],
      setUpdateBundleData: () => {},
      setFallbackUpdateBundleData: () => {},
      setNativeBuildNumber: () => {},
      setNativeVersion: () => {},
      clearUpdateBundleData: () => {},
    },
    download: (request) =>
      downloadNodeFile({
        ...request,
        transport: async (url) =>
          fixtureResponse(url, 200, url === diffDownloadUrl ? diffZip : fullZip),
      }),
  });

  const dl = await client.downloadBundle({
    latestVersion: appVersion,
    bundleVersion: targetBundleVersion,
    downloadUrl,
    sha256: hash('sha256', fullZip),
    fileSize: fullZip.length,
    signature: metaSig,
    diffDownloadUrl,
    diffSha256: hash('sha256', diffZip),
    diffFileSize: diffZip.length,
    diffSignature: diffSig,
  });
  await assert.rejects(
    () => client.verifyBundleASC(dl),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
});

test('a persisted full release signature survives a fresh client and is rechecked on switch', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const { diffDownloadUrl: _diff, ...params } = f.params;
  const result = await client.downloadBundle(params);
  await client.verifyBundleASC(result);
  const pending = join(f.root, 'pending.json');
  writeFileSync(
    pending,
    JSON.stringify({ appVersion, bundleVersion, signature: result.signature })
  );
  const task = JSON.parse(readFileSync(pending, 'utf8'));
  const restarted = f.makeClient();
  await restarted.verifyExtractedBundle(
    appVersion,
    bundleVersion,
    task.signature
  );
  await restarted.setCurrentUpdateBundleData(task);
  await f.makeClient().verifyExtractedBundle(appVersion, bundleVersion);
  writeFileSync(f.metadataPath, '{}');
  await assert.rejects(
    f.makeClient().setCurrentUpdateBundleData(task),
    hasCode('INTEGRITY_FAILED', 'install')
  );
  assert.equal(f.getRestarts(), 1);
});

test('installed metadata is authenticated and parsed from one read per verification', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const { diffDownloadUrl: _diff, ...params } = f.params;
  const result = await client.downloadBundle(params);
  await client.verifyBundleASC(result);
  const open = fs.openSync;
  let reads = 0;
  t.mock.method(fs, 'openSync', (file, ...args) => {
    if (file === f.metadataPath) reads += 1;
    return open(file, ...args);
  });
  await client.verifyExtractedBundle(appVersion, bundleVersion);
  assert.equal(reads, 1);
  await client.installBundle(result);
  assert.equal(reads, 2);
});

test(
  'BSDIFFZ1 file reader finishes on aligned control stream boundaries',
  { timeout: 10000 },
  async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'ctrl-alignment-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const old = join(dir, 'old');
    const patch = join(dir, 'patch');
    const out = join(dir, 'out');
    for (const count of [2047, 2048, 2049]) {
      writeFileSync(old, Buffer.alloc(count, 1));
      writeFileSync(
        patch,
        buildTestBsdiffZ1({
          triples: Array.from({ length: count }, () => [1, 0, 0]),
          diffBytes: Buffer.alloc(count, 2),
          extraBytes: Buffer.alloc(0),
          newSize: count,
        })
      );
      await applyBsdiffZ1PatchToFile(old, patch, out);
      assert.deepEqual(readFileSync(out), Buffer.alloc(count, 3));
      rmSync(out);
    }
  }
);

test('diff ZIP length changes after hashing respect the archive budget', async (t) => {
  for (const change of ['grow', 'shrink', 'over budget']) {
    await t.test(change, async (subtest) => {
      const f = await fixture(subtest);
      const result = await f.makeClient().downloadBundle(f.params);
      const archive = join(f.diffDir, `${outputName}.diff.zip`);
      const overBudget = change === 'over budget';
      const size = overBudget
        ? 2 * 1024 * 1024 * 1024 + 1
        : f.diff.length + (change === 'grow' ? 1 : -1);
      let resized = false;
      const client = f.makeClient({
        logger: {
          info(source, expected, actual) {
            // The streaming digest is complete, but the ZIP has yet to be opened.
            if (
              source === 'bundle-download-verifySha256' &&
              actual === f.params.diffSha256.toLowerCase() &&
              expected === actual
            ) {
              truncateSync(archive, size);
              resized = true;
            }
          },
          warn() {},
          error() {},
        },
      });
      const verify = client.verifyBundleASC(result);
      if (overBudget) {
        await assert.rejects(verify, hasCode('SECURITY_REJECTED', 'verifyASC'));
        assert.equal(f.calls.includes(downloadUrl), false);
        assert.equal(existsSync(f.bundleDir), false);
      } else {
        await verify;
        assert.equal(f.calls.includes(downloadUrl), true);
        assert.equal(readFileSync(f.metadataPath, 'utf8'), f.metadata);
        await f.makeClient().verifyExtractedBundle(appVersion, bundleVersion);
      }
      assert.equal(resized, true);
    });
  }
});

test('ZIP extraction rejects a different same-size snapshot after streaming verification', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const target = join(client.getDownloadDir(), `${outputName}.zip`);
  writeFileSync(target, f.full);
  // Simulate the streaming hash seeing an earlier revision of the archive.
  const earlier = Buffer.from(f.full);
  earlier[10] ^= 1; // Local header modification time.
  const originalRead = fs.createReadStream;
  t.mock.method(fs, 'createReadStream', (file, options) =>
    file === target ? Readable.from([earlier]) : originalRead(file, options)
  );
  await assert.rejects(
    client.verifyBundleASC({ ...f.params, sha256: hash('sha256', earlier) }),
    hasCode('INTEGRITY_FAILED', 'verifyASC')
  );
  assert.equal(existsSync(f.bundleDir), false);
  assert.equal(existsSync(fullAscPath(f)), false);
});

test('ZIP preflight rejects conflicting entries and unsafe file types before promotion', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const target = join(client.getDownloadDir(), `${outputName}.zip`);
  const release = { ...f.params, diffDownloadUrl: undefined };
  const original = 'build/a.txt';
  const payload = Buffer.from('content');
  const metadata = JSON.stringify({
    'a.txt': hash('sha512', payload),
    'b.txt': hash('sha512', payload),
  });
  const signature = await signDigest('metadata.json', metadata);
  // Use a normal archive and edit only the field under test. The writer
  // otherwise normalizes names and recalculates the STORED lengths.
  const cases = [
    {
      label: 'duplicate',
      change: (a, b) => {
        b.entryName = original;
      },
    },
    {
      label: 'normalized duplicate',
      change: (a, b) => {
        b.entryName = './build/a.txt';
      },
    },
    { label: 'file as directory', name: 'build/a.txt/file' },
    {
      label: 'overlap',
      edit: (bytes, first) => {
        const second =
          first +
          46 +
          bytes.readUInt16LE(first + 28) +
          bytes.readUInt16LE(first + 30) +
          bytes.readUInt16LE(first + 32);
        bytes.writeUInt32LE(bytes.readUInt32LE(first + 42), second + 42);
      },
    },
    {
      label: 'symlink',
      change: (a) => {
        a.attr = (0o120777 << 16) >>> 0;
      },
    },
    {
      label: 'stored size mismatch',
      change: (a) => {
        a.header.method = 0;
      },
      edit: (bytes, first) => {
        bytes.writeUInt32LE(1, first + 24);
      },
    },
    {
      label: 'bad CRC',
      change: (a) => {
        a.header.crc = 1;
      },
      code: 'INTEGRITY_FAILED',
    },
    {
      label: 'short output',
      edit: (bytes, first) => {
        bytes.writeUInt32LE(payload.length + 1, first + 24);
      },
      code: 'INTEGRITY_FAILED',
    },
    {
      label: 'empty declared output',
      edit: (bytes, first) => {
        bytes.writeUInt32LE(0, first + 24);
      },
    },
    {
      label: 'excess output',
      edit: (bytes, first) => {
        bytes.writeUInt32LE(payload.length - 1, first + 24);
      },
    },
  ];
  for (const {
    label,
    name = 'build/b.txt',
    change,
    code = 'SECURITY_REJECTED',
    edit,
  } of cases) {
    const archive = new AdmZip();
    archive.addFile('metadata.json', Buffer.from(metadata));
    const a = archive.addFile(original, payload);
    const b = archive.addFile(name, payload);
    change?.(a, b);
    const bytes = archive.toBuffer();
    edit?.(bytes, bytes.readUInt32LE(bytes.length - 6));
    writeFileSync(target, bytes);
    await assert.rejects(
      client.verifyBundleASC({
        ...release,
        signature,
        sha256: hash('sha256', bytes),
      }),
      hasCode(code, 'verifyASC'),
      label
    );
    assert.equal(existsSync(f.bundleDir), false);
  }
});

test('full ZIP extraction creates private files and directories on POSIX', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  writeFileSync(join(client.getDownloadDir(), `${outputName}.zip`), f.full);
  await client.verifyBundleASC(f.params);
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(f.metadataPath).mode & 0o777, 0o600);
    assert.equal(
      fs.statSync(join(f.bundleDir, 'build/index.html')).mode & 0o777,
      0o600
    );
    assert.equal(fs.statSync(join(f.bundleDir, 'build')).mode & 0o777, 0o700);
  }
});

test('hasSymlinkOnPathWithinRoot fails closed on real filesystem errors (EACCES/ELOOP)', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const fullPath = join(client.getDownloadDir(), `${outputName}.zip`);
  writeFileSync(fullPath, f.full);

  const origLstat = fs.lstatSync;
  let fullPathCalls = 0;
  const lstatMock = t.mock.method(fs, 'lstatSync', (p, opts) => {
    if (p === fullPath) {
      fullPathCalls += 1;
      // 1st call checks archive existence in runVerifyBundleASC; 2nd call is inside hasSymlinkOnPathWithinRoot
      if (fullPathCalls === 2) {
        throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
      }
    }
    return origLstat(p, opts);
  });
  await assert.rejects(
    client.verifyBundleASC(f.params),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
  assert.ok(fullPathCalls >= 2);
  lstatMock.mock.restore();

  const origRealpath = fs.realpathSync;
  const realpathMock = t.mock.method(fs, 'realpathSync', (p, opts) => {
    if (p === fullPath) {
      throw Object.assign(new Error('Too many symlinks'), { code: 'ELOOP' });
    }
    return origRealpath(p, opts);
  });
  await assert.rejects(
    client.verifyBundleASC(f.params),
    hasCode('SECURITY_REJECTED', 'verifyASC')
  );
  realpathMock.mock.restore();
});

test('ZIP entries and diff manifest paths reject ambiguous Windows and control names', async (t) => {
  const f = await fixture(t);
  const client = f.makeClient();
  const fullPath = join(client.getDownloadDir(), `${outputName}.zip`);
  const payload = Buffer.from('hello');

  // Archive-root case-variant control files & unsafe Windows ZIP entry paths are rejected
  const badArchiveEntries = [
    { 'Metadata.json': f.metadata, 'build/index.html': 'hi' },
    {
      'metadata.json': f.metadata,
      'Diff-Manifest.json': '{}',
      'build/index.html': 'hi',
    },
    {
      'metadata.json': f.metadata,
      '.Patches/p0.bsdiff': 'x',
      'build/index.html': 'hi',
    },
    { 'metadata.json': f.metadata, 'build/C:evil.js': 'hi' },
    { 'metadata.json': f.metadata, 'build/index.html:ads': 'hi' },
    { 'metadata.json': f.metadata, 'build/trailing.': 'hi' },
    { 'metadata.json': f.metadata, 'build/trailing ': 'hi' },
    { 'metadata.json': f.metadata, 'build/CON': 'hi' },
    { 'metadata.json': f.metadata, 'build/assets/nul.txt': 'hi' },
    { 'metadata.json': f.metadata, 'build/COM1.js': 'hi' },
    { 'metadata.json': f.metadata, 'build/LPT9': 'hi' },
  ];

  for (const entries of badArchiveEntries) {
    const badZip = zip(entries);
    writeFileSync(fullPath, badZip);
    await assert.rejects(
      client.verifyBundleASC({
        latestVersion: appVersion,
        bundleVersion,
        sha256: hash('sha256', badZip),
        signature: f.params.signature,
      }),
      hasCode('SECURITY_REJECTED', 'verifyASC'),
      `expected SECURITY_REJECTED for ${Object.keys(entries).join(', ')}`
    );
  }

  // Diff manifest rejects Windows-unsafe & case-variant control paths in reusedFiles/changedFiles
  const badManifestPaths = [
    'C:foo.js',
    'file.txt:stream',
    'dir/name.',
    'dir/name ',
    'PRN',
    'AUX.js',
    'COM9.bin',
    'LPT1.txt',
    'Diff-Manifest.json',
    '.Patches/p0.bsdiff',
  ];
  for (let i = 0; i < badManifestPaths.length; i += 1) {
    const badPath = badManifestPaths[i];
    const targetVer = `500${i}`;
    const targetMeta = JSON.stringify({ [badPath]: hash('sha512', payload) });
    const diffManifest = JSON.stringify({
      schemaVersion: 1,
      patchAlgorithm: PATCH_ALGORITHM_BSDIFF_ZLIB_1,
      appType: 'electron',
      appVersion,
      targetBundleVersion: targetVer,
      hashAlgorithm: 'sha512',
      targetMetadataSha256: hash('sha256', targetMeta),
      changedFiles: {},
      reusedFiles: { [badPath]: hash('sha512', payload) },
      patchedFiles: {},
      deletedFiles: [],
    });
    const diffBuf = zip({
      'metadata.json': targetMeta,
      'diff-manifest.json': diffManifest,
    });
    const diffPath = join(f.diffDir, `${appVersion}-${targetVer}.diff.zip`);
    mkdirSync(f.diffDir, { recursive: true });
    writeFileSync(diffPath, diffBuf);
    writeFileSync(
      `${diffPath}.meta.json`,
      JSON.stringify({
        appVersion,
        bundleVersion: targetVer,
        downloadUrl,
        sha256: f.params.sha256,
        diffSha256: hash('sha256', diffBuf),
      })
    );
    await assert.rejects(
      client.verifyBundleASC({
        latestVersion: appVersion,
        bundleVersion: targetVer,
        sha256: f.params.sha256,
        signature: await signDigest('metadata.json', targetMeta, targetVer),
        diffSha256: hash('sha256', diffBuf),
        diffSignature: await signDigest(
          'diff-manifest.json',
          diffManifest,
          targetVer
        ),
      }),
      hasCode('SECURITY_REJECTED', 'verifyASC'),
      `expected SECURITY_REJECTED for manifest path ${badPath}`
    );
  }
});
