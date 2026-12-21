package com.margelo.nitro.reactnativebundleupdate

import java.io.BufferedOutputStream
import java.io.Closeable
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.util.zip.DataFormatException
import java.util.zip.Inflater

internal object BundleBsPatch {
    private val MAGIC = byteArrayOf('B'.code.toByte(), 'S'.code.toByte(), 'D'.code.toByte(), 'I'.code.toByte(), 'F'.code.toByte(), 'F'.code.toByte(), 'Z'.code.toByte(), '1'.code.toByte())
    const val HEADER_BYTES = 32
    const val PATCH_ALGORITHM = "bsdiff-zlib-1"

    const val MAX_PATCH_FILE_BYTES = 64 * 1024 * 1024
    const val MAX_PATCH_INPUT_BYTES = 128 * 1024 * 1024
    const val MAX_PATCH_OUTPUT_BYTES = 128 * 1024 * 1024
    private const val STREAM_CHUNK_BYTES = 64 * 1024

    private data class ParsedHeader(
        val ctrlCompressedLen: Int,
        val diffCompressedLen: Int,
        val extraCompressedLen: Int,
        val newSize: Int,
        val ctrlStart: Int,
        val diffStart: Int,
        val extraStart: Int,
        val ctrlMaxBytes: Int,
    )

    private interface CompressedSliceSource {
        fun readChunk(offset: Int, buffer: ByteArray, maxLength: Int): Int
    }

    private class MemorySliceSource(private val bytes: ByteArray) : CompressedSliceSource {
        override fun readChunk(offset: Int, buffer: ByteArray, maxLength: Int): Int {
            val avail = bytes.size - offset
            if (avail <= 0) return 0
            val count = minOf(avail, maxLength)
            System.arraycopy(bytes, offset, buffer, 0, count)
            return count
        }
    }

    private class RandomAccessSliceSource(private val raf: RandomAccessFile) : CompressedSliceSource {
        override fun readChunk(offset: Int, buffer: ByteArray, maxLength: Int): Int {
            raf.seek(offset.toLong())
            return raf.read(buffer, 0, maxLength).coerceAtLeast(0)
        }
    }

    private class StreamingZlibReader(
        private val source: CompressedSliceSource,
        start: Int,
        length: Int,
        private val maxOutputBytes: Int,
        private val label: String,
    ) : Closeable {
        private val inflater = Inflater(false)
        private val sliceEnd = start + length
        private var nextReadOffset = start

        private val inBuf = ByteArray(STREAM_CHUNK_BYTES)
        private val outBuf = ByteArray(STREAM_CHUNK_BYTES)
        private var outPos = 0
        private var outLen = 0
        private var totalInflated = 0

        init {
            if (length <= 0) {
                inflater.end()
                throw BundleDiffReconstructionException.FallbackRequired("empty zlib $label stream")
            }
        }

        private fun refillOut(): Boolean {
            if (inflater.finished()) return false
            outPos = 0
            outLen = 0
            while (outLen == 0 && !inflater.finished()) {
                if (inflater.needsInput()) {
                    val remainingSlice = sliceEnd - nextReadOffset
                    if (remainingSlice <= 0) {
                        throw BundleDiffReconstructionException.FallbackRequired("truncated zlib $label stream")
                    }
                    val toRead = minOf(inBuf.size, remainingSlice)
                    val n = source.readChunk(nextReadOffset, inBuf, toRead)
                    if (n <= 0) {
                        throw BundleDiffReconstructionException.FallbackRequired("unexpected EOF reading $label stream")
                    }
                    nextReadOffset += n
                    inflater.setInput(inBuf, 0, n)
                }
                val produced = try {
                    inflater.inflate(outBuf)
                } catch (e: DataFormatException) {
                    throw BundleDiffReconstructionException.FallbackRequired("corrupt zlib $label stream: ${e.message}")
                }
                if (produced > 0) {
                    if (produced > maxOutputBytes - totalInflated) {
                        throw BundleDiffReconstructionException.SecurityRejected(
                            "inflated $label stream exceeds limit ($maxOutputBytes bytes)",
                        )
                    }
                    totalInflated += produced
                    outLen = produced
                } else if (inflater.needsDictionary()) {
                    throw BundleDiffReconstructionException.FallbackRequired("zlib $label stream requires dictionary")
                }
            }
            if (inflater.finished()) {
                if (inflater.remaining != 0 || nextReadOffset < sliceEnd) {
                    throw BundleDiffReconstructionException.FallbackRequired(
                        "unconsumed trailing bytes in zlib $label stream",
                    )
                }
            }
            return outLen > 0
        }

        fun readUpTo(dest: ByteArray, destOffset: Int, count: Int): Int {
            var copied = 0
            while (copied < count) {
                if (outPos >= outLen) {
                    if (!refillOut()) break
                }
                val avail = outLen - outPos
                val take = minOf(avail, count - copied)
                System.arraycopy(outBuf, outPos, dest, destOffset + copied, take)
                outPos += take
                copied += take
            }
            return copied
        }

        fun readExact(dest: ByteArray, destOffset: Int, count: Int) {
            val n = readUpTo(dest, destOffset, count)
            if (n != count) {
                throw BundleDiffReconstructionException.FallbackRequired("$label stream truncated")
            }
        }

        fun verifyExhausted() {
            if (outPos < outLen) {
                throw BundleDiffReconstructionException.FallbackRequired("unconsumed inflated bytes in $label stream")
            }
            while (!inflater.finished()) {
                if (refillOut()) {
                    throw BundleDiffReconstructionException.FallbackRequired("unconsumed inflated bytes in $label stream")
                }
            }
            if (inflater.remaining != 0 || nextReadOffset < sliceEnd) {
                throw BundleDiffReconstructionException.FallbackRequired("unconsumed trailing bytes in zlib $label stream")
            }
        }

        override fun close() {
            inflater.end()
        }
    }

    /**
     * Streaming in-memory patch application: never inflates ctrl/diff/extra simultaneously.
     */
    fun apply(
        oldBytes: ByteArray,
        patchBytes: ByteArray,
        maxPatchBytes: Int = MAX_PATCH_FILE_BYTES,
        maxInputBytes: Int = MAX_PATCH_INPUT_BYTES,
        maxOutputBytes: Int = MAX_PATCH_OUTPUT_BYTES,
        expectedNewSize: Int? = null,
    ): ByteArray {
        if (oldBytes.size > maxInputBytes) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "patch input size (${oldBytes.size}) exceeds limit ($maxInputBytes)",
            )
        }
        val header = parseHeader(patchBytes, patchBytes.size, maxPatchBytes, maxOutputBytes, expectedNewSize)
        val out = ByteArray(header.newSize)
        applyStreaming(
            header = header,
            oldSize = oldBytes.size.toLong(),
            patchSource = MemorySliceSource(patchBytes),
            readOld = { offset, dest, count ->
                System.arraycopy(oldBytes, offset, dest, 0, count)
            },
            writeOut = { outOffset, src, count ->
                System.arraycopy(src, 0, out, outOffset, count)
            },
        )
        return out
    }

    /**
     * Constant-memory streaming file-to-file patch application (~512 KiB peak heap).
     */
    fun applyToFile(
        oldFile: File,
        patchFile: File,
        destFile: File,
        maxPatchBytes: Int = MAX_PATCH_FILE_BYTES,
        maxInputBytes: Int = MAX_PATCH_INPUT_BYTES,
        maxOutputBytes: Int = MAX_PATCH_OUTPUT_BYTES,
        expectedNewSize: Int? = null,
    ): Int {
        val oldSize = oldFile.length()
        if (oldSize > maxInputBytes.toLong()) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "patch input size ($oldSize) exceeds limit ($maxInputBytes)",
            )
        }
        val patchSize = patchFile.length()
        if (patchSize > maxPatchBytes.toLong()) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "patch file size ($patchSize) exceeds limit ($maxPatchBytes)",
            )
        }
        if (patchSize < HEADER_BYTES.toLong()) {
            throw BundleDiffReconstructionException.FallbackRequired("patch shorter than 32-byte header")
        }

        RandomAccessFile(oldFile, "r").use { oldRaf ->
            RandomAccessFile(patchFile, "r").use { patchRaf ->
                val headerBytes = ByteArray(HEADER_BYTES)
                patchRaf.readFully(headerBytes)
                val header = parseHeader(headerBytes, patchSize.toInt(), maxPatchBytes, maxOutputBytes, expectedNewSize)
                var succeeded = false
                try {
                    BufferedOutputStream(FileOutputStream(destFile), STREAM_CHUNK_BYTES).use { outStream ->
                        applyStreaming(
                            header = header,
                            oldSize = oldSize,
                            patchSource = RandomAccessSliceSource(patchRaf),
                            readOld = { offset, dest, count ->
                                oldRaf.seek(offset.toLong())
                                oldRaf.readFully(dest, 0, count)
                            },
                            writeOut = { _, src, count ->
                                outStream.write(src, 0, count)
                            },
                        )
                    }
                    succeeded = true
                    return header.newSize
                } finally {
                    if (!succeeded && destFile.exists()) {
                        destFile.delete()
                    }
                }
            }
        }
    }

    private fun applyStreaming(
        header: ParsedHeader,
        oldSize: Long,
        patchSource: CompressedSliceSource,
        readOld: (offset: Int, dest: ByteArray, count: Int) -> Unit,
        writeOut: (outOffset: Int, src: ByteArray, count: Int) -> Unit,
    ) {
        StreamingZlibReader(patchSource, header.ctrlStart, header.ctrlCompressedLen, header.ctrlMaxBytes, "ctrl").use { ctrlReader ->
            StreamingZlibReader(patchSource, header.diffStart, header.diffCompressedLen, header.newSize, "diff").use { diffReader ->
                StreamingZlibReader(patchSource, header.extraStart, header.extraCompressedLen, header.newSize, "extra").use { extraReader ->
                    val tripleBuf = ByteArray(24)
                    val oldChunk = ByteArray(STREAM_CHUNK_BYTES)
                    val diffChunk = ByteArray(STREAM_CHUNK_BYTES)
                    val extraChunk = ByteArray(STREAM_CHUNK_BYTES)

                    val newSizeLong = header.newSize.toLong()
                    var oldPos = 0L
                    var newPos = 0
                    var prevSeekPending = false

                    while (true) {
                        val tripleRead = ctrlReader.readUpTo(tripleBuf, 0, 24)
                        if (tripleRead == 0) break
                        if (tripleRead != 24) {
                            throw BundleDiffReconstructionException.FallbackRequired("ctrl stream length not a multiple of 24")
                        }
                        if (prevSeekPending && (oldPos < 0L || oldPos > oldSize)) {
                            throw BundleDiffReconstructionException.FallbackRequired("oldPos out of bounds after seek")
                        }

                        val addLenLong = readSignMagnitudeInt64LE(tripleBuf, 0)
                        val copyLenLong = readSignMagnitudeInt64LE(tripleBuf, 8)
                        val seekDeltaLong = readSignMagnitudeInt64LE(tripleBuf, 16)

                        if (addLenLong < 0L || copyLenLong < 0L) {
                            throw BundleDiffReconstructionException.FallbackRequired("negative addLen or copyLen in ctrl triple")
                        }
                        if (addLenLong > newSizeLong - newPos.toLong()) {
                            throw BundleDiffReconstructionException.FallbackRequired("addLen exceeds remaining target bytes")
                        }
                        var remainingAdd = addLenLong.toInt()
                        if (remainingAdd > 0) {
                            if (oldPos < 0L || addLenLong > oldSize - oldPos) {
                                throw BundleDiffReconstructionException.FallbackRequired("oldPos out of bounds during add")
                            }
                            while (remainingAdd > 0) {
                                val step = minOf(remainingAdd, STREAM_CHUNK_BYTES)
                                diffReader.readExact(diffChunk, 0, step)
                                readOld(oldPos.toInt(), oldChunk, step)
                                for (i in 0 until step) {
                                    diffChunk[i] = ((diffChunk[i].toInt() + oldChunk[i].toInt()) and 0xFF).toByte()
                                }
                                writeOut(newPos, diffChunk, step)
                                oldPos += step.toLong()
                                newPos += step
                                remainingAdd -= step
                            }
                        }

                        if (copyLenLong > newSizeLong - newPos.toLong()) {
                            throw BundleDiffReconstructionException.FallbackRequired("copyLen exceeds remaining target bytes")
                        }
                        var remainingCopy = copyLenLong.toInt()
                        while (remainingCopy > 0) {
                            val step = minOf(remainingCopy, STREAM_CHUNK_BYTES)
                            extraReader.readExact(extraChunk, 0, step)
                            writeOut(newPos, extraChunk, step)
                            newPos += step
                            remainingCopy -= step
                        }

                        oldPos = try {
                            Math.addExact(oldPos, seekDeltaLong)
                        } catch (_: ArithmeticException) {
                            throw BundleDiffReconstructionException.FallbackRequired("oldPos overflow after seek")
                        }
                        prevSeekPending = true
                    }

                    ctrlReader.verifyExhausted()
                    diffReader.verifyExhausted()
                    extraReader.verifyExhausted()

                    if (newPos != header.newSize) {
                        throw BundleDiffReconstructionException.FallbackRequired(
                            "BSDIFFZ1 streams did not terminate at exact expected boundaries",
                        )
                    }
                }
            }
        }
    }

    private fun parseHeader(
        headerBytes: ByteArray,
        patchTotalLen: Int,
        maxPatchBytes: Int,
        maxOutputBytes: Int,
        expectedNewSize: Int? = null,
    ): ParsedHeader {
        if (patchTotalLen > maxPatchBytes) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "patch file size ($patchTotalLen) exceeds limit ($maxPatchBytes)",
            )
        }
        if (patchTotalLen < HEADER_BYTES || headerBytes.size < HEADER_BYTES) {
            throw BundleDiffReconstructionException.FallbackRequired("patch shorter than 32-byte header")
        }
        for (i in 0 until 8) {
            if (headerBytes[i] != MAGIC[i]) {
                throw BundleDiffReconstructionException.FallbackRequired("invalid BSDIFFZ1 magic")
            }
        }

        val ctrlCompressedLen = readUInt64LEBounded(headerBytes, 8, maxPatchBytes, "ctrlCompressedLen")
        val diffCompressedLen = readUInt64LEBounded(headerBytes, 16, maxPatchBytes, "diffCompressedLen")
        val newSize = readUInt64LEBounded(headerBytes, 24, maxOutputBytes, "newSize")
        if (expectedNewSize != null && newSize != expectedNewSize) {
            throw BundleDiffReconstructionException.FallbackRequired(
                "patch header newSize ($newSize) != expected targetSize ($expectedNewSize)",
            )
        }

        val ctrlStart = HEADER_BYTES.toLong()
        val diffStart = ctrlStart + ctrlCompressedLen.toLong()
        val extraStart = diffStart + diffCompressedLen.toLong()
        if (extraStart > patchTotalLen.toLong()) {
            throw BundleDiffReconstructionException.FallbackRequired("patch stream offsets exceed patch size")
        }
        val extraCompressedLen = patchTotalLen - extraStart.toInt()
        if (ctrlCompressedLen <= 0 || diffCompressedLen <= 0 || extraCompressedLen <= 0) {
            throw BundleDiffReconstructionException.FallbackRequired("empty compressed stream in BSDIFFZ1 patch")
        }

        val ctrlCapLong = (newSize.toLong() + 16L) * 24L
        val ctrlMaxBytes = minOf(maxPatchBytes.toLong(), ctrlCapLong).toInt()
        return ParsedHeader(
            ctrlCompressedLen = ctrlCompressedLen,
            diffCompressedLen = diffCompressedLen,
            extraCompressedLen = extraCompressedLen,
            newSize = newSize,
            ctrlStart = ctrlStart.toInt(),
            diffStart = diffStart.toInt(),
            extraStart = extraStart.toInt(),
            ctrlMaxBytes = ctrlMaxBytes,
        )
    }

    private fun readUInt64LEBounded(
        bytes: ByteArray,
        offset: Int,
        maxAllowed: Int,
        label: String,
    ): Int {
        var value = 0L
        for (i in 0 until 8) {
            value = value or ((bytes[offset + i].toLong() and 0xFFL) shl (i * 8))
        }
        if (value < 0L || value > maxAllowed.toLong()) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "$label exceeds limit ($maxAllowed)",
            )
        }
        return value.toInt()
    }

    private fun readSignMagnitudeInt64LE(bytes: ByteArray, offset: Int): Long {
        var raw = 0L
        for (i in 0 until 8) {
            raw = raw or ((bytes[offset + i].toLong() and 0xFFL) shl (i * 8))
        }
        val isNegative = (raw and Long.MIN_VALUE) != 0L
        val magnitude = raw and Long.MAX_VALUE
        return if (isNegative) -magnitude else magnitude
    }
}
