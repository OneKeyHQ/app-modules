import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import AdmZip from 'adm-zip';
import semver from 'semver';
import {
  ArchiveSizeError,
  hashArchive,
  MAX_ARCHIVE_BYTES,
} from '@onekeyfe/react-native-range-downloader/node';

import {
  applyBsdiffZ1PatchToFile,
  BsPatchError,
  BSDIFFZ1_HEADER_BYTES,
  MAX_PATCH_FILE_BYTES,
  MAX_PATCH_INPUT_BYTES,
  MAX_PATCH_OUTPUT_BYTES,
  PATCH_ALGORITHM_BSDIFF_ZLIB_1,
} from './bspatch.js';
import { downloadNodeFile, stripSensitiveHeaders } from './download.js';
import {
  EUpdateErrorCode,
  createUpdateError,
  getUpdateError,
  isRetryableUpdateError,
} from './errors.js';
import { assertSafeBundleVersion, resolveBundlePath } from './paths.js';
import {
  calculateBufferSHA256,
  checkFileSha512,
  readSignedMetadataSha256,
  SignedMetadataError,
  verifyBufferSha256,
  verifySha256,
} from './verification.js';
import type { TUpdateErrorStep } from './errors.js';
import type { ISignedMetadataIdentity } from './verification.js';
import type {
  IBundleUpdateIdentity,
  IBundleUpdateNodeOptions,
  IDownloadPackageParams,
  IInstalledBundle,
  IUpdateDownloadedEvent,
  IUpdateOperationParams,
} from './types.js';

export const MAX_BUNDLE_UNCOMPRESSED_BYTES = 512 * 1024 * 1024;
export const MAX_BUNDLE_ENTRY_COUNT = 4096;
export const MAX_CONTROL_JSON_BYTES = 16 * 1024 * 1024;
export const DIFF_DOWNLOAD_DIR_NAME = '.diff';
export const DIFF_STAGING_DIR_NAME = '.diff-staging';
export const PATCHES_DIR_NAME = '.patches';
const MAX_SOURCE_PATH_HINTS = 16;
const ALLOWED_RESOURCES_DIR_PREFIXES = [
  'static/',
  'bin/bridge/',
  'web-embed/',
  'assets/',
] as const;
const RESERVED_ARCHIVE_CONTROL_NAMES = [
  'metadata.json',
  'diff-manifest.json',
  PATCHES_DIR_NAME,
] as const;
const RESERVED_WINDOWS_DEVICE_NAME_RE =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? (0xedb88320 ^ (c >>> 1)) >>> 0 : c >>> 1;
    }
    table[i] = c;
  }
  return table;
})();

function computeCrc32(data: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    crc = (CRC32_TABLE[(crc ^ data[i]!) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

// Keep the download boundary limited to the shared updater payload.
function wrapDownloadError(error: unknown) {
  return createUpdateError(getUpdateError(error, 'download'));
}

function throwIfCancelled(
  signal: AbortSignal | undefined,
  step: TUpdateErrorStep
) {
  if (signal?.aborted) {
    throw createUpdateError({ code: EUpdateErrorCode.cancelled, step });
  }
}

function assertUpdateBundleVersion(
  value: unknown,
  step: TUpdateErrorStep
): asserts value is string {
  try {
    assertSafeBundleVersion(value);
  } catch {
    throw createUpdateError({ code: EUpdateErrorCode.invalidArgument, step });
  }
}

function wrapBundleError(error: unknown, step: TUpdateErrorStep) {
  const known = getUpdateError(error, step);
  if (known.code !== EUpdateErrorCode.unknown) return createUpdateError(known);
  const errno = (error as NodeJS.ErrnoException | undefined)?.code;
  if (errno === 'ENOENT' || errno === 'ENOTDIR') {
    return createUpdateError({ code: EUpdateErrorCode.packageMissing, step });
  }
  if (['EACCES', 'EPERM', 'ENOSPC', 'EIO', 'EROFS'].includes(errno ?? '')) {
    return createUpdateError({ code: EUpdateErrorCode.storageError, step });
  }
  if (error instanceof SyntaxError) {
    return createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
  }
  return createUpdateError({ code: EUpdateErrorCode.unknown, step });
}

function wrapSignedMetadataError(error: unknown, step: TUpdateErrorStep) {
  if (
    error instanceof SignedMetadataError &&
    getUpdateError(error, step).code === EUpdateErrorCode.unknown
  ) {
    return createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
  }
  return wrapBundleError(error, step);
}

function isValidHttpsUrl(url: unknown): url is string {
  if (typeof url !== 'string' || !url.startsWith('https://')) {
    return false;
  }
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidSha256Hex(hash: unknown): hash is string {
  return typeof hash === 'string' && /^[a-fA-F0-9]{64}$/.test(hash.trim());
}

function isValidSha512Hex(hash: unknown): hash is string {
  return typeof hash === 'string' && /^[a-fA-F0-9]{128}$/.test(hash.trim());
}

function normalizeSha256Hex(hash: unknown): string {
  return isValidSha256Hex(hash) ? hash.trim().toLowerCase() : '';
}

function isSafePathSegment(seg: string): boolean {
  if (!seg || seg === '.' || seg === '..') {
    return false;
  }
  // Reject Windows drive-relative paths (C:foo), NTFS ADS (file:stream),
  // ASCII control chars, and trailing dots/spaces stripped by Windows APIs.
  if (seg.includes(':') || /[. ]$/.test(seg) || /[\x00-\x1f]/.test(seg)) {
    return false;
  }
  const baseName = seg.split('.')[0] ?? '';
  if (RESERVED_WINDOWS_DEVICE_NAME_RE.test(baseName)) {
    return false;
  }
  return true;
}

function isSafeRelativeManifestPath(relPath: unknown): relPath is string {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/')) {
    return false;
  }
  if (
    relPath.includes('\\') ||
    relPath.includes('\0') ||
    path.isAbsolute(relPath)
  ) {
    return false;
  }
  const lower = relPath.toLowerCase();
  if (
    lower === 'diff-manifest.json' ||
    lower === PATCHES_DIR_NAME ||
    lower.startsWith(`${PATCHES_DIR_NAME}/`)
  ) {
    return false;
  }
  const segments = relPath.split('/');
  return segments.every(isSafePathSegment);
}

function isSafeSourceHintPath(relPath: unknown): relPath is string {
  if (typeof relPath !== 'string' || !relPath || relPath.startsWith('/')) {
    return false;
  }
  if (
    relPath.includes('\\') ||
    relPath.includes('\0') ||
    path.isAbsolute(relPath)
  ) {
    return false;
  }
  const segments = relPath.split('/');
  return segments.every(isSafePathSegment);
}

function isAllowedResourcesSourcePath(relPath: string): boolean {
  if (!isSafeSourceHintPath(relPath)) {
    return false;
  }
  const lower = relPath.toLowerCase();
  return ALLOWED_RESOURCES_DIR_PREFIXES.some((prefix) =>
    lower.startsWith(prefix)
  );
}

function isSafePatchRelativePath(relPath: unknown): relPath is string {
  if (
    typeof relPath !== 'string' ||
    !relPath.startsWith(`${PATCHES_DIR_NAME}/`)
  ) {
    return false;
  }
  if (
    relPath.includes('\\') ||
    relPath.includes('\0') ||
    path.isAbsolute(relPath)
  ) {
    return false;
  }
  const segments = relPath.split('/');
  return (
    segments.length >= 2 &&
    segments[0] === PATCHES_DIR_NAME &&
    segments.every(isSafePathSegment)
  );
}

function getVirtualAsarArchivePrefix(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.indexOf('.asar/');
  if (idx === -1) return null;
  return filePath.slice(0, idx + 5);
}

function isIgnorableAsarFsError(filePath: string, error: unknown): boolean {
  if (!getVirtualAsarArchivePrefix(filePath)) {
    return false;
  }
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return (
    code === 'ENOTDIR' ||
    code === 'ENOENT' ||
    code === 'EINVAL' ||
    code === 'ENOSYS' ||
    code === 'EOPNOTSUPP'
  );
}

function hasSymlinkOnPathWithinRoot(
  rootDir: string,
  targetPath: string
): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    return true;
  }
  const asarArchive =
    getVirtualAsarArchivePrefix(resolvedRoot) ??
    getVirtualAsarArchivePrefix(resolvedTarget);
  if (asarArchive) {
    try {
      const asarStat = fs.lstatSync(asarArchive, { throwIfNoEntry: false });
      if (asarStat?.isSymbolicLink()) {
        return true;
      }
    } catch {
      return true;
    }
  }
  try {
    if (
      fs.lstatSync(resolvedRoot, { throwIfNoEntry: false })?.isSymbolicLink()
    ) {
      return true;
    }
  } catch (error) {
    if (!isIgnorableAsarFsError(resolvedRoot, error)) {
      return true;
    }
  }
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (!rel) {
    return false;
  }
  const parts = rel.split(path.sep);
  let current = resolvedRoot;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = fs.lstatSync(current, { throwIfNoEntry: false });
      if (!stat) {
        break;
      }
      if (stat.isSymbolicLink()) {
        return true;
      }
    } catch (error) {
      if (!isIgnorableAsarFsError(current, error)) {
        return true;
      }
    }
  }
  try {
    if (fs.existsSync(resolvedRoot) && fs.existsSync(resolvedTarget)) {
      const realRoot = fs.realpathSync(resolvedRoot);
      const realTarget = fs.realpathSync(resolvedTarget);
      if (
        realTarget !== realRoot &&
        !realTarget.startsWith(`${realRoot}${path.sep}`)
      ) {
        return true;
      }
    }
  } catch (error) {
    if (
      !isIgnorableAsarFsError(resolvedRoot, error) &&
      !isIgnorableAsarFsError(resolvedTarget, error)
    ) {
      return true;
    }
  }
  return false;
}

function normalizePositiveInt(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;
}

function isCaseInsensitiveStagingDir(stagingDir: string): boolean {
  const token = crypto.randomBytes(12).toString('hex');
  const lowerProbe = path.join(stagingDir, `.ota-case-probe-${token}-a`);
  const upperProbe = path.join(stagingDir, `.ota-case-probe-${token}-A`);
  let created = false;
  try {
    const fd = fs.openSync(lowerProbe, 'wx');
    created = true;
    let lowerStat: fs.Stats;
    try {
      lowerStat = fs.fstatSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const upperStat = fs.lstatSync(upperProbe, { throwIfNoEntry: false });
    if (!upperStat) {
      return false;
    }
    return upperStat.dev === lowerStat.dev && upperStat.ino === lowerStat.ino;
  } catch {
    // Keep case folding enabled when the filesystem probe is inconclusive.
    return true;
  } finally {
    if (created) {
      try {
        fs.rmSync(lowerProbe, { force: true });
      } catch {
        // Ignore best-effort probe cleanup failure.
      }
    }
  }
}

function comparePathComponents(a: string, b: string): number {
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const slashA = a.indexOf('/', i);
    const slashB = b.indexOf('/', j);
    const endA = slashA === -1 ? a.length : slashA;
    const endB = slashB === -1 ? b.length : slashB;
    const segA = a.slice(i, endA);
    const segB = b.slice(j, endB);
    if (segA !== segB) {
      return segA < segB ? -1 : 1;
    }
    i = slashA === -1 ? a.length : slashA + 1;
    j = slashB === -1 ? b.length : slashB + 1;
  }
  if (i === a.length && j === b.length) return 0;
  return i === a.length ? -1 : 1;
}

function validateDestinationPathsDisjoint(
  allPaths: string[],
  step: TUpdateErrorStep,
  caseInsensitive: boolean,
  prefix = ''
) {
  const normalizeForCollision = (relPath: string) => {
    const canonical = relPath.normalize('NFC');
    return caseInsensitive
      ? canonical.toLowerCase().normalize('NFC')
      : canonical;
  };
  const normalized: string[] = [];
  for (const controlName of RESERVED_ARCHIVE_CONTROL_NAMES) {
    normalized.push(normalizeForCollision(controlName));
  }
  for (const relPath of allPaths) {
    if (!isSafeRelativeManifestPath(relPath)) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    normalized.push(normalizeForCollision(`${prefix}${relPath}`));
  }
  normalized.sort(comparePathComponents);
  for (let idx = 1; idx < normalized.length; idx += 1) {
    const prev = normalized[idx - 1]!;
    const curr = normalized[idx]!;
    if (
      curr === prev ||
      (curr.length > prev.length &&
        curr.startsWith(prev) &&
        curr.charCodeAt(prev.length) === 47)
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
  }
}

function mkdirNoFollowSync(
  rootDir: string,
  dirPath: string,
  step: TUpdateErrorStep
): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedDir = path.resolve(dirPath);
  if (
    resolvedDir !== resolvedRoot &&
    !resolvedDir.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    throw createUpdateError({ code: EUpdateErrorCode.securityRejected, step });
  }
  const rootStat = fs.lstatSync(resolvedRoot, { throwIfNoEntry: false });
  if (!rootStat) {
    fs.mkdirSync(resolvedRoot, { recursive: true, mode: 0o700 });
  } else if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
    throw createUpdateError({ code: EUpdateErrorCode.securityRejected, step });
  }
  const rel = path.relative(resolvedRoot, resolvedDir);
  if (!rel) return;
  let current = resolvedRoot;
  for (const part of rel.split(path.sep)) {
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) {
      fs.mkdirSync(current, { mode: 0o700 });
    } else if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
  }
}

function writeFileNoFollowSync(
  rootDir: string,
  destPath: string,
  data: Buffer,
  step: TUpdateErrorStep
): void {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedDest = path.resolve(destPath);
  if (!resolvedDest.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw createUpdateError({ code: EUpdateErrorCode.securityRejected, step });
  }
  mkdirNoFollowSync(resolvedRoot, path.dirname(resolvedDest), step);
  if (hasSymlinkOnPathWithinRoot(resolvedRoot, resolvedDest)) {
    throw createUpdateError({ code: EUpdateErrorCode.securityRejected, step });
  }
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(resolvedDest, flags, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ELOOP' || code === 'EEXIST') {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    throw error;
  }
  try {
    let offset = 0;
    while (offset < data.length) {
      const written = fs.writeSync(fd, data, offset, data.length - offset);
      if (written <= 0) {
        throw createUpdateError({ code: EUpdateErrorCode.storageError, step });
      }
      offset += written;
    }
  } finally {
    fs.closeSync(fd);
  }
}

function readBoundedControlFileSync(
  filePath: string,
  step: TUpdateErrorStep
): Buffer {
  const parentDir = path.dirname(filePath);
  const parentStat = fs.lstatSync(parentDir, { throwIfNoEntry: false });
  if (!parentStat) {
    throw createUpdateError({ code: EUpdateErrorCode.packageMissing, step });
  }
  if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
    throw createUpdateError({ code: EUpdateErrorCode.securityRejected, step });
  }
  let fd: number;
  try {
    fd = fs.openSync(
      filePath,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      throw createUpdateError({ code: EUpdateErrorCode.packageMissing, step });
    }
    if (code === 'ELOOP') {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CONTROL_JSON_BYTES) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    if (stat.size <= 0) {
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step,
      });
    }
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    const chunkSize = Math.min(64 * 1024, MAX_CONTROL_JSON_BYTES);
    while (true) {
      const buf = Buffer.allocUnsafe(chunkSize);
      const bytesRead = fs.readSync(fd, buf, 0, buf.length, null);
      if (bytesRead <= 0) break;
      totalBytes += bytesRead;
      if (totalBytes > MAX_CONTROL_JSON_BYTES) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      chunks.push(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
    if (totalBytes <= 0) {
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step,
      });
    }
    return Buffer.concat(chunks, totalBytes);
  } finally {
    fs.closeSync(fd);
  }
}

class BundleDiffPerfTelemetry {
  private readonly startMonotonicNs = process.hrtime.bigint();
  private readonly startCpu = process.cpuUsage();

  private gpgNs = 0n;
  private zipVerifyNs = 0n;
  private unzipNs = 0n;
  private manifestNs = 0n;
  private changedNs = 0n;
  private reuseNs = 0n;
  private patchNs = 0n;
  private bspatchNs = 0n;
  private digestNs = 0n;
  private copyNs = 0n;
  private cleanupNs = 0n;
  private finalVerifyNs = 0n;
  private promoteNs = 0n;

  private changedCount = 0;
  private reusedCount = 0;
  private patchedCount = 0;
  private workers = 1;
  private candidateDirs = 0;

  private reuseHitHistory = 0;
  private reuseHitBuiltin = 0;
  private reuseHitHintFirst = 0;
  private patchBaseHitHistory = 0;
  private patchBaseHitBuiltin = 0;
  private digestCalls = 0;
  private changedBytes = 0;
  private reusedBytes = 0;
  private patchedBytes = 0;

  static nowNs(): bigint {
    return process.hrtime.bigint();
  }

  private static nsToMs(ns: bigint): number {
    const safe = ns > 0n ? ns : 0n;
    return Math.round(Number(safe) / 100_000) / 10;
  }

  private static round1(val: number): number {
    return Math.round(Math.max(0, val) * 10) / 10;
  }

  addGpg(sinceNs: bigint) {
    this.gpgNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addZipVerify(sinceNs: bigint) {
    this.zipVerifyNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addUnzip(sinceNs: bigint) {
    this.unzipNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addManifest(sinceNs: bigint) {
    this.manifestNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addChanged(sinceNs: bigint) {
    this.changedNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addReuse(sinceNs: bigint) {
    this.reuseNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addPatch(sinceNs: bigint) {
    this.patchNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addBsPatch(sinceNs: bigint) {
    this.bspatchNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addDigest(sinceNs: bigint) {
    this.digestNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
    this.digestCalls += 1;
  }
  addCopy(sinceNs: bigint) {
    this.copyNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addCleanup(sinceNs: bigint) {
    this.cleanupNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addFinalVerify(sinceNs: bigint) {
    this.finalVerifyNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }
  addPromote(sinceNs: bigint) {
    this.promoteNs += BundleDiffPerfTelemetry.nowNs() - sinceNs;
  }

  setPlan(plan: {
    changed: number;
    reused: number;
    patched: number;
    workers: number;
    candidateDirs: number;
  }) {
    this.changedCount = plan.changed;
    this.reusedCount = plan.reused;
    this.patchedCount = plan.patched;
    this.workers = plan.workers;
    this.candidateDirs = plan.candidateDirs;
  }

  recordChangedBytes(bytes: number) {
    if (bytes > 0) this.changedBytes += bytes;
  }

  recordReuseHit(fromBuiltin: boolean, bytes: number, hintFirst = false) {
    if (fromBuiltin) this.reuseHitBuiltin += 1;
    else this.reuseHitHistory += 1;
    if (hintFirst) this.reuseHitHintFirst += 1;
    if (bytes > 0) this.reusedBytes += bytes;
  }

  recordPatchBaseHit(fromBuiltin: boolean) {
    if (fromBuiltin) this.patchBaseHitBuiltin += 1;
    else this.patchBaseHitHistory += 1;
  }

  recordPatchedBytes(bytes: number) {
    if (bytes > 0) this.patchedBytes += bytes;
  }

  formatLogLine({
    platform,
    appVersion,
    bundleVersion,
    outcome,
    fallback,
    errorCode = 'none',
  }: {
    platform: string;
    appVersion: string;
    bundleVersion: string;
    outcome: string;
    fallback: boolean;
    errorCode?: string;
  }): string {
    const totalNs = BundleDiffPerfTelemetry.nowNs() - this.startMonotonicNs;
    let cpuUserMs = -1;
    let cpuSysMs = -1;
    try {
      const cpuDelta = process.cpuUsage(this.startCpu);
      cpuUserMs = BundleDiffPerfTelemetry.round1(cpuDelta.user / 1000);
      cpuSysMs = BundleDiffPerfTelemetry.round1(cpuDelta.system / 1000);
    } catch {
      // Best-effort CPU sampling.
    }
    let rssPeakKb = -1;
    try {
      const ru = process.resourceUsage();
      if (typeof ru?.maxRSS === 'number' && ru.maxRSS >= 0) {
        rssPeakKb = Math.round(ru.maxRSS);
      }
    } catch {
      // Best-effort peak RSS sampling.
    }
    let rssEndKb = -1;
    try {
      const mem = process.memoryUsage();
      if (typeof mem?.rss === 'number' && mem.rss >= 0) {
        rssEndKb = Math.round(mem.rss / 1024);
      }
    } catch {
      // Best-effort end RSS sampling.
    }
    const payload = {
      appVersion,
      bspatchMs: BundleDiffPerfTelemetry.nsToMs(this.bspatchNs),
      bundleVersion,
      candidateDirs: this.candidateDirs,
      changedMs: BundleDiffPerfTelemetry.nsToMs(this.changedNs),
      cleanupMs: BundleDiffPerfTelemetry.nsToMs(this.cleanupNs),
      copyMs: BundleDiffPerfTelemetry.nsToMs(this.copyNs),
      counts: {
        changed: this.changedCount,
        changedBytes: this.changedBytes,
        digestCalls: this.digestCalls,
        patchBaseHitBuiltin: this.patchBaseHitBuiltin,
        patchBaseHitHistory: this.patchBaseHitHistory,
        patched: this.patchedCount,
        patchedBytes: this.patchedBytes,
        reuseHitBuiltin: this.reuseHitBuiltin,
        reuseHitHintFirst: this.reuseHitHintFirst,
        reuseHitHistory: this.reuseHitHistory,
        reused: this.reusedCount,
        reusedBytes: this.reusedBytes,
      },
      digestMs: BundleDiffPerfTelemetry.nsToMs(this.digestNs),
      errorCode,
      fallback,
      finalVerifyMs: BundleDiffPerfTelemetry.nsToMs(this.finalVerifyNs),
      gpgMs: BundleDiffPerfTelemetry.nsToMs(this.gpgNs),
      manifestMs: BundleDiffPerfTelemetry.nsToMs(this.manifestNs),
      outcome,
      patchMs: BundleDiffPerfTelemetry.nsToMs(this.patchNs),
      platform,
      promoteMs: BundleDiffPerfTelemetry.nsToMs(this.promoteNs),
      resources: {
        cpuSysMs,
        cpuUserMs,
        rssEndKb,
        rssPeakKb,
      },
      reuseMs: BundleDiffPerfTelemetry.nsToMs(this.reuseNs),
      totalMs: BundleDiffPerfTelemetry.nsToMs(totalNs),
      unzipMs: BundleDiffPerfTelemetry.nsToMs(this.unzipNs),
      workers: this.workers,
      zipVerifyMs: BundleDiffPerfTelemetry.nsToMs(this.zipVerifyNs),
    };
    return `[ota-diff-perf] ${JSON.stringify(payload)}`;
  }
}

function readBundleIdentity(
  appVersion: unknown,
  bundleVersion: unknown
): IBundleUpdateIdentity | undefined {
  try {
    assertSafeBundleVersion(appVersion);
    assertSafeBundleVersion(bundleVersion);
    return { appVersion, bundleVersion };
  } catch {
    return undefined;
  }
}

function sameBundleIdentity(
  a: IBundleUpdateIdentity,
  b: IBundleUpdateIdentity
): boolean {
  return a.appVersion === b.appVersion && a.bundleVersion === b.bundleVersion;
}

function bundleDirectoryName({
  appVersion,
  bundleVersion,
}: IBundleUpdateIdentity) {
  return `${appVersion}-${bundleVersion}`;
}

function planFallbackBundles(
  active: IBundleUpdateIdentity,
  previous: IInstalledBundle | undefined,
  history: IInstalledBundle[]
) {
  const distinct = new Map<string, IInstalledBundle>();
  for (const entry of history) {
    if (
      sameBundleIdentity(entry, active) ||
      (previous && sameBundleIdentity(entry, previous))
    ) {
      continue;
    }
    const key = JSON.stringify([entry.appVersion, entry.bundleVersion]);
    distinct.delete(key);
    distinct.set(key, entry);
  }
  const candidates = [...distinct.values()];
  if (previous?.signature && !sameBundleIdentity(active, previous)) {
    candidates.push(previous);
  }
  const retained = candidates.slice(-3);

  // Case-insensitive file systems and Windows trailing-dot handling can alias names.
  const directoryKey = (entry: IBundleUpdateIdentity) => {
    const name = bundleDirectoryName(entry).toLowerCase();
    let end = name.length;
    while (end > 0 && name[end - 1] === '.') {
      end -= 1;
    }
    return name.slice(0, end);
  };
  const nameCounts = new Map<string, number>();
  const knownEntries: IBundleUpdateIdentity[] = [active, ...candidates];
  if (
    previous &&
    !previous.signature &&
    !sameBundleIdentity(active, previous)
  ) {
    knownEntries.push(previous);
  }
  for (const entry of knownEntries) {
    const key = directoryKey(entry);
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1);
  }
  const evicted = candidates
    .slice(0, -3)
    .filter((entry) => nameCounts.get(directoryKey(entry)) === 1);
  return { retained, evicted };
}

interface IDiffPatchedFileEntry {
  hash: string;
  basePath: string;
  baseSha256: string;
  baseSize: number;
  baseSourcePaths?: string[];
  patchPath: string;
  patchSha256: string;
  patchSize: number;
  targetSize: number;
}

interface IDiffManifest {
  schemaVersion: number;
  patchAlgorithm: string;
  appType: string;
  appVersion: string;
  targetBundleVersion: string;
  hashAlgorithm: string;
  targetMetadataSha256: string;
  changedFiles: Record<string, string>;
  reusedFiles: Record<string, string>;
  reuseSources?: Record<string, string[]>;
  patchedFiles: Record<string, IDiffPatchedFileEntry>;
  deletedFiles?: string[];
}

interface IDiffArchiveDescriptor {
  appVersion: string;
  bundleVersion: string;
  downloadUrl: string;
  fileSize?: number;
  sha256: string;
  diffSha256: string;
  signature?: string;
  fallbackRequired?: boolean;
}

function sameDiffDescriptorOwner(
  current: IDiffArchiveDescriptor | null,
  expected: IDiffArchiveDescriptor | undefined
): boolean {
  if (!current || !expected) return !current && !expected;
  return (
    sameBundleIdentity(current, expected) &&
    current.sha256 === expected.sha256 &&
    current.diffSha256 === expected.diffSha256 &&
    current.fallbackRequired === expected.fallbackRequired
  );
}

interface IDownloadRun {
  releaseKey: string;
  controller: AbortController;
  fullWriter: boolean;
  run: Promise<IUpdateDownloadedEvent>;
}

interface ICachedBundleIdentity extends IBundleUpdateIdentity {
  canPrune: boolean;
}

const diffGpgErrors = new WeakSet<object>();

export class BundleUpdateNode {
  private diffFallbackTargets = new Set<string>();

  private verifiedBundleSignatures = new Map<string, string>();

  private activeVerifications = new Map<
    string,
    {
      releaseKey: string;
      verificationKey: string;
      controller: AbortController;
      run: Promise<void>;
    }
  >();

  private inflightDownloads = new Map<string, IDownloadRun>();

  private activePackageVerifications = new Set<{
    controller: AbortController;
    run: Promise<void>;
  }>();

  private activeLifecycleOperations = new Set<{
    scope: 'extracted' | 'both';
    controller: AbortController;
    run: Promise<void>;
  }>();

  private activeArchiveDownloads = 0;

  private cacheClearPromise: Promise<void> | undefined;

  get isDownloading(): boolean {
    return this.activeArchiveDownloads > 0;
  }

  constructor(private readonly options: IBundleUpdateNodeOptions) {}

  private isSkipGPGAllowed() {
    return this.options.isDevelopmentVerificationOverrideEnabled?.() === true;
  }

  private getBundleDirName() {
    const bundleDir = path.join(this.options.userDataDir(), 'onekey-bundle');
    fs.mkdirSync(bundleDir, { recursive: true });
    return bundleDir;
  }

  private getBundleExtractDir({
    appVersion,
    bundleVersion,
  }: IBundleUpdateIdentity) {
    assertSafeBundleVersion(appVersion);
    assertSafeBundleVersion(bundleVersion);
    return resolveBundlePath(
      this.getBundleDirName(),
      bundleDirectoryName({ appVersion, bundleVersion })
    );
  }

  private readMetadataFileSha256(
    signature: string,
    expected: ISignedMetadataIdentity
  ) {
    return readSignedMetadataSha256(
      signature,
      this.options.publicKey,
      expected
    );
  }

  private async verifySignedMetadata(
    { appVersion, bundleVersion, signature }: IInstalledBundle,
    step: TUpdateErrorStep
  ): Promise<unknown> {
    try {
      const metadataFilePath = this.getMetadataFilePath({
        appVersion,
        bundleVersion,
      });
      this.assertExtractedMetadataPath(metadataFilePath, step);
      const hash = await this.readMetadataFileSha256(signature, {
        appVersion,
        bundleVersion,
      });
      const metadataBuf = readBoundedControlFileSync(metadataFilePath, step);
      if (!verifyBufferSha256(metadataBuf, hash, this.options.logger)) {
        throw new SignedMetadataError('Invalid metadata hash');
      }
      return JSON.parse(metadataBuf.toString('utf8')) as unknown;
    } catch (error) {
      throw wrapSignedMetadataError(error, step);
    }
  }

  private getDownloadDirPath() {
    return path.join(this.options.userDataDir(), 'onekey-bundle-download');
  }

  getDownloadDir() {
    const tempDir = this.getDownloadDirPath();
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }
    this.options.logger?.info('bundle-download-getDownloadDir', tempDir);
    return tempDir;
  }

  private getReleaseKey(
    appVersion: string,
    bundleVersion: string,
    sha256: string
  ): string {
    return JSON.stringify([appVersion, bundleVersion, sha256]);
  }

  // The destination zip path for a (appVersion, bundleVersion) pair.
  private getDestZipPath(params: {
    latestVersion: string;
    bundleVersion: string;
  }): string {
    const { latestVersion: appVersion, bundleVersion } = params;
    assertSafeBundleVersion(appVersion);
    assertSafeBundleVersion(bundleVersion);
    return resolveBundlePath(
      this.getDownloadDir(),
      `${appVersion}-${bundleVersion}.zip`
    );
  }

  private getDiffDownloadDir() {
    const diffDir = path.join(this.getDownloadDir(), DIFF_DOWNLOAD_DIR_NAME);
    if (!fs.existsSync(diffDir)) {
      fs.mkdirSync(diffDir, { recursive: true });
    }
    return diffDir;
  }

  private getDestDiffZipPath(params: {
    latestVersion: string;
    bundleVersion: string;
  }): string {
    const { latestVersion: appVersion, bundleVersion } = params;
    assertSafeBundleVersion(appVersion);
    assertSafeBundleVersion(bundleVersion);
    return resolveBundlePath(
      this.getDiffDownloadDir(),
      `${appVersion}-${bundleVersion}.diff.zip`
    );
  }

  private getDestDiffDescriptorPath(diffZipPath: string): string {
    return `${diffZipPath}.meta.json`;
  }

  private readDiffDescriptor(
    diffZipPath: string
  ): IDiffArchiveDescriptor | null {
    const metaPath = this.getDestDiffDescriptorPath(diffZipPath);
    try {
      const downloadDir = this.getDownloadDirPath();
      if (
        path.dirname(path.resolve(diffZipPath)) !==
          path.resolve(downloadDir, DIFF_DOWNLOAD_DIR_NAME) ||
        hasSymlinkOnPathWithinRoot(downloadDir, metaPath)
      ) {
        return null;
      }
      const stat = fs.lstatSync(metaPath, { throwIfNoEntry: false });
      if (!stat || !stat.isFile() || stat.size <= 0 || stat.size > 65_536) {
        return null;
      }
      const raw = JSON.parse(
        fs.readFileSync(metaPath, 'utf8')
      ) as Partial<IDiffArchiveDescriptor>;
      const identity = readBundleIdentity(raw?.appVersion, raw?.bundleVersion);
      const sha256 = normalizeSha256Hex(raw?.sha256);
      const diffSha256 = normalizeSha256Hex(raw?.diffSha256);
      if (
        !identity ||
        path.basename(diffZipPath) !==
          `${identity.appVersion}-${identity.bundleVersion}.diff.zip` ||
        !isValidHttpsUrl(raw.downloadUrl) ||
        !sha256 ||
        !diffSha256
      ) {
        return null;
      }
      return {
        ...identity,
        downloadUrl: raw.downloadUrl,
        fileSize: normalizePositiveInt(raw.fileSize),
        sha256,
        diffSha256,
        signature:
          typeof raw.signature === 'string' && raw.signature.trim().length > 0
            ? raw.signature
            : undefined,
        fallbackRequired: Boolean(raw.fallbackRequired),
      };
    } catch {
      return null;
    }
  }

  private readMatchingDiffDescriptor(
    diffZipPath: string,
    appVersion: string,
    bundleVersion: string,
    sha256: string
  ): IDiffArchiveDescriptor | undefined {
    const descriptor = this.readDiffDescriptor(diffZipPath);
    if (
      descriptor?.appVersion === appVersion &&
      descriptor.bundleVersion === bundleVersion &&
      descriptor.sha256 === sha256
    ) {
      return descriptor;
    }
    return undefined;
  }

  private matchesDiffDigest(
    descriptor: IDiffArchiveDescriptor,
    suppliedDigest: string | undefined
  ) {
    return (
      suppliedDigest === undefined ||
      normalizeSha256Hex(suppliedDigest) === descriptor.diffSha256
    );
  }

  private assertManagedArchive(filePath: string, step: TUpdateErrorStep) {
    if (
      hasSymlinkOnPathWithinRoot(this.getDownloadDir(), filePath) ||
      !fs.lstatSync(filePath).isFile()
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
  }

  private writeDiffDescriptor(
    diffZipPath: string,
    descriptor: IDiffArchiveDescriptor,
    step: 'download' | 'verifyASC'
  ) {
    let tmpPath: string | undefined;
    let fd: number | null = null;
    try {
      const existing = this.readDiffDescriptor(diffZipPath);
      const preservedSignature =
        descriptor.signature ??
        (existing &&
        existing.appVersion === descriptor.appVersion &&
        existing.bundleVersion === descriptor.bundleVersion &&
        existing.sha256 === descriptor.sha256 &&
        existing.diffSha256 === descriptor.diffSha256
          ? existing.signature
          : undefined);
      const payload: IDiffArchiveDescriptor = {
        ...descriptor,
        signature: preservedSignature,
      };
      const metaPath = this.getDestDiffDescriptorPath(diffZipPath);
      const downloadDir = this.getDownloadDirPath();
      if (hasSymlinkOnPathWithinRoot(downloadDir, metaPath)) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      fs.mkdirSync(path.dirname(metaPath), { recursive: true, mode: 0o700 });
      const randomSuffix = crypto.randomBytes(8).toString('hex');
      const tmpSuffix = `.${process.pid}.${randomSuffix}.tmp`;
      tmpPath =
        path.basename(metaPath).length + tmpSuffix.length <= 240
          ? `${metaPath}${tmpSuffix}`
          : path.join(path.dirname(metaPath), `.meta${tmpSuffix}`);
      const flags =
        fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW ?? 0);
      fd = fs.openSync(tmpPath, flags, 0o600);
      const data = Buffer.from(JSON.stringify(payload), 'utf8');
      let offset = 0;
      while (offset < data.length) {
        const written = fs.writeSync(fd, data, offset, data.length - offset);
        if (written <= 0) {
          throw createUpdateError({
            code: EUpdateErrorCode.storageError,
            step,
          });
        }
        offset += written;
      }
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fd = null;
      fs.renameSync(tmpPath, metaPath);
      tmpPath = undefined;
    } catch (error) {
      if (fd !== null) {
        try {
          fs.closeSync(fd);
        } catch {
          // Ignore close failure during unwind.
        }
      }
      if (tmpPath) {
        try {
          fs.rmSync(tmpPath, { force: true });
        } catch {
          // Ignore temp cleanup failure.
        }
      }
      if (getUpdateError(error, step).code !== EUpdateErrorCode.unknown) {
        throw error;
      }
      throw createUpdateError({ code: EUpdateErrorCode.storageError, step });
    }
  }

  private createVerificationStagingDir(
    appVersion: string,
    bundleVersion: string
  ): string {
    assertSafeBundleVersion(appVersion);
    assertSafeBundleVersion(bundleVersion);
    const stagingRoot = path.join(
      this.getBundleDirName(),
      DIFF_STAGING_DIR_NAME
    );
    if (
      fs.lstatSync(stagingRoot, { throwIfNoEntry: false })?.isSymbolicLink()
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step: 'verifyASC',
      });
    }
    if (!fs.existsSync(stagingRoot)) {
      fs.mkdirSync(stagingRoot, { recursive: true });
    }
    const identityHash = crypto
      .createHash('sha256')
      .update(`${appVersion}\0${bundleVersion}`, 'utf8')
      .digest('hex');
    const runId = crypto.randomUUID().replace(/-/g, '');
    return resolveBundlePath(stagingRoot, `${identityHash}-${runId}`);
  }

  private cleanupDiffArtifacts(diffZipPath: string, keepDescriptor = false) {
    const targets = [
      diffZipPath,
      `${diffZipPath}.partial`,
      `${diffZipPath}.partial.progress.json`,
    ];
    if (!keepDescriptor) {
      targets.push(
        this.getDestDiffDescriptorPath(diffZipPath),
        `${this.getDestDiffDescriptorPath(diffZipPath)}.tmp`
      );
    }
    for (const target of targets) {
      try {
        fs.rmSync(target, { force: true });
      } catch {
        // Ignore cleanup failure.
      }
    }
  }

  async downloadBundle(
    params: IDownloadPackageParams
  ): Promise<IUpdateDownloadedEvent> {
    try {
      while (this.cacheClearPromise) await this.cacheClearPromise;
      return await this.coordinateDownload(params);
    } catch (error) {
      throw wrapBundleError(error, 'download');
    }
  }

  private coordinateDownload(
    params: IDownloadPackageParams,
    fallback?: {
      signal: AbortSignal;
      prepare: () => Pick<IDownloadPackageParams, 'downloadUrl' | 'fileSize'>;
    }
  ): Promise<IUpdateDownloadedEvent> {
    const { latestVersion, bundleVersion, downloadUrl } = params ?? {};
    assertUpdateBundleVersion(latestVersion, 'download');
    assertUpdateBundleVersion(bundleVersion, 'download');
    const sha256 = normalizeSha256Hex(params?.sha256);
    if (!sha256 || !isValidHttpsUrl(downloadUrl)) {
      throw createUpdateError({
        code: EUpdateErrorCode.invalidArgument,
        step: 'download',
      });
    }
    const destination = this.getDestZipPath({ latestVersion, bundleVersion });
    const releaseKey = this.getReleaseKey(latestVersion, bundleVersion, sha256);
    const existing = this.inflightDownloads.get(destination);
    const verification = this.activeVerifications.get(destination);
    if (
      (verification && verification.releaseKey !== releaseKey) ||
      (existing && existing.releaseKey !== releaseKey)
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.incompatible,
        step: 'download',
      });
    }
    throwIfCancelled(fallback?.signal, 'download');
    if (existing) {
      if (!fallback) return existing.run;
      // A full writer never touches the diff archive or descriptor again.
      if (existing.fullWriter) {
        fallback.prepare();
        return existing.run;
      }
      return existing.run.then(
        (result) =>
          result?.diffSha256
            ? this.coordinateDownload(params, fallback)
            : result,
        (error: unknown) => {
          if (
            !fallback.signal.aborted &&
            !this.inflightDownloads.has(destination)
          ) {
            fallback.prepare();
          }
          throw error;
        }
      );
    }

    const controller = new AbortController();
    let resolveRun!: (value: Promise<IUpdateDownloadedEvent>) => void;
    let rejectRun!: (reason: unknown) => void;
    const run = new Promise<IUpdateDownloadedEvent>((resolve, reject) => {
      resolveRun = resolve;
      rejectRun = reject;
    }).finally(() => {
      this.inflightDownloads.delete(destination);
    });
    const operation: IDownloadRun = {
      releaseKey,
      controller,
      fullWriter: false,
      run,
    };
    this.inflightDownloads.set(destination, operation);

    try {
      throwIfCancelled(fallback?.signal, 'download');
      const prepared = fallback?.prepare();
      resolveRun(
        this.runDownloadBundle(
          {
            ...params,
            latestVersion,
            bundleVersion,
            downloadUrl,
            sha256,
            ...prepared,
          },
          destination,
          controller.signal,
          Boolean(fallback),
          () => {
            operation.fullWriter = true;
          }
        )
      );
    } catch (error) {
      rejectRun(error);
    }
    return run;
  }

  private async downloadArchiveFile({
    url,
    targetPath,
    identity,
    headers,
    expectedBytes,
    expectedSha256,
    latestVersion,
    bundleVersion,
    signal,
  }: {
    url: string;
    targetPath: string;
    identity: string;
    headers?: Record<string, string>;
    expectedBytes?: number;
    expectedSha256: string;
    latestVersion: string;
    bundleVersion: string;
    signal: AbortSignal;
  }) {
    throwIfCancelled(signal, 'download');
    this.activeArchiveDownloads += 1;
    try {
      if (this.activeArchiveDownloads === 1) {
        this.options.onDownloadStateChange?.(true);
      }
      const download = this.options.download ?? downloadNodeFile;
      await download({
        url,
        targetPath,
        identity,
        headers: stripSensitiveHeaders(headers ?? {}),
        expectedBytes: normalizePositiveInt(expectedBytes),
        expectedSha256,
        signal,
        onProgress: (progress) => {
          this.options.onProgress?.({
            ...progress,
            latestVersion,
            bundleVersion,
          });
        },
      });
      throwIfCancelled(signal, 'download');
    } finally {
      this.activeArchiveDownloads -= 1;
      if (!this.isDownloading) {
        this.options.onDownloadStateChange?.(false);
      }
    }
  }

  // The shared downloader owns range selection, resume, and integrity checks.
  private async runDownloadBundle(
    params: IDownloadPackageParams & {
      latestVersion: string;
      bundleVersion: string;
      downloadUrl: string;
      sha256: string;
    },
    filePath: string,
    signal: AbortSignal,
    forceFull: boolean,
    markFullWriter: () => void
  ): Promise<IUpdateDownloadedEvent> {
    const {
      latestVersion,
      bundleVersion,
      downloadUrl,
      sha256: normalizedSha256,
      signature,
      fileSize,
      diffDownloadUrl,
      diffFileSize,
      diffSha256,
      diffSignature,
      headers,
    } = params;
    const hasFullArchive = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (hasFullArchive) this.assertManagedArchive(filePath, 'download');
    const allowSkipGPG = this.isSkipGPGAllowed();
    const releaseKey = this.getReleaseKey(
      latestVersion,
      bundleVersion,
      normalizedSha256
    );
    const normalizedDiffSha256 = normalizeSha256Hex(diffSha256);
    const hasValidDiffSignature =
      (typeof diffSignature === 'string' && diffSignature.trim().length > 0) ||
      allowSkipGPG;
    const diffZipPath = this.getDestDiffZipPath(params);
    const existingDescriptor = this.readMatchingDiffDescriptor(
      diffZipPath,
      latestVersion,
      bundleVersion,
      normalizedSha256
    );
    const isDiffEligible =
      !forceFull &&
      !hasFullArchive &&
      isValidHttpsUrl(diffDownloadUrl) &&
      Boolean(normalizedDiffSha256) &&
      hasValidDiffSignature &&
      !this.diffFallbackTargets.has(releaseKey) &&
      !existingDescriptor?.fallbackRequired;

    if (isDiffEligible) {
      try {
        await this.downloadArchiveFile({
          url: diffDownloadUrl,
          targetPath: diffZipPath,
          identity: `bundle-diff:${latestVersion}:${bundleVersion}:${normalizedDiffSha256}`,
          headers,
          expectedBytes: diffFileSize,
          expectedSha256: normalizedDiffSha256,
          latestVersion,
          bundleVersion,
          signal,
        });
        throwIfCancelled(signal, 'download');
        this.writeDiffDescriptor(
          diffZipPath,
          {
            appVersion: latestVersion,
            bundleVersion,
            downloadUrl,
            fileSize: normalizePositiveInt(fileSize),
            sha256: normalizedSha256,
            diffSha256: normalizedDiffSha256,
            fallbackRequired: false,
          },
          'download'
        );
        return {
          downloadUrl,
          latestVersion,
          bundleVersion,
          sha256: normalizedSha256,
          signature,
          diffDownloadUrl,
          diffFileSize,
          diffSha256: normalizedDiffSha256,
          diffSignature,
        };
      } catch (diffError) {
        const wrappedDiffError = wrapDownloadError(diffError);
        const updateError = getUpdateError(wrappedDiffError, 'download');
        if (
          signal.aborted ||
          updateError.code === EUpdateErrorCode.cancelled ||
          updateError.code === EUpdateErrorCode.storageError ||
          isRetryableUpdateError(updateError)
        ) {
          throw wrappedDiffError;
        }
        this.options.logger?.warn(
          'bundle-download',
          'Diff bundle download failed, falling back to full bundle',
          {
            latestVersion,
            bundleVersion,
            error:
              diffError instanceof Error
                ? diffError.message
                : String(diffError),
          }
        );
        this.diffFallbackTargets.add(releaseKey);
        try {
          this.writeDiffDescriptor(
            diffZipPath,
            {
              appVersion: latestVersion,
              bundleVersion,
              downloadUrl,
              fileSize: normalizePositiveInt(fileSize),
              sha256: normalizedSha256,
              diffSha256: normalizedDiffSha256,
              signature: existingDescriptor?.signature,
              fallbackRequired: true,
            },
            'download'
          );
          this.cleanupDiffArtifacts(diffZipPath, true);
        } catch {
          this.cleanupDiffArtifacts(diffZipPath);
        }
      }
    }

    try {
      markFullWriter();
      await this.downloadArchiveFile({
        url: downloadUrl,
        targetPath: filePath,
        identity: `bundle:${latestVersion}:${bundleVersion}:${normalizedSha256}`,
        headers,
        expectedBytes: fileSize,
        expectedSha256: normalizedSha256,
        latestVersion,
        bundleVersion,
        signal,
      });
      throwIfCancelled(signal, 'download');
      return {
        downloadUrl,
        latestVersion,
        bundleVersion,
        sha256: normalizedSha256,
        signature,
      };
    } catch (error) {
      throw wrapDownloadError(error);
    }
  }

  getBundleBuildPath({
    appVersion,
    bundleVersion,
  }: {
    appVersion: string;
    bundleVersion: string;
  }) {
    return path.join(
      this.getBundleExtractDir({ appVersion, bundleVersion }),
      'build'
    );
  }

  getMetadataFilePath({
    appVersion,
    bundleVersion,
  }: {
    appVersion: string;
    bundleVersion: string;
  }) {
    return path.join(
      this.getBundleExtractDir({ appVersion, bundleVersion }),
      'metadata.json'
    );
  }

  async verifyBundle(params: IUpdateOperationParams) {
    try {
      while (this.cacheClearPromise) await this.cacheClearPromise;
      const controller = new AbortController();
      const verification = {
        controller,
        run: this.verifyBundleInternal(params, controller.signal),
      };
      this.activePackageVerifications.add(verification);
      try {
        await verification.run;
      } finally {
        this.activePackageVerifications.delete(verification);
      }
    } catch (error) {
      throw wrapBundleError(error, 'verifyPackage');
    }
  }

  private async verifyArchiveSha256(
    filePath: string,
    expected: string,
    step: 'verifyPackage' | 'verifyASC',
    signal: AbortSignal | undefined
  ): Promise<void> {
    const verifyFullASC =
      step === 'verifyASC' && path.dirname(filePath) === this.getDownloadDir();
    let actual: Awaited<ReturnType<typeof hashArchive>>;
    try {
      actual = await hashArchive(filePath, 'sha256', signal);
    } catch (error) {
      throwIfCancelled(signal, step);
      const errno = (error as NodeJS.ErrnoException | undefined)?.code;
      const code =
        error instanceof ArchiveSizeError
          ? EUpdateErrorCode.securityRejected
          : verifyFullASC
            ? errno === 'ENOENT'
              ? EUpdateErrorCode.packageMissing
              : EUpdateErrorCode.storageError
            : EUpdateErrorCode.integrityFailed;
      throw createUpdateError({ code, step });
    }
    throwIfCancelled(signal, step);
    this.options.logger?.info(
      'bundle-download-verifySha256',
      expected,
      actual.digest
    );
    if (!actual.size || actual.digest !== expected) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
  }

  private resolvePersistedTrustAnchorSignature(
    descriptor: IDiffArchiveDescriptor,
    explicitSignature?: string
  ): string | undefined {
    const { appVersion, bundleVersion } = descriptor;
    if (typeof explicitSignature === 'string' && explicitSignature.trim()) {
      return explicitSignature;
    }
    if (descriptor.signature) {
      return descriptor.signature;
    }
    const activeBundle = this.options.store.getUpdateBundleData();
    if (
      activeBundle &&
      activeBundle.appVersion === appVersion &&
      activeBundle.bundleVersion === bundleVersion &&
      typeof activeBundle.signature === 'string' &&
      activeBundle.signature.trim()
    ) {
      return activeBundle.signature;
    }
    const fallbackBundles = this.options.store.getFallbackUpdateBundleData();
    if (Array.isArray(fallbackBundles)) {
      const matched = fallbackBundles.find(
        (entry) =>
          entry?.appVersion === appVersion &&
          entry.bundleVersion === bundleVersion &&
          typeof entry.signature === 'string' &&
          entry.signature.trim().length > 0
      );
      if (matched?.signature) {
        return matched.signature;
      }
    }
    return undefined;
  }

  private async verifyBundleInternal(
    params: IUpdateOperationParams,
    signal: AbortSignal
  ) {
    const step = 'verifyPackage';
    const {
      sha256,
      latestVersion: appVersion,
      bundleVersion,
      signature,
      diffSha256,
    } = params ?? {};
    assertUpdateBundleVersion(appVersion, step);
    assertUpdateBundleVersion(bundleVersion, step);
    const normalizedSha256 = normalizeSha256Hex(sha256);
    if (!normalizedSha256) {
      throw createUpdateError({ code: EUpdateErrorCode.invalidArgument, step });
    }

    const identity = { latestVersion: appVersion, bundleVersion };
    const downloadedFile = this.getDestZipPath(identity);
    if (fs.lstatSync(downloadedFile, { throwIfNoEntry: false })) {
      this.assertManagedArchive(downloadedFile, step);
      await this.verifyArchiveSha256(
        downloadedFile,
        normalizedSha256,
        step,
        signal
      );
      return;
    }

    const diffZipPath = this.getDestDiffZipPath(identity);
    this.assertManagedArchive(diffZipPath, step);
    const descriptor = this.readMatchingDiffDescriptor(
      diffZipPath,
      appVersion,
      bundleVersion,
      normalizedSha256
    );
    if (!descriptor || !this.matchesDiffDigest(descriptor, diffSha256)) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
    const extractDir = this.getBundleExtractDir({ appVersion, bundleVersion });
    const target = fs.lstatSync(extractDir, { throwIfNoEntry: false });
    if (target) {
      if (!target.isDirectory()) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      this.assertExtractedMetadataPath(
        path.join(extractDir, 'metadata.json'),
        step
      );
      let verifiedMetadata: unknown;
      if (!this.isSkipGPGAllowed()) {
        const effectiveSignature = this.resolvePersistedTrustAnchorSignature(
          descriptor,
          signature
        );
        if (!effectiveSignature) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step,
          });
        }
        verifiedMetadata = await this.verifySignedMetadata(
          { appVersion, bundleVersion, signature: effectiveSignature },
          step
        );
      }
      throwIfCancelled(signal, step);
      if (verifiedMetadata !== undefined) {
        this.verifyAllExtractedFiles(extractDir, verifiedMetadata, step);
      } else {
        this.verifyExtractedFiles(extractDir, step);
      }
      return;
    }

    if (descriptor.fallbackRequired) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
    await this.verifyArchiveSha256(
      diffZipPath,
      descriptor.diffSha256,
      step,
      signal
    );
  }

  /**
   * Verify the bundle using ASC (Apple Software Certificate) signature
   * This method validates the digital signature of the downloaded bundle
   * to ensure it comes from a trusted source and hasn't been tampered with
   *
   * @param params - Bundle release identity and signature info
   * @returns Promise that resolves when verification is complete
   */
  async downloadBundleASC(params: IUpdateOperationParams) {
    const {
      sha256,
      latestVersion: appVersion,
      bundleVersion,
      signature,
    } = params || {};
    assertUpdateBundleVersion(appVersion, 'downloadASC');
    assertUpdateBundleVersion(bundleVersion, 'downloadASC');
    const allowSkipGPG = this.isSkipGPGAllowed();
    if (
      !sha256 ||
      !appVersion ||
      !bundleVersion ||
      (!signature && !allowSkipGPG)
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.invalidArgument,
        step: 'downloadASC',
      });
    }
  }

  async verifyBundleASC(params: IUpdateOperationParams) {
    try {
      await this.verifyBundleASCInternal(params);
    } catch (error) {
      throw wrapBundleError(error, 'verifyASC');
    }
  }

  private normalizeAndValidateZipEntryName(
    entry: AdmZip.IZipEntry,
    resolvedTargetDir: string,
    step: TUpdateErrorStep
  ): string {
    const raw = entry.entryName;
    if (
      typeof raw !== 'string' ||
      !raw ||
      raw.includes('\\') ||
      raw.includes('\0') ||
      raw.startsWith('/') ||
      path.isAbsolute(raw)
    ) {
      this.options.logger?.error(
        'bundle-verifyASC',
        `Path traversal detected in zip entry: ${raw}`
      );
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    let normalized = raw.startsWith('./') ? raw.slice(2) : raw;
    if (entry.isDirectory && normalized.endsWith('/')) {
      normalized = normalized.slice(0, -1);
    }
    if (!normalized) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    const segments = normalized.split('/');
    if (!segments.every(isSafePathSegment)) {
      this.options.logger?.error(
        'bundle-verifyASC',
        `Unsafe path segment in zip entry: ${raw}`
      );
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    const entryPath = path.resolve(resolvedTargetDir, normalized);
    if (
      !entryPath.startsWith(resolvedTargetDir + path.sep) &&
      entryPath !== resolvedTargetDir
    ) {
      this.options.logger?.error(
        'bundle-verifyASC',
        `Path traversal detected in zip entry: ${raw}`
      );
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    return normalized;
  }

  private openValidatedZipArchive(
    zipPath: string,
    step: TUpdateErrorStep
  ): AdmZip {
    const stat = fs.lstatSync(zipPath, { throwIfNoEntry: false });
    if (!stat) {
      throw createUpdateError({ code: EUpdateErrorCode.packageMissing, step });
    }
    if (
      stat.isSymbolicLink() ||
      !stat.isFile() ||
      stat.size > MAX_ARCHIVE_BYTES
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    try {
      return new AdmZip(zipPath);
    } catch {
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step,
      });
    }
  }

  private validateAndGetZipEntries(
    zip: AdmZip,
    targetDir: string,
    step: TUpdateErrorStep
  ): {
    entries: Array<{ entry: AdmZip.IZipEntry; normalizedName: string }>;
    caseInsensitive: boolean;
  } {
    if (zip.getEntryCount() > MAX_BUNDLE_ENTRY_COUNT) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    let rawEntries: AdmZip.IZipEntry[];
    try {
      rawEntries = zip.getEntries();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw createUpdateError({
        code: message.includes('Duplicate entry')
          ? EUpdateErrorCode.securityRejected
          : EUpdateErrorCode.integrityFailed,
        step,
      });
    }
    if (rawEntries.length > MAX_BUNDLE_ENTRY_COUNT) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    const resolvedTargetDir = path.resolve(targetDir);
    const probeDir = fs.existsSync(resolvedTargetDir)
      ? resolvedTargetDir
      : path.dirname(resolvedTargetDir);
    const caseInsensitive = isCaseInsensitiveStagingDir(probeDir);

    let totalUncompressedBytes = 0;
    let totalCompressedBytes = 0;
    const seenPaths = new Set<string>();
    const entryRecords: Array<{ key: string; isDirectory: boolean }> = [];
    const occupiedRanges: Array<{ start: number; end: number }> = [];
    const validated: Array<{
      entry: AdmZip.IZipEntry;
      normalizedName: string;
    }> = [];

    const hasExactLowercaseMetadata = rawEntries.some(
      (e) =>
        !e.isDirectory &&
        (e.entryName === 'metadata.json' || e.entryName === './metadata.json')
    );

    // Validate all zip entries for path safety, duplicates, overlapping local
    // headers, symlink attributes, and compressed/uncompressed size quotas.
    for (const entry of rawEntries) {
      const normalizedName = this.normalizeAndValidateZipEntryName(
        entry,
        resolvedTargetDir,
        step
      );

      // Reject case-variant reserved archive-root control filenames.
      const lowerName = normalizedName.toLowerCase();
      if (
        (lowerName === 'diff-manifest.json' &&
          normalizedName !== 'diff-manifest.json') ||
        ((lowerName === PATCHES_DIR_NAME ||
          lowerName.startsWith(`${PATCHES_DIR_NAME}/`)) &&
          normalizedName !== PATCHES_DIR_NAME &&
          !normalizedName.startsWith(`${PATCHES_DIR_NAME}/`)) ||
        (lowerName === 'metadata.json' &&
          normalizedName !== 'metadata.json' &&
          (caseInsensitive || !hasExactLowercaseMetadata))
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }

      // Reject ZIP symlink entries and special non-regular/non-dir Unix types.
      const unixFileType = (entry.header.attr >>> 16) & 0o170000;
      if (
        unixFileType === 0o120000 ||
        (unixFileType !== 0 &&
          unixFileType !== 0o100000 &&
          unixFileType !== 0o040000)
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }

      // Reject encrypted entries and unsupported compression methods.
      if (
        (entry.header.flags & 0x1) !== 0 ||
        (entry.header.method !== 0 && entry.header.method !== 8)
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }

      const entrySize = entry.header.size;
      const compressedSize = entry.header.compressedSize;
      if (
        !Number.isFinite(entrySize) ||
        entrySize < 0 ||
        entrySize > MAX_BUNDLE_UNCOMPRESSED_BYTES
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      if (
        !Number.isFinite(compressedSize) ||
        compressedSize < 0 ||
        compressedSize > MAX_BUNDLE_UNCOMPRESSED_BYTES
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      if (entry.isDirectory && (entrySize !== 0 || compressedSize !== 0)) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      // STORED entries must declare identical compressed and uncompressed sizes.
      if (entry.header.method === 0 && entrySize !== compressedSize) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }

      totalCompressedBytes += compressedSize;
      totalUncompressedBytes += entrySize;
      if (
        totalCompressedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES ||
        totalUncompressedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }

      let compressed: Buffer;
      try {
        compressed = entry.getCompressedData();
      } catch {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      if (compressed.length !== compressedSize) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }

      // Track local-header + payload byte interval to reject overlapping entries.
      const headerStart = entry.header.offset;
      const realDataOffset = (
        entry.header as unknown as { realDataOffset?: number }
      ).realDataOffset;
      if (
        !Number.isSafeInteger(headerStart) ||
        headerStart < 0 ||
        typeof realDataOffset !== 'number' ||
        !Number.isSafeInteger(realDataOffset) ||
        realDataOffset <= headerStart
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      occupiedRanges.push({
        start: headerStart,
        end: realDataOffset + compressedSize,
      });

      // Validate zero-length declared entries cannot inflate non-empty payloads.
      if (!entry.isDirectory && entrySize === 0) {
        let validEmpty = entry.header.method === 0 && compressed.length === 0;
        if (entry.header.method === 8) {
          try {
            validEmpty =
              inflateRawSync(compressed, { maxOutputLength: 1 }).length === 0;
          } catch {
            validEmpty = false;
          }
        }
        if (!validEmpty) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step,
          });
        }
      }

      const canonical = normalizedName.normalize('NFC');
      const dedupKey = caseInsensitive
        ? canonical.toLowerCase().normalize('NFC')
        : canonical;
      if (seenPaths.has(dedupKey)) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      seenPaths.add(dedupKey);
      entryRecords.push({ key: dedupKey, isDirectory: entry.isDirectory });
      validated.push({ entry, normalizedName });
    }

    // Reject overlapping local file headers or overlapping compressed extents.
    occupiedRanges.sort((a, b) => a.start - b.start || a.end - b.end);
    for (let i = 1; i < occupiedRanges.length; i += 1) {
      if (occupiedRanges[i]!.start < occupiedRanges[i - 1]!.end) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
    }

    // Reject file/directory prefix collisions (including against reserved control files).
    const allArchiveRecords = [...entryRecords];
    for (const controlFile of ['metadata.json', 'diff-manifest.json']) {
      if (!seenPaths.has(controlFile)) {
        allArchiveRecords.push({ key: controlFile, isDirectory: false });
      }
    }
    allArchiveRecords.sort((a, b) => comparePathComponents(a.key, b.key));
    for (let i = 1; i < allArchiveRecords.length; i += 1) {
      const prev = allArchiveRecords[i - 1]!;
      const curr = allArchiveRecords[i]!;
      if (
        curr.key === prev.key ||
        (!prev.isDirectory &&
          curr.key.length > prev.key.length &&
          curr.key.startsWith(prev.key) &&
          curr.key.charCodeAt(prev.key.length) === 47)
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
    }

    return { entries: validated, caseInsensitive };
  }

  private decompressZipEntryBounded(
    entry: AdmZip.IZipEntry,
    maxBytes: number,
    step: TUpdateErrorStep
  ): Buffer {
    const declaredSize = entry.header.size;
    if (declaredSize > maxBytes) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    let compressed: Buffer;
    try {
      compressed = entry.getCompressedData();
    } catch {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    if (compressed.length !== entry.header.compressedSize) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    let data: Buffer;
    if (entry.header.method === 0) {
      if (declaredSize !== compressed.length) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      data = compressed;
    } else if (entry.header.method === 8) {
      const maxOut = Math.min(declaredSize, maxBytes);
      try {
        data = inflateRawSync(compressed, {
          maxOutputLength: Math.max(1, maxOut),
        });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        throw createUpdateError({
          code:
            code === 'ERR_BUFFER_TOO_LARGE'
              ? EUpdateErrorCode.securityRejected
              : EUpdateErrorCode.integrityFailed,
          step,
        });
      }
      if (data.length > maxBytes || data.length > declaredSize) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      if (data.length !== declaredSize) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
    } else {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    const headerWithLocal = entry.header as unknown as {
      flags_desc?: boolean;
      localHeader?: { flags_desc?: boolean; crc?: number };
    };
    const expectedCrc =
      headerWithLocal.flags_desc || headerWithLocal.localHeader?.flags_desc
        ? entry.header.crc
        : (headerWithLocal.localHeader?.crc ?? entry.header.crc);
    if (computeCrc32(data) !== (expectedCrc >>> 0)) {
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step,
      });
    }
    return data;
  }

  private extractValidatedZipEntries(
    entries: Array<{ entry: AdmZip.IZipEntry; normalizedName: string }>,
    targetDir: string,
    step: TUpdateErrorStep,
    signal?: AbortSignal
  ): void {
    const resolvedTargetDir = path.resolve(targetDir);
    mkdirNoFollowSync(
      path.dirname(resolvedTargetDir),
      resolvedTargetDir,
      step
    );
    let remainingBytes = MAX_BUNDLE_UNCOMPRESSED_BYTES;
    for (const { entry, normalizedName } of entries) {
      throwIfCancelled(signal, step);
      const destPath = path.resolve(resolvedTargetDir, normalizedName);
      if (
        !destPath.startsWith(resolvedTargetDir + path.sep) &&
        destPath !== resolvedTargetDir
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      if (entry.isDirectory) {
        mkdirNoFollowSync(resolvedTargetDir, destPath, step);
        continue;
      }
      const data = this.decompressZipEntryBounded(entry, remainingBytes, step);
      remainingBytes -= data.length;
      if (remainingBytes < 0) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      writeFileNoFollowSync(resolvedTargetDir, destPath, data, step);
    }
  }

  private getDiffCandidateBuildDirs(
    appVersion: string,
    targetBundleVersion: string
  ): string[] {
    const candidateBuildDirs: string[] = [];
    const seenDirs = new Set<string>();
    const addCandidateBuildDir = (dir: string) => {
      const resolved = path.resolve(dir);
      if (!seenDirs.has(resolved)) {
        seenDirs.add(resolved);
        candidateBuildDirs.push(dir);
      }
    };

    const activeBundle = this.options.store.getUpdateBundleData();
    const bundleDir = this.getBundleDirName();
    if (fs.lstatSync(bundleDir, { throwIfNoEntry: false })?.isDirectory()) {
      const resolveIdentity = this.createCachedBundleIdentityResolver(
        this.options.appVersion(),
        activeBundle
      );
      const entries = fs.readdirSync(bundleDir, { withFileTypes: true });
      const otherBuildDirs: string[] = [];
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const identity = resolveIdentity(entry.name);
        if (
          identity?.appVersion === appVersion &&
          identity.bundleVersion !== targetBundleVersion
        ) {
          const buildDir = path.join(bundleDir, entry.name, 'build');
          if (activeBundle && sameBundleIdentity(activeBundle, identity)) {
            addCandidateBuildDir(buildDir);
          } else {
            otherBuildDirs.push(buildDir);
          }
        }
      }
      otherBuildDirs.forEach(addCandidateBuildDir);
    }

    const builtInBuildDir = this.options.builtInBuildDir?.();
    if (builtInBuildDir) addCandidateBuildDir(builtInBuildDir);

    return candidateBuildDirs;
  }

  private getExtraResourceCandidateRelPaths(relPath: string): string[] {
    const normalized = relPath.replace(/\\/g, '/');
    if (normalized === 'static/udev/99-onekey.rules') {
      return ['static/udev/99-onekey.rules'];
    }
    const bridgeMatch = normalized.match(
      /^static\/bin\/bridge\/[^/]+\/([^/]+)$/
    );
    if (bridgeMatch && bridgeMatch[1]) {
      return [`bin/bridge/${bridgeMatch[1]}`];
    }
    return [];
  }

  private findMatchingLocalFile(
    candidateBuildDirs: string[],
    relPath: string,
    sourceHints: string[] | undefined,
    expectedSha512: string,
    remainingBytes: number,
    telemetry?: BundleDiffPerfTelemetry
  ): { sourcePath: string; size: number; fromBuiltin: boolean } | null {
    if (!isSafeRelativeManifestPath(relPath)) {
      return null;
    }
    const builtInBuildDir = this.options.builtInBuildDir?.();
    const resolvedBuiltInDir = builtInBuildDir
      ? path.resolve(builtInBuildDir)
      : '';
    const checkCandidate = (
      rootDir: string,
      candidateRelPath: string,
      fromBuiltin: boolean
    ) => {
      if (!isSafeSourceHintPath(candidateRelPath)) {
        return null;
      }
      const resolvedRoot = path.resolve(rootDir);
      const candidatePath = path.resolve(resolvedRoot, candidateRelPath);
      if (!candidatePath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return null;
      }
      if (hasSymlinkOnPathWithinRoot(resolvedRoot, candidatePath)) {
        return null;
      }
      const stat = fs.statSync(candidatePath, { throwIfNoEntry: false });
      if (
        !stat?.isFile() ||
        stat.size > remainingBytes ||
        stat.size > MAX_BUNDLE_UNCOMPRESSED_BYTES
      ) {
        return null;
      }
      const digestT0 = BundleDiffPerfTelemetry.nowNs();
      const matchedHash = checkFileSha512(candidatePath, expectedSha512);
      telemetry?.addDigest(digestT0);
      if (!matchedHash) {
        return null;
      }
      return { sourcePath: candidatePath, size: stat.size, fromBuiltin };
    };

    for (const buildDir of candidateBuildDirs) {
      const isBuiltin =
        Boolean(resolvedBuiltInDir) &&
        path.resolve(buildDir) === resolvedBuiltInDir;
      const matched = checkCandidate(buildDir, relPath, isBuiltin);
      if (matched) {
        return matched;
      }
    }
    if (builtInBuildDir && sourceHints?.length) {
      for (const hint of sourceHints) {
        const matched = checkCandidate(builtInBuildDir, hint, true);
        if (matched) {
          return matched;
        }
      }
    }
    const resourcesPath = this.options.resourcesDir?.() ?? '';
    if (resourcesPath) {
      const extraPaths = [
        ...(sourceHints ?? []),
        ...this.getExtraResourceCandidateRelPaths(relPath),
      ].filter(isAllowedResourcesSourcePath);
      for (const extraRel of extraPaths) {
        const matched = checkCandidate(resourcesPath, extraRel, true);
        if (matched) {
          return matched;
        }
      }
    }
    return null;
  }

  private findMatchingBaseFilePath(
    candidateBuildDirs: string[],
    basePath: string,
    targetRelPath: string,
    baseSourcePaths: string[] | undefined,
    expectedBaseSha256: string,
    expectedBaseSize: number,
    telemetry?: BundleDiffPerfTelemetry
  ): { sourcePath: string; fromBuiltin: boolean } | null {
    if (!isSafeRelativeManifestPath(basePath)) {
      return null;
    }
    if (expectedBaseSize < 0 || expectedBaseSize > MAX_PATCH_INPUT_BYTES) {
      return null;
    }
    const builtInBuildDir = this.options.builtInBuildDir?.();
    const resolvedBuiltInDir = builtInBuildDir
      ? path.resolve(builtInBuildDir)
      : '';
    const checkCandidate = (
      rootDir: string,
      candidateRelPath: string,
      fromBuiltin: boolean
    ): { sourcePath: string; fromBuiltin: boolean } | null => {
      if (!isSafeSourceHintPath(candidateRelPath)) {
        return null;
      }
      const resolvedRoot = path.resolve(rootDir);
      const candidatePath = path.resolve(resolvedRoot, candidateRelPath);
      if (!candidatePath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return null;
      }
      if (hasSymlinkOnPathWithinRoot(resolvedRoot, candidatePath)) {
        return null;
      }
      const stat = fs.statSync(candidatePath, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size !== expectedBaseSize) {
        return null;
      }
      const digestT0 = BundleDiffPerfTelemetry.nowNs();
      const matchedHash = verifySha256(
        candidatePath,
        expectedBaseSha256,
        undefined,
        { allowEmpty: expectedBaseSize === 0 }
      );
      telemetry?.addDigest(digestT0);
      if (!matchedHash) {
        return null;
      }
      return { sourcePath: candidatePath, fromBuiltin };
    };

    const candidateRelPaths =
      basePath === targetRelPath ? [basePath] : [basePath, targetRelPath];
    for (const buildDir of candidateBuildDirs) {
      const isBuiltin =
        Boolean(resolvedBuiltInDir) &&
        path.resolve(buildDir) === resolvedBuiltInDir;
      for (const rel of candidateRelPaths) {
        const matched = checkCandidate(buildDir, rel, isBuiltin);
        if (matched) return matched;
      }
    }
    if (builtInBuildDir && baseSourcePaths?.length) {
      for (const hint of baseSourcePaths) {
        const matched = checkCandidate(builtInBuildDir, hint, true);
        if (matched) return matched;
      }
    }
    const resourcesPath = this.options.resourcesDir?.() ?? '';
    if (resourcesPath) {
      const extraPaths = [
        ...(baseSourcePaths ?? []),
        ...this.getExtraResourceCandidateRelPaths(basePath),
      ].filter(isAllowedResourcesSourcePath);
      for (const extraRel of extraPaths) {
        const matched = checkCandidate(resourcesPath, extraRel, true);
        if (matched) return matched;
      }
    }
    return null;
  }

  private async reconstructDiffBundle({
    appVersion,
    bundleVersion,
    diffZipPath,
    stagingDir,
    extractDir,
    allowSkipGPG,
    signature,
    diffSha256,
    diffSignature,
    isInstalled,
    signal,
    telemetry,
  }: {
    appVersion: string;
    bundleVersion: string;
    diffZipPath: string;
    stagingDir: string;
    extractDir: string;
    allowSkipGPG: boolean;
    signature?: string;
    diffSha256?: string;
    diffSignature?: string;
    isInstalled?: boolean;
    signal?: AbortSignal;
    telemetry?: BundleDiffPerfTelemetry;
  }) {
    const throwIfAborted = () => {
      if (signal?.aborted) {
        throw createUpdateError({
          code: EUpdateErrorCode.cancelled,
          step: 'verifyASC',
        });
      }
    };
    throwIfAborted();
    let signedDiffManifestSha256 = '';
    let signedMetadataSha256 = '';
    if (!allowSkipGPG) {
      const gpgT0 = BundleDiffPerfTelemetry.nowNs();
      try {
        if (!diffSignature) {
          throw createUpdateError({
            code: EUpdateErrorCode.invalidArgument,
            step: 'verifyASC',
          });
        }
        try {
          signedDiffManifestSha256 = await this.readMetadataFileSha256(
            diffSignature,
            {
              appVersion,
              bundleVersion,
              fileName: 'diff-manifest.json',
            }
          );
          if (!signedDiffManifestSha256) {
            throw new SignedMetadataError(
              'Invalid signed diff-manifest sha256'
            );
          }
        } catch (error) {
          const wrapped = wrapSignedMetadataError(error, 'verifyASC');
          diffGpgErrors.add(wrapped);
          throw wrapped;
        }
        try {
          signedMetadataSha256 = await this.readMetadataFileSha256(signature!, {
            appVersion,
            bundleVersion,
            fileName: 'metadata.json',
          });
          if (!signedMetadataSha256) {
            throw new SignedMetadataError('Invalid signed metadata sha256');
          }
        } catch (error) {
          const wrapped = wrapSignedMetadataError(error, 'verifyASC');
          diffGpgErrors.add(wrapped);
          throw wrapped;
        }
      } finally {
        telemetry?.addGpg(gpgT0);
      }
    }
    throwIfAborted();

    if (!diffSha256) {
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step: 'verifyASC',
      });
    }
    const zipVerifyT0 = BundleDiffPerfTelemetry.nowNs();
    let entries: Array<{ entry: AdmZip.IZipEntry; normalizedName: string }>;
    let caseInsensitiveStaging = true;
    try {
      await this.verifyArchiveSha256(
        diffZipPath,
        diffSha256,
        'verifyASC',
        signal
      );

      const zip = this.openValidatedZipArchive(diffZipPath, 'verifyASC');
      const validated = this.validateAndGetZipEntries(
        zip,
        stagingDir,
        'verifyASC'
      );
      entries = validated.entries;
      caseInsensitiveStaging = validated.caseInsensitive;
    } finally {
      telemetry?.addZipVerify(zipVerifyT0);
    }
    const diffManifestEntry = entries.find(
      (e) => !e.entry.isDirectory && e.normalizedName === 'diff-manifest.json'
    )?.entry;
    const metadataEntry = entries.find(
      (e) => !e.entry.isDirectory && e.normalizedName === 'metadata.json'
    )?.entry;
    if (!diffManifestEntry || !metadataEntry) {
      throw createUpdateError({
        code: EUpdateErrorCode.packageMissing,
        step: 'verifyASC',
      });
    }
    if (
      diffManifestEntry.header.size > MAX_CONTROL_JSON_BYTES ||
      metadataEntry.header.size > MAX_CONTROL_JSON_BYTES
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step: 'verifyASC',
      });
    }

    const unzipT0 = BundleDiffPerfTelemetry.nowNs();
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
      this.extractValidatedZipEntries(entries, stagingDir, 'verifyASC', signal);
    } finally {
      telemetry?.addUnzip(unzipT0);
    }
    throwIfAborted();

    const manifestT0 = BundleDiffPerfTelemetry.nowNs();
    const diffManifestPath = path.join(stagingDir, 'diff-manifest.json');
    const metadataPath = path.join(stagingDir, 'metadata.json');
    let diffManifestBuf: Buffer;
    let metadataBuf: Buffer;
    try {
      diffManifestBuf = readBoundedControlFileSync(
        diffManifestPath,
        'verifyASC'
      );
      metadataBuf = readBoundedControlFileSync(metadataPath, 'verifyASC');
    } catch (error) {
      telemetry?.addManifest(manifestT0);
      throw error;
    }
    if (!allowSkipGPG) {
      if (
        !verifyBufferSha256(diffManifestBuf, signedDiffManifestSha256) ||
        !verifyBufferSha256(metadataBuf, signedMetadataSha256)
      ) {
        telemetry?.addManifest(manifestT0);
        const error = createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step: 'verifyASC',
        });
        diffGpgErrors.add(error);
        throw error;
      }
    }

    const diffManifest = JSON.parse(
      diffManifestBuf.toString('utf8')
    ) as Partial<IDiffManifest>;
    const actualMetadataSha256 = calculateBufferSHA256(metadataBuf);
    if (
      diffManifest?.schemaVersion !== 1 ||
      diffManifest.patchAlgorithm !== PATCH_ALGORITHM_BSDIFF_ZLIB_1 ||
      diffManifest.appType !== 'electron' ||
      diffManifest.appVersion !== appVersion ||
      diffManifest.targetBundleVersion !== bundleVersion ||
      diffManifest.hashAlgorithm !== 'sha512' ||
      !isValidSha256Hex(diffManifest.targetMetadataSha256) ||
      diffManifest.targetMetadataSha256.trim().toLowerCase() !==
        actualMetadataSha256.toLowerCase() ||
      !diffManifest.changedFiles ||
      typeof diffManifest.changedFiles !== 'object' ||
      Array.isArray(diffManifest.changedFiles) ||
      !diffManifest.reusedFiles ||
      typeof diffManifest.reusedFiles !== 'object' ||
      Array.isArray(diffManifest.reusedFiles) ||
      !diffManifest.patchedFiles ||
      typeof diffManifest.patchedFiles !== 'object' ||
      Array.isArray(diffManifest.patchedFiles) ||
      (diffManifest.reuseSources !== undefined &&
        (typeof diffManifest.reuseSources !== 'object' ||
          diffManifest.reuseSources === null ||
          Array.isArray(diffManifest.reuseSources))) ||
      (diffManifest.deletedFiles !== undefined &&
        !Array.isArray(diffManifest.deletedFiles))
    ) {
      telemetry?.addManifest(manifestT0);
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step: 'verifyASC',
      });
    }

    const targetMetadata = JSON.parse(
      metadataBuf.toString('utf8')
    ) as Record<string, string>;
    if (
      !targetMetadata ||
      typeof targetMetadata !== 'object' ||
      Array.isArray(targetMetadata)
    ) {
      telemetry?.addManifest(manifestT0);
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step: 'verifyASC',
      });
    }

    if (isInstalled && fs.existsSync(extractDir)) {
      telemetry?.addManifest(manifestT0);
      const finalT0 = BundleDiffPerfTelemetry.nowNs();
      try {
        const metadataFilePath = path.join(extractDir, 'metadata.json');
        const installedMetaBuf = readBoundedControlFileSync(
          metadataFilePath,
          'verifyASC'
        );
        if (!allowSkipGPG) {
          if (!verifyBufferSha256(installedMetaBuf, signedMetadataSha256)) {
            const error = createUpdateError({
              code: EUpdateErrorCode.integrityFailed,
              step: 'verifyASC',
            });
            diffGpgErrors.add(error);
            throw error;
          }
        }
        const installedMetadata: unknown = JSON.parse(
          installedMetaBuf.toString('utf8')
        );
        this.verifyAllExtractedFiles(extractDir, installedMetadata, 'verifyASC');
      } finally {
        telemetry?.addFinalVerify(finalT0);
      }
      return false;
    }

    const changedEntries = Object.entries(diffManifest.changedFiles);
    const reusedEntries = Object.entries(diffManifest.reusedFiles);
    const patchedEntries = Object.entries(diffManifest.patchedFiles);
    const targetEntries = Object.entries(targetMetadata);
    const totalDeclaredCount =
      changedEntries.length + reusedEntries.length + patchedEntries.length;
    if (totalDeclaredCount > MAX_BUNDLE_ENTRY_COUNT) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step: 'verifyASC',
      });
    }
    if (totalDeclaredCount !== targetEntries.length) {
      throw createUpdateError({
        code: EUpdateErrorCode.integrityFailed,
        step: 'verifyASC',
      });
    }
    if (Array.isArray(diffManifest.deletedFiles)) {
      for (const deletedPath of diffManifest.deletedFiles) {
        if (!isSafeRelativeManifestPath(deletedPath)) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        if (
          Object.prototype.hasOwnProperty.call(
            diffManifest.changedFiles,
            deletedPath
          ) ||
          Object.prototype.hasOwnProperty.call(
            diffManifest.reusedFiles,
            deletedPath
          ) ||
          Object.prototype.hasOwnProperty.call(
            diffManifest.patchedFiles,
            deletedPath
          ) ||
          Object.prototype.hasOwnProperty.call(targetMetadata, deletedPath)
        ) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
      }
    }
    const reuseSourcesMap: Record<string, string[]> = {};
    if (diffManifest.reuseSources) {
      for (const [relPath, hints] of Object.entries(
        diffManifest.reuseSources
      )) {
        if (!isSafeRelativeManifestPath(relPath)) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        if (
          !Object.prototype.hasOwnProperty.call(
            diffManifest.reusedFiles,
            relPath
          ) ||
          !Array.isArray(hints) ||
          hints.length > MAX_SOURCE_PATH_HINTS
        ) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        for (const hint of hints) {
          if (!isSafeSourceHintPath(hint)) {
            throw createUpdateError({
              code: EUpdateErrorCode.securityRejected,
              step: 'verifyASC',
            });
          }
        }
        reuseSourcesMap[relPath] = hints;
      }
    }
    for (const [relPath, expectedSha512] of changedEntries) {
      if (!isSafeRelativeManifestPath(relPath)) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
      }
      if (
        !isValidSha512Hex(expectedSha512) ||
        Object.prototype.hasOwnProperty.call(
          diffManifest.reusedFiles,
          relPath
        ) ||
        Object.prototype.hasOwnProperty.call(
          diffManifest.patchedFiles,
          relPath
        ) ||
        !Object.prototype.hasOwnProperty.call(targetMetadata, relPath) ||
        typeof targetMetadata[relPath] !== 'string' ||
        targetMetadata[relPath].trim().toLowerCase() !==
          expectedSha512.trim().toLowerCase()
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step: 'verifyASC',
        });
      }
    }
    for (const [relPath, expectedSha512] of reusedEntries) {
      if (!isSafeRelativeManifestPath(relPath)) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
      }
      if (
        !isValidSha512Hex(expectedSha512) ||
        Object.prototype.hasOwnProperty.call(
          diffManifest.patchedFiles,
          relPath
        ) ||
        !Object.prototype.hasOwnProperty.call(targetMetadata, relPath) ||
        typeof targetMetadata[relPath] !== 'string' ||
        targetMetadata[relPath].trim().toLowerCase() !==
          expectedSha512.trim().toLowerCase()
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step: 'verifyASC',
        });
      }
    }
    const seenPatchPaths = new Set<string>();
    for (const [relPath, entry] of patchedEntries) {
      if (!isSafeRelativeManifestPath(relPath)) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
      }
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step: 'verifyASC',
        });
      }
      if (
        !isSafeRelativeManifestPath(entry.basePath) ||
        !isSafePatchRelativePath(entry.patchPath)
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
      }
      if (entry.baseSourcePaths !== undefined) {
        if (
          !Array.isArray(entry.baseSourcePaths) ||
          entry.baseSourcePaths.length > MAX_SOURCE_PATH_HINTS
        ) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        for (const hint of entry.baseSourcePaths) {
          if (!isSafeSourceHintPath(hint)) {
            throw createUpdateError({
              code: EUpdateErrorCode.securityRejected,
              step: 'verifyASC',
            });
          }
        }
      }
      if (
        !Number.isInteger(entry.baseSize) ||
        entry.baseSize < 0 ||
        !Number.isInteger(entry.targetSize) ||
        entry.targetSize < 0 ||
        !Number.isInteger(entry.patchSize) ||
        entry.patchSize < BSDIFFZ1_HEADER_BYTES
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step: 'verifyASC',
        });
      }
      if (
        entry.baseSize > MAX_PATCH_INPUT_BYTES ||
        entry.targetSize > MAX_PATCH_OUTPUT_BYTES ||
        entry.patchSize > MAX_PATCH_FILE_BYTES
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
      }
      if (
        seenPatchPaths.has(entry.patchPath) ||
        !isValidSha512Hex(entry.hash) ||
        !isValidSha256Hex(entry.baseSha256) ||
        !isValidSha256Hex(entry.patchSha256) ||
        !Object.prototype.hasOwnProperty.call(targetMetadata, relPath) ||
        typeof targetMetadata[relPath] !== 'string' ||
        targetMetadata[relPath].trim().toLowerCase() !==
          entry.hash.trim().toLowerCase()
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step: 'verifyASC',
        });
      }
      seenPatchPaths.add(entry.patchPath);
    }

    validateDestinationPathsDisjoint(
      [
        ...changedEntries.map(([p]) => p),
        ...reusedEntries.map(([p]) => p),
        ...patchedEntries.map(([p]) => p),
      ],
      'verifyASC',
      caseInsensitiveStaging || isCaseInsensitiveStagingDir(stagingDir),
      'build/'
    );
    telemetry?.addManifest(manifestT0);

    const candidateBuildDirs = this.getDiffCandidateBuildDirs(
      appVersion,
      bundleVersion
    );
    telemetry?.setPlan({
      changed: changedEntries.length,
      reused: reusedEntries.length,
      patched: patchedEntries.length,
      workers: 1,
      candidateDirs: candidateBuildDirs.length,
    });

    const stagingBuildDir = path.resolve(stagingDir, 'build');
    let totalReconstructedBytes = metadataBuf.length;
    if (totalReconstructedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step: 'verifyASC',
      });
    }
    const changedT0 = BundleDiffPerfTelemetry.nowNs();
    try {
      for (const [relPath, expectedSha512] of changedEntries) {
        throwIfAborted();
        const filePath = path.resolve(stagingBuildDir, relPath);
        if (
          !isSafeRelativeManifestPath(relPath) ||
          !filePath.startsWith(`${stagingBuildDir}${path.sep}`) ||
          hasSymlinkOnPathWithinRoot(stagingDir, filePath)
        ) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
        if (!stat) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        if (totalReconstructedBytes + stat.size > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const digestT0 = BundleDiffPerfTelemetry.nowNs();
        const hashOk = checkFileSha512(filePath, expectedSha512);
        telemetry?.addDigest(digestT0);
        if (!hashOk) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        totalReconstructedBytes += stat.size;
        telemetry?.recordChangedBytes(stat.size);
      }
    } finally {
      telemetry?.addChanged(changedT0);
    }

    const reuseT0 = BundleDiffPerfTelemetry.nowNs();
    try {
      for (const [relPath, expectedSha512] of reusedEntries) {
        throwIfAborted();
        const destFilePath = path.resolve(stagingBuildDir, relPath);
        if (
          !isSafeRelativeManifestPath(relPath) ||
          !destFilePath.startsWith(`${stagingBuildDir}${path.sep}`) ||
          hasSymlinkOnPathWithinRoot(stagingDir, destFilePath)
        ) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const remainingBytes =
          MAX_BUNDLE_UNCOMPRESSED_BYTES - totalReconstructedBytes;
        const matched = this.findMatchingLocalFile(
          candidateBuildDirs,
          relPath,
          reuseSourcesMap[relPath],
          expectedSha512,
          remainingBytes,
          telemetry
        );
        if (!matched) {
          throw createUpdateError({
            code: EUpdateErrorCode.packageMissing,
            step: 'verifyASC',
          });
        }
        totalReconstructedBytes += matched.size;
        if (totalReconstructedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        mkdirNoFollowSync(stagingDir, path.dirname(destFilePath), 'verifyASC');
        if (hasSymlinkOnPathWithinRoot(stagingDir, destFilePath)) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const copyT0 = BundleDiffPerfTelemetry.nowNs();
        fs.copyFileSync(matched.sourcePath, destFilePath);
        try {
          fs.chmodSync(destFilePath, 0o600);
        } catch {
          // Best-effort permission tightening on platforms that ignore POSIX modes.
        }
        telemetry?.addCopy(copyT0);
        telemetry?.recordReuseHit(matched.fromBuiltin, matched.size);
      }
    } finally {
      telemetry?.addReuse(reuseT0);
    }

    const resolvedStagingDir = path.resolve(stagingDir);
    const patchT0 = BundleDiffPerfTelemetry.nowNs();
    try {
      for (const [relPath, entry] of patchedEntries) {
        throwIfAborted();
        const destFilePath = path.resolve(stagingBuildDir, relPath);
        const stagedPatchPath = path.resolve(
          resolvedStagingDir,
          entry.patchPath
        );
        if (
          !isSafeRelativeManifestPath(relPath) ||
          !destFilePath.startsWith(`${stagingBuildDir}${path.sep}`) ||
          hasSymlinkOnPathWithinRoot(stagingDir, destFilePath) ||
          !isSafePatchRelativePath(entry.patchPath) ||
          !stagedPatchPath.startsWith(`${resolvedStagingDir}${path.sep}`) ||
          hasSymlinkOnPathWithinRoot(stagingDir, stagedPatchPath)
        ) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const patchStat = fs.lstatSync(stagedPatchPath, {
          throwIfNoEntry: false,
        });
        if (!patchStat?.isFile()) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        if (patchStat.size > MAX_PATCH_FILE_BYTES) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const patchDigestT0 = BundleDiffPerfTelemetry.nowNs();
        const patchHashOk =
          patchStat.size === entry.patchSize &&
          verifySha256(stagedPatchPath, entry.patchSha256);
        telemetry?.addDigest(patchDigestT0);
        if (!patchHashOk) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        const remainingBytes =
          MAX_BUNDLE_UNCOMPRESSED_BYTES - totalReconstructedBytes;
        if (entry.targetSize > remainingBytes) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const baseMatch = this.findMatchingBaseFilePath(
          candidateBuildDirs,
          entry.basePath,
          relPath,
          entry.baseSourcePaths,
          entry.baseSha256,
          entry.baseSize,
          telemetry
        );
        if (!baseMatch) {
          throw createUpdateError({
            code: EUpdateErrorCode.packageMissing,
            step: 'verifyASC',
          });
        }
        telemetry?.recordPatchBaseHit(baseMatch.fromBuiltin);
        mkdirNoFollowSync(stagingDir, path.dirname(destFilePath), 'verifyASC');
        if (hasSymlinkOnPathWithinRoot(stagingDir, destFilePath)) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        let writtenSize: number;
        const bsT0 = BundleDiffPerfTelemetry.nowNs();
        try {
          writtenSize = await applyBsdiffZ1PatchToFile(
            baseMatch.sourcePath,
            stagedPatchPath,
            destFilePath,
            {
              maxPatchBytes: MAX_PATCH_FILE_BYTES,
              maxInputBytes: MAX_PATCH_INPUT_BYTES,
              maxOutputBytes: Math.min(MAX_PATCH_OUTPUT_BYTES, remainingBytes),
              expectedNewSize: entry.targetSize,
            }
          );
        } catch (error) {
          fs.rmSync(destFilePath, { force: true });
          if (error instanceof BsPatchError && error.kind === 'security') {
            throw createUpdateError({
              code: EUpdateErrorCode.securityRejected,
              step: 'verifyASC',
            });
          }
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        } finally {
          telemetry?.addBsPatch(bsT0);
        }
        if (writtenSize !== entry.targetSize) {
          fs.rmSync(destFilePath, { force: true });
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        totalReconstructedBytes += writtenSize;
        if (totalReconstructedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
          fs.rmSync(destFilePath, { force: true });
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
        const outDigestT0 = BundleDiffPerfTelemetry.nowNs();
        const outHashOk = checkFileSha512(destFilePath, entry.hash);
        telemetry?.addDigest(outDigestT0);
        if (!outHashOk) {
          fs.rmSync(destFilePath, { force: true });
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
        }
        telemetry?.recordPatchedBytes(writtenSize);
      }
    } finally {
      telemetry?.addPatch(patchT0);
    }

    const cleanupT0 = BundleDiffPerfTelemetry.nowNs();
    try {
      fs.rmSync(diffManifestPath, { force: true });
      const patchesDir = path.join(stagingDir, PATCHES_DIR_NAME);
      const patchesStat = fs.lstatSync(patchesDir, { throwIfNoEntry: false });
      if (patchesStat?.isSymbolicLink()) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
      }
      fs.rmSync(patchesDir, { recursive: true, force: true });
    } finally {
      telemetry?.addCleanup(cleanupT0);
    }
    const finalT0 = BundleDiffPerfTelemetry.nowNs();
    try {
      this.verifyAllExtractedFiles(stagingDir, targetMetadata, 'verifyASC');
    } finally {
      telemetry?.addFinalVerify(finalT0);
    }
    throwIfAborted();
    return true;
  }

  private async verifyBundleASCInternal(params: IUpdateOperationParams) {
    const step = 'verifyASC';
    while (this.cacheClearPromise) await this.cacheClearPromise;
    const {
      latestVersion: appVersion,
      bundleVersion,
      signature,
      diffSignature,
    } = params ?? {};
    assertUpdateBundleVersion(appVersion, step);
    assertUpdateBundleVersion(bundleVersion, step);
    const sha256 = normalizeSha256Hex(params?.sha256);
    const allowSkipGPG = this.isSkipGPGAllowed();
    const diffSha256 = params?.diffSha256;
    if (
      !sha256 ||
      (!signature && !allowSkipGPG) ||
      (diffSha256 !== undefined && !normalizeSha256Hex(diffSha256))
    ) {
      throw createUpdateError({ code: EUpdateErrorCode.invalidArgument, step });
    }
    const identity = { latestVersion: appVersion, bundleVersion };
    const downloadedFile = this.getDestZipPath(identity);
    const releaseKey = this.getReleaseKey(appVersion, bundleVersion, sha256);
    const verificationKey = JSON.stringify([
      releaseKey,
      normalizeSha256Hex(diffSha256),
      signature,
      diffSignature,
      params?.downloadUrl,
      params?.fileSize,
      allowSkipGPG,
    ]);
    const existingDownload = this.inflightDownloads.get(downloadedFile);
    const existingVerification = this.activeVerifications.get(downloadedFile);
    if (
      (existingDownload && existingDownload.releaseKey !== releaseKey) ||
      (existingVerification &&
        existingVerification.verificationKey !== verificationKey)
    ) {
      throw createUpdateError({ code: EUpdateErrorCode.incompatible, step });
    }
    if (existingVerification) return existingVerification.run;

    if (this.activeVerifications.size === 0) this.cleanupDiffStagingDirs();
    const controller = new AbortController();
    const run = Promise.resolve()
      .then(() =>
        this.runVerifyBundleASC({
          appVersion,
          bundleVersion,
          sha256,
          downloadedFile,
          params,
          releaseKey,
          allowSkipGPG,
          signal: controller.signal,
        })
      )
      .finally(() => this.activeVerifications.delete(downloadedFile));
    this.activeVerifications.set(downloadedFile, {
      releaseKey,
      verificationKey,
      controller,
      run,
    });
    return run;
  }

  private async runVerifyBundleASC({
    appVersion,
    bundleVersion,
    sha256,
    downloadedFile,
    params,
    releaseKey,
    allowSkipGPG,
    signal,
  }: IBundleUpdateIdentity & {
    sha256: string;
    downloadedFile: string;
    params: IUpdateOperationParams;
    releaseKey: string;
    allowSkipGPG: boolean;
    signal: AbortSignal;
  }) {
    const step = 'verifyASC';
    throwIfCancelled(signal, step);
    const identity = { latestVersion: appVersion, bundleVersion };
    const { signature, diffSignature, diffSha256 } = params ?? {};
    const diffZipPath = this.getDestDiffZipPath(identity);
    const activeBundle = this.options.store.getUpdateBundleData();
    const fallbackBundles = this.options.store.getFallbackUpdateBundleData();
    const isInstalled =
      (activeBundle?.appVersion === appVersion &&
        activeBundle.bundleVersion === bundleVersion) ||
      (Array.isArray(fallbackBundles) &&
        fallbackBundles.some(
          (entry) =>
            entry?.appVersion === appVersion &&
            entry.bundleVersion === bundleVersion
        ));
    const resolveExtractionDirectory = () => {
      const directory = this.getBundleExtractDir({ appVersion, bundleVersion });
      const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      return { extractDir: directory, exists: stat !== undefined };
    };

    if (!fs.lstatSync(downloadedFile, { throwIfNoEntry: false })) {
      const descriptor = this.readMatchingDiffDescriptor(
        diffZipPath,
        appVersion,
        bundleVersion,
        sha256
      );
      const hasDiffZip = fs.lstatSync(diffZipPath, { throwIfNoEntry: false });
      if (hasDiffZip) this.assertManagedArchive(diffZipPath, step);
      const fallbackRequired =
        descriptor?.fallbackRequired ||
        this.diffFallbackTargets.has(releaseKey);
      if (
        !fallbackRequired &&
        ((hasDiffZip && !descriptor) ||
          (descriptor && !this.matchesDiffDigest(descriptor, diffSha256)))
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
      if (hasDiffZip && descriptor && !fallbackRequired) {
        if (!allowSkipGPG && !diffSignature) {
          throw createUpdateError({
            code: EUpdateErrorCode.invalidArgument,
            step,
          });
        }
        const { extractDir } = resolveExtractionDirectory();
        const stagingDir = this.createVerificationStagingDir(
          appVersion,
          bundleVersion
        );
        const diffTelemetry = new BundleDiffPerfTelemetry();
        let diffOutcome = 'error';
        let diffFallback = false;
        let diffErrorCode = 'unknown';
        try {
          const shouldPromote = await this.reconstructDiffBundle({
            appVersion,
            bundleVersion,
            diffZipPath,
            stagingDir,
            extractDir,
            allowSkipGPG,
            signature,
            diffSha256: descriptor.diffSha256,
            diffSignature,
            isInstalled,
            signal,
            telemetry: diffTelemetry,
          });
          throwIfCancelled(signal, step);
          if (!allowSkipGPG) {
            // A normal download may have refreshed the descriptor during GPG IO.
            const current = this.readMatchingDiffDescriptor(
              diffZipPath,
              appVersion,
              bundleVersion,
              sha256
            );
            if (
              current?.diffSha256 !== descriptor.diffSha256 ||
              current.fallbackRequired
            ) {
              throw createUpdateError({
                code: EUpdateErrorCode.incompatible,
                step,
              });
            }
            this.writeDiffDescriptor(
              diffZipPath,
              { ...current, signature },
              step
            );
          }
          if (shouldPromote) {
            const promoteT0 = BundleDiffPerfTelemetry.nowNs();
            try {
              this.promoteBundle(stagingDir, extractDir);
            } finally {
              diffTelemetry.addPromote(promoteT0);
            }
          }
          if (!allowSkipGPG && signature) {
            this.verifiedBundleSignatures.set(
              this.getBundleSignatureCacheKey(appVersion, bundleVersion),
              signature
            );
          }
          diffOutcome = shouldPromote ? 'success' : 'already_installed';
          diffErrorCode = 'none';
          return;
        } catch (error) {
          const code = signal.aborted
            ? EUpdateErrorCode.cancelled
            : getUpdateError(error, step).code;
          diffErrorCode = code.toLowerCase();
          if (signal.aborted || code === EUpdateErrorCode.cancelled) {
            diffOutcome = 'cancelled';
            throwIfCancelled(signal, step);
          }
          if (
            code === EUpdateErrorCode.storageError ||
            code === EUpdateErrorCode.incompatible
          ) {
            diffOutcome = 'error';
            throw error;
          }
          if (
            (error && typeof error === 'object' && diffGpgErrors.has(error)) ||
            code === EUpdateErrorCode.securityRejected ||
            code === EUpdateErrorCode.cancelled
          ) {
            diffOutcome =
              code === EUpdateErrorCode.securityRejected
                ? 'security_rejected'
                : code === EUpdateErrorCode.cancelled
                  ? 'cancelled'
                  : 'integrity_failed';
            const writer = this.inflightDownloads.get(downloadedFile);
            if (
              code !== EUpdateErrorCode.cancelled &&
              (!writer || writer.fullWriter) &&
              sameDiffDescriptorOwner(
                this.readDiffDescriptor(diffZipPath),
                descriptor
              )
            ) {
              this.cleanupDiffArtifacts(diffZipPath);
            }
            throw error;
          }
          diffOutcome = 'fallback';
          diffFallback = true;
          this.options.logger?.warn(
            'bundle-verifyASC',
            'Diff bundle reconstruction failed, falling back to full bundle',
            { appVersion, bundleVersion }
          );
        } finally {
          fs.rmSync(stagingDir, { recursive: true, force: true });
          this.options.logger?.info(
            diffTelemetry.formatLogLine({
              platform: 'electron',
              appVersion,
              bundleVersion,
              outcome: diffOutcome,
              fallback: diffFallback,
              errorCode: diffErrorCode,
            })
          );
        }
      }

      const explicitUrl = isValidHttpsUrl(params?.downloadUrl)
        ? params.downloadUrl
        : undefined;
      const downloadUrl = explicitUrl ?? descriptor?.downloadUrl;
      if ((fallbackRequired || (hasDiffZip && descriptor)) && downloadUrl) {
        const explicitFileSize = normalizePositiveInt(params?.fileSize);
        await this.coordinateDownload(
          { ...identity, downloadUrl, sha256, signature },
          {
            signal,
            prepare: () => {
              const current = this.readDiffDescriptor(diffZipPath);
              if (!sameDiffDescriptorOwner(current, descriptor)) {
                throw createUpdateError({
                  code: EUpdateErrorCode.incompatible,
                  step,
                });
              }

              const download = {
                downloadUrl: explicitUrl ?? current?.downloadUrl ?? downloadUrl,
                fileSize: explicitFileSize ?? current?.fileSize,
              };
              if (current) {
                this.writeDiffDescriptor(
                  diffZipPath,
                  {
                    ...current,
                    ...download,
                    fallbackRequired: true,
                  },
                  step
                );
                this.cleanupDiffArtifacts(diffZipPath, true);
              }
              this.diffFallbackTargets.add(releaseKey);
              return download;
            },
          }
        );
      }
    }

    throwIfCancelled(signal, step);
    this.assertManagedArchive(downloadedFile, step);
    await this.verifyArchiveSha256(downloadedFile, sha256, step, signal);
    let signedMetadataSha256: string | undefined;
    if (!allowSkipGPG) {
      try {
        signedMetadataSha256 = await this.readMetadataFileSha256(signature!, {
          appVersion,
          bundleVersion,
        });
      } catch (error) {
        throw wrapSignedMetadataError(error, step);
      }
    }
    throwIfCancelled(signal, step);

    const { extractDir, exists } = resolveExtractionDirectory();
    const readAndVerifyMetadata = (directory: string): unknown => {
      const metadataFilePath = path.join(directory, 'metadata.json');
      const metadataBuf = readBoundedControlFileSync(metadataFilePath, step);
      if (signedMetadataSha256) {
        if (!verifyBufferSha256(metadataBuf, signedMetadataSha256)) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step,
          });
        }
      }
      return JSON.parse(metadataBuf.toString('utf8')) as unknown;
    };
    if (isInstalled && exists) {
      const parsedMetadata = readAndVerifyMetadata(extractDir);
      this.verifyAllExtractedFiles(extractDir, parsedMetadata, step);
      if (!allowSkipGPG && signature) {
        this.verifiedBundleSignatures.set(
          this.getBundleSignatureCacheKey(appVersion, bundleVersion),
          signature
        );
      }
      return;
    }

    const stagingDir = this.createVerificationStagingDir(
      appVersion,
      bundleVersion
    );
    try {
      const zip = this.openValidatedZipArchive(downloadedFile, step);
      const { entries } = this.validateAndGetZipEntries(zip, stagingDir, step);
      const metadataEntry = entries.find(
        (item) => !item.entry.isDirectory && item.normalizedName === 'metadata.json'
      )?.entry;
      if (!metadataEntry || metadataEntry.header.size <= 0) {
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step,
        });
      }
      if (metadataEntry.header.size > MAX_CONTROL_JSON_BYTES) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step,
        });
      }
      if (!allowSkipGPG && signedMetadataSha256) {
        const preExtractMetadataBuf = this.decompressZipEntryBounded(
          metadataEntry,
          MAX_CONTROL_JSON_BYTES,
          step
        );
        if (!verifyBufferSha256(preExtractMetadataBuf, signedMetadataSha256)) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step,
          });
        }
      }
      this.extractValidatedZipEntries(entries, stagingDir, step, signal);
      const parsedMetadata = readAndVerifyMetadata(stagingDir);
      this.verifyAllExtractedFiles(stagingDir, parsedMetadata, step);
      throwIfCancelled(signal, step);
      this.promoteBundle(stagingDir, extractDir);
      if (!allowSkipGPG && signature) {
        this.verifiedBundleSignatures.set(
          this.getBundleSignatureCacheKey(appVersion, bundleVersion),
          signature
        );
      }
    } catch (error) {
      this.options.logger?.error('Failed to verify extracted bundle:', error);
      throw error;
    } finally {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    }
  }

  private promoteBundle(stagingDir: string, extractDir: string) {
    const backup = fs.existsSync(extractDir)
      ? `${stagingDir}.backup`
      : undefined;
    if (backup) fs.renameSync(extractDir, backup);
    try {
      fs.renameSync(stagingDir, extractDir);
    } catch (error) {
      if (backup) fs.renameSync(backup, extractDir);
      throw error;
    }
    if (backup) {
      try {
        fs.rmSync(backup, { recursive: true, force: true });
      } catch (error) {
        this.options.logger?.warn('Failed to remove previous bundle:', error);
      }
    }
  }

  private assertExtractedMetadataPath(
    metadataPath: string,
    step: TUpdateErrorStep
  ) {
    const extractDir = path.dirname(metadataPath);
    const stat = fs.lstatSync(metadataPath, { throwIfNoEntry: false });
    if (!stat) {
      throw createUpdateError({ code: EUpdateErrorCode.packageMissing, step });
    }
    if (
      fs.lstatSync(extractDir).isSymbolicLink() ||
      !stat.isFile() ||
      stat.size > MAX_CONTROL_JSON_BYTES
    ) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step,
      });
    }
    if (stat.size <= 0) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
  }

  private verifyExtractedFiles(extractDir: string, step: TUpdateErrorStep) {
    const metadataPath = path.join(extractDir, 'metadata.json');
    const metadataBuf = readBoundedControlFileSync(metadataPath, step);
    const metadata: unknown = JSON.parse(metadataBuf.toString('utf8'));
    this.verifyAllExtractedFiles(extractDir, metadata, step);
  }

  private verifyAllExtractedFiles(
    extractDir: string,
    metadata: unknown,
    step: TUpdateErrorStep
  ) {
    if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
    const verifiedFiles = new Set<string>();
    const buildDir = path.join(extractDir, 'build');
    const metadataRecord = metadata as Record<string, unknown>;
    const walk = (dirPath: string) => {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isSymbolicLink()) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step,
          });
        }
        if (entry.isDirectory()) {
          walk(fullPath);
          continue;
        }
        if (!entry.isFile()) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step,
          });
        }
        if (dirPath === extractDir && entry.name === 'metadata.json') continue;

        const relativePath = path
          .relative(buildDir, fullPath)
          .split(path.sep)
          .join('/');
        const isListed = Object.prototype.hasOwnProperty.call(
          metadataRecord,
          relativePath
        );
        if (entry.name === '.DS_Store' && !isListed) continue;
        const expectedSha512 = metadataRecord[relativePath];
        if (
          !isSafeRelativeManifestPath(relativePath) ||
          !isListed ||
          !isValidSha512Hex(expectedSha512) ||
          !checkFileSha512(fullPath, expectedSha512)
        ) {
          this.options.logger?.error(
            'bundle-verify',
            `File verification failed: ${relativePath}`
          );
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step,
          });
        }
        verifiedFiles.add(relativePath);
      }
    };
    walk(extractDir);

    for (const key of Object.keys(metadataRecord)) {
      if (!verifiedFiles.has(key)) {
        this.options.logger?.error(
          'bundle-verify',
          `File listed in metadata but missing on disk: ${key}`
        );
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
    }
  }

  async isBundleExists(
    appVersion: string,
    bundleVersion: string
  ): Promise<boolean> {
    const extractDir = this.getBundleExtractDir({ appVersion, bundleVersion });
    return fs.existsSync(extractDir);
  }

  async listLocalBundles(): Promise<IBundleUpdateIdentity[]> {
    const bundleDir = this.getBundleDirName();
    if (!fs.lstatSync(bundleDir, { throwIfNoEntry: false })?.isDirectory()) {
      return [];
    }
    const resolveIdentity = this.createCachedBundleIdentityResolver(
      this.options.appVersion(),
      this.options.store.getUpdateBundleData()
    );
    const entries = fs.readdirSync(bundleDir, { withFileTypes: true });
    const results: IBundleUpdateIdentity[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const identity = resolveIdentity(entry.name);
      if (identity) {
        results.push({
          appVersion: identity.appVersion,
          bundleVersion: identity.bundleVersion,
        });
      }
    }
    return results;
  }

  private createCachedBundleIdentityResolver(
    runningAppVersion: string,
    activeBundle: IInstalledBundle | undefined
  ): (name: string) => ICachedBundleIdentity | undefined {
    const stored = new Map<string, IBundleUpdateIdentity | null>();
    const addStoredIdentity = (bundle: IInstalledBundle | undefined) => {
      const identity = readBundleIdentity(
        bundle?.appVersion,
        bundle?.bundleVersion
      );
      if (!identity) return;
      const name = `${identity.appVersion}-${identity.bundleVersion}`;
      const existing = stored.get(name);
      stored.set(
        name,
        existing === null ||
          (existing && !sameBundleIdentity(existing, identity))
          ? null
          : identity
      );
    };
    addStoredIdentity(activeBundle);
    try {
      const fallbacks = this.options.store.getFallbackUpdateBundleData();
      if (Array.isArray(fallbacks)) fallbacks.forEach(addStoredIdentity);
    } catch {
      // The store can be unavailable while the filesystem cache is still readable.
    }

    const diffDir = path.join(
      this.getDownloadDirPath(),
      DIFF_DOWNLOAD_DIR_NAME
    );
    const resolve = (name: string): ICachedBundleIdentity | undefined => {
      if (name.startsWith('.')) return;
      const record = stored.get(name);
      const descriptor = this.readDiffDescriptor(
        path.join(diffDir, `${name}.diff.zip`)
      );
      if (
        record === null ||
        (record && descriptor && !sameBundleIdentity(record, descriptor))
      )
        return;
      const known = record ?? descriptor;
      if (known) {
        return {
          appVersion: known.appVersion,
          bundleVersion: known.bundleVersion,
          canPrune: true,
        };
      }

      const firstDash = name.indexOf('-');
      if (firstDash <= 0) return;
      const prefix = name.slice(0, firstDash);
      const numericAppVersion = /^\d+\.\d+\.\d+$/.test(prefix);
      const separator = name.startsWith(`${runningAppVersion}-`)
        ? runningAppVersion.length
        : numericAppVersion
          ? firstDash
          : name.lastIndexOf('-');
      const identity = readBundleIdentity(
        name.slice(0, separator),
        name.slice(separator + 1)
      );
      return identity && { ...identity, canPrune: numericAppVersion };
    };

    const resolved = new Map<string, ICachedBundleIdentity | undefined>();
    return (name) => {
      if (!resolved.has(name)) resolved.set(name, resolve(name));
      return resolved.get(name);
    };
  }

  private getBundleNameFromDownloadArtifact(
    name: string,
    isDiff: boolean
  ): string | undefined {
    const cleaned = name.replace(/\.\d+\.[a-f0-9]+\.tmp$/i, '.tmp');
    const auxiliarySuffixes = [
      '.partial.progress.json.tmp',
      '.partial.progress.json',
      '.partial',
    ];
    if (isDiff) auxiliarySuffixes.push('.meta.json.tmp', '.meta.json');
    const suffix = auxiliarySuffixes.find((candidate) =>
      cleaned.endsWith(candidate)
    );
    const archiveName = suffix ? cleaned.slice(0, -suffix.length) : cleaned;
    const extension = isDiff ? '.diff.zip' : '.zip';
    return archiveName.endsWith(extension)
      ? archiveName.slice(0, -extension.length)
      : undefined;
  }

  /**
   * Prune downloaded OTA artifacts whose appVersion != the running native
   * binary version (this.options.appVersion()). KEEP everything matching the current
   * appVersion (current + same-version fallbacks + pending install — OTA never
   * crosses native version). Cleans:
   *   - onekey-bundle/{appV}-{bV}/                         (extract dirs)
   *   - onekey-bundle/.diff-staging/                       (stale diff staging)
   *   - onekey-bundle-download/{appV}-{bV}.zip(.partial)(.progress.json)
   *   - onekey-bundle-download/.diff/{appV}-{bV}.diff.zip(.partial)(.progress.json)(.meta.json)
   *   - store fallback entries with appV != currentAppV   (disk<->store sync)
   *
   * Safety net: never deletes the current appVersion's artifacts, and never
   * the active currentBundleVersion from getUpdateBundleData(). Tolerates
   * already-missing files (fs.rmSync force:true).
   *
   * @returns count of deleted version directories.
   */
  async pruneStaleAppVersionBundles(): Promise<number> {
    while (this.cacheClearPromise) await this.cacheClearPromise;
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const operation = { scope: 'both' as const, controller, run: done };
    this.activeLifecycleOperations.add(operation);
    try {
      return this.pruneStaleAppVersionBundlesSync();
    } finally {
      this.activeLifecycleOperations.delete(operation);
      resolveDone();
    }
  }

  private pruneStaleAppVersionBundlesSync(): number {
    const currentAppV = this.options.appVersion();
    if (currentAppV.trim() === '') return 0;
    // The active install — its dir must survive even if it somehow shared an
    // appVersion mismatch (defense in depth; it will normally match currentAppV).
    const activeBundleData = this.options.store.getUpdateBundleData();
    const activeAppV = activeBundleData?.appVersion;
    const activeBundleV = activeBundleData?.bundleVersion;
    const resolveIdentity = this.createCachedBundleIdentityResolver(
      currentAppV,
      activeBundleData
    );
    const unresolvedNames = new Set<string>();
    const isStale = (name: string): boolean => {
      const identity = resolveIdentity(name);
      if (!identity) unresolvedNames.add(name);
      return identity?.canPrune === true && identity.appVersion !== currentAppV;
    };

    let deletedDirCount = 0;

    // 1) Extract dirs: onekey-bundle/{appV}-{bV}/
    const bundleDir = this.getBundleDirName();
    if (fs.lstatSync(bundleDir, { throwIfNoEntry: false })?.isDirectory()) {
      const entries = fs.readdirSync(bundleDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() && entry.name === DIFF_STAGING_DIR_NAME) {
          if (this.activeVerifications.size === 0) {
            try {
              fs.rmSync(path.join(bundleDir, entry.name), {
                recursive: true,
                force: true,
              });
            } catch {
              // ignore
            }
          }
        } else if (entry.isDirectory()) {
          // Safety net: keep current appVersion AND the active install dir.
          const isActiveInstall = Boolean(
            activeAppV &&
            activeBundleV &&
            entry.name === `${activeAppV}-${activeBundleV}`
          );
          if (isStale(entry.name) && !isActiveInstall) {
            const dirPath = path.join(bundleDir, entry.name);
            try {
              fs.rmSync(dirPath, { recursive: true, force: true });
              deletedDirCount += 1;
              this.options.logger?.info(
                'bundle-prune',
                `Deleted stale extract dir: ${entry.name}`
              );
            } catch (error) {
              this.options.logger?.error(
                'bundle-prune',
                `Failed to delete stale extract dir ${entry.name}:`,
                error
              );
            }
          }
        }
      }
    }

    // 2) Download artifacts: onekey-bundle-download/ and onekey-bundle-download/.diff/
    const downloadDir = this.getDownloadDir();
    const pruneDownloadDirFiles = (dir: string, isDiff: boolean) => {
      if (
        hasSymlinkOnPathWithinRoot(downloadDir, dir) ||
        !fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
      ) {
        return;
      }
      const downloadEntries = fs.readdirSync(dir, {
        withFileTypes: true,
      });
      for (const entry of downloadEntries) {
        if (!entry.isFile()) continue;
        const name = this.getBundleNameFromDownloadArtifact(entry.name, isDiff);
        if (name && isStale(name)) {
          const filePath = path.join(dir, entry.name);
          try {
            fs.rmSync(filePath, { force: true });
            this.options.logger?.info(
              'bundle-prune',
              `Deleted stale download artifact: ${entry.name}`
            );
          } catch (error) {
            this.options.logger?.error(
              'bundle-prune',
              `Failed to delete stale download artifact ${entry.name}:`,
              error
            );
          }
        }
      }
    };
    pruneDownloadDirFiles(downloadDir, false);
    pruneDownloadDirFiles(path.join(downloadDir, DIFF_DOWNLOAD_DIR_NAME), true);

    // 3) Store fallback entries: drop appVersion != currentAppV so the store
    // stays consistent with disk (no ghost dev-switcher entries, no orphan asc
    // bookkeeping). Keeps the current appVersion's fallbacks untouched.
    try {
      const fallbackUpdateBundleData =
        this.options.store.getFallbackUpdateBundleData();
      const keptFallback = fallbackUpdateBundleData.filter((item) => {
        if (item?.appVersion === currentAppV) return true;
        const identity = readBundleIdentity(
          item?.appVersion,
          item?.bundleVersion
        );
        return (
          identity &&
          unresolvedNames.has(
            `${identity.appVersion}-${identity.bundleVersion}`
          )
        );
      });
      if (keptFallback.length !== fallbackUpdateBundleData.length) {
        this.options.store.setFallbackUpdateBundleData(keptFallback);
        this.options.logger?.info(
          'bundle-prune',
          `Pruned ${
            fallbackUpdateBundleData.length - keptFallback.length
          } stale fallback entries`
        );
      }
    } catch (error) {
      this.options.logger?.error(
        'bundle-prune',
        'Failed to prune fallback store data:',
        error
      );
    }

    this.options.logger?.info(
      'bundle-prune',
      `pruneStaleAppVersionBundles done, currentAppV=${currentAppV}, deletedDirCount=${deletedDirCount}`
    );
    return deletedDirCount;
  }

  private getBundleSignatureCacheKey(
    appVersion: string,
    bundleVersion: string
  ) {
    return `${appVersion}\0${bundleVersion}`;
  }

  async verifyExtractedBundle(
    appVersion: string,
    bundleVersion: string,
    signature?: string
  ): Promise<void> {
    try {
      await this.verifyExtractedBundleInternal(
        appVersion,
        bundleVersion,
        signature
      );
    } catch (error) {
      throw wrapBundleError(error, 'verifyPackage');
    }
  }

  private async verifyExtractedBundleInternal(
    appVersion: string,
    bundleVersion: string,
    signature?: string
  ): Promise<void> {
    while (this.cacheClearPromise) await this.cacheClearPromise;
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const operation = { scope: 'extracted' as const, controller, run: done };
    this.activeLifecycleOperations.add(operation);
    try {
      assertUpdateBundleVersion(appVersion, 'verifyPackage');
      assertUpdateBundleVersion(bundleVersion, 'verifyPackage');
      const extractDir = this.getBundleExtractDir({ appVersion, bundleVersion });
      const dirStat = fs.lstatSync(extractDir, { throwIfNoEntry: false });
      if (dirStat?.isSymbolicLink()) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyPackage',
        });
      }
      if (!dirStat) {
        this.options.logger?.error(
          'bundle-verify',
          `verifyExtractedBundle: directory not found: ${extractDir}`
        );
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'verifyPackage',
        });
      }
      const metadataFilePath = path.join(extractDir, 'metadata.json');
      if (!fs.existsSync(metadataFilePath)) {
        this.options.logger?.error(
          'bundle-verify',
          `verifyExtractedBundle: metadata.json not found in ${extractDir}`
        );
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'verifyPackage',
        });
      }
      this.assertExtractedMetadataPath(metadataFilePath, 'verifyPackage');
      const activeBundle = this.options.store.getUpdateBundleData();
      const fallbackBundles = this.options.store.getFallbackUpdateBundleData();
      let effectiveSignature =
        signature ||
        this.verifiedBundleSignatures.get(
          this.getBundleSignatureCacheKey(appVersion, bundleVersion)
        );
      if (!effectiveSignature) {
        if (
          activeBundle?.appVersion === appVersion &&
          activeBundle.bundleVersion === bundleVersion
        ) {
          effectiveSignature = activeBundle.signature;
        } else if (Array.isArray(fallbackBundles)) {
          effectiveSignature = fallbackBundles.find(
            (entry) =>
              entry?.appVersion === appVersion &&
              entry.bundleVersion === bundleVersion
          )?.signature;
        }
      }
      if (!effectiveSignature) {
        const diffZipPath = resolveBundlePath(
          path.join(this.getDownloadDirPath(), DIFF_DOWNLOAD_DIR_NAME),
          `${appVersion}-${bundleVersion}.diff.zip`
        );
        const descriptor = this.readDiffDescriptor(diffZipPath);
        if (
          descriptor?.appVersion === appVersion &&
          descriptor.bundleVersion === bundleVersion &&
          descriptor.signature
        ) {
          effectiveSignature = descriptor.signature;
        }
      }
      let verifiedMetadata: unknown;
      if (!this.isSkipGPGAllowed()) {
        if (!effectiveSignature) {
          this.options.logger?.error(
            'bundle-verify',
            `verifyExtractedBundle: missing GPG signature for ${appVersion}-${bundleVersion}`
          );
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyPackage',
          });
        }
        verifiedMetadata = await this.verifySignedMetadata(
          { appVersion, bundleVersion, signature: effectiveSignature },
          'verifyPackage'
        );
      }
      throwIfCancelled(controller.signal, 'verifyPackage');
      if (verifiedMetadata !== undefined) {
        this.verifyAllExtractedFiles(
          extractDir,
          verifiedMetadata,
          'verifyPackage'
        );
      } else {
        this.verifyExtractedFiles(extractDir, 'verifyPackage');
      }
    } finally {
      this.activeLifecycleOperations.delete(operation);
      resolveDone();
    }
  }

  async installBundle(params: IUpdateOperationParams) {
    try {
      await this.installBundleInternal(params);
    } catch (error) {
      throw wrapBundleError(error, 'install');
    }
  }

  private async installBundleInternal(params: IUpdateOperationParams) {
    while (this.cacheClearPromise) await this.cacheClearPromise;
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const operation = { scope: 'extracted' as const, controller, run: done };
    this.activeLifecycleOperations.add(operation);
    let released = false;
    const releaseOperation = () => {
      if (released) return;
      released = true;
      this.activeLifecycleOperations.delete(operation);
      resolveDone();
    };
    try {
      const {
        latestVersion: appVersion,
        bundleVersion,
        signature,
      } = params || {};
      assertUpdateBundleVersion(appVersion, 'install');
      assertUpdateBundleVersion(bundleVersion, 'install');
      const allowSkipGPG = this.isSkipGPGAllowed();
      if (!appVersion || !bundleVersion || (!signature && !allowSkipGPG)) {
        this.options.logger?.error('bundle-install', 'Invalid parameters', {
          appVersion,
          bundleVersion,
          hasSignature: !!signature,
          allowSkipGPG,
        });
        throw createUpdateError({
          code: EUpdateErrorCode.invalidArgument,
          step: 'install',
        });
      }
      const currentAppVersion = this.options.appVersion();
      if (
        !semver.valid(appVersion) ||
        !semver.valid(currentAppVersion) ||
        !semver.eq(appVersion, currentAppVersion)
      ) {
        this.options.logger?.error(
          'bundle-install',
          'Bundle appVersion mismatch',
          {
            appVersion,
            currentAppVersion,
          }
        );
        throw createUpdateError({
          code: EUpdateErrorCode.incompatible,
          step: 'install',
        });
      }
      // Security: Verify bundle directory and integrity before updating store
      const extractDir = this.getBundleExtractDir({ appVersion, bundleVersion });
      if (!fs.existsSync(extractDir)) {
        this.options.logger?.error(
          'bundle-install',
          `Bundle directory not found: ${appVersion}-${bundleVersion}`
        );
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'install',
        });
      }
      const indexHtmlPath = path.join(extractDir, 'build', 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        this.options.logger?.error(
          'bundle-install',
          `Bundle index.html not found: ${indexHtmlPath}`
        );
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'install',
        });
      }
      const metadataFilePath = this.getMetadataFilePath({
        appVersion,
        bundleVersion,
      });
      if (!fs.existsSync(metadataFilePath)) {
        this.options.logger?.error(
          'bundle-install',
          `metadata.json not found in bundle: ${metadataFilePath}`
        );
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'install',
        });
      }
      let verifiedMetadata: unknown;
      if (!allowSkipGPG) {
        verifiedMetadata = await this.verifySignedMetadata(
          {
            appVersion,
            bundleVersion,
            signature: signature!,
          },
          'install'
        );
      }
      throwIfCancelled(controller.signal, 'install');
      if (verifiedMetadata !== undefined) {
        this.verifyAllExtractedFiles(extractDir, verifiedMetadata, 'install');
      } else {
        this.verifyExtractedFiles(extractDir, 'install');
      }
      throwIfCancelled(controller.signal, 'install');

      const isValidStoredBundle = (entry: IInstalledBundle | undefined) => {
        if (readBundleIdentity(entry?.appVersion, entry?.bundleVersion))
          return true;
        this.options.logger?.warn(
          'bundle-install',
          'Discarding invalid stored bundle'
        );
        return false;
      };
      const storedCurrentBundle = this.options.store.getUpdateBundleData();
      const currentUpdateBundleData =
        storedCurrentBundle && isValidStoredBundle(storedCurrentBundle)
          ? storedCurrentBundle
          : undefined;
      const storedFallbacks = this.options.store.getFallbackUpdateBundleData();
      const { retained, evicted } = planFallbackBundles(
        { appVersion, bundleVersion },
        currentUpdateBundleData,
        Array.isArray(storedFallbacks)
          ? storedFallbacks.filter(isValidStoredBundle)
          : []
      );

      this.options.store.setUpdateBundleData({
        appVersion,
        bundleVersion,
        signature: signature ?? '',
      });
      this.options.store.setNativeVersion(currentAppVersion);
      this.options.store.setNativeBuildNumber(this.options.buildNumber());
      this.options.store.setFallbackUpdateBundleData(retained);
      this.options.logger?.info('installBundle', { appVersion, bundleVersion });

      for (const evictedBundle of evicted) {
        try {
          const evictedDir = this.getBundleExtractDir(evictedBundle);
          const descriptor = this.readDiffDescriptor(
            path.join(
              this.getDownloadDirPath(),
              DIFF_DOWNLOAD_DIR_NAME,
              `${bundleDirectoryName(evictedBundle)}.diff.zip`
            )
          );
          if (
            (descriptor && !sameBundleIdentity(descriptor, evictedBundle)) ||
            hasSymlinkOnPathWithinRoot(path.dirname(evictedDir), evictedDir)
          ) {
            continue;
          }
          fs.rmSync(evictedDir, {
            recursive: true,
            force: true,
          });
        } catch (error) {
          this.options.logger?.warn('Failed to remove evicted bundle:', error);
        }
      }
      releaseOperation();
      await this.options.restart();
    } finally {
      releaseOperation();
    }
  }

  async clearDownload() {
    try {
      await this.clearManagedFiles({ downloads: true, extracted: false });
    } catch (error) {
      throw wrapBundleError(error, 'cleanup');
    }
  }

  private cleanupDiffStagingDirs() {
    try {
      const stagingRoot = path.join(
        this.options.userDataDir(),
        'onekey-bundle',
        DIFF_STAGING_DIR_NAME
      );
      if (fs.existsSync(stagingRoot)) {
        fs.rmSync(stagingRoot, {
          recursive: true,
          force: true,
        });
      }
    } catch (error) {
      this.options.logger?.error(
        'Failed to clean up diff staging dirs:',
        error
      );
    }
  }

  private async clearManagedFiles(
    { downloads, extracted }: { downloads: boolean; extracted: boolean },
    onCleared?: () => void
  ) {
    // Publish the barrier before cancellation callbacks can start another run.
    const previousClear = this.cacheClearPromise?.catch(() => undefined);
    const clear = (previousClear ?? Promise.resolve())
      .then(async () => {
        const activeDownloads = [...this.inflightDownloads.values()];
        const verifications = [
          ...this.activeVerifications.values(),
          ...this.activePackageVerifications,
        ];
        const lifecycleOps = [...this.activeLifecycleOperations].filter(
          (op) => op.scope === 'both' || (extracted && op.scope === 'extracted')
        );
        const operations = [
          ...activeDownloads,
          ...verifications,
          ...lifecycleOps,
        ];
        for (const operation of operations) {
          operation.controller.abort();
        }
        await Promise.allSettled(operations.map(({ run }) => run));
        if (downloads) {
          fs.rmSync(this.getDownloadDir(), { recursive: true, force: true });
          this.diffFallbackTargets.clear();
        }
        if (extracted) {
          this.removeBundleExtract();
          this.verifiedBundleSignatures.clear();
        } else {
          this.cleanupDiffStagingDirs();
        }
        onCleared?.();
      })
      .finally(() => {
        if (this.cacheClearPromise === clear)
          this.cacheClearPromise = undefined;
      });
    this.cacheClearPromise = clear;
    return clear;
  }

  async getFallbackUpdateBundleData() {
    return this.options.store.getFallbackUpdateBundleData();
  }

  async setCurrentUpdateBundleData(updateBundleData: IInstalledBundle) {
    try {
      await this.setCurrentUpdateBundleDataInternal(updateBundleData);
    } catch (error) {
      throw wrapBundleError(error, 'install');
    }
  }

  private async setCurrentUpdateBundleDataInternal(
    updateBundleData: IInstalledBundle
  ) {
    while (this.cacheClearPromise) await this.cacheClearPromise;
    const controller = new AbortController();
    let resolveDone!: () => void;
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve;
    });
    const operation = { scope: 'extracted' as const, controller, run: done };
    this.activeLifecycleOperations.add(operation);
    let released = false;
    const releaseOperation = () => {
      if (released) return;
      released = true;
      this.activeLifecycleOperations.delete(operation);
      resolveDone();
    };
    try {
      const { appVersion, bundleVersion, signature } = updateBundleData || {};
      assertUpdateBundleVersion(appVersion, 'install');
      assertUpdateBundleVersion(bundleVersion, 'install');
      const currentAppVersion = this.options.appVersion();
      if (
        !semver.valid(appVersion) ||
        !semver.valid(currentAppVersion) ||
        !semver.eq(appVersion, currentAppVersion)
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.incompatible,
          step: 'install',
        });
      }
      const allowSkipGPG = this.isSkipGPGAllowed();
      if (!allowSkipGPG && !signature) {
        throw createUpdateError({
          code: EUpdateErrorCode.invalidArgument,
          step: 'install',
        });
      }
      const extractDir = this.getBundleExtractDir({ appVersion, bundleVersion });
      if (!fs.existsSync(extractDir)) {
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'install',
        });
      }
      const indexHtmlPath = path.join(extractDir, 'build', 'index.html');
      if (!fs.existsSync(indexHtmlPath)) {
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'install',
        });
      }
      const metadataFilePath = this.getMetadataFilePath({
        appVersion,
        bundleVersion,
      });
      if (!fs.existsSync(metadataFilePath)) {
        throw createUpdateError({
          code: EUpdateErrorCode.packageMissing,
          step: 'install',
        });
      }
      let verifiedMetadata: unknown;
      if (!allowSkipGPG) {
        verifiedMetadata = await this.verifySignedMetadata(
          {
            appVersion,
            bundleVersion,
            signature: signature!,
          },
          'install'
        );
      }
      throwIfCancelled(controller.signal, 'install');
      if (verifiedMetadata !== undefined) {
        this.verifyAllExtractedFiles(extractDir, verifiedMetadata, 'install');
      } else {
        this.verifyExtractedFiles(extractDir, 'install');
      }
      throwIfCancelled(controller.signal, 'install');

      this.options.store.setUpdateBundleData(updateBundleData);
      this.options.store.setNativeVersion(currentAppVersion);
      this.options.store.setNativeBuildNumber(this.options.buildNumber());
      releaseOperation();
      if (appVersion && bundleVersion) {
        await this.options.restart();
      }
    } finally {
      releaseOperation();
    }
  }

  async clearBundleExtract() {
    try {
      await this.clearManagedFiles({ downloads: false, extracted: true });
    } catch (error) {
      throw wrapBundleError(error, 'cleanup');
    }
  }

  private removeBundleExtract() {
    try {
      fs.rmSync(path.join(this.options.userDataDir(), 'onekey-bundle'), {
        recursive: true,
        force: true,
      });
    } catch (error) {
      this.options.logger?.error('Failed to clear bundle extract:', error);
      throw createUpdateError({
        code: EUpdateErrorCode.storageError,
        step: 'cleanup',
      });
    }
  }

  async clearBundle() {
    try {
      await this.clearManagedFiles({ downloads: true, extracted: true });
    } catch (error) {
      throw wrapBundleError(error, 'cleanup');
    }
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        resolve();
      }, 300);
    });
  }

  async resetToBuiltInBundle() {
    try {
      this.options.store.clearUpdateBundleData();
      this.options.logger?.info(
        'resetToBuiltInBundle: cleared update bundle data, app will use built-in bundle on next restart'
      );
    } catch (error) {
      throw wrapBundleError(error, 'cleanup');
    }
  }

  async clearAllJSBundleData() {
    try {
      await this.clearManagedFiles({ downloads: true, extracted: true }, () => {
        this.diffFallbackTargets.clear();
        this.options.store.clearUpdateBundleData();
        this.options.store.setFallbackUpdateBundleData([]);
      });
      return await new Promise<{ success: boolean; message: string }>(
        (resolve) => {
          setTimeout(() => {
            resolve({
              success: true,
              message: 'Successfully cleared all JS bundle data',
            });
          }, 300);
        }
      );
    } catch (error) {
      throw wrapBundleError(error, 'cleanup');
    }
  }
}
