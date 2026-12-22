import fs from 'node:fs';
import { createInflate, inflateSync } from 'node:zlib';

export const BSDIFFZ1_MAGIC = Buffer.from('BSDIFFZ1', 'ascii');
export const BSDIFFZ1_HEADER_BYTES = 32;
export const PATCH_ALGORITHM_BSDIFF_ZLIB_1 = 'bsdiff-zlib-1';

export const MAX_PATCH_FILE_BYTES = 64 * 1024 * 1024;
export const MAX_PATCH_INPUT_BYTES = 128 * 1024 * 1024;
export const MAX_PATCH_OUTPUT_BYTES = 128 * 1024 * 1024;

const STREAM_CHUNK_BYTES = 64 * 1024;
const ZLIB_FEED_SLICE_BYTES = 4 * 1024;
const ZLIB_INFLATE_CHUNK_BYTES = 16 * 1024;

function isVirtualAsarPath(filePath: string): boolean {
  return filePath.replace(/\\/g, '/').includes('.asar/');
}

function openRegularFileSync(
  filePath: string,
  allowAsar: boolean,
  label: string
): { fd: number; size: number } {
  const noFollow =
    allowAsar && isVirtualAsarPath(filePath)
      ? 0
      : (fs.constants.O_NOFOLLOW ?? 0);
  let fd: number;
  try {
    fd = fs.openSync(
      filePath,
      allowAsar && isVirtualAsarPath(filePath)
        ? 'r'
        : fs.constants.O_RDONLY | noFollow
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ELOOP') {
      throw new BsPatchError('security', `${label} file must not be a symlink`);
    }
    throw error;
  }
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new BsPatchError(
        'security',
        `${label} file must be a regular file`
      );
    }
    return { fd, size: stat.size };
  } catch (error) {
    try {
      fs.closeSync(fd);
    } catch {
      // Ignore close failure on error path.
    }
    throw error;
  }
}

function openDestFileNoFollowSync(destFilePath: string): number {
  const flags =
    fs.constants.O_WRONLY |
    fs.constants.O_CREAT |
    fs.constants.O_TRUNC |
    (fs.constants.O_NOFOLLOW ?? 0);
  try {
    return fs.openSync(destFilePath, flags, 0o600);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ELOOP') {
      throw new BsPatchError(
        'security',
        'Destination file must not be a symlink'
      );
    }
    throw error;
  }
}

export type BsPatchErrorKind = 'security' | 'corrupt';

export class BsPatchError extends Error {
  constructor(
    readonly kind: BsPatchErrorKind,
    message: string
  ) {
    super(message);
    this.name = 'BsPatchError';
  }
}

export interface IApplyBsdiffLimits {
  maxPatchBytes?: number;
  maxInputBytes?: number;
  maxOutputBytes?: number;
  expectedNewSize?: number;
}

interface IParsedBsdiffHeader {
  ctrlCompressedLen: number;
  diffCompressedLen: number;
  extraCompressedLen: number;
  newSize: number;
  ctrlStart: number;
  diffStart: number;
  extraStart: number;
  ctrlMaxBytes: number;
}

function readUInt64LEBounded(
  buf: Buffer,
  offset: number,
  maxAllowed: number,
  label: string
): number {
  const value = buf.readBigUInt64LE(offset);
  if (value > BigInt(maxAllowed)) {
    throw new BsPatchError(
      'security',
      `${label} (${value.toString()}) exceeds limit (${maxAllowed})`
    );
  }
  return Number(value);
}

/**
 * Decode Colin Percival 64-bit little-endian sign-magnitude integer.
 * Bit 63 is the sign bit (1 = negative, 0 = non-negative).
 */
function readSignMagnitudeInt64LE(buf: Buffer, offset: number): bigint {
  const raw = buf.readBigUInt64LE(offset);
  const signBit = (raw >> 63n) & 1n;
  const magnitude = raw & 0x7fff_ffff_ffff_ffffn;
  return signBit === 1n ? -magnitude : magnitude;
}

function parseBsdiffHeader(
  headerBuf: Buffer,
  patchTotalLen: number,
  maxPatchBytes: number,
  maxOutputBytes: number,
  expectedNewSize?: number
): IParsedBsdiffHeader {
  if (patchTotalLen > maxPatchBytes) {
    throw new BsPatchError(
      'security',
      `Patch file size (${patchTotalLen}) exceeds limit (${maxPatchBytes})`
    );
  }
  if (patchTotalLen < BSDIFFZ1_HEADER_BYTES || headerBuf.length < BSDIFFZ1_HEADER_BYTES) {
    throw new BsPatchError('corrupt', 'Patch file is shorter than 32-byte header');
  }
  if (!headerBuf.subarray(0, 8).equals(BSDIFFZ1_MAGIC)) {
    throw new BsPatchError('corrupt', 'Invalid BSDIFFZ1 magic header');
  }

  const ctrlCompressedLen = readUInt64LEBounded(
    headerBuf,
    8,
    maxPatchBytes,
    'ctrlCompressedLen'
  );
  const diffCompressedLen = readUInt64LEBounded(
    headerBuf,
    16,
    maxPatchBytes,
    'diffCompressedLen'
  );
  const newSize = readUInt64LEBounded(
    headerBuf,
    24,
    maxOutputBytes,
    'newSize'
  );
  if (expectedNewSize !== undefined && newSize !== expectedNewSize) {
    throw new BsPatchError(
      'corrupt',
      `Patch header newSize (${newSize}) != expected targetSize (${expectedNewSize})`
    );
  }

  const ctrlStart = BSDIFFZ1_HEADER_BYTES;
  const diffStart = ctrlStart + ctrlCompressedLen;
  const extraStart = diffStart + diffCompressedLen;
  if (
    diffStart < ctrlStart ||
    extraStart < diffStart ||
    extraStart > patchTotalLen
  ) {
    throw new BsPatchError('corrupt', 'Patch stream offsets exceed patch size');
  }
  const extraCompressedLen = patchTotalLen - extraStart;
  if (ctrlCompressedLen <= 0 || diffCompressedLen <= 0 || extraCompressedLen <= 0) {
    throw new BsPatchError('corrupt', 'Empty compressed stream in BSDIFFZ1 patch');
  }

  const ctrlMaxBytes = Math.min(maxPatchBytes, (newSize + 16) * 24);
  return {
    ctrlCompressedLen,
    diffCompressedLen,
    extraCompressedLen,
    newSize,
    ctrlStart,
    diffStart,
    extraStart,
    ctrlMaxBytes,
  };
}

function inflateBoundedExact(
  compressed: Buffer,
  maxOutputLength: number,
  label: string
): Buffer {
  if (compressed.length <= 0) {
    throw new BsPatchError('corrupt', `Empty compressed ${label} stream`);
  }
  let result: { buffer: Buffer; engine: { bytesWritten: number } };
  try {
    result = inflateSync(compressed, {
      maxOutputLength: Math.max(1, maxOutputLength),
      info: true,
    }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === 'ERR_BUFFER_TOO_LARGE') {
      throw new BsPatchError(
        'security',
        `Inflated ${label} stream exceeds limit (${maxOutputLength} bytes)`
      );
    }
    throw new BsPatchError(
      'corrupt',
      `Failed to inflate ${label} stream: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
  }
  if (result.buffer.length > maxOutputLength) {
    throw new BsPatchError(
      'security',
      `Inflated ${label} stream exceeds limit (${maxOutputLength} bytes)`
    );
  }
  if (result.engine.bytesWritten !== compressed.length) {
    throw new BsPatchError(
      'corrupt',
      `Unconsumed trailing bytes in ${label} stream (${result.engine.bytesWritten} of ${compressed.length})`
    );
  }
  return result.buffer;
}

class StreamingFileZlibReader {
  private readonly inflate = createInflate({
    chunkSize: ZLIB_INFLATE_CHUNK_BYTES,
  });

  private feedPos = 0;

  private writeInFlight = false;

  private ended = false;

  private currentChunk: Buffer = Buffer.alloc(0);

  private currentOffset = 0;

  private totalInflated = 0;

  private eof = false;

  private closed = false;

  private streamError: Error | null = null;

  constructor(
    private readonly fd: number,
    private readonly start: number,
    private readonly compressedLength: number,
    private readonly maxOutputBytes: number,
    private readonly label: string
  ) {
    // Register error listener immediately so corrupt streams never emit
    // unhandled 'error' events. Do not read or inflate until pulled on demand.
    this.inflate.on('error', (err) => {
      if (!this.streamError) {
        this.streamError = err instanceof Error ? err : new Error(String(err));
      }
    });
  }

  private throwIfStreamError(): void {
    if (this.streamError) {
      this.close();
      throw new BsPatchError(
        'corrupt',
        `Failed to inflate ${this.label} stream: ${this.streamError.message}`
      );
    }
  }

  private async pullInflatedChunk(): Promise<Buffer | null> {
    while (true) {
      this.throwIfStreamError();
      const chunk = this.inflate.read() as Buffer | null;
      if (chunk !== null) {
        return chunk;
      }
      if (this.inflate.readableEnded) {
        return null;
      }
      if (this.closed || this.inflate.destroyed) {
        this.throwIfStreamError();
        return null;
      }
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve();
        };
        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        };
        const cleanup = () => {
          this.inflate.off('readable', finish);
          this.inflate.off('end', finish);
          this.inflate.off('close', finish);
          this.inflate.off('error', fail);
        };
        if (this.streamError) {
          fail(this.streamError);
          return;
        }
        this.inflate.once('readable', finish);
        this.inflate.once('end', finish);
        this.inflate.once('close', finish);
        this.inflate.once('error', fail);

        if (!this.writeInFlight && !this.ended) {
          if (this.feedPos >= this.compressedLength) {
            this.ended = true;
            this.inflate.end();
          } else {
            const toRead = Math.min(
              ZLIB_FEED_SLICE_BYTES,
              this.compressedLength - this.feedPos
            );
            const slice = Buffer.allocUnsafe(toRead);
            let bytesRead = 0;
            try {
              bytesRead = fs.readSync(
                this.fd,
                slice,
                0,
                toRead,
                this.start + this.feedPos
              );
            } catch (readErr) {
              const err =
                readErr instanceof Error ? readErr : new Error(String(readErr));
              this.streamError = err;
              fail(err);
              return;
            }
            if (bytesRead <= 0) {
              const err = new Error('Unexpected EOF reading patch stream');
              this.streamError = err;
              fail(err);
              return;
            }
            this.feedPos += bytesRead;
            this.writeInFlight = true;
            this.inflate.write(slice.subarray(0, bytesRead), (writeErr) => {
              this.writeInFlight = false;
              if (writeErr) {
                if (!this.streamError) {
                  this.streamError =
                    writeErr instanceof Error
                      ? writeErr
                      : new Error(String(writeErr));
                }
                fail(this.streamError);
                return;
              }
              if (
                this.inflate.readableLength === 0 &&
                !this.inflate.readableEnded
              ) {
                finish();
              }
            });
          }
        }
      });
    }
  }

  private async refill(): Promise<boolean> {
    this.throwIfStreamError();
    if (this.eof) return false;
    let chunk: Buffer | null;
    try {
      chunk = await this.pullInflatedChunk();
    } catch (error) {
      this.close();
      const message =
        this.streamError?.message ??
        (error instanceof Error ? error.message : String(error));
      throw new BsPatchError(
        'corrupt',
        `Failed to inflate ${this.label} stream: ${message}`
      );
    }
    this.throwIfStreamError();
    if (chunk === null) {
      this.eof = true;
      if (this.inflate.bytesWritten !== this.compressedLength) {
        this.close();
        throw new BsPatchError(
          'corrupt',
          `Unconsumed trailing bytes in ${this.label} stream (${this.inflate.bytesWritten} of ${this.compressedLength})`
        );
      }
      return false;
    }
    this.totalInflated += chunk.length;
    if (this.totalInflated > this.maxOutputBytes) {
      this.close();
      throw new BsPatchError(
        'security',
        `Inflated ${this.label} stream exceeds limit (${this.maxOutputBytes} bytes)`
      );
    }
    this.currentChunk = chunk;
    this.currentOffset = 0;
    return true;
  }

  async readUpTo(target: Buffer, targetOffset: number, count: number): Promise<number> {
    this.throwIfStreamError();
    let copied = 0;
    while (copied < count) {
      if (this.currentOffset >= this.currentChunk.length) {
        const hasMore = await this.refill();
        if (!hasMore) break;
      }
      const avail = this.currentChunk.length - this.currentOffset;
      const take = Math.min(avail, count - copied);
      this.currentChunk.copy(
        target,
        targetOffset + copied,
        this.currentOffset,
        this.currentOffset + take
      );
      this.currentOffset += take;
      copied += take;
    }
    return copied;
  }

  async readExact(target: Buffer, targetOffset: number, count: number): Promise<void> {
    const read = await this.readUpTo(target, targetOffset, count);
    if (read !== count) {
      throw new BsPatchError('corrupt', `${this.label} stream truncated`);
    }
  }

  async verifyExhausted(): Promise<void> {
    this.throwIfStreamError();
    if (this.currentOffset < this.currentChunk.length) {
      throw new BsPatchError(
        'corrupt',
        `Unconsumed inflated bytes remaining in ${this.label} stream`
      );
    }
    while (!this.eof) {
      const hasMore = await this.refill();
      if (hasMore && this.currentChunk.length > 0) {
        throw new BsPatchError(
          'corrupt',
          `Unconsumed inflated bytes remaining in ${this.label} stream`
        );
      }
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.inflate.destroy();
  }
}

/**
 * In-memory BSDIFFZ1 patch applier (bounded, exact trailing-byte checks).
 */
export function applyBsdiffZ1Patch(
  oldBuf: Buffer,
  patchBuf: Buffer,
  limits?: IApplyBsdiffLimits
): Buffer {
  const maxPatchBytes = limits?.maxPatchBytes ?? MAX_PATCH_FILE_BYTES;
  const maxInputBytes = limits?.maxInputBytes ?? MAX_PATCH_INPUT_BYTES;
  const maxOutputBytes = limits?.maxOutputBytes ?? MAX_PATCH_OUTPUT_BYTES;

  if (oldBuf.length > maxInputBytes) {
    throw new BsPatchError(
      'security',
      `Patch input size (${oldBuf.length}) exceeds limit (${maxInputBytes})`
    );
  }
  const header = parseBsdiffHeader(
    patchBuf,
    patchBuf.length,
    maxPatchBytes,
    maxOutputBytes,
    limits?.expectedNewSize
  );

  const ctrl = inflateBoundedExact(
    patchBuf.subarray(header.ctrlStart, header.diffStart),
    header.ctrlMaxBytes,
    'ctrl'
  );
  if (ctrl.length % 24 !== 0) {
    throw new BsPatchError(
      'corrupt',
      'Control stream length is not a multiple of 24'
    );
  }
  const diff = inflateBoundedExact(
    patchBuf.subarray(header.diffStart, header.extraStart),
    header.newSize,
    'diff'
  );
  const extra = inflateBoundedExact(
    patchBuf.subarray(header.extraStart),
    header.newSize,
    'extra'
  );

  const out = Buffer.allocUnsafe(header.newSize);
  const oldSize = BigInt(oldBuf.length);
  const newSizeBig = BigInt(header.newSize);
  let oldPos = 0n;
  let newPos = 0;
  let ctrlOffset = 0;
  let diffOffset = 0;
  let extraOffset = 0;

  while (ctrlOffset < ctrl.length) {
    const addLenBig = readSignMagnitudeInt64LE(ctrl, ctrlOffset);
    const copyLenBig = readSignMagnitudeInt64LE(ctrl, ctrlOffset + 8);
    const seekDeltaBig = readSignMagnitudeInt64LE(ctrl, ctrlOffset + 16);
    ctrlOffset += 24;

    if (addLenBig < 0n || copyLenBig < 0n) {
      throw new BsPatchError(
        'corrupt',
        'Negative addLen or copyLen in ctrl triple'
      );
    }
    const remainingNew = newSizeBig - BigInt(newPos);
    if (addLenBig > remainingNew) {
      throw new BsPatchError('corrupt', 'addLen exceeds remaining target bytes');
    }
    const addLen = Number(addLenBig);
    if (diffOffset + addLen > diff.length) {
      throw new BsPatchError('corrupt', 'diff stream truncated');
    }
    if (addLen > 0) {
      if (oldPos < 0n || oldPos + addLenBig > oldSize) {
        throw new BsPatchError('corrupt', 'oldPos out of bounds during add');
      }
      const oldIdxBase = Number(oldPos);
      for (let i = 0; i < addLen; i += 1) {
        out[newPos + i] =
          (diff[diffOffset + i]! + oldBuf[oldIdxBase + i]!) & 0xff;
      }
      newPos += addLen;
      diffOffset += addLen;
      oldPos += addLenBig;
    }

    const remainingAfterAdd = newSizeBig - BigInt(newPos);
    if (copyLenBig > remainingAfterAdd) {
      throw new BsPatchError('corrupt', 'copyLen exceeds remaining target bytes');
    }
    const copyLen = Number(copyLenBig);
    if (extraOffset + copyLen > extra.length) {
      throw new BsPatchError('corrupt', 'extra stream truncated');
    }
    if (copyLen > 0) {
      extra.copy(out, newPos, extraOffset, extraOffset + copyLen);
      newPos += copyLen;
      extraOffset += copyLen;
    }

    oldPos += seekDeltaBig;
    if (ctrlOffset < ctrl.length && (oldPos < 0n || oldPos > oldSize)) {
      throw new BsPatchError('corrupt', 'oldPos out of bounds after seek');
    }
  }

  if (
    newPos !== header.newSize ||
    diffOffset !== diff.length ||
    extraOffset !== extra.length
  ) {
    throw new BsPatchError(
      'corrupt',
      'BSDIFFZ1 streams did not terminate at exact expected boundaries'
    );
  }

  return out;
}

/**
 * Constant-memory streaming BSDIFFZ1 file-to-file applier.
 * Streams ctrl/diff/extra through three bounded zlib inflaters and reads/writes
 * source and destination files in 64 KiB chunks so full buffers never reside
 * simultaneously in memory.
 */
function writeAllSync(fd: number, buffer: Buffer, length: number): void {
  let offset = 0;
  while (offset < length) {
    const written = fs.writeSync(fd, buffer, offset, length - offset);
    if (written <= 0) {
      throw new BsPatchError('corrupt', 'Short write while writing patched output');
    }
    offset += written;
  }
}

export async function applyBsdiffZ1PatchToFile(
  oldFilePath: string,
  patchFilePath: string,
  destFilePath: string,
  limits?: IApplyBsdiffLimits
): Promise<number> {
  const maxPatchBytes = limits?.maxPatchBytes ?? MAX_PATCH_FILE_BYTES;
  const maxInputBytes = limits?.maxInputBytes ?? MAX_PATCH_INPUT_BYTES;
  const maxOutputBytes = limits?.maxOutputBytes ?? MAX_PATCH_OUTPUT_BYTES;

  let oldFd: number | null = null;
  let patchFd: number | null = null;
  let destFd: number | null = null;
  let ctrlReader: StreamingFileZlibReader | null = null;
  let diffReader: StreamingFileZlibReader | null = null;
  let extraReader: StreamingFileZlibReader | null = null;
  let completed = false;

  try {
    const oldOpened = openRegularFileSync(oldFilePath, true, 'Patch input');
    oldFd = oldOpened.fd;
    if (oldOpened.size > maxInputBytes) {
      throw new BsPatchError(
        'security',
        `Patch input size (${oldOpened.size}) exceeds limit (${maxInputBytes})`
      );
    }

    const patchOpened = openRegularFileSync(patchFilePath, false, 'Patch');
    patchFd = patchOpened.fd;
    const headerBuf = Buffer.alloc(BSDIFFZ1_HEADER_BYTES);
    const headerRead = fs.readSync(
      patchFd,
      headerBuf,
      0,
      BSDIFFZ1_HEADER_BYTES,
      0
    );
    const header = parseBsdiffHeader(
      headerBuf.subarray(0, headerRead),
      patchOpened.size,
      maxPatchBytes,
      maxOutputBytes,
      limits?.expectedNewSize
    );

    destFd = openDestFileNoFollowSync(destFilePath);
    ctrlReader = new StreamingFileZlibReader(
      patchFd,
      header.ctrlStart,
      header.ctrlCompressedLen,
      header.ctrlMaxBytes,
      'ctrl'
    );
    diffReader = new StreamingFileZlibReader(
      patchFd,
      header.diffStart,
      header.diffCompressedLen,
      header.newSize,
      'diff'
    );
    extraReader = new StreamingFileZlibReader(
      patchFd,
      header.extraStart,
      header.extraCompressedLen,
      header.newSize,
      'extra'
    );
    const tripleBuf = Buffer.alloc(24);
    const oldChunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const diffChunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    const extraChunk = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);

    const oldSize = BigInt(oldOpened.size);
    const newSizeBig = BigInt(header.newSize);
    let oldPos = 0n;
    let newPos = 0;
    let prevSeekPending = false;

    while (true) {
      const tripleRead = await ctrlReader.readUpTo(tripleBuf, 0, 24);
      if (tripleRead === 0) break;
      if (tripleRead !== 24) {
        throw new BsPatchError(
          'corrupt',
          'Control stream length is not a multiple of 24'
        );
      }
      if (prevSeekPending && (oldPos < 0n || oldPos > oldSize)) {
        throw new BsPatchError('corrupt', 'oldPos out of bounds after seek');
      }

      const addLenBig = readSignMagnitudeInt64LE(tripleBuf, 0);
      const copyLenBig = readSignMagnitudeInt64LE(tripleBuf, 8);
      const seekDeltaBig = readSignMagnitudeInt64LE(tripleBuf, 16);

      if (addLenBig < 0n || copyLenBig < 0n) {
        throw new BsPatchError(
          'corrupt',
          'Negative addLen or copyLen in ctrl triple'
        );
      }
      if (addLenBig > newSizeBig - BigInt(newPos)) {
        throw new BsPatchError('corrupt', 'addLen exceeds remaining target bytes');
      }
      let remainingAdd = Number(addLenBig);
      if (remainingAdd > 0) {
        if (oldPos < 0n || oldPos + addLenBig > oldSize) {
          throw new BsPatchError('corrupt', 'oldPos out of bounds during add');
        }
        while (remainingAdd > 0) {
          const step = Math.min(remainingAdd, STREAM_CHUNK_BYTES);
          await diffReader.readExact(diffChunk, 0, step);
          let oldReadTotal = 0;
          while (oldReadTotal < step) {
            const n = fs.readSync(
              oldFd,
              oldChunk,
              oldReadTotal,
              step - oldReadTotal,
              Number(oldPos) + oldReadTotal
            );
            if (n <= 0) {
              throw new BsPatchError('corrupt', 'Unexpected EOF reading base file');
            }
            oldReadTotal += n;
          }
          for (let i = 0; i < step; i += 1) {
            diffChunk[i] = (diffChunk[i]! + oldChunk[i]!) & 0xff;
          }
          writeAllSync(destFd, diffChunk, step);
          oldPos += BigInt(step);
          newPos += step;
          remainingAdd -= step;
        }
      }

      if (copyLenBig > newSizeBig - BigInt(newPos)) {
        throw new BsPatchError('corrupt', 'copyLen exceeds remaining target bytes');
      }
      let remainingCopy = Number(copyLenBig);
      while (remainingCopy > 0) {
        const step = Math.min(remainingCopy, STREAM_CHUNK_BYTES);
        await extraReader.readExact(extraChunk, 0, step);
        writeAllSync(destFd, extraChunk, step);
        newPos += step;
        remainingCopy -= step;
      }

      oldPos += seekDeltaBig;
      prevSeekPending = true;
    }

    await ctrlReader.verifyExhausted();
    await diffReader.verifyExhausted();
    await extraReader.verifyExhausted();

    if (newPos !== header.newSize) {
      throw new BsPatchError(
        'corrupt',
        'BSDIFFZ1 streams did not terminate at exact expected boundaries'
      );
    }
    completed = true;
    return newPos;
  } finally {
    ctrlReader?.close();
    diffReader?.close();
    extraReader?.close();
    if (patchFd !== null) {
      fs.closeSync(patchFd);
    }
    if (oldFd !== null) {
      fs.closeSync(oldFd);
    }
    if (destFd !== null) {
      fs.closeSync(destFd);
    }
    if (!completed && destFd !== null) {
      fs.rmSync(destFilePath, { force: true });
    }
  }
}
