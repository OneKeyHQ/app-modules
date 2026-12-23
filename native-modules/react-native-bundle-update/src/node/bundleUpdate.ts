import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import AdmZip from 'adm-zip';
import semver from 'semver';
import {
  ArchiveSizeError,
  hashArchive,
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
  verifyBufferSha256,
  checkFileSha512,
  readSignedMetadataSha256,
  SignedMetadataError,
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
const MAX_ASC_BYTES = 64 * 1024;
// Match the 2 GiB streaming limit in range-downloader's hashArchive.
const MAX_ARCHIVE_BYTES = 2 * 1024 * 1024 * 1024;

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

const RESERVED_WINDOWS_DEVICE_NAME_RE =
  /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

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
  if (!isSafeRelativePath(relPath)) return false;
  const lower = relPath.toLowerCase();
  return (
    lower !== 'diff-manifest.json' &&
    lower !== PATCHES_DIR_NAME &&
    !lower.startsWith(PATCHES_DIR_NAME + '/')
  );
}

function isSafeRelativePath(relPath: unknown): relPath is string {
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

function isSafePatchRelativePath(relPath: unknown): relPath is string {
  return (
    isSafeRelativePath(relPath) && relPath.startsWith(PATCHES_DIR_NAME + '/')
  );
}

function getVirtualAsarArchivePrefix(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, '/');
  const idx = normalized.indexOf('.asar/');
  if (idx === -1) return null;
  return filePath.slice(0, idx + 5);
}

function isIgnorableAsarFsError(error: unknown): boolean {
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
  targetPath: string,
  builtIn = false
): boolean {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  if (
    resolvedTarget !== resolvedRoot &&
    !resolvedTarget.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    return true;
  }
  // Only the host's built-in build directory may use Electron's virtual ASAR paths.
  const asarArchive = builtIn
    ? getVirtualAsarArchivePrefix(resolvedRoot)
    : null;
  if (asarArchive) {
    try {
      const asarStat = fs.lstatSync(asarArchive, { throwIfNoEntry: false });
      if (!asarStat || asarStat.isSymbolicLink()) {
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
    if (!asarArchive || !isIgnorableAsarFsError(error)) {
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
      if (!asarArchive || !isIgnorableAsarFsError(error)) {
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
    if (!asarArchive || !isIgnorableAsarFsError(error)) {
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

function rejectArchive(step: TUpdateErrorStep): never {
  throw createUpdateError({ code: EUpdateErrorCode.securityRejected, step });
}

function collisionKey(name: string, insensitive: boolean) {
  const normalized = name.normalize('NFC');
  return insensitive ? normalized.toLowerCase().normalize('NFC') : normalized;
}

function assertDisjointPaths(
  entries: Array<{ key: string; directory: boolean }>,
  step: TUpdateErrorStep
) {
  entries.sort((a, b) => comparePathComponents(a.key, b.key));
  for (let i = 1; i < entries.length; i += 1) {
    const prev = entries[i - 1]!;
    const { key } = entries[i]!;
    if (
      key === prev.key ||
      (!prev.directory && key.startsWith(prev.key + '/'))
    ) {
      rejectArchive(step);
    }
  }
}

function validateDestinationPathsDisjoint(
  allPaths: string[],
  step: TUpdateErrorStep,
  caseInsensitive: boolean
) {
  assertDisjointPaths(
    allPaths.map((name) => {
      if (!isSafeRelativeManifestPath(name)) rejectArchive(step);
      return { key: collisionKey(name, caseInsensitive), directory: false };
    }),
    step
  );
}

function mkdirNoFollowSync(root: string, dir: string, step: TUpdateErrorStep) {
  if (hasSymlinkOnPathWithinRoot(root, dir)) rejectArchive(step);
  let current = root;
  for (const part of path.relative(root, dir).split(path.sep)) {
    if (!part) continue;
    current = path.join(current, part);
    const stat = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!stat) fs.mkdirSync(current, { mode: 0o700 });
    else if (!stat.isDirectory()) rejectArchive(step);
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

  // Keep host-owned signatures outside the signed tree. The digest separates
  // replacement releases until the new staging directory has been promoted.
  private fullAscPath(
    extractDir: string,
    metadata: Buffer,
    step: TUpdateErrorStep
  ) {
    const root = path.dirname(extractDir);
    const file = path.join(
      root,
      '.asc',
      path.basename(extractDir),
      calculateBufferSHA256(metadata) + '.asc'
    );
    if (hasSymlinkOnPathWithinRoot(root, file)) rejectArchive(step);
    return file;
  }

  private persistFullAsc(
    extractDir: string,
    metadata: Buffer,
    signature: string
  ) {
    const step = 'verifyASC';
    if (Buffer.byteLength(signature) > MAX_ASC_BYTES) rejectArchive(step);
    const file = this.fullAscPath(extractDir, metadata, step);
    const dir = path.dirname(file);
    const temp = path.join(dir, crypto.randomUUID() + '.tmp');
    let created = false;
    try {
      mkdirNoFollowSync(path.dirname(extractDir), dir, step);
      const fd = fs.openSync(temp, 'wx', 0o600);
      created = true;
      try {
        fs.writeFileSync(fd, signature, 'utf8');
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temp, file);
    } catch (error) {
      if (created) {
        try {
          fs.rmSync(temp, { force: true });
        } catch {
          // Preserve the publication failure.
        }
      }
      if (
        getUpdateError(error, step).code === EUpdateErrorCode.securityRejected
      )
        throw error;
      throw createUpdateError({ code: EUpdateErrorCode.storageError, step });
    }
  }

  private removeFullAsc(extractDir: string) {
    const root = path.dirname(extractDir);
    const dir = path.join(root, '.asc', path.basename(extractDir));
    if (!hasSymlinkOnPathWithinRoot(root, dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  private async verifySignedMetadata(
    { appVersion, bundleVersion, signature }: IInstalledBundle,
    step: TUpdateErrorStep,
    metadata?: Buffer
  ) {
    try {
      const metadataFilePath = this.getMetadataFilePath({
        appVersion,
        bundleVersion,
      });
      const hash = await this.readMetadataFileSha256(signature, {
        appVersion,
        bundleVersion,
      });
      const bytes = metadata ?? this.readControlFile(metadataFilePath, step);
      if (!verifyBufferSha256(bytes, hash)) {
        throw new SignedMetadataError('Invalid metadata hash');
      }
      return bytes;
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
      const tmpPath = `${metaPath}.tmp`;
      fs.mkdirSync(path.dirname(metaPath), { recursive: true });
      fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf8');
      fs.renameSync(tmpPath, metaPath);
    } catch {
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
    if (hasSymlinkOnPathWithinRoot(path.dirname(stagingRoot), stagingRoot)) {
      throw createUpdateError({
        code: EUpdateErrorCode.securityRejected,
        step: 'verifyASC',
      });
    }
    if (!fs.existsSync(stagingRoot)) {
      fs.mkdirSync(stagingRoot, { recursive: true, mode: 0o700 });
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
  ): Promise<number> {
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
    return actual.size;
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
      this.assertControlFilePath(path.join(extractDir, 'metadata.json'), step);
      let verifiedBytes: Buffer | undefined;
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
        verifiedBytes = await this.verifySignedMetadata(
          { appVersion, bundleVersion, signature: effectiveSignature },
          step
        );
      }
      throwIfCancelled(signal, step);
      this.verifyExtractedFiles(extractDir, step, verifiedBytes);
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

  private validateAndGetZipEntries(
    filePath: string,
    verifiedSize: number,
    expectedSha256: string,
    stagingDir: string,
    step: TUpdateErrorStep
  ) {
    this.assertManagedArchive(filePath, step);
    // AdmZip consumes the entire archive. Bind this exact snapshot to the
    // release digest, including when the download path changed after hashing.
    const bytes = this.readBoundedFile(
      filePath,
      step,
      MAX_ARCHIVE_BYTES,
      verifiedSize
    );
    if (!verifyBufferSha256(bytes, expectedSha256)) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
    let raw: AdmZip.IZipEntry[];
    try {
      const zip = new AdmZip(bytes);
      if (zip.getEntryCount() > MAX_BUNDLE_ENTRY_COUNT) rejectArchive(step);
      raw = zip.getEntries();
    } catch (error) {
      if (getUpdateError(error, step).code !== EUpdateErrorCode.unknown) {
        throw error;
      }
      if (error instanceof Error && error.message.includes('Duplicate entry')) {
        rejectArchive(step);
      }
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }

    fs.mkdirSync(stagingDir, { mode: 0o700 });
    const insensitive = isCaseInsensitiveStagingDir(stagingDir);
    // A case-sensitive volume can carry a distinct upper-case resource,
    // but only the exact root metadata.json is a control file.
    const hasMetadata = raw.some(
      (entry) =>
        !entry.isDirectory &&
        entry.entryName.replace(/^\.\//, '') === 'metadata.json'
    );
    const entries = new Map<string, AdmZip.IZipEntry>();
    const paths: Array<{ key: string; directory: boolean }> = [];
    const ranges: Array<{ start: number; end: number }> = [];
    let totalSize = 0;
    for (const entry of raw) {
      const name = entry.entryName.replace(/^\.\//, '').replace(/\/$/, '');
      if (!isSafeRelativePath(name)) rejectArchive(step);
      const root = name.split('/')[0]!;
      const lower = root.toLowerCase();
      if (
        (lower === PATCHES_DIR_NAME &&
          (root !== lower || (root === name && !entry.isDirectory))) ||
        (lower === 'diff-manifest.json' &&
          (name !== lower || entry.isDirectory)) ||
        (lower === 'metadata.json' &&
          (entry.isDirectory ||
            root !== name ||
            (root !== lower && (insensitive || !hasMetadata))))
      ) {
        rejectArchive(step);
      }

      const { header } = entry;
      const type = (header.attr >>> 16) & 0o170000;
      const { size, compressedSize, method, flags, offset } = header;
      totalSize += size;
      if (
        (type !== 0 && type !== (entry.isDirectory ? 0o040000 : 0o100000)) ||
        (flags & 1) !== 0 ||
        (method !== 0 && method !== 8) ||
        !Number.isSafeInteger(size) ||
        size < 0 ||
        !Number.isSafeInteger(compressedSize) ||
        compressedSize < 0 ||
        compressedSize > MAX_BUNDLE_UNCOMPRESSED_BYTES ||
        totalSize > MAX_BUNDLE_UNCOMPRESSED_BYTES ||
        (entry.isDirectory && (size !== 0 || compressedSize !== 0)) ||
        (method === 0 && size !== compressedSize)
      ) {
        rejectArchive(step);
      }

      // adm-zip resolves the local data offset when reading the compressed extent.
      try {
        entry.getCompressedData();
      } catch {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
      const start = header.realDataOffset;
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(start) ||
        start <= offset ||
        start + compressedSize > verifiedSize
      ) {
        rejectArchive(step);
      }
      ranges.push({ start: offset, end: start + compressedSize });
      paths.push({
        key: collisionKey(name, insensitive),
        directory: entry.isDirectory,
      });
      entries.set(name, entry);
    }
    ranges.sort((a, b) => a.start - b.start);
    for (let i = 1; i < ranges.length; i += 1) {
      if (ranges[i]!.start < ranges[i - 1]!.end) rejectArchive(step);
    }
    assertDisjointPaths(paths, step);
    return entries;
  }

  private readZipEntry(entry: AdmZip.IZipEntry, step: TUpdateErrorStep) {
    // adm-zip bounds DEFLATE by the declared size and checks the CRC.
    // An empty compressed payload returns early without a CRC check.
    let data: Buffer;
    try {
      data = entry.getData();
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') {
        rejectArchive(step);
      }
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
    if (data.length > entry.header.size) rejectArchive(step);
    if (
      data.length !== entry.header.size ||
      (!entry.header.compressedSize &&
        (entry.header.method !== 0 || entry.header.crc !== 0))
    ) {
      throw createUpdateError({ code: EUpdateErrorCode.integrityFailed, step });
    }
    return data;
  }

  private extractValidatedZipEntries(
    entries: Map<string, AdmZip.IZipEntry>,
    stagingDir: string,
    step: TUpdateErrorStep,
    signal?: AbortSignal
  ) {
    for (const [name, entry] of entries) {
      throwIfCancelled(signal, step);
      const dest = path.resolve(stagingDir, name);
      mkdirNoFollowSync(
        stagingDir,
        entry.isDirectory ? dest : path.dirname(dest),
        step
      );
      if (entry.isDirectory) continue;
      const data = this.readZipEntry(entry, step);
      const flags =
        fs.constants.O_WRONLY |
        fs.constants.O_CREAT |
        fs.constants.O_EXCL |
        (fs.constants.O_NOFOLLOW ?? 0);
      try {
        const fd = fs.openSync(dest, flags, 0o600);
        try {
          fs.writeFileSync(fd, data);
        } finally {
          fs.closeSync(fd);
        }
      } catch (error) {
        const code = (error as NodeJS.ErrnoException)?.code;
        if (code === 'ELOOP' || code === 'EEXIST') rejectArchive(step);
        throw error;
      }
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
      if (!isSafeRelativePath(candidateRelPath)) {
        return null;
      }
      const resolvedRoot = path.resolve(rootDir);
      const candidatePath = path.resolve(resolvedRoot, candidateRelPath);
      if (!candidatePath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return null;
      }
      if (
        hasSymlinkOnPathWithinRoot(
          resolvedRoot,
          candidatePath,
          fromBuiltin && resolvedRoot === resolvedBuiltInDir
        )
      ) {
        return null;
      }
      const stat = fs.statSync(candidatePath, { throwIfNoEntry: false });
      if (!stat?.isFile()) return null;
      // Verify SHA-512 match BEFORE enforcing the remaining byte budget so
      // an oversized unmatched candidate in an earlier directory is skipped
      // instead of blocking a smaller matching file in a later candidate.
      const digestT0 = BundleDiffPerfTelemetry.nowNs();
      const matchedHash = checkFileSha512(candidatePath, expectedSha512);
      telemetry?.addDigest(digestT0);
      if (!matchedHash) {
        return null;
      }
      if (stat.size > remainingBytes) {
        throw createUpdateError({
          code: EUpdateErrorCode.securityRejected,
          step: 'verifyASC',
        });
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
      ];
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
      if (!isSafeRelativePath(candidateRelPath)) {
        return null;
      }
      const resolvedRoot = path.resolve(rootDir);
      const candidatePath = path.resolve(resolvedRoot, candidateRelPath);
      if (!candidatePath.startsWith(`${resolvedRoot}${path.sep}`)) {
        return null;
      }
      if (
        hasSymlinkOnPathWithinRoot(
          resolvedRoot,
          candidatePath,
          fromBuiltin && resolvedRoot === resolvedBuiltInDir
        )
      ) {
        return null;
      }
      const stat = fs.statSync(candidatePath, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size !== expectedBaseSize) {
        return null;
      }
      const digestT0 = BundleDiffPerfTelemetry.nowNs();
      const matchedHash = verifySha256(candidatePath, expectedBaseSha256);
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
      ];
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
    let entries: Map<string, AdmZip.IZipEntry>;
    try {
      const size = await this.verifyArchiveSha256(
        diffZipPath,
        diffSha256,
        'verifyASC',
        signal
      );
      entries = this.validateAndGetZipEntries(
        diffZipPath,
        size,
        diffSha256,
        stagingDir,
        'verifyASC'
      );
    } finally {
      telemetry?.addZipVerify(zipVerifyT0);
    }
    const diffManifestEntry = entries.get('diff-manifest.json');
    const metadataEntry = entries.get('metadata.json');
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
      this.extractValidatedZipEntries(entries, stagingDir, 'verifyASC', signal);
    } finally {
      telemetry?.addUnzip(unzipT0);
    }
    throwIfAborted();

    const manifestT0 = BundleDiffPerfTelemetry.nowNs();
    const diffManifestPath = path.join(stagingDir, 'diff-manifest.json');
    const metadataPath = path.join(stagingDir, 'metadata.json');
    const manifestBuf = this.readControlFile(diffManifestPath, 'verifyASC');
    const metadataBuf = this.readControlFile(metadataPath, 'verifyASC');
    if (!allowSkipGPG) {
      if (
        !verifyBufferSha256(manifestBuf, signedDiffManifestSha256) ||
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
      manifestBuf.toString('utf8')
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

    const targetMetadata = JSON.parse(metadataBuf.toString('utf8')) as Record<
      string,
      string
    >;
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
        const installed = this.readControlFile(
          path.join(extractDir, 'metadata.json'),
          'verifyASC'
        );
        if (
          !allowSkipGPG &&
          !verifyBufferSha256(installed, signedMetadataSha256)
        ) {
          const error = createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
            step: 'verifyASC',
          });
          diffGpgErrors.add(error);
          throw error;
        }
        this.verifyExtractedFiles(extractDir, 'verifyASC', installed);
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
          if (!isSafeRelativePath(hint)) {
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
          if (!isSafeRelativePath(hint)) {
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
      isCaseInsensitiveStagingDir(stagingDir)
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
        if (!fs.existsSync(filePath)) {
          throw createUpdateError({
            code: EUpdateErrorCode.integrityFailed,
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
        const stat = fs.statSync(filePath);
        totalReconstructedBytes += stat.size;
        if (totalReconstructedBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
          throw createUpdateError({
            code: EUpdateErrorCode.securityRejected,
            step: 'verifyASC',
          });
        }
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
    const size = await this.verifyArchiveSha256(
      downloadedFile,
      sha256,
      step,
      signal
    );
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
    const verifyMetadata = (data: Buffer) => {
      if (
        signedMetadataSha256 &&
        !verifyBufferSha256(data, signedMetadataSha256)
      ) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
    };
    const verifyTree = (dir: string) => {
      const bytes = this.readControlFile(path.join(dir, 'metadata.json'), step);
      verifyMetadata(bytes);
      this.verifyExtractedFiles(dir, step, bytes);
      throwIfCancelled(signal, step);
      if (!allowSkipGPG && signature) {
        this.persistFullAsc(extractDir, bytes, signature);
      }
    };
    if (isInstalled && exists) {
      verifyTree(extractDir);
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
      const entries = this.validateAndGetZipEntries(
        downloadedFile,
        size,
        sha256,
        stagingDir,
        step
      );
      const metadataEntry = entries.get('metadata.json');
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
      if (!allowSkipGPG) {
        verifyMetadata(this.readZipEntry(metadataEntry, step));
      }
      this.extractValidatedZipEntries(entries, stagingDir, step, signal);
      verifyTree(stagingDir);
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

  private assertControlFilePath(
    metadataPath: string,
    step: TUpdateErrorStep,
    limit = MAX_CONTROL_JSON_BYTES
  ) {
    const extractDir = path.dirname(metadataPath);
    const stat = fs.lstatSync(metadataPath, { throwIfNoEntry: false });
    if (!stat) {
      throw createUpdateError({ code: EUpdateErrorCode.packageMissing, step });
    }
    if (
      fs.lstatSync(extractDir).isSymbolicLink() ||
      !stat.isFile() ||
      stat.size > limit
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

  private readControlFile(
    file: string,
    step: TUpdateErrorStep,
    limit = MAX_CONTROL_JSON_BYTES
  ): Buffer {
    this.assertControlFilePath(file, step, limit);
    return this.readBoundedFile(file, step, limit);
  }

  private readBoundedFile(
    file: string,
    step: TUpdateErrorStep,
    limit: number,
    expectedSize?: number
  ): Buffer {
    const fd = fs.openSync(
      file,
      fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0)
    );
    try {
      const stat = fs.fstatSync(fd);
      if (!stat.isFile() || stat.size > limit) {
        rejectArchive(step);
      }
      // A changed size within the budget is corruption, eligible for full fallback.
      if (expectedSize !== undefined && stat.size !== expectedSize) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const read = fs.readSync(
          fd,
          bytes,
          offset,
          bytes.length - offset,
          null
        );
        if (!read) break;
        offset += read;
      }
      const finalSize = fs.fstatSync(fd).size;
      if (finalSize > limit) rejectArchive(step);
      if (!offset || offset !== bytes.length || finalSize !== offset) {
        throw createUpdateError({
          code: EUpdateErrorCode.integrityFailed,
          step,
        });
      }
      return bytes;
    } finally {
      fs.closeSync(fd);
    }
  }

  private verifyExtractedFiles(
    extractDir: string,
    step: TUpdateErrorStep,
    bytes = this.readControlFile(path.join(extractDir, 'metadata.json'), step)
  ) {
    const metadata: unknown = JSON.parse(bytes.toString('utf8'));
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
    const auxiliarySuffixes = [
      '.partial.progress.json.tmp',
      '.partial.progress.json',
      '.partial',
    ];
    if (isDiff) auxiliarySuffixes.push('.meta.json.tmp', '.meta.json');
    const suffix = auxiliarySuffixes.find((candidate) =>
      name.endsWith(candidate)
    );
    const archiveName = suffix ? name.slice(0, -suffix.length) : name;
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
              this.removeFullAsc(dirPath);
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
    this.assertControlFilePath(metadataFilePath, 'verifyPackage');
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
    let metadata: Buffer | undefined;
    if (!effectiveSignature && !this.isSkipGPGAllowed()) {
      metadata = this.readControlFile(metadataFilePath, 'verifyPackage');
      const file = this.fullAscPath(extractDir, metadata, 'verifyPackage');
      if (fs.lstatSync(file, { throwIfNoEntry: false })) {
        effectiveSignature = this.readControlFile(
          file,
          'verifyPackage',
          MAX_ASC_BYTES
        ).toString('utf8');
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
    let verifiedBytes: Buffer | undefined;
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
      verifiedBytes = await this.verifySignedMetadata(
        { appVersion, bundleVersion, signature: effectiveSignature },
        'verifyPackage',
        metadata
      );
    }
    this.verifyExtractedFiles(extractDir, 'verifyPackage', verifiedBytes);
  }

  async installBundle(params: IUpdateOperationParams) {
    try {
      await this.installBundleInternal(params);
    } catch (error) {
      throw wrapBundleError(error, 'install');
    }
  }

  private async installBundleInternal(params: IUpdateOperationParams) {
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
    if (!semver.eq(appVersion, this.options.appVersion())) {
      this.options.logger?.error(
        'bundle-install',
        'Bundle appVersion mismatch',
        {
          appVersion,
          currentAppVersion: this.options.appVersion(),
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
    let verifiedBytes: Buffer | undefined;
    if (!allowSkipGPG) {
      verifiedBytes = await this.verifySignedMetadata(
        {
          appVersion,
          bundleVersion,
          signature: signature!,
        },
        'install'
      );
    }
    this.verifyExtractedFiles(extractDir, 'install', verifiedBytes);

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
    this.options.store.setNativeVersion(this.options.appVersion());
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
        this.removeFullAsc(evictedDir);
      } catch (error) {
        this.options.logger?.warn('Failed to remove evicted bundle:', error);
      }
    }
    await this.options.restart();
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
        const operations = [...activeDownloads, ...verifications];
        for (const operation of operations) {
          operation.controller.abort();
        }
        if (operations.length) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          try {
            await Promise.race([
              Promise.allSettled(operations.map(({ run }) => run)),
              new Promise<never>((_, reject) => {
                timer = setTimeout(
                  () =>
                    reject(
                      createUpdateError({
                        code: EUpdateErrorCode.timeout,
                        step: 'cleanup',
                      })
                    ),
                  65_000
                );
              }),
            ]);
          } finally {
            clearTimeout(timer);
          }
        }
        if (downloads) {
          fs.rmSync(this.getDownloadDir(), { recursive: true, force: true });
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
    const { appVersion, bundleVersion, signature } = updateBundleData || {};
    assertUpdateBundleVersion(appVersion, 'install');
    assertUpdateBundleVersion(bundleVersion, 'install');
    if (
      !semver.valid(appVersion) ||
      !semver.eq(appVersion, this.options.appVersion())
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
    let verifiedBytes: Buffer | undefined;
    if (!allowSkipGPG) {
      verifiedBytes = await this.verifySignedMetadata(
        {
          appVersion,
          bundleVersion,
          signature: signature!,
        },
        'install'
      );
    }
    this.verifyExtractedFiles(extractDir, 'install', verifiedBytes);

    this.options.store.setUpdateBundleData(updateBundleData);
    this.options.store.setNativeVersion(this.options.appVersion());
    this.options.store.setNativeBuildNumber(this.options.buildNumber());
    if (appVersion && bundleVersion) {
      await this.options.restart();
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
