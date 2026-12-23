import Foundation
#if os(Linux)
import Glibc
#else
import Darwin
#endif
import zlib

enum BundleBsPatch {
    static let magic = Data("BSDIFFZ1".utf8)
    static let headerBytes = 32
    static let patchAlgorithm = "bsdiff-zlib-1"

    static let maxPatchFileBytes: Int = 64 * 1024 * 1024
    static let maxPatchInputBytes: Int = 128 * 1024 * 1024
    static let maxPatchOutputBytes: Int = 128 * 1024 * 1024
    private static let streamChunkBytes: Int = 64 * 1024

    private struct ParsedHeader {
        let ctrlCompressedLen: Int
        let diffCompressedLen: Int
        let extraCompressedLen: Int
        let newSize: Int
        let ctrlStart: Int
        let diffStart: Int
        let extraStart: Int
        let ctrlMaxBytes: Int
    }

    private protocol CompressedSliceSource {
        func readChunk(offset: Int, into buffer: UnsafeMutablePointer<UInt8>, maxLength: Int) throws -> Int
    }

    private struct MemorySliceSource: CompressedSliceSource {
        let bytes: [UInt8]

        func readChunk(offset: Int, into buffer: UnsafeMutablePointer<UInt8>, maxLength: Int) throws -> Int {
            let avail = bytes.count - offset
            guard avail > 0 else { return 0 }
            let count = min(avail, maxLength)
            bytes.withUnsafeBufferPointer { src in
                guard let base = src.baseAddress else { return }
                buffer.initialize(from: base.advanced(by: offset), count: count)
            }
            return count
        }
    }

    private struct FileDescriptorSliceSource: CompressedSliceSource {
        let fd: Int32

        func readChunk(offset: Int, into buffer: UnsafeMutablePointer<UInt8>, maxLength: Int) throws -> Int {
            while true {
                let n = pread(fd, buffer, maxLength, off_t(offset))
                if n >= 0 {
                    return n
                }
                if errno == EINTR {
                    continue
                }
                throw BundleDiffReconstructionError.fallbackRequired("failed reading patch slice from file")
            }
        }
    }

    private final class StreamingZlibReader {
        private let source: CompressedSliceSource
        private let sliceEnd: Int
        private let maxOutputBytes: Int
        private let label: String

        private var stream = z_stream()
        private var initialized = false
        private var finished = false

        private var nextReadOffset: Int
        private var inBuf = [UInt8](repeating: 0, count: BundleBsPatch.streamChunkBytes)
        private var inPos = 0
        private var inLen = 0

        private var outBuf = [UInt8](repeating: 0, count: BundleBsPatch.streamChunkBytes)
        private var outPos = 0
        private var outLen = 0
        private var totalInflated = 0

        init(source: CompressedSliceSource, start: Int, length: Int, maxOutputBytes: Int, label: String) throws {
            guard length > 0 else {
                throw BundleDiffReconstructionError.fallbackRequired("empty zlib \(label) stream")
            }
            self.source = source
            self.nextReadOffset = start
            self.sliceEnd = start + length
            self.maxOutputBytes = maxOutputBytes
            self.label = label

            let status = inflateInit_(&stream, ZLIB_VERSION, Int32(MemoryLayout<z_stream>.size))
            guard status == Z_OK else {
                throw BundleDiffReconstructionError.fallbackRequired("zlib inflateInit failed for \(label)")
            }
            self.initialized = true
        }

        deinit {
            if initialized {
                inflateEnd(&stream)
            }
        }

        private func refillOut() throws -> Bool {
            if finished { return false }
            outPos = 0
            outLen = 0

            while outLen == 0 && !finished {
                if inPos == inLen {
                    let remainingSlice = sliceEnd - nextReadOffset
                    if remainingSlice > 0 {
                        let toRead = min(inBuf.count, remainingSlice)
                        let n = try inBuf.withUnsafeMutableBufferPointer { ptr in
                            try source.readChunk(offset: nextReadOffset, into: ptr.baseAddress!, maxLength: toRead)
                        }
                        if n <= 0 {
                            throw BundleDiffReconstructionError.fallbackRequired("unexpected EOF reading \(label) stream")
                        }
                        nextReadOffset += n
                        inPos = 0
                        inLen = n
                    }
                }

                let availIn = inLen - inPos
                let status: Int32 = inBuf.withUnsafeBufferPointer { inPtr in
                    outBuf.withUnsafeMutableBufferPointer { outPtr in
                        let outCap = outPtr.count
                        stream.next_in = availIn > 0
                            ? UnsafeMutablePointer<Bytef>(mutating: inPtr.baseAddress!.advanced(by: inPos))
                            : nil
                        stream.avail_in = uInt(availIn)
                        stream.next_out = outPtr.baseAddress
                        stream.avail_out = uInt(outCap)
                        let res = zlib.inflate(&stream, Z_NO_FLUSH)
                        let consumed = availIn - Int(stream.avail_in)
                        inPos += consumed
                        outLen = outCap - Int(stream.avail_out)
                        return res
                    }
                }

                if outLen > 0 {
                    let (nextTotal, overflow) = totalInflated.addingReportingOverflow(outLen)
                    if overflow || nextTotal > maxOutputBytes {
                        throw BundleDiffReconstructionError.securityRejected(
                            "inflated \(label) stream exceeds limit (\(maxOutputBytes) bytes)"
                        )
                    }
                    totalInflated = nextTotal
                }

                if status == Z_STREAM_END {
                    finished = true
                    if inPos < inLen || nextReadOffset < sliceEnd {
                        throw BundleDiffReconstructionError.fallbackRequired(
                            "unconsumed trailing bytes in zlib \(label) stream"
                        )
                    }
                    return outLen > 0
                }
                if status != Z_OK {
                    throw BundleDiffReconstructionError.fallbackRequired(
                        "corrupt zlib \(label) stream (status \(status))"
                    )
                }
                if outLen == 0 && inPos == inLen && nextReadOffset >= sliceEnd {
                    throw BundleDiffReconstructionError.fallbackRequired(
                        "truncated zlib \(label) stream"
                    )
                }
            }
            return outLen > 0
        }

        func readUpTo(_ dest: UnsafeMutablePointer<UInt8>, count: Int) throws -> Int {
            var copied = 0
            while copied < count {
                if outPos >= outLen {
                    if !(try refillOut()) { break }
                }
                let avail = outLen - outPos
                let take = min(avail, count - copied)
                outBuf.withUnsafeBufferPointer { src in
                    dest.advanced(by: copied).initialize(from: src.baseAddress!.advanced(by: outPos), count: take)
                }
                outPos += take
                copied += take
            }
            return copied
        }

        func readExact(_ dest: UnsafeMutablePointer<UInt8>, count: Int) throws {
            let n = try readUpTo(dest, count: count)
            guard n == count else {
                throw BundleDiffReconstructionError.fallbackRequired("\(label) stream truncated")
            }
        }

        func verifyExhausted() throws {
            if outPos < outLen {
                throw BundleDiffReconstructionError.fallbackRequired("unconsumed inflated bytes in \(label) stream")
            }
            while !finished {
                if try refillOut() {
                    throw BundleDiffReconstructionError.fallbackRequired("unconsumed inflated bytes in \(label) stream")
                }
            }
            if inPos < inLen || nextReadOffset < sliceEnd {
                throw BundleDiffReconstructionError.fallbackRequired("unconsumed trailing bytes in zlib \(label) stream")
            }
        }
    }

    /// Streaming in-memory patch application: never inflates ctrl/diff/extra simultaneously.
    static func apply(
        oldData: Data,
        patchData: Data,
        maxPatchBytes: Int = maxPatchFileBytes,
        maxInputBytes: Int = maxPatchInputBytes,
        maxOutputBytes: Int = maxPatchOutputBytes,
        expectedNewSize: Int? = nil
    ) throws -> Data {
        guard oldData.count <= maxInputBytes else {
            throw BundleDiffReconstructionError.securityRejected(
                "patch input size (\(oldData.count)) exceeds limit (\(maxInputBytes))"
            )
        }
        let patchBytes = [UInt8](patchData)
        let header = try parseHeader(
            patchBytes,
            patchTotalLen: patchBytes.count,
            maxPatchBytes: maxPatchBytes,
            maxOutputBytes: maxOutputBytes,
            expectedNewSize: expectedNewSize
        )
        let source = MemorySliceSource(bytes: patchBytes)
        let oldBytes = [UInt8](oldData)
        var out = [UInt8](repeating: 0, count: header.newSize)

        try applyStreaming(
            header: header,
            oldSize: Int64(oldBytes.count),
            patchSource: source,
            readOld: { offset, dest, count in
                oldBytes.withUnsafeBufferPointer { ptr in
                    dest.initialize(from: ptr.baseAddress!.advanced(by: offset), count: count)
                }
            },
            writeOut: { outOffset, src, count in
                out.withUnsafeMutableBufferPointer { dst in
                    dst.baseAddress!.advanced(by: outOffset).initialize(from: src, count: count)
                }
            }
        )
        return Data(out)
    }

    /// Constant-memory streaming file-to-file patch application (~512 KiB peak heap).
    @discardableResult
    static func applyToFile(
        oldFilePath: String,
        patchFilePath: String,
        destinationPath: String,
        maxPatchBytes: Int = maxPatchFileBytes,
        maxInputBytes: Int = maxPatchInputBytes,
        maxOutputBytes: Int = maxPatchOutputBytes,
        expectedNewSize: Int? = nil
    ) throws -> Int {
        let oldFd = open(oldFilePath, O_RDONLY | O_CLOEXEC | O_NOFOLLOW)
        if oldFd < 0 {
            if errno == ELOOP {
                throw BundleDiffReconstructionError.securityRejected("symlink rejected for base file")
            }
            throw BundleDiffReconstructionError.fallbackRequired("unable to open base file")
        }
        defer { close(oldFd) }

        var oldStat = stat()
        guard fstat(oldFd, &oldStat) == 0 else {
            throw BundleDiffReconstructionError.fallbackRequired("unable to fstat base file")
        }
        guard (oldStat.st_mode & S_IFMT) == S_IFREG, oldStat.st_size >= 0 else {
            throw BundleDiffReconstructionError.securityRejected("base file is not a regular file")
        }
        let oldSizeU64 = UInt64(oldStat.st_size)
        guard oldSizeU64 <= UInt64(maxInputBytes) else {
            throw BundleDiffReconstructionError.securityRejected(
                "patch input size (\(oldSizeU64)) exceeds limit (\(maxInputBytes))"
            )
        }

        let patchFd = open(patchFilePath, O_RDONLY | O_CLOEXEC | O_NOFOLLOW)
        if patchFd < 0 {
            if errno == ELOOP {
                throw BundleDiffReconstructionError.securityRejected("symlink rejected for patch file")
            }
            throw BundleDiffReconstructionError.fallbackRequired("unable to open patch file")
        }
        defer { close(patchFd) }

        var patchStat = stat()
        guard fstat(patchFd, &patchStat) == 0 else {
            throw BundleDiffReconstructionError.fallbackRequired("unable to fstat patch file")
        }
        guard (patchStat.st_mode & S_IFMT) == S_IFREG, patchStat.st_size >= 0 else {
            throw BundleDiffReconstructionError.securityRejected("patch file is not a regular file")
        }
        let patchSizeU64 = UInt64(patchStat.st_size)
        guard patchSizeU64 <= UInt64(maxPatchBytes) else {
            throw BundleDiffReconstructionError.securityRejected(
                "patch file size (\(patchSizeU64)) exceeds limit (\(maxPatchBytes))"
            )
        }

        let headerLen = BundleBsPatch.headerBytes
        var headerBuf = [UInt8](repeating: 0, count: headerLen)
        var headerRead = 0
        try headerBuf.withUnsafeMutableBufferPointer { ptr in
            guard let base = ptr.baseAddress else { return }
            while headerRead < headerLen {
                let n = pread(patchFd, base.advanced(by: headerRead), headerLen - headerRead, off_t(headerRead))
                if n > 0 {
                    headerRead += n
                } else if n == 0 {
                    break
                } else if errno == EINTR {
                    continue
                } else {
                    throw BundleDiffReconstructionError.fallbackRequired("failed reading patch header")
                }
            }
        }
        guard headerRead == headerLen else {
            throw BundleDiffReconstructionError.fallbackRequired("patch shorter than 32-byte header")
        }
        let header = try parseHeader(
            headerBuf,
            patchTotalLen: Int(patchSizeU64),
            maxPatchBytes: maxPatchBytes,
            maxOutputBytes: maxOutputBytes,
            expectedNewSize: expectedNewSize
        )

        let destFd = open(destinationPath, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0o600)
        if destFd < 0 {
            if errno == ELOOP {
                throw BundleDiffReconstructionError.securityRejected("symlink rejected for destination file")
            }
            throw BundleDiffReconstructionError.fallbackRequired("unable to open destination file for patch")
        }
        var succeeded = false
        defer {
            close(destFd)
            if !succeeded {
                _ = unlink(destinationPath)
            }
        }

        var destStat = stat()
        guard fstat(destFd, &destStat) == 0, (destStat.st_mode & S_IFMT) == S_IFREG else {
            throw BundleDiffReconstructionError.securityRejected("destination file is not a regular file")
        }

        let source = FileDescriptorSliceSource(fd: patchFd)
        try applyStreaming(
            header: header,
            oldSize: Int64(oldSizeU64),
            patchSource: source,
            readOld: { offset, dest, count in
                var totalRead = 0
                while totalRead < count {
                    let n = pread(oldFd, dest.advanced(by: totalRead), count - totalRead, off_t(offset + totalRead))
                    if n > 0 {
                        totalRead += n
                    } else if n < 0 && errno == EINTR {
                        continue
                    } else {
                        throw BundleDiffReconstructionError.fallbackRequired("unexpected EOF reading base file")
                    }
                }
            },
            writeOut: { _, src, count in
                var totalWritten = 0
                while totalWritten < count {
                    let n = write(destFd, src.advanced(by: totalWritten), count - totalWritten)
                    if n > 0 {
                        totalWritten += n
                    } else if n < 0 && errno == EINTR {
                        continue
                    } else {
                        throw BundleDiffReconstructionError.fallbackRequired("failed writing patched output file")
                    }
                }
            }
        )
        succeeded = true
        return header.newSize
    }

    private static func applyStreaming(
        header: ParsedHeader,
        oldSize: Int64,
        patchSource: CompressedSliceSource,
        readOld: (_ offset: Int, _ dest: UnsafeMutablePointer<UInt8>, _ count: Int) throws -> Void,
        writeOut: (_ outOffset: Int, _ src: UnsafePointer<UInt8>, _ count: Int) throws -> Void
    ) throws {
        let ctrlReader = try StreamingZlibReader(
            source: patchSource,
            start: header.ctrlStart,
            length: header.ctrlCompressedLen,
            maxOutputBytes: header.ctrlMaxBytes,
            label: "ctrl"
        )
        let diffReader = try StreamingZlibReader(
            source: patchSource,
            start: header.diffStart,
            length: header.diffCompressedLen,
            maxOutputBytes: header.newSize,
            label: "diff"
        )
        let extraReader = try StreamingZlibReader(
            source: patchSource,
            start: header.extraStart,
            length: header.extraCompressedLen,
            maxOutputBytes: header.newSize,
            label: "extra"
        )

        var tripleBuf = [UInt8](repeating: 0, count: 24)
        var oldChunk = [UInt8](repeating: 0, count: streamChunkBytes)
        var diffChunk = [UInt8](repeating: 0, count: streamChunkBytes)
        var extraChunk = [UInt8](repeating: 0, count: streamChunkBytes)

        let newSize64 = Int64(header.newSize)
        var oldPos: Int64 = 0
        var newPos = 0
        var prevSeekPending = false

        while true {
            let tripleRead = try tripleBuf.withUnsafeMutableBufferPointer { ptr in
                try ctrlReader.readUpTo(ptr.baseAddress!, count: 24)
            }
            if tripleRead == 0 { break }
            guard tripleRead == 24 else {
                throw BundleDiffReconstructionError.fallbackRequired("ctrl stream length not a multiple of 24")
            }
            if prevSeekPending && (oldPos < 0 || oldPos > oldSize) {
                throw BundleDiffReconstructionError.fallbackRequired("oldPos out of bounds after seek")
            }

            let addLen64 = try readSignMagnitudeInt64LE(tripleBuf, offset: 0)
            let copyLen64 = try readSignMagnitudeInt64LE(tripleBuf, offset: 8)
            let seekDelta64 = try readSignMagnitudeInt64LE(tripleBuf, offset: 16)

            guard addLen64 >= 0, copyLen64 >= 0 else {
                throw BundleDiffReconstructionError.fallbackRequired("negative addLen or copyLen in ctrl triple")
            }
            guard addLen64 <= newSize64 - Int64(newPos) else {
                throw BundleDiffReconstructionError.fallbackRequired("addLen exceeds remaining target bytes")
            }
            var remainingAdd = Int(addLen64)
            if remainingAdd > 0 {
                let (nextOldEnd, oldOverflow) = oldPos.addingReportingOverflow(addLen64)
                guard oldPos >= 0, !oldOverflow, nextOldEnd <= oldSize else {
                    throw BundleDiffReconstructionError.fallbackRequired("oldPos out of bounds during add")
                }
                while remainingAdd > 0 {
                    let step = min(remainingAdd, streamChunkBytes)
                    try diffChunk.withUnsafeMutableBufferPointer { diffPtr in
                        try diffReader.readExact(diffPtr.baseAddress!, count: step)
                    }
                    try oldChunk.withUnsafeMutableBufferPointer { oldPtr in
                        try readOld(Int(oldPos), oldPtr.baseAddress!, step)
                    }
                    for i in 0..<step {
                        diffChunk[i] = diffChunk[i] &+ oldChunk[i]
                    }
                    try diffChunk.withUnsafeBufferPointer { outPtr in
                        try writeOut(newPos, outPtr.baseAddress!, step)
                    }
                    oldPos += Int64(step)
                    newPos += step
                    remainingAdd -= step
                }
            }

            guard copyLen64 <= newSize64 - Int64(newPos) else {
                throw BundleDiffReconstructionError.fallbackRequired("copyLen exceeds remaining target bytes")
            }
            var remainingCopy = Int(copyLen64)
            while remainingCopy > 0 {
                let step = min(remainingCopy, streamChunkBytes)
                try extraChunk.withUnsafeMutableBufferPointer { extraPtr in
                    try extraReader.readExact(extraPtr.baseAddress!, count: step)
                }
                try extraChunk.withUnsafeBufferPointer { outPtr in
                    try writeOut(newPos, outPtr.baseAddress!, step)
                }
                newPos += step
                remainingCopy -= step
            }

            let (seekedOld, seekOverflow) = oldPos.addingReportingOverflow(seekDelta64)
            guard !seekOverflow else {
                throw BundleDiffReconstructionError.fallbackRequired("oldPos overflow after seek")
            }
            oldPos = seekedOld
            prevSeekPending = true
        }

        try ctrlReader.verifyExhausted()
        try diffReader.verifyExhausted()
        try extraReader.verifyExhausted()

        guard newPos == header.newSize else {
            throw BundleDiffReconstructionError.fallbackRequired("BSDIFFZ1 streams did not terminate at exact expected boundaries")
        }
    }

    private static func parseHeader(
        _ headerBytes: [UInt8],
        patchTotalLen: Int,
        maxPatchBytes: Int,
        maxOutputBytes: Int,
        expectedNewSize: Int? = nil
    ) throws -> ParsedHeader {
        guard patchTotalLen <= maxPatchBytes else {
            throw BundleDiffReconstructionError.securityRejected(
                "patch file size (\(patchTotalLen)) exceeds limit (\(maxPatchBytes))"
            )
        }
        guard patchTotalLen >= self.headerBytes, headerBytes.count >= self.headerBytes else {
            throw BundleDiffReconstructionError.fallbackRequired("patch shorter than 32-byte header")
        }
        let magicBytes = [UInt8](magic)
        for i in 0..<8 where headerBytes[i] != magicBytes[i] {
            throw BundleDiffReconstructionError.fallbackRequired("invalid BSDIFFZ1 magic")
        }

        let ctrlCompressedLen = try readUInt64LEBounded(headerBytes, offset: 8, maxAllowed: maxPatchBytes, label: "ctrlCompressedLen")
        let diffCompressedLen = try readUInt64LEBounded(headerBytes, offset: 16, maxAllowed: maxPatchBytes, label: "diffCompressedLen")
        let newSize = try readUInt64LEBounded(headerBytes, offset: 24, maxAllowed: maxOutputBytes, label: "newSize")
        if let expectedNewSize, newSize != expectedNewSize {
            throw BundleDiffReconstructionError.fallbackRequired(
                "patch header newSize (\(newSize)) != expected targetSize (\(expectedNewSize))"
            )
        }

        let ctrlStart = self.headerBytes
        let (diffStart, overflow1) = ctrlStart.addingReportingOverflow(ctrlCompressedLen)
        let (extraStart, overflow2) = diffStart.addingReportingOverflow(diffCompressedLen)
        guard !overflow1, !overflow2, extraStart <= patchTotalLen else {
            throw BundleDiffReconstructionError.fallbackRequired("patch stream offsets exceed patch size")
        }
        let extraCompressedLen = patchTotalLen - extraStart
        guard ctrlCompressedLen > 0, diffCompressedLen > 0, extraCompressedLen > 0 else {
            throw BundleDiffReconstructionError.fallbackRequired("empty compressed stream in BSDIFFZ1 patch")
        }

        let (ctrlTripleCap, overflow3) = (newSize + 16).multipliedReportingOverflow(by: 24)
        let ctrlMaxBytes = overflow3 ? maxPatchBytes : min(maxPatchBytes, ctrlTripleCap)

        return ParsedHeader(
            ctrlCompressedLen: ctrlCompressedLen,
            diffCompressedLen: diffCompressedLen,
            extraCompressedLen: extraCompressedLen,
            newSize: newSize,
            ctrlStart: ctrlStart,
            diffStart: diffStart,
            extraStart: extraStart,
            ctrlMaxBytes: ctrlMaxBytes
        )
    }

    private static func readUInt64LEBounded(
        _ bytes: [UInt8],
        offset: Int,
        maxAllowed: Int,
        label: String
    ) throws -> Int {
        var value: UInt64 = 0
        for i in 0..<8 {
            value |= UInt64(bytes[offset + i]) << UInt64(i * 8)
        }
        guard value <= UInt64(maxAllowed) else {
            throw BundleDiffReconstructionError.securityRejected("\(label) (\(value)) exceeds limit (\(maxAllowed))")
        }
        return Int(value)
    }

    private static func readSignMagnitudeInt64LE(_ bytes: [UInt8], offset: Int) throws -> Int64 {
        var raw: UInt64 = 0
        for i in 0..<8 {
            raw |= UInt64(bytes[offset + i]) << UInt64(i * 8)
        }
        let isNegative = (raw & (UInt64(1) << 63)) != 0
        let magnitude = raw & 0x7FFF_FFFF_FFFF_FFFF
        guard magnitude <= UInt64(Int64.max) else {
            throw BundleDiffReconstructionError.fallbackRequired("sign-magnitude integer overflow")
        }
        let signedMag = Int64(magnitude)
        return isNegative ? -signedMag : signedMag
    }
}
