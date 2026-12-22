import crypto from 'node:crypto';
import fs from 'node:fs';
import { readCleartextMessage, readKey } from 'openpgp';

export class SignedMetadataError extends Error {}

export interface ISignedMetadataIdentity {
  fileName?: string;
  appVersion?: string;
  bundleVersion?: string;
}

export async function readSignedMetadataSha256(
  signature: string,
  armoredPublicKey: string,
  expected: ISignedMetadataIdentity = {}
): Promise<string> {
  let json: {
    fileName?: unknown;
    appType?: unknown;
    appVersion?: unknown;
    bundleVersion?: unknown;
    sha256?: unknown;
  };
  try {
    const message = await readCleartextMessage({ cleartextMessage: signature });
    const key = await readKey({ armoredKey: armoredPublicKey });
    const [result] = await message.verify([key]);
    if (!(await result?.verified)) {
      throw new SignedMetadataError('Invalid metadata signature');
    }
    json = JSON.parse(message.getText()) as typeof json;
  } catch {
    throw new SignedMetadataError('Invalid metadata signature');
  }

  if (typeof json?.sha256 !== 'string' || !json.sha256) {
    throw new SignedMetadataError('Invalid signed metadata sha256');
  }
  if (json.fileName !== (expected.fileName ?? 'metadata.json')) {
    throw new SignedMetadataError('Invalid signed metadata fileName');
  }
  if (json.appType !== 'electron') {
    throw new SignedMetadataError('Invalid signed metadata appType');
  }
  if (
    expected.appVersion &&
    String(json.appVersion ?? '') !== expected.appVersion
  ) {
    throw new SignedMetadataError('Signed metadata appVersion mismatch');
  }
  if (
    expected.bundleVersion &&
    String(json.bundleVersion ?? '') !== expected.bundleVersion
  ) {
    throw new SignedMetadataError('Signed metadata bundleVersion mismatch');
  }
  return json.sha256;
}

export const lastSHA256FailureReason = (): string | undefined => undefined;

const classifySHA256Error = (error: unknown): string => {
  const errno = (error as NodeJS.ErrnoException | null)?.code;
  switch (errno) {
    case 'ENOENT':
      return 'FILE_NOT_FOUND';
    case 'EACCES':
    case 'EPERM':
      return 'PERMISSION_DENIED';
    case 'EISDIR':
      return 'IS_DIRECTORY';
    case 'ENOSPC':
      return 'DISK_FULL';
    case 'EMFILE':
    case 'ENFILE':
      return 'TOO_MANY_OPEN_FILES';
    default:
      break;
  }
  if (error instanceof RangeError) {
    // V8 buffer allocation overflow on multi-GB files / heap exhaustion.
    return 'OOM';
  }
  if (errno) return `IO_${errno}`;
  const ctor = (error as { constructor?: { name?: string } } | null)
    ?.constructor?.name;
  return ctor ? `IO_${ctor}` : 'IO_UNKNOWN';
};

function hashFile(filePath: string, algorithm: 'sha256' | 'sha512'): string {
  const hash = crypto.createHash(algorithm);
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
    while (bytesRead > 0) {
      hash.update(buffer.subarray(0, bytesRead));
      bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
    }
    return hash.digest('hex');
  } finally {
    fs.closeSync(fd);
  }
}

export interface ISHA256Result {
  digest: string;
  failureReason?: string;
}

export const calculateBufferSHA256 = (data: Buffer): string =>
  crypto.createHash('sha256').update(data).digest('hex');

export const verifyBufferSha256 = (
  data: Buffer,
  sha256: string,
  log?: Pick<Console, 'info'>
): boolean => {
  const normalizedExpected = (sha256 ?? '').trim().toLowerCase();
  if (!normalizedExpected) {
    return false;
  }
  const actualSha256 = calculateBufferSHA256(data);
  log?.info('bundle-download-verifySha256', normalizedExpected, actualSha256);
  const actualBuf = Buffer.from(actualSha256, 'utf8');
  const expectedBuf = Buffer.from(normalizedExpected, 'utf8');
  return (
    actualBuf.length === expectedBuf.length &&
    crypto.timingSafeEqual(actualBuf, expectedBuf)
  );
};

export const calculateSHA256WithResult = (
  filePath: string,
  options?: { allowEmpty?: boolean }
): ISHA256Result => {
  if (!filePath) {
    return { digest: '', failureReason: 'EMPTY_PATH' };
  }
  try {
    const stat = fs.statSync(filePath);
    if (stat.size === 0 && !options?.allowEmpty) {
      return { digest: '', failureReason: 'FILE_EMPTY' };
    }
    return { digest: hashFile(filePath, 'sha256') };
  } catch (error) {
    return { digest: '', failureReason: classifySHA256Error(error) };
  }
};

export const calculateSHA256 = (
  filePath: string,
  options?: { allowEmpty?: boolean }
) => {
  if (!filePath) {
    return '';
  }
  const stat = fs.statSync(filePath);
  if (stat.size === 0 && !options?.allowEmpty) {
    return '';
  }
  return hashFile(filePath, 'sha256');
};

export const verifySha256 = (
  filePath: string,
  sha256: string,
  log?: Pick<Console, 'info'>,
  options?: { allowEmpty?: boolean }
) => {
  if (!filePath) {
    return false;
  }
  const normalizedExpected = (sha256 ?? '').trim().toLowerCase();
  if (!normalizedExpected) {
    return false;
  }
  const { digest: fileSha256 } = calculateSHA256WithResult(filePath, options);
  if (!fileSha256) {
    return false;
  }
  log?.info('bundle-download-verifySha256', normalizedExpected, fileSha256);
  const actualBuf = Buffer.from(fileSha256, 'utf8');
  const expectedBuf = Buffer.from(normalizedExpected, 'utf8');
  if (
    actualBuf.length !== expectedBuf.length ||
    !crypto.timingSafeEqual(actualBuf, expectedBuf)
  ) {
    return false;
  }
  return true;
};

export const checkFileSha512 = (filePath: string, sha512: string) => {
  try {
    const normalizedExpected = (sha512 ?? '').trim().toLowerCase();
    if (!normalizedExpected) {
      return false;
    }
    const actualBuf = Buffer.from(hashFile(filePath, 'sha512'), 'utf8');
    const expectedBuf = Buffer.from(normalizedExpected, 'utf8');
    return (
      actualBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(actualBuf, expectedBuf)
    );
  } catch {
    return false;
  }
};
