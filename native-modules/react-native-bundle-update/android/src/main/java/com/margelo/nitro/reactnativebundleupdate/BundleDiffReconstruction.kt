package com.margelo.nitro.reactnativebundleupdate

import com.margelo.nitro.reactnativebundlecrypto.BundleFileSystem
import com.margelo.nitro.reactnativebundlecrypto.BundleFileType
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.IOException
import java.lang.ref.SoftReference
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import java.util.zip.ZipEntry
import java.util.zip.ZipFile
import java.util.zip.ZipInputStream
import kotlin.math.roundToLong

internal sealed class BundleDiffReconstructionException(message: String) : Exception(message) {
    class SecurityRejected(message: String) : BundleDiffReconstructionException(message)
    class IntegrityFailed(message: String) : BundleDiffReconstructionException(message)
    class FallbackRequired(message: String) : BundleDiffReconstructionException(message)
}

internal class BundleDiffPerfTelemetry {
    data class ResourceSample(
        val cpuUserMs: Double,
        val cpuSysMs: Double,
        val rssPeakKb: Long,
        val rssEndKb: Long,
    )

    val startMonotonicNs: Long = nowNs()
    private val startResources: ResourceSample = sampleResources()

    private val gpgNs = AtomicLong(0L)
    private val zipVerifyNs = AtomicLong(0L)
    private val unzipNs = AtomicLong(0L)
    private val manifestNs = AtomicLong(0L)
    private val changedNs = AtomicLong(0L)
    private val reuseNs = AtomicLong(0L)
    private val patchNs = AtomicLong(0L)
    private val bspatchNs = AtomicLong(0L)
    private val digestNs = AtomicLong(0L)
    private val copyNs = AtomicLong(0L)
    private val cleanupNs = AtomicLong(0L)
    private val finalVerifyNs = AtomicLong(0L)
    private val promoteNs = AtomicLong(0L)

    @Volatile private var changedCount = 0
    @Volatile private var reusedCount = 0
    @Volatile private var patchedCount = 0
    @Volatile private var workers = 1
    @Volatile private var candidateDirs = 0

    private val reuseHitHistory = AtomicInteger(0)
    private val reuseHitBuiltin = AtomicInteger(0)
    private val reuseHitHintFirst = AtomicInteger(0)
    private val patchBaseHitHistory = AtomicInteger(0)
    private val patchBaseHitBuiltin = AtomicInteger(0)
    private val digestCalls = AtomicInteger(0)
    private val changedBytes = AtomicLong(0L)
    private val reusedBytes = AtomicLong(0L)
    private val patchedBytes = AtomicLong(0L)

    fun addGpg(sinceNs: Long) { gpgNs.addAndGet(nowNs() - sinceNs) }
    fun addZipVerify(sinceNs: Long) { zipVerifyNs.addAndGet(nowNs() - sinceNs) }
    fun addUnzip(sinceNs: Long) { unzipNs.addAndGet(nowNs() - sinceNs) }
    fun addManifest(sinceNs: Long) { manifestNs.addAndGet(nowNs() - sinceNs) }
    fun addChanged(sinceNs: Long) { changedNs.addAndGet(nowNs() - sinceNs) }
    fun addReuse(sinceNs: Long) { reuseNs.addAndGet(nowNs() - sinceNs) }
    fun addPatch(sinceNs: Long) { patchNs.addAndGet(nowNs() - sinceNs) }
    fun addBsPatch(sinceNs: Long) { bspatchNs.addAndGet(nowNs() - sinceNs) }
    fun addDigest(sinceNs: Long) { digestNs.addAndGet(nowNs() - sinceNs); digestCalls.incrementAndGet() }
    fun addCopy(sinceNs: Long) { copyNs.addAndGet(nowNs() - sinceNs) }
    fun addCleanup(sinceNs: Long) { cleanupNs.addAndGet(nowNs() - sinceNs) }
    fun addFinalVerify(sinceNs: Long) { finalVerifyNs.addAndGet(nowNs() - sinceNs) }
    fun addPromote(sinceNs: Long) { promoteNs.addAndGet(nowNs() - sinceNs) }

    fun setPlan(changed: Int, reused: Int, patched: Int, workers: Int, candidateDirs: Int) {
        this.changedCount = changed
        this.reusedCount = reused
        this.patchedCount = patched
        this.workers = workers
        this.candidateDirs = candidateDirs
    }

    fun recordChangedBytes(bytes: Long) { changedBytes.addAndGet(bytes.coerceAtLeast(0L)) }
    fun recordReuseHit(fromBuiltin: Boolean, bytes: Long, hintFirst: Boolean = false) {
        if (fromBuiltin) reuseHitBuiltin.incrementAndGet() else reuseHitHistory.incrementAndGet()
        if (hintFirst) reuseHitHintFirst.incrementAndGet()
        reusedBytes.addAndGet(bytes.coerceAtLeast(0L))
    }
    fun recordPatchBaseHit(fromBuiltin: Boolean) {
        if (fromBuiltin) patchBaseHitBuiltin.incrementAndGet() else patchBaseHitHistory.incrementAndGet()
    }
    fun recordPatchedBytes(bytes: Long) { patchedBytes.addAndGet(bytes.coerceAtLeast(0L)) }

    fun formatLogLine(
        platform: String,
        appVersion: String,
        bundleVersion: String,
        outcome: String,
        fallback: Boolean,
        errorCode: String = "none",
    ): String {
        val totalNs = nowNs() - startMonotonicNs
        val endRes = sampleResources()
        val cpuUserDelta = if (startResources.cpuUserMs >= 0.0 && endRes.cpuUserMs >= 0.0) {
            (endRes.cpuUserMs - startResources.cpuUserMs).coerceAtLeast(0.0)
        } else {
            -1.0
        }
        val cpuSysDelta = if (startResources.cpuSysMs >= 0.0 && endRes.cpuSysMs >= 0.0) {
            (endRes.cpuSysMs - startResources.cpuSysMs).coerceAtLeast(0.0)
        } else {
            -1.0
        }
        val sb = StringBuilder(512)
        sb.append("[ota-diff-perf] {")
        sb.append("\"appVersion\":").append(escapeJsonString(appVersion)).append(',')
        sb.append("\"bspatchMs\":").append(nsToMsString(bspatchNs.get())).append(',')
        sb.append("\"bundleVersion\":").append(escapeJsonString(bundleVersion)).append(',')
        sb.append("\"candidateDirs\":").append(candidateDirs).append(',')
        sb.append("\"changedMs\":").append(nsToMsString(changedNs.get())).append(',')
        sb.append("\"cleanupMs\":").append(nsToMsString(cleanupNs.get())).append(',')
        sb.append("\"copyMs\":").append(nsToMsString(copyNs.get())).append(',')
        sb.append("\"counts\":{")
        sb.append("\"changed\":").append(changedCount).append(',')
        sb.append("\"changedBytes\":").append(changedBytes.get()).append(',')
        sb.append("\"digestCalls\":").append(digestCalls.get()).append(',')
        sb.append("\"patchBaseHitBuiltin\":").append(patchBaseHitBuiltin.get()).append(',')
        sb.append("\"patchBaseHitHistory\":").append(patchBaseHitHistory.get()).append(',')
        sb.append("\"patched\":").append(patchedCount).append(',')
        sb.append("\"patchedBytes\":").append(patchedBytes.get()).append(',')
        sb.append("\"reuseHitBuiltin\":").append(reuseHitBuiltin.get()).append(',')
        sb.append("\"reuseHitHintFirst\":").append(reuseHitHintFirst.get()).append(',')
        sb.append("\"reuseHitHistory\":").append(reuseHitHistory.get()).append(',')
        sb.append("\"reused\":").append(reusedCount).append(',')
        sb.append("\"reusedBytes\":").append(reusedBytes.get())
        sb.append("},")
        sb.append("\"digestMs\":").append(nsToMsString(digestNs.get())).append(',')
        sb.append("\"errorCode\":").append(escapeJsonString(errorCode)).append(',')
        sb.append("\"fallback\":").append(fallback).append(',')
        sb.append("\"finalVerifyMs\":").append(nsToMsString(finalVerifyNs.get())).append(',')
        sb.append("\"gpgMs\":").append(nsToMsString(gpgNs.get())).append(',')
        sb.append("\"manifestMs\":").append(nsToMsString(manifestNs.get())).append(',')
        sb.append("\"outcome\":").append(escapeJsonString(outcome)).append(',')
        sb.append("\"patchMs\":").append(nsToMsString(patchNs.get())).append(',')
        sb.append("\"platform\":").append(escapeJsonString(platform)).append(',')
        sb.append("\"promoteMs\":").append(nsToMsString(promoteNs.get())).append(',')
        sb.append("\"resources\":{")
        sb.append("\"cpuSysMs\":").append(if (cpuSysDelta >= 0.0) round1String(cpuSysDelta) else "-1").append(',')
        sb.append("\"cpuUserMs\":").append(if (cpuUserDelta >= 0.0) round1String(cpuUserDelta) else "-1").append(',')
        sb.append("\"rssEndKb\":").append(endRes.rssEndKb).append(',')
        sb.append("\"rssPeakKb\":").append(endRes.rssPeakKb)
        sb.append("},")
        sb.append("\"reuseMs\":").append(nsToMsString(reuseNs.get())).append(',')
        sb.append("\"totalMs\":").append(nsToMsString(totalNs)).append(',')
        sb.append("\"unzipMs\":").append(nsToMsString(unzipNs.get())).append(',')
        sb.append("\"workers\":").append(workers).append(',')
        sb.append("\"zipVerifyMs\":").append(nsToMsString(zipVerifyNs.get()))
        sb.append('}')
        return sb.toString()
    }

    companion object {
        fun nowNs(): Long = System.nanoTime()

        private fun nsToMsString(ns: Long): String {
            val tenths = (ns.coerceAtLeast(0L) + 50_000L) / 100_000L
            return "${tenths / 10}.${tenths % 10}"
        }

        private fun round1String(value: Double): String {
            val tenths = (value * 10.0).roundToLong().coerceAtLeast(0L)
            return "${tenths / 10}.${tenths % 10}"
        }

        private fun escapeJsonString(value: String): String {
            val sb = StringBuilder(value.length + 2)
            sb.append('"')
            for (ch in value) {
                when (ch) {
                    '"' -> sb.append("\\\"")
                    '\\' -> sb.append("\\\\")
                    '\n' -> sb.append("\\n")
                    '\r' -> sb.append("\\r")
                    '\t' -> sb.append("\\t")
                    else -> if (ch.code >= 0x20) sb.append(ch)
                }
            }
            sb.append('"')
            return sb.toString()
        }

        fun sampleResources(): ResourceSample {
            var cpuUserMs = -1.0
            var cpuSysMs = -1.0
            var rssPeakKb = -1L
            var rssEndKb = -1L
            try {
                val statFile = File("/proc/self/stat")
                if (statFile.isFile) {
                    val content = statFile.readText(Charsets.UTF_8)
                    val rparen = content.lastIndexOf(')')
                    if (rparen > 0 && rparen + 2 < content.length) {
                        val fields = content.substring(rparen + 2).trim().split(' ')
                        // After ") ", field[0] is state (field 3), so utime (14) = index 11, stime (15) = index 12.
                        if (fields.size > 12) {
                            val utimeTicks = fields[11].toLongOrNull()
                            val stimeTicks = fields[12].toLongOrNull()
                            if (utimeTicks != null && stimeTicks != null) {
                                // Standard Linux/Android USER_HZ = 100 -> 10 ms/tick.
                                cpuUserMs = utimeTicks * 10.0
                                cpuSysMs = stimeTicks * 10.0
                            }
                        }
                    }
                }
            } catch (_: Exception) {
                // Best-effort process CPU sampling.
            }
            try {
                val statusFile = File("/proc/self/status")
                if (statusFile.isFile) {
                    for (line in statusFile.readLines(Charsets.UTF_8)) {
                        if (line.startsWith("VmHWM:")) {
                            rssPeakKb = parseProcKb(line)
                        } else if (line.startsWith("VmRSS:")) {
                            rssEndKb = parseProcKb(line)
                        }
                    }
                }
            } catch (_: Exception) {
                // Best-effort RSS sampling.
            }
            return ResourceSample(cpuUserMs, cpuSysMs, rssPeakKb, rssEndKb)
        }

        private fun parseProcKb(line: String): Long {
            val idx = line.indexOf(':')
            if (idx < 0) return -1L
            val token = line.substring(idx + 1).trim().split(' ', '\t').firstOrNull() ?: return -1L
            return token.toLongOrNull() ?: -1L
        }
    }
}

internal data class BundlePatchedFileEntry(
    val hash: String,
    val basePath: String,
    val baseSha256: String,
    val baseSize: Int,
    val baseSourcePaths: List<String>,
    val patchPath: String,
    val patchSha256: String,
    val patchSize: Int,
    val targetSize: Int,
)

internal data class BundleDiffManifest(
    val schemaVersion: Int,
    val patchAlgorithm: String,
    val appType: String,
    val appVersion: String,
    val baseAppVersion: String,
    val baseMetadataSha256: String,
    val targetBundleVersion: String,
    val targetMetadataSha256: String,
    val hashAlgorithm: String,
    val changedFiles: Map<String, String>,
    val reusedFiles: Map<String, String>,
    val reuseSources: Map<String, List<String>>,
    val patchedFiles: Map<String, BundlePatchedFileEntry>,
    val deletedFiles: List<String>,
)

internal object BundleDiffReconstruction {
    const val EXPECTED_SCHEMA_VERSION = 1
    const val EXPECTED_PATCH_ALGORITHM = BundleBsPatch.PATCH_ALGORITHM
    const val EXPECTED_HASH_ALGORITHM = "sha256"
    const val MAX_BUNDLE_ENTRIES = 4096
    const val MAX_BUNDLE_ARCHIVE_BYTES = 512L * 1024 * 1024
    const val MAX_BUNDLE_UNCOMPRESSED_BYTES = 512L * 1024 * 1024
    const val MAX_CONTROL_JSON_BYTES = 16L * 1024 * 1024
    const val MAX_SOURCE_PATH_HINTS = 16
    const val PATCHES_DIR_NAME = ".patches"
    const val STAGING_ROOT_DIR_NAME = ".diff-staging"
    const val DIFF_DOWNLOAD_DIR_NAME = ".diff"
    const val DIFF_ZIP_EXTENSION = ".diff.zip"
    const val DIFF_META_EXTENSION = ".diff.zip.meta.json"
    private const val DESCRIPTOR_TEMP_PREFIX = "diff-descriptor-"
    private const val DESCRIPTOR_TEMP_SUFFIX = ".tmp"
    private const val IO_BUFFER_SIZE = 65536
    private val HEX_CHARS = "0123456789abcdef".toCharArray()

    private fun bytesToHex(bytes: ByteArray): String {
        val chars = CharArray(bytes.size * 2)
        var i = 0
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            chars[i++] = HEX_CHARS[v ushr 4]
            chars[i++] = HEX_CHARS[v and 0x0F]
        }
        return String(chars)
    }

    fun hasExplicitApkSourceHint(sourceHints: List<String>): Boolean {
        return sourceHints.any { it.startsWith("res/") || it.startsWith("assets/") }
    }

    fun defaultReuseConcurrency(reusedCount: Int): Int {
        if (reusedCount < 32) return 1
        val runtime = Runtime.getRuntime()
        val cpus = runtime.availableProcessors()
        val maxMem = runtime.maxMemory()
        return if (cpus >= 4 && maxMem >= 192L * 1024L * 1024L) 2 else 1
    }

    // Temporary file to versioned destination, shared by native module instances.
    private val activeDescriptorWrites = mutableMapOf<File, File>()
    private val diffSegmentSuffix = Regex("""\.seg\d+$""")
    private val diffStageSuffixes = listOf(".meta.json", ".resume", ".progress", ".partial", DIFF_ZIP_EXTENSION)

    class ArchiveSizeLimitExceeded : SecurityException("Bundle archive exceeds size limit")

    fun requireArchiveBytes(existingBytes: Long, incomingBytes: Long = 0L): Long {
        if (existingBytes > MAX_BUNDLE_ARCHIVE_BYTES - incomingBytes) throw ArchiveSizeLimitExceeded()
        return existingBytes + incomingBytes
    }

    private val singleStreamContentRange = Regex("""bytes\s+(\d+)-(\d+)/(\d+)""", RegexOption.IGNORE_CASE)

    fun singleStreamRangeTotal(header: String?, offset: Long): Long? {
        val bounds = header?.let(singleStreamContentRange::matchEntire) ?: return null
        val start = bounds.groupValues[1].toLongOrNull() ?: return null
        val end = bounds.groupValues[2].toLongOrNull() ?: return null
        val total = bounds.groupValues[3].toLongOrNull() ?: return null
        return total.takeIf { start == offset && end >= start && end < total }
    }

    fun targetMetadataSizeIfPresent(targetDir: File, metadataFile: File, fileSystem: BundleFileSystem): Long? {
        val target = fileSystem.lstat(targetDir) ?: return null
        if (target.type != BundleFileType.DIRECTORY) {
            throw BundleDiffReconstructionException.IntegrityFailed("Bundle target is not a directory")
        }
        val metadata = fileSystem.lstat(metadataFile)
        if (metadata?.type != BundleFileType.REGULAR) {
            throw BundleDiffReconstructionException.IntegrityFailed("Bundle target has no regular metadata control file")
        }
        return metadata.size
    }

    // Shared by all native module instances in this process.
    private val liveStagingDirectories = mutableSetOf<File>()

    fun retainStagingDirectory(directory: File) {
        synchronized(liveStagingDirectories) {
            liveStagingDirectories.add(directory.absoluteFile)
        }
    }

    fun releaseStagingDirectory(directory: File, fileSystem: BundleFileSystem) {
        synchronized(liveStagingDirectories) {
            deleteEntryWithoutFollowingLinks(directory, fileSystem)
            liveStagingDirectories.remove(directory.absoluteFile)
        }
    }

    fun sweepStagingDirectory(root: File, fileSystem: BundleFileSystem) {
        synchronized(liveStagingDirectories) {
            val rootType = try { fileSystem.lstat(root)?.type } catch (_: IOException) { return }
            if (rootType != BundleFileType.DIRECTORY) return
            root.listFiles()?.forEach { entry ->
                if (entry.absoluteFile !in liveStagingDirectories) deleteEntryWithoutFollowingLinks(entry, fileSystem)
            }
        }
    }

    internal fun deleteEntryWithoutFollowingLinks(entry: File, fileSystem: BundleFileSystem): Boolean {
        return try {
            val rootStat = fileSystem.lstat(entry) ?: return true
            if (rootStat.type != BundleFileType.DIRECTORY) {
                return entry.delete() || fileSystem.lstat(entry) == null
            }
            // Walk without following links, including an abandoned symlink entry.
            val pending = ArrayDeque<Pair<File, Boolean>>()
            pending.addLast(entry to false)
            var allDeleted = true
            while (pending.isNotEmpty()) {
                val (file, visited) = pending.removeLast()
                val stat = fileSystem.lstat(file) ?: continue
                if (!visited && stat.type == BundleFileType.DIRECTORY) {
                    val children = file.listFiles()
                    if (children == null) {
                        allDeleted = false
                        continue
                    }
                    pending.addLast(file to true)
                    for (child in children) pending.addLast(child to false)
                } else {
                    if (!file.delete() && fileSystem.lstat(file) != null) {
                        allDeleted = false
                    }
                }
            }
            allDeleted && fileSystem.lstat(entry) == null
        } catch (_: IOException) {
            false
        }
    }

    fun unzipFile(
        zipFilePath: String,
        destDirectory: String,
        fileSystem: BundleFileSystem,
        maxUncompressedBytes: Long = MAX_BUNDLE_UNCOMPRESSED_BYTES,
        maxEntries: Int = MAX_BUNDLE_ENTRIES,
    ) {
        val destDir = File(destDirectory)
        val destStat = fileSystem.lstat(destDir)
        if (destStat?.type == BundleFileType.SYMLINK) {
            throw SecurityException("Zip extraction destination is a symlink")
        }
        if (destStat == null && !destDir.mkdirs() && !destDir.isDirectory) {
            throw IOException("Failed to create zip destination directory")
        }

        val canonicalDestDir = destDir.canonicalPath
        val destDirPrefix = canonicalDestDir.trimEnd(File.separatorChar) + File.separator
        var totalBytesWritten = 0L
        var entryCount = 0
        var fileCount = 0
        val seenFilePaths = HashSet<String>()
        val seenExplicitEntries = HashSet<String>()
        val zipStream = object : ZipInputStream(FileInputStream(zipFilePath)) {
            override fun createZipEntry(name: String): ZipEntry {
                // Android 14 checks these paths after creating the entry and reports a generic ZipException.
                if (name.isEmpty() ||
                    name.contains('\u0000') ||
                    name.contains('\\') ||
                    name.startsWith('/') ||
                    name.split('/').any { it == ".." }
                ) {
                    throw SecurityException("Unsafe zip entry path")
                }
                return super.createZipEntry(name)
            }
        }
        val buffer = acquireIoBuffer()
        zipStream.use { zipIn ->
            var entry: ZipEntry? = zipIn.nextEntry
            while (entry != null) {
                entryCount++
                if (entryCount > maxEntries) {
                    throw SecurityException("Zip entry count exceeds maximum allowed ($maxEntries)")
                }
                val rawName = entry.name
                if (rawName.isEmpty() || rawName.contains('\u0000') || rawName.contains('\\') || rawName.startsWith('/')) {
                    throw SecurityException("Unsafe zip entry path: $rawName")
                }
                var strippedName = rawName
                while (strippedName.startsWith("./")) {
                    strippedName = strippedName.substring(2)
                }
                val isRootMarker = strippedName.isEmpty() && rawName.startsWith("./")
                if (isRootMarker) {
                    if (!entry.isDirectory || zipIn.read() != -1) {
                        throw SecurityException("Zip root directory entry contains payload data")
                    }
                    if (!seenExplicitEntries.add("./")) {
                        throw SecurityException("Duplicate zip entry: $rawName")
                    }
                    zipIn.closeEntry()
                    entry = zipIn.nextEntry
                    continue
                }

                val isDirectory = entry.isDirectory || strippedName.endsWith('/')
                val normalizedRel = if (isDirectory) strippedName.removeSuffix("/") else strippedName
                if (normalizedRel.isEmpty()) {
                    throw SecurityException("Unsafe zip entry path: $rawName")
                }
                val components = normalizedRel.split('/')
                for (component in components) {
                    if (component.isEmpty() || component == "." || component == "..") {
                        throw SecurityException("Unsafe zip entry path: $rawName")
                    }
                }

                val explicitKey = if (isDirectory) "$normalizedRel/" else normalizedRel
                if (!seenExplicitEntries.add(explicitKey)) {
                    throw SecurityException("Duplicate zip entry: $rawName")
                }

                // Check directory payload BEFORE creating any directories on disk.
                if (isDirectory && zipIn.read() != -1) {
                    throw SecurityException("Zip directory entry contains payload data")
                }

                // Walk intermediate parent directories and destination checking for symlinks/conflicts.
                var current = destDir
                for (idx in components.indices) {
                    current = File(current, components[idx])
                    val stat = fileSystem.lstat(current)
                    if (stat?.type == BundleFileType.SYMLINK) {
                        throw SecurityException("Symlink detected along zip entry path: $rawName")
                    }
                    val isIntermediateDir = idx < components.size - 1 || isDirectory
                    if (isIntermediateDir) {
                        if (stat != null && stat.type != BundleFileType.DIRECTORY) {
                            throw SecurityException("Zip entry conflicts with existing non-directory: $rawName")
                        }
                        if (stat == null && !current.mkdir() && fileSystem.lstat(current)?.type != BundleFileType.DIRECTORY) {
                            throw IOException("Failed to create zip directory: $rawName")
                        }
                    } else {
                        if (!seenFilePaths.add(normalizedRel) || stat != null) {
                            throw SecurityException("Duplicate or conflicting zip entry: $rawName")
                        }
                    }
                }

                val outFile = current
                val outPath = outFile.canonicalPath
                val isConfined = if (outPath == canonicalDestDir) isDirectory else outPath.startsWith(destDirPrefix)
                if (!isConfined) {
                    throw SecurityException("Entry is outside of the target dir: $rawName")
                }

                if (!isDirectory) {
                    fileCount++
                    FileOutputStream(outFile).use { fos ->
                        var length: Int
                        while (zipIn.read(buffer).also { length = it } > 0) {
                            totalBytesWritten += length
                            if (totalBytesWritten > maxUncompressedBytes) {
                                throw SecurityException("Zip extracted size exceeds maximum allowed ($maxUncompressedBytes bytes)")
                            }
                            fos.write(buffer, 0, length)
                        }
                    }
                }
                zipIn.closeEntry()
                entry = zipIn.nextEntry
            }
        }
        if (entryCount == 0 || fileCount == 0) {
            throw IOException("Zip archive is empty or not a valid ZIP stream")
        }
    }

    internal data class DiffArchiveDescriptor(
        val appVersion: String,
        val bundleVersion: String,
        val downloadUrl: String,
        val fileSize: Double,
        val sha256: String,
        val diffSha256: String,
        val signature: String? = null,
        val fallbackRequired: Boolean = false,
    )

    fun isRetryableDiffDownloadError(code: String): Boolean {
        return code == "NETWORK_ERROR" || code == "TIMEOUT"
    }

    fun isRetryableNetworkIOException(error: Throwable): Boolean {
        return error is java.net.SocketTimeoutException ||
            error is java.net.UnknownHostException ||
            error is java.net.ConnectException ||
            error is java.net.ProtocolException ||
            error is java.net.SocketException ||
            error is java.io.EOFException ||
            error is java.io.InterruptedIOException
    }

    fun rangeTaskId(bundleKey: String, isDiff: Boolean): String {
        return if (isDiff) "diff:$bundleKey" else "full:$bundleKey"
    }

    fun rangeTaskIdForFilePath(filePath: String): String {
        val file = File(filePath)
        val fileName = file.name
        val parentName = file.parentFile?.name.orEmpty()
        if (parentName == DIFF_DOWNLOAD_DIR_NAME && fileName.endsWith(DIFF_ZIP_EXTENSION)) {
            val bundleKey = fileName.removeSuffix(DIFF_ZIP_EXTENSION)
            return rangeTaskId(bundleKey, isDiff = true)
        }
        if (fileName.endsWith(".zip")) {
            val bundleKey = fileName.removeSuffix(".zip")
            return rangeTaskId(bundleKey, isDiff = false)
        }
        return rangeTaskId(file.nameWithoutExtension, isDiff = false)
    }

    fun descriptorPreservingVerifiedSignature(
        newDescriptor: DiffArchiveDescriptor,
        existingDescriptor: DiffArchiveDescriptor?,
    ): DiffArchiveDescriptor {
        if (existingDescriptor == null ||
            existingDescriptor.appVersion != newDescriptor.appVersion ||
            existingDescriptor.bundleVersion != newDescriptor.bundleVersion ||
            !constantTimeEqualHex(existingDescriptor.sha256, newDescriptor.sha256) ||
            !constantTimeEqualHex(existingDescriptor.diffSha256, newDescriptor.diffSha256)
        ) {
            return newDescriptor
        }
        val mergedSignature = newDescriptor.signature?.takeIf { it.isNotEmpty() }
            ?: existingDescriptor.signature?.takeIf { it.isNotEmpty() }
        return newDescriptor.copy(
            fileSize = if (newDescriptor.fileSize > 0.0) newDescriptor.fileSize else existingDescriptor.fileSize,
            signature = mergedSignature,
            fallbackRequired = newDescriptor.fallbackRequired || existingDescriptor.fallbackRequired,
        )
    }

    fun isHex64(value: String?): Boolean {
        if (value == null || value.length != 64) return false
        return value.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
    }

    fun normalizeSha256(value: String?): String? {
        val trimmed = value?.trim() ?: return null
        if (!isHex64(trimmed)) return null
        return trimmed.lowercase()
    }

    fun isSafeVersionComponent(version: String): Boolean {
        if (version.isEmpty() || version.startsWith(".") || version.endsWith(".") || version.contains("..")) {
            return false
        }
        return version.all { it.isLetterOrDigit() || it == '.' || it == '-' || it == '_' }
    }

    private fun jsonEscape(value: String): String {
        val sb = StringBuilder(value.length + 16)
        sb.append('"')
        for (ch in value) {
            when (ch) {
                '"' -> sb.append("\\\"")
                '\\' -> sb.append("\\\\")
                '\b' -> sb.append("\\b")
                '\u000C' -> sb.append("\\f")
                '\n' -> sb.append("\\n")
                '\r' -> sb.append("\\r")
                '\t' -> sb.append("\\t")
                else -> {
                    if (ch.code < 0x20) {
                        sb.append("\\u%04x".format(ch.code))
                    } else {
                        sb.append(ch)
                    }
                }
            }
        }
        sb.append('"')
        return sb.toString()
    }

    fun writeDescriptor(descriptor: DiffArchiveDescriptor, file: File, fileSystem: BundleFileSystem): Boolean {
        return try {
            val parent = file.absoluteFile.parentFile?.canonicalFile ?: return false
            val target = File(parent, file.name)
            parent.mkdirs()
            val json = buildString {
                append('{')
                append("\"appVersion\":").append(jsonEscape(descriptor.appVersion)).append(',')
                append("\"bundleVersion\":").append(jsonEscape(descriptor.bundleVersion)).append(',')
                append("\"downloadUrl\":").append(jsonEscape(descriptor.downloadUrl)).append(',')
                append("\"fileSize\":").append(descriptor.fileSize.toLong()).append(',')
                append("\"sha256\":").append(jsonEscape(descriptor.sha256.lowercase())).append(',')
                append("\"diffSha256\":").append(jsonEscape(descriptor.diffSha256.lowercase())).append(',')
                append("\"fallbackRequired\":").append(if (descriptor.fallbackRequired) "true" else "false")
                if (!descriptor.signature.isNullOrEmpty()) {
                    append(",\"signature\":").append(jsonEscape(descriptor.signature))
                }
                append('}')
            }
            val tmpFile = synchronized(activeDescriptorWrites) {
                File.createTempFile(DESCRIPTOR_TEMP_PREFIX, DESCRIPTOR_TEMP_SUFFIX, parent).also {
                    activeDescriptorWrites[it] = target
                }
            }
            try {
                FileOutputStream(tmpFile).use { fos ->
                    fos.write(json.toByteArray(Charsets.UTF_8))
                    fos.fd.sync()
                }
                // A failed rename leaves the prior sidecar intact.
                fileSystem.rename(tmpFile, target)
                true
            } finally {
                synchronized(activeDescriptorWrites) {
                    try {
                        tmpFile.delete()
                    } finally {
                        activeDescriptorWrites.remove(tmpFile)
                    }
                }
            }
        } catch (_: Exception) {
            false
        }
    }

    fun pruneDiffDownload(file: File, fileSystem: BundleFileSystem, shouldKeepVersion: (String) -> Boolean) {
        val name = file.name
        val isDescriptorTemp = name.endsWith(DESCRIPTOR_TEMP_SUFFIX) &&
            (name.startsWith(DESCRIPTOR_TEMP_PREFIX) || name.endsWith(DIFF_META_EXTENSION + DESCRIPTOR_TEMP_SUFFIX))
        if (!isDescriptorTemp) {
            var stem = name.replace(diffSegmentSuffix, "")
            for (suffix in diffStageSuffixes) stem = stem.removeSuffix(suffix)
            if (shouldKeepVersion(stem)) return
        }

        if (isDescriptorTemp || name.endsWith(DIFF_META_EXTENSION)) {
            val entry = File(file.absoluteFile.parentFile?.canonicalFile ?: return, name)
            synchronized(activeDescriptorWrites) {
                if (entry !in activeDescriptorWrites && entry !in activeDescriptorWrites.values) file.delete()
            }
        } else {
            deleteEntryWithoutFollowingLinks(file, fileSystem)
        }
    }

    fun readDescriptor(
        file: File,
        expectedAppVersion: String,
        expectedBundleVersion: String,
    ): DiffArchiveDescriptor? {
        if (!file.exists() || !file.isFile || file.length() > 256L * 1024) return null
        val root = try {
            StrictJsonParser(file.readText(Charsets.UTF_8)).parseRootObject()
        } catch (_: Exception) {
            return null
        }
        val appVersion = root["appVersion"] as? String ?: return null
        val bundleVersion = root["bundleVersion"] as? String ?: return null
        if (appVersion != expectedAppVersion || bundleVersion != expectedBundleVersion) return null
        val downloadUrl = root["downloadUrl"] as? String ?: return null
        if (!downloadUrl.startsWith("https://")) return null
        val sha256 = normalizeSha256(root["sha256"] as? String) ?: return null
        val diffSha256 = normalizeSha256(root["diffSha256"] as? String) ?: return null
        val fileSize = (root["fileSize"] as? Number)?.toDouble() ?: 0.0
        val signature = (root["signature"] as? String)?.takeIf { it.isNotEmpty() }
        val fallbackRequired = (root["fallbackRequired"] as? Boolean) ?: false
        return DiffArchiveDescriptor(
            appVersion = appVersion,
            bundleVersion = bundleVersion,
            downloadUrl = downloadUrl,
            fileSize = fileSize,
            sha256 = sha256,
            diffSha256 = diffSha256,
            signature = signature,
            fallbackRequired = fallbackRequired,
        )
    }

    fun resolveExpectedDiffSha256ForPackageVerify(
        suppliedFullSha256: String,
        suppliedDiffSha256: String?,
        descriptor: DiffArchiveDescriptor?,
    ): String? {
        val normalizedFull = normalizeSha256(suppliedFullSha256) ?: return null
        if (descriptor == null || descriptor.fallbackRequired ||
            !constantTimeEqualHex(descriptor.sha256, normalizedFull)
        ) return null
        if (suppliedDiffSha256 != null) {
            val normalizedDiff = normalizeSha256(suppliedDiffSha256) ?: return null
            if (!constantTimeEqualHex(descriptor.diffSha256, normalizedDiff)) return null
        }
        return descriptor.diffSha256
    }

    data class VerifiedDiffMetadata(val fullSha256: String, val diffSha256: String, val metadataSha256: String) {
        fun matches(fullSha256: String, diffSha256: String?): Boolean =
            constantTimeEqualHex(this.fullSha256, fullSha256) &&
                (diffSha256 == null || normalizeSha256(diffSha256) == this.diffSha256)
    }

    fun resolveTrustedMetadataSha256ForPackageVerify(
        suppliedFullSha256: String,
        suppliedSignature: String?,
        inMemoryVerified: VerifiedDiffMetadata?,
        descriptor: DiffArchiveDescriptor?,
        persistedAscSignature: String?,
        suppliedDiffSha256: String? = null,
        verifySignatureAndExtractMetadataSha256: (String) -> String?,
    ): String? {
        val normalizedFull = normalizeSha256(suppliedFullSha256) ?: return null
        if (descriptor != null &&
            resolveExpectedDiffSha256ForPackageVerify(normalizedFull, suppliedDiffSha256, descriptor) == null
        ) {
            return null
        }
        if (inMemoryVerified != null &&
            constantTimeEqualHex(inMemoryVerified.fullSha256, normalizedFull)
        ) {
            val expectedDiff = suppliedDiffSha256 ?: descriptor?.diffSha256
            if (expectedDiff == null || normalizeSha256(expectedDiff) == inMemoryVerified.diffSha256) {
                normalizeSha256(inMemoryVerified.metadataSha256)?.let { return it }
            }
        }
        if (descriptor == null) return null
        val candidateSignatures = listOfNotNull(
            suppliedSignature?.takeIf { it.isNotEmpty() },
            descriptor.signature?.takeIf { it.isNotEmpty() },
            persistedAscSignature?.takeIf { it.isNotEmpty() },
        )
        for (sig in candidateSignatures) {
            val extracted = normalizeSha256(verifySignatureAndExtractMetadataSha256(sig))
            if (extracted != null) return extracted
        }
        return null
    }

    fun resolveFallbackDownloadParams(
        expectedFullSha256: String,
        expectedDiffSha256: String?,
        explicitDownloadUrl: String?,
        explicitFileSize: Double?,
        inMemoryFullParams: Triple<String, Double, String>?,
        descriptor: DiffArchiveDescriptor?,
    ): Pair<String, Double>? {
        val normFull = normalizeSha256(expectedFullSha256) ?: return null
        val normDiff = if (!expectedDiffSha256.isNullOrEmpty()) {
            normalizeSha256(expectedDiffSha256) ?: return null
        } else {
            null
        }
        if (!explicitDownloadUrl.isNullOrEmpty() && explicitDownloadUrl.startsWith("https://")) {
            return explicitDownloadUrl to (explicitFileSize ?: 0.0)
        }
        if (inMemoryFullParams != null &&
            inMemoryFullParams.first.startsWith("https://") &&
            constantTimeEqualHex(inMemoryFullParams.third, normFull)
        ) {
            return inMemoryFullParams.first to inMemoryFullParams.second
        }
        if (descriptor != null &&
            descriptor.downloadUrl.startsWith("https://") &&
            constantTimeEqualHex(descriptor.sha256, normFull) &&
            (descriptor.fallbackRequired || normDiff == null || constantTimeEqualHex(descriptor.diffSha256, normDiff))
        ) {
            return descriptor.downloadUrl to descriptor.fileSize
        }
        return null
    }

    fun isUsableDiffParams(
        diffDownloadUrl: String?,
        diffSha256: String?,
        diffSignature: String?,
        isFallbackMarked: Boolean,
    ): Boolean {
        if (isFallbackMarked) return false
        if (diffDownloadUrl.isNullOrEmpty() || !diffDownloadUrl.startsWith("https://")) return false
        val afterScheme = diffDownloadUrl.removePrefix("https://")
        val authority = afterScheme.substringBefore('/').substringBefore('?').substringBefore('#')
        if (authority.isEmpty()) return false
        if (!isHex64(diffSha256)) return false
        if (diffSignature.isNullOrEmpty()) return false
        return true
    }

    private val RESERVED_CONTROL_NAMES = listOf("metadata.json", "diff-manifest.json", PATCHES_DIR_NAME)

    fun isSafeRelativeBundlePath(relPath: String): Boolean {
        if (relPath.isEmpty() || relPath.startsWith("/") || relPath.contains('\\') || relPath.contains('\u0000')) {
            return false
        }
        val components = relPath.split('/')
        if (components.isEmpty()) return false
        val firstLower = components[0].lowercase(java.util.Locale.ROOT)
        if (firstLower == "metadata.json" ||
            firstLower == "diff-manifest.json" ||
            firstLower == PATCHES_DIR_NAME
        ) {
            return false
        }
        for (component in components) {
            if (component.isEmpty() || component == "." || component == "..") {
                return false
            }
        }
        return true
    }

    fun isSafeSourceHintPath(relPath: String): Boolean {
        if (relPath.isEmpty() || relPath.startsWith("/") || relPath.contains('\\') || relPath.contains('\u0000')) {
            return false
        }
        val components = relPath.split('/')
        if (components.isEmpty()) return false
        for (component in components) {
            if (component.isEmpty() || component == "." || component == "..") {
                return false
            }
        }
        return true
    }

    fun isSafePatchRelativePath(relPath: String): Boolean {
        if (!relPath.startsWith("$PATCHES_DIR_NAME/") || relPath.contains('\\') || relPath.contains('\u0000')) {
            return false
        }
        val components = relPath.split('/')
        if (components.size < 2 || components[0] != PATCHES_DIR_NAME) return false
        for (component in components) {
            if (component.isEmpty() || component == "." || component == "..") {
                return false
            }
        }
        return true
    }

    fun constantTimeEqualHex(a: String, b: String): Boolean {
        val aBytes = a.lowercase().toByteArray(Charsets.UTF_8)
        val bBytes = b.lowercase().toByteArray(Charsets.UTF_8)
        if (aBytes.size != bBytes.size) return false
        var diff = 0
        for (i in aBytes.indices) {
            diff = diff or (aBytes[i].toInt() xor bBytes[i].toInt())
        }
        return diff == 0
    }

    /**
     * Maps an OTA metadata.json key to ordered built-in Android `context.assets` candidate paths:
     * 1. `main.jsbundle.hbc` -> `["main.jsbundle.hbc", "index.android.bundle"]`
     * 2. `assets/<subpath>` -> `["assets/<subpath>", "<subpath>", "assets/assets/<subpath>"]`
     * 3. `web-embed/<subpath>` -> `["web-embed/<subpath>"]` (packaged from `app/src/main/assets/web-embed`)
     */
    fun builtinCandidateAssetPaths(relativePath: String): List<String> {
        if (!isSafeRelativeBundlePath(relativePath)) return emptyList()
        if (relativePath == "main.jsbundle.hbc") {
            return listOf("main.jsbundle.hbc", "index.android.bundle")
        }
        if (relativePath.startsWith("assets/")) {
            val stripped = relativePath.removePrefix("assets/")
            val nested = "assets/$relativePath"
            val result = mutableListOf(relativePath)
            if (isSafeRelativeBundlePath(stripped) && !result.contains(stripped)) {
                result.add(stripped)
            }
            if (isSafeRelativeBundlePath(nested) && !result.contains(nested)) {
                result.add(nested)
            }
            return result
        }
        return listOf(relativePath)
    }

    /**
     * Maps an OTA `assets/<folder>/<fileName>` key (e.g. `assets/drawable-mdpi/icon.png` or
     * `assets/raw/sound.mp3`) to built-in APK `res/` zip entry paths inside `applicationInfo.sourceDir`
     * when Metro assets are packaged as Android resources rather than `context.assets`.
     */
    fun builtinCandidateApkResZipEntries(relativePath: String): List<String> {
        if (!isSafeRelativeBundlePath(relativePath) || !relativePath.startsWith("assets/")) {
            return emptyList()
        }
        val stripped = relativePath.removePrefix("assets/")
        val parts = stripped.split('/')
        if (parts.size != 2) return emptyList()
        val folder = parts[0]
        val fileName = parts[1]
        if (!folder.startsWith("drawable") && folder != "raw") return emptyList()
        return listOf("res/$folder/$fileName", "res/$folder-v4/$fileName")
    }

    /**
     * Collects ordered, deduplicated APK archive paths for the running app:
     * base APK (`sourceDir`) followed by any installed split/configuration APKs (`splitSourceDirs`).
     */
    fun collectInstalledApkPaths(
        sourceDir: String?,
        splitSourceDirs: Array<String>?,
    ): List<String> {
        val result = ArrayList<String>()
        val seen = HashSet<String>()
        if (!sourceDir.isNullOrEmpty() && seen.add(sourceDir)) {
            result.add(sourceDir)
        }
        if (splitSourceDirs != null) {
            for (splitPath in splitSourceDirs) {
                if (splitPath.isNotEmpty() && seen.add(splitPath)) {
                    result.add(splitPath)
                }
            }
        }
        return result
    }

    internal data class ApkEntryLocation(
        val apkPath: String,
        val entryName: String,
        val size: Long,
    )

    /**
     * Per-run lazy APK static-asset index spanning base APK (`sourceDir`) and
     * all installed split APKs (`splitSourceDirs`). Direct path lookup runs first;
     * content-hash indexing over `res/` and `assets/` is built lazily on first miss.
     */
    internal class ApkAssetIndex(private val apkPaths: List<String>) {
        @Volatile private var hashIndex: Map<String, List<ApkEntryLocation>>? = null
        private val indexLock = Any()

        private fun ensureHashIndex(): Map<String, List<ApkEntryLocation>> {
            hashIndex?.let { return it }
            synchronized(indexLock) {
                hashIndex?.let { return it }
                val map = HashMap<String, MutableList<ApkEntryLocation>>()
                val buffer = ByteArray(IO_BUFFER_SIZE)
                for (apkPath in apkPaths) {
                    val apkFile = File(apkPath)
                    if (!apkFile.isFile) continue
                    try {
                        ZipFile(apkFile).use { zipFile ->
                            val entries = zipFile.entries()
                            while (entries.hasMoreElements()) {
                                val entry = entries.nextElement()
                                if (entry.isDirectory) continue
                                val name = entry.name
                                if (!name.startsWith("res/") && !name.startsWith("assets/")) continue
                                if (entry.size > BundleBsPatch.MAX_PATCH_INPUT_BYTES.toLong()) continue
                                val digest = MessageDigest.getInstance("SHA-256")
                                var totalRead = 0L
                                var exceeded = false
                                try {
                                    zipFile.getInputStream(entry).use { input ->
                                        while (true) {
                                            val count = input.read(buffer)
                                            if (count <= 0) break
                                            totalRead += count.toLong()
                                            if (totalRead > BundleBsPatch.MAX_PATCH_INPUT_BYTES.toLong()) {
                                                exceeded = true
                                                break
                                            }
                                            digest.update(buffer, 0, count)
                                        }
                                    }
                                } catch (_: Exception) {
                                    continue
                                }
                                if (exceeded) continue
                                val hex = bytesToHex(digest.digest())
                                map.getOrPut(hex) { ArrayList(1) }.add(ApkEntryLocation(apkPath, name, totalRead))
                            }
                        }
                    } catch (_: Exception) {
                        // Ignore unreadable split APKs; other splits may still match.
                    }
                }
                hashIndex = map
                return map
            }
        }

        fun copyMatchingEntry(
            candidateEntryNames: List<String>,
            destinationFile: File,
            expectedHash: String,
            expectedSize: Long?,
            sha256OfFile: (String) -> String?,
            allowHashScan: Boolean = true,
            maxBytes: Long = MAX_BUNDLE_UNCOMPRESSED_BYTES,
            reserveBytes: ((Long) -> Boolean)? = null,
            releaseBytes: ((Long) -> Unit)? = null,
        ): Boolean {
            if (apkPaths.isEmpty()) return false
            val normHash = normalizeSha256(expectedHash) ?: return false

            if (candidateEntryNames.isNotEmpty() &&
                copyMatchingZipEntryFromApks(
                    apkPaths = apkPaths,
                    candidateEntryNames = candidateEntryNames,
                    destinationFile = destinationFile,
                    expectedHash = normHash,
                    expectedSize = expectedSize,
                    sha256OfFile = sha256OfFile,
                    maxBytes = maxBytes,
                    reserveBytes = reserveBytes,
                    releaseBytes = releaseBytes,
                )
            ) {
                return true
            }

            if (!allowHashScan) return false

            val indexedCandidates = ensureHashIndex()[normHash] ?: return false
            for (loc in indexedCandidates) {
                if (expectedSize != null && loc.size != expectedSize) continue
                if (loc.size > maxBytes) continue
                if (copyMatchingZipEntryFromApks(
                        apkPaths = listOf(loc.apkPath),
                        candidateEntryNames = listOf(loc.entryName),
                        destinationFile = destinationFile,
                        expectedHash = normHash,
                        expectedSize = expectedSize,
                        sha256OfFile = sha256OfFile,
                        maxBytes = maxBytes,
                        reserveBytes = reserveBytes,
                        releaseBytes = releaseBytes,
                    )
                ) {
                    return true
                }
            }
            return false
        }
    }

    private val ioBufferPool = ThreadLocal<SoftReference<ByteArray>>()

    private fun acquireIoBuffer(): ByteArray {
        val cached = ioBufferPool.get()?.get()
        if (cached != null) return cached
        val created = ByteArray(IO_BUFFER_SIZE)
        ioBufferPool.set(SoftReference(created))
        return created
    }

    private fun exactRegularFileSize(file: File): Long? {
        if (!file.exists() || !file.isFile) return null
        return try {
            FileInputStream(file).use { it.channel.size() }.takeIf { it >= 0L }
        } catch (_: Throwable) {
            null
        }
    }

    internal fun matchedStreamSizeForSha256(
        input: java.io.InputStream,
        expectedHash: String,
        expectedSize: Long?,
        maxBytes: Long,
        buffer: ByteArray,
        initialDigest: MessageDigest? = null,
        initialBytes: Long = 0L,
    ): Long? {
        val digest = initialDigest ?: MessageDigest.getInstance("SHA-256")
        var totalBytes = initialBytes
        if (totalBytes > maxBytes) return null
        while (true) {
            val count = input.read(buffer)
            if (count <= 0) break
            totalBytes += count.toLong()
            if (totalBytes > maxBytes) return null
            digest.update(buffer, 0, count)
        }
        if (expectedSize != null && totalBytes != expectedSize) return null
        val actualHash = bytesToHex(digest.digest())
        return if (constantTimeEqualHex(actualHash, expectedHash)) totalBytes else null
    }

    internal fun streamMatchesSha256(
        input: java.io.InputStream,
        expectedHash: String,
        expectedSize: Long?,
        maxBytes: Long,
        buffer: ByteArray,
        initialDigest: MessageDigest? = null,
        initialBytes: Long = 0L,
    ): Boolean = matchedStreamSizeForSha256(
        input = input,
        expectedHash = expectedHash,
        expectedSize = expectedSize,
        maxBytes = maxBytes,
        buffer = buffer,
        initialDigest = initialDigest,
        initialBytes = initialBytes,
    ) != null

    fun copyMatchingZipEntryFromApks(
        apkPaths: List<String>,
        candidateEntryNames: List<String>,
        destinationFile: File,
        expectedHash: String,
        sha256OfFile: (String) -> String?,
        expectedSize: Long? = null,
        maxBytes: Long = MAX_BUNDLE_UNCOMPRESSED_BYTES,
        reserveBytes: ((Long) -> Boolean)? = null,
        releaseBytes: ((Long) -> Unit)? = null,
    ): Boolean {
        if (apkPaths.isEmpty() || candidateEntryNames.isEmpty()) return false
        if (maxBytes < 0L) return false
        val maxAllowedBytes = if (expectedSize != null) minOf(expectedSize, maxBytes) else maxBytes
        val buffer = acquireIoBuffer()
        for (apkPath in apkPaths) {
            val apkFile = File(apkPath)
            if (!apkFile.isFile) continue
            try {
                ZipFile(apkFile).use { zipFile ->
                    for (entryName in candidateEntryNames) {
                        val entry = zipFile.getEntry(entryName) ?: continue
                        if (entry.isDirectory) continue
                        if (entry.size >= 0L && entry.size > maxAllowedBytes) continue
                        var reserved = 0L
                        val ok = try {
                            if (reserveBytes != null && entry.size > 0L) {
                                if (!reserveBytes(entry.size)) {
                                    // Unmatched oversized candidates must NOT abort the update;
                                    // hash in memory (zero staging writes) and only reject on true match.
                                    val matchedOversized = zipFile.getInputStream(entry).use { input ->
                                        streamMatchesSha256(
                                            input = input,
                                            expectedHash = expectedHash,
                                            expectedSize = expectedSize,
                                            maxBytes = maxAllowedBytes,
                                            buffer = buffer,
                                        )
                                    }
                                    if (matchedOversized) {
                                        throw BundleDiffReconstructionException.SecurityRejected(
                                            "reconstructed bundle size exceeds maximum allowed",
                                        )
                                    }
                                    continue
                                }
                                reserved = entry.size
                            }
                            var written = 0L
                            var exceeded = false
                            var budgetDenied = false
                            val streamDigest = if (reserveBytes != null) MessageDigest.getInstance("SHA-256") else null
                            var matchedSizeWhenDenied: Long? = null
                            zipFile.getInputStream(entry).use { input ->
                                var output: FileOutputStream? = FileOutputStream(destinationFile)
                                try {
                                    while (true) {
                                        val count = input.read(buffer)
                                        if (count <= 0) break
                                        val nextWritten = written + count.toLong()
                                        if (nextWritten > maxAllowedBytes) {
                                            exceeded = true
                                            break
                                        }
                                        if (reserveBytes != null && nextWritten > reserved) {
                                            val delta = nextWritten - reserved
                                            if (!reserveBytes(delta)) {
                                                budgetDenied = true
                                                output?.close()
                                                output = null
                                                if (destinationFile.exists()) destinationFile.delete()
                                                if (reserved > 0L) {
                                                    releaseBytes?.invoke(reserved)
                                                    reserved = 0L
                                                }
                                                streamDigest?.update(buffer, 0, count)
                                                matchedSizeWhenDenied = matchedStreamSizeForSha256(
                                                    input = input,
                                                    expectedHash = expectedHash,
                                                    expectedSize = expectedSize,
                                                    maxBytes = maxAllowedBytes,
                                                    buffer = buffer,
                                                    initialDigest = streamDigest,
                                                    initialBytes = nextWritten,
                                                )
                                                break
                                            }
                                            reserved += delta
                                        }
                                        streamDigest?.update(buffer, 0, count)
                                        output?.write(buffer, 0, count)
                                        written = nextWritten
                                    }
                                } finally {
                                    output?.close()
                                }
                            }
                            if (budgetDenied) {
                                if (destinationFile.exists()) destinationFile.delete()
                                if (reserved > 0L) {
                                    releaseBytes?.invoke(reserved)
                                    reserved = 0L
                                }
                                val matchedSize = matchedSizeWhenDenied
                                if (matchedSize != null) {
                                    // Now that we hold 0 tentative bytes, reserve the exact verified
                                    // size (waiting for any other worker's tentative reservations).
                                    if (reserveBytes != null && reserveBytes(matchedSize)) {
                                        reserved = matchedSize
                                        var recopied = 0L
                                        var recopyExceeded = false
                                        zipFile.getInputStream(entry).use { retryInput ->
                                            FileOutputStream(destinationFile).use { retryOutput ->
                                                while (true) {
                                                    val count = retryInput.read(buffer)
                                                    if (count <= 0) break
                                                    val next = recopied + count.toLong()
                                                    if (next > matchedSize) {
                                                        recopyExceeded = true
                                                        break
                                                    }
                                                    retryOutput.write(buffer, 0, count)
                                                    recopied = next
                                                }
                                            }
                                        }
                                        if (!recopyExceeded && recopied == matchedSize) {
                                            val hash = sha256OfFile(destinationFile.absolutePath)
                                            if (hash != null && constantTimeEqualHex(hash, expectedHash)) {
                                                true
                                            } else {
                                                if (destinationFile.exists()) destinationFile.delete()
                                                releaseBytes?.invoke(reserved)
                                                reserved = 0L
                                                false
                                            }
                                        } else {
                                            if (destinationFile.exists()) destinationFile.delete()
                                            releaseBytes?.invoke(reserved)
                                            reserved = 0L
                                            false
                                        }
                                    } else {
                                        throw BundleDiffReconstructionException.SecurityRejected(
                                            "reconstructed bundle size exceeds maximum allowed",
                                        )
                                    }
                                } else {
                                    false
                                }
                            } else if (exceeded || (expectedSize != null && written != expectedSize)) {
                                if (destinationFile.exists()) destinationFile.delete()
                                if (reserved > 0L) {
                                    releaseBytes?.invoke(reserved)
                                    reserved = 0L
                                }
                                false
                            } else {
                                if (reserved > written) {
                                    releaseBytes?.invoke(reserved - written)
                                    reserved = written
                                }
                                val hash = sha256OfFile(destinationFile.absolutePath)
                                if (hash != null && constantTimeEqualHex(hash, expectedHash)) {
                                    true
                                } else {
                                    if (destinationFile.exists()) destinationFile.delete()
                                    if (reserved > 0L) {
                                        releaseBytes?.invoke(reserved)
                                        reserved = 0L
                                    }
                                    false
                                }
                            }
                        } catch (e: BundleDiffReconstructionException.SecurityRejected) {
                            if (destinationFile.exists()) destinationFile.delete()
                            if (reserved > 0L) {
                                releaseBytes?.invoke(reserved)
                                reserved = 0L
                            }
                            throw e
                        } catch (_: Exception) {
                            if (destinationFile.exists()) destinationFile.delete()
                            if (reserved > 0L) {
                                releaseBytes?.invoke(reserved)
                                reserved = 0L
                            }
                            false
                        }
                        if (ok) return true
                    }
                }
            } catch (e: BundleDiffReconstructionException.SecurityRejected) {
                throw e
            } catch (_: Exception) {
                if (destinationFile.exists()) destinationFile.delete()
            }
        }
        return false
    }

    fun parseAndValidateManifest(
        jsonContent: String,
        expectedAppType: String,
        expectedAppVersion: String,
        expectedBundleVersion: String,
    ): BundleDiffManifest {
        val root = try {
            StrictJsonParser(jsonContent).parseRootObject()
        } catch (e: Exception) {
            throw BundleDiffReconstructionException.FallbackRequired("diff-manifest.json is not valid JSON object")
        }

        val schemaRaw = root["schemaVersion"]
        val schemaVersion = (schemaRaw as? Number)?.let { num ->
            if (num is Long && num == EXPECTED_SCHEMA_VERSION.toLong()) EXPECTED_SCHEMA_VERSION else null
        } ?: throw BundleDiffReconstructionException.FallbackRequired("unsupported diff-manifest schemaVersion")

        val patchAlgorithm = root["patchAlgorithm"] as? String
        if (patchAlgorithm != EXPECTED_PATCH_ALGORITHM) {
            throw BundleDiffReconstructionException.FallbackRequired("unsupported diff-manifest patchAlgorithm")
        }

        val appType = root["appType"] as? String
        if (appType != expectedAppType) {
            throw BundleDiffReconstructionException.IntegrityFailed("diff-manifest appType mismatch")
        }

        val appVersion = root["appVersion"] as? String
        if (appVersion != expectedAppVersion) {
            throw BundleDiffReconstructionException.IntegrityFailed("diff-manifest appVersion mismatch")
        }

        val targetBundleVersion = root["targetBundleVersion"] as? String
        if (targetBundleVersion != expectedBundleVersion) {
            throw BundleDiffReconstructionException.IntegrityFailed("diff-manifest targetBundleVersion mismatch")
        }

        val hashAlgorithm = root["hashAlgorithm"] as? String
        if (hashAlgorithm != EXPECTED_HASH_ALGORITHM) {
            throw BundleDiffReconstructionException.FallbackRequired("unsupported diff-manifest hashAlgorithm")
        }

        val targetMetadataSha256 = root["targetMetadataSha256"] as? String
        if (!isHex64(targetMetadataSha256)) {
            throw BundleDiffReconstructionException.IntegrityFailed("invalid diff-manifest targetMetadataSha256")
        }

        val baseAppVersion = root["baseAppVersion"] as? String ?: ""
        val baseMetadataSha256 = (root["baseMetadataSha256"] as? String ?: "").lowercase()

        val changedFiles = parseHashMap(root["changedFiles"], "changedFiles")
        val reusedFiles = parseHashMap(root["reusedFiles"], "reusedFiles")
        val patchedFiles = parsePatchedFilesMap(root["patchedFiles"])

        for (relPath in changedFiles.keys) {
            if (reusedFiles.containsKey(relPath) || patchedFiles.containsKey(relPath)) {
                throw BundleDiffReconstructionException.FallbackRequired(
                    "overlapping path in changedFiles: $relPath",
                )
            }
        }
        for (relPath in reusedFiles.keys) {
            if (patchedFiles.containsKey(relPath)) {
                throw BundleDiffReconstructionException.FallbackRequired(
                    "overlapping path in reusedFiles and patchedFiles: $relPath",
                )
            }
        }

        val reuseSources = LinkedHashMap<String, List<String>>()
        if (root.containsKey("reuseSources")) {
            val rawSources = root["reuseSources"] as? Map<*, *>
                ?: throw BundleDiffReconstructionException.FallbackRequired("invalid reuseSources object")
            for ((k, v) in rawSources) {
                val relPath = k as? String
                    ?: throw BundleDiffReconstructionException.FallbackRequired("non-string key in reuseSources")
                if (!isSafeRelativeBundlePath(relPath)) {
                    throw BundleDiffReconstructionException.SecurityRejected("unsafe path in reuseSources: $relPath")
                }
                if (!reusedFiles.containsKey(relPath)) {
                    throw BundleDiffReconstructionException.FallbackRequired("reuseSources key not in reusedFiles: $relPath")
                }
                reuseSources[relPath] = parseSourceHints(v, "reuseSources[$relPath]")
            }
        }

        val deletedFiles = mutableListOf<String>()
        if (root.containsKey("deletedFiles")) {
            val rawDeleted = root["deletedFiles"] as? List<*>
                ?: throw BundleDiffReconstructionException.FallbackRequired("invalid deletedFiles array")
            for (item in rawDeleted) {
                val path = item as? String
                    ?: throw BundleDiffReconstructionException.FallbackRequired("non-string entry in deletedFiles")
                if (!isSafeRelativeBundlePath(path)) {
                    throw BundleDiffReconstructionException.SecurityRejected("unsafe path in deletedFiles: $path")
                }
                deletedFiles.add(path)
            }
        }

        return BundleDiffManifest(
            schemaVersion = schemaVersion,
            patchAlgorithm = patchAlgorithm,
            appType = appType,
            appVersion = appVersion,
            baseAppVersion = baseAppVersion,
            baseMetadataSha256 = baseMetadataSha256,
            targetBundleVersion = targetBundleVersion,
            targetMetadataSha256 = targetMetadataSha256!!.lowercase(),
            hashAlgorithm = hashAlgorithm,
            changedFiles = changedFiles,
            reusedFiles = reusedFiles,
            reuseSources = reuseSources,
            patchedFiles = patchedFiles,
            deletedFiles = deletedFiles,
        )
    }

    private fun parseNonNegativeInt(raw: Any?, fieldName: String): Int {
        val value = (raw as? Long)
            ?: throw BundleDiffReconstructionException.FallbackRequired("invalid integer $fieldName")
        if (value < 0L || value > Int.MAX_VALUE.toLong()) {
            throw BundleDiffReconstructionException.FallbackRequired("out-of-range integer $fieldName")
        }
        return value.toInt()
    }

    private fun parseSourceHints(raw: Any?, fieldName: String): List<String> {
        val list = raw as? List<*>
            ?: throw BundleDiffReconstructionException.FallbackRequired("invalid $fieldName array")
        if (list.size > MAX_SOURCE_PATH_HINTS) {
            throw BundleDiffReconstructionException.FallbackRequired("$fieldName exceeds max hints")
        }
        val result = ArrayList<String>(list.size)
        for (item in list) {
            val hint = item as? String
                ?: throw BundleDiffReconstructionException.FallbackRequired("non-string entry in $fieldName")
            if (!isSafeSourceHintPath(hint)) {
                throw BundleDiffReconstructionException.SecurityRejected("unsafe source hint path in $fieldName: $hint")
            }
            result.add(hint)
        }
        return result
    }

    private fun parsePatchedFilesMap(rawValue: Any?): Map<String, BundlePatchedFileEntry> {
        val rawMap = rawValue as? Map<*, *>
            ?: throw BundleDiffReconstructionException.FallbackRequired("missing or invalid patchedFiles")
        val result = LinkedHashMap<String, BundlePatchedFileEntry>(rawMap.size)
        val seenPatchPaths = HashSet<String>(rawMap.size)
        for ((k, v) in rawMap) {
            val relPath = k as? String
                ?: throw BundleDiffReconstructionException.FallbackRequired("non-string key in patchedFiles")
            if (!isSafeRelativeBundlePath(relPath)) {
                throw BundleDiffReconstructionException.SecurityRejected("unsafe relative path in patchedFiles: $relPath")
            }
            val obj = v as? Map<*, *>
                ?: throw BundleDiffReconstructionException.FallbackRequired("invalid patchedFiles entry for $relPath")
            val hash = obj["hash"] as? String
            val baseSha256 = obj["baseSha256"] as? String
            val patchSha256 = obj["patchSha256"] as? String
            if (!isHex64(hash) || !isHex64(baseSha256) || !isHex64(patchSha256)) {
                throw BundleDiffReconstructionException.FallbackRequired("invalid hashes in patchedFiles for $relPath")
            }
            val basePath = obj["basePath"] as? String
            if (basePath == null || !isSafeRelativeBundlePath(basePath)) {
                throw BundleDiffReconstructionException.SecurityRejected("unsafe basePath in patchedFiles for $relPath")
            }
            val patchPath = obj["patchPath"] as? String
            if (patchPath == null || !isSafePatchRelativePath(patchPath)) {
                throw BundleDiffReconstructionException.SecurityRejected("unsafe patchPath in patchedFiles for $relPath")
            }
            if (!seenPatchPaths.add(patchPath)) {
                throw BundleDiffReconstructionException.FallbackRequired("duplicate patchPath in patchedFiles: $patchPath")
            }
            val baseSize = parseNonNegativeInt(obj["baseSize"], "baseSize")
            val targetSize = parseNonNegativeInt(obj["targetSize"], "targetSize")
            val patchSize = parseNonNegativeInt(obj["patchSize"], "patchSize")
            if (patchSize < BundleBsPatch.HEADER_BYTES) {
                throw BundleDiffReconstructionException.FallbackRequired("patchSize too small for $relPath")
            }
            if (baseSize > BundleBsPatch.MAX_PATCH_INPUT_BYTES ||
                targetSize > BundleBsPatch.MAX_PATCH_OUTPUT_BYTES ||
                patchSize > BundleBsPatch.MAX_PATCH_FILE_BYTES
            ) {
                throw BundleDiffReconstructionException.SecurityRejected("patchedFiles size exceeds limit for $relPath")
            }
            val baseSourcePaths = if (obj.containsKey("baseSourcePaths")) {
                parseSourceHints(obj["baseSourcePaths"], "baseSourcePaths[$relPath]")
            } else {
                emptyList()
            }
            result[relPath] = BundlePatchedFileEntry(
                hash = hash!!.lowercase(),
                basePath = basePath,
                baseSha256 = baseSha256!!.lowercase(),
                baseSize = baseSize,
                baseSourcePaths = baseSourcePaths,
                patchPath = patchPath,
                patchSha256 = patchSha256!!.lowercase(),
                patchSize = patchSize,
                targetSize = targetSize,
            )
        }
        return result
    }

    private fun parseHashMap(rawValue: Any?, fieldName: String): Map<String, String> {
        val rawMap = rawValue as? Map<*, *>
            ?: throw BundleDiffReconstructionException.FallbackRequired("missing or invalid $fieldName")
        val result = LinkedHashMap<String, String>(rawMap.size)
        for ((k, v) in rawMap) {
            val relPath = k as? String
                ?: throw BundleDiffReconstructionException.FallbackRequired("non-string key in $fieldName")
            if (!isSafeRelativeBundlePath(relPath)) {
                throw BundleDiffReconstructionException.SecurityRejected("unsafe relative path in $fieldName: $relPath")
            }
            val hash = v as? String
            if (!isHex64(hash)) {
                throw BundleDiffReconstructionException.FallbackRequired("invalid sha256 in $fieldName for $relPath")
            }
            result[relPath] = hash!!.lowercase()
        }
        return result
    }

    private fun confinedExistingFile(
        baseDir: File,
        relativePath: String,
        fileSystem: BundleFileSystem,
        allowPatchPath: Boolean = false,
    ): File? {
        val valid = if (allowPatchPath) isSafePatchRelativePath(relativePath) else isSafeSourceHintPath(relativePath)
        if (!valid) return null
        val resolvedBase = try { baseDir.canonicalPath } catch (_: Exception) { return null }
        var current = baseDir
        val components = relativePath.split('/')
        for (index in components.indices) {
            current = File(current, components[index])
            val expectedType = if (index == components.lastIndex) BundleFileType.REGULAR else BundleFileType.DIRECTORY
            if (fileSystem.lstat(current)?.type != expectedType) return null
        }
        val resolvedFile = try { current.canonicalPath } catch (_: Exception) { return null }
        if (!resolvedFile.startsWith(resolvedBase + File.separator)) return null
        return current
    }

    private fun confinedDestinationFile(baseDir: File, relativePath: String, fileSystem: BundleFileSystem): File? {
        if (!isSafeRelativeBundlePath(relativePath)) return null
        val resolvedBase = try { baseDir.canonicalPath } catch (_: Exception) { return null }
        val components = relativePath.split('/')
        var current = baseDir
        for (idx in components.indices) {
            current = File(current, components[idx])
            val type = fileSystem.lstat(current)?.type
            if (type == BundleFileType.SYMLINK) return null
            if (idx < components.lastIndex && type != null && type != BundleFileType.DIRECTORY) return null
        }
        val resolvedFile = try { current.canonicalPath } catch (_: Exception) { return null }
        if (!resolvedFile.startsWith(resolvedBase + File.separator)) return null
        return current
    }

    fun validateManifestAgainstTargetMetadata(
        manifest: BundleDiffManifest,
        targetFileEntries: Map<String, String>,
        maxEntries: Int = MAX_BUNDLE_ENTRIES,
    ) {
        val totalFiles = manifest.changedFiles.size + manifest.reusedFiles.size + manifest.patchedFiles.size
        if (totalFiles > maxEntries || targetFileEntries.size > maxEntries) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "bundle entry count exceeds maximum allowed ($maxEntries)",
            )
        }
        if (totalFiles != targetFileEntries.size) {
            throw BundleDiffReconstructionException.FallbackRequired(
                "diff-manifest file count ($totalFiles) != metadata.json file count (${targetFileEntries.size})",
            )
        }
        for ((relPath, expectedHash) in targetFileEntries) {
            if (!isSafeRelativeBundlePath(relPath)) {
                throw BundleDiffReconstructionException.SecurityRejected("unsafe relative path in metadata.json: $relPath")
            }
            if (!isHex64(expectedHash)) {
                throw BundleDiffReconstructionException.FallbackRequired("invalid sha256 in metadata.json for $relPath")
            }
            val manifestHash = manifest.changedFiles[relPath]
                ?: manifest.reusedFiles[relPath]
                ?: manifest.patchedFiles[relPath]?.hash
            if (manifestHash == null || !constantTimeEqualHex(manifestHash, expectedHash)) {
                throw BundleDiffReconstructionException.FallbackRequired("diff-manifest partition mismatch for $relPath")
            }
        }
        for (deletedPath in manifest.deletedFiles) {
            if (targetFileEntries.containsKey(deletedPath) ||
                manifest.changedFiles.containsKey(deletedPath) ||
                manifest.reusedFiles.containsKey(deletedPath) ||
                manifest.patchedFiles.containsKey(deletedPath)
            ) {
                throw BundleDiffReconstructionException.FallbackRequired("deletedFiles entry present in target bundle: $deletedPath")
            }
        }
    }

    private fun comparePathComponents(a: String, b: String): Int {
        var i = 0
        var j = 0
        while (i < a.length && j < b.length) {
            val slashA = a.indexOf('/', i)
            val slashB = b.indexOf('/', j)
            val endA = if (slashA == -1) a.length else slashA
            val endB = if (slashB == -1) b.length else slashB
            val lenA = endA - i
            val lenB = endB - j
            val minLen = minOf(lenA, lenB)
            for (k in 0 until minLen) {
                val ca = a[i + k]
                val cb = b[j + k]
                if (ca != cb) return ca.code - cb.code
            }
            if (lenA != lenB) return lenA - lenB
            i = if (slashA == -1) a.length else slashA + 1
            j = if (slashB == -1) b.length else slashB + 1
        }
        return when {
            i == a.length && j == b.length -> 0
            i == a.length -> -1
            else -> 1
        }
    }

    /**
     * Validates that every destination path across changedFiles, reusedFiles, and patchedFiles
     * is safe, unique (case-insensitively only when [caseInsensitive] is true), and free of
     * file-vs-directory prefix collisions (e.g. `a` vs `a/b`) using O(N) memory.
     */
    fun validateDestinationPathsDisjoint(
        manifest: BundleDiffManifest,
        caseInsensitive: Boolean = false,
    ) {
        val total = manifest.changedFiles.size + manifest.reusedFiles.size + manifest.patchedFiles.size
        val normalized = ArrayList<String>(total + RESERVED_CONTROL_NAMES.size)
        for (control in RESERVED_CONTROL_NAMES) {
            val canonical = java.text.Normalizer.normalize(control, java.text.Normalizer.Form.NFC)
            val key = if (caseInsensitive) {
                java.text.Normalizer.normalize(
                    canonical.lowercase(java.util.Locale.ROOT),
                    java.text.Normalizer.Form.NFC,
                )
            } else {
                canonical
            }
            normalized.add(key)
        }
        val addAll: (Set<String>) -> Unit = { paths ->
            for (relPath in paths) {
                if (!isSafeRelativeBundlePath(relPath)) {
                    throw BundleDiffReconstructionException.SecurityRejected("unsafe destination path in manifest: $relPath")
                }
                val canonical = java.text.Normalizer.normalize(relPath, java.text.Normalizer.Form.NFC)
                val key = if (caseInsensitive) {
                    java.text.Normalizer.normalize(
                        canonical.lowercase(java.util.Locale.ROOT),
                        java.text.Normalizer.Form.NFC,
                    )
                } else {
                    canonical
                }
                normalized.add(key)
            }
        }
        addAll(manifest.changedFiles.keys)
        addAll(manifest.reusedFiles.keys)
        addAll(manifest.patchedFiles.keys)

        normalized.sortWith(::comparePathComponents)
        for (idx in 1 until normalized.size) {
            val prev = normalized[idx - 1]
            val curr = normalized[idx]
            if (curr == prev) {
                throw BundleDiffReconstructionException.SecurityRejected("destination path collision in manifest: $curr")
            }
            if (curr.length > prev.length && curr.startsWith(prev) && curr[prev.length] == '/') {
                throw BundleDiffReconstructionException.SecurityRejected("destination file/directory path conflict in manifest")
            }
        }
    }

    private class AtomicReuseCoordinator(
        initialBytes: Long,
        private val maxTotalBytes: Long,
        private val isCancelled: (() -> Boolean)?,
    ) {
        private val budgetLock = java.util.concurrent.locks.ReentrantLock()
        private val budgetChanged = budgetLock.newCondition()
        private var committedBytes: Long = initialBytes
        private var tentativeBytes: Long = 0L
        private val nextIndex = AtomicInteger(0)
        private val recordedError = AtomicReference<Throwable?>(null)

        fun nextWorkIndex(limit: Int): Int {
            if (shouldStop()) return -1
            val idx = nextIndex.getAndIncrement()
            return if (idx < limit) idx else -1
        }

        fun shouldStop(): Boolean = recordedError.get() != null || (isCancelled?.invoke() == true)

        /**
         * Reserves [bytes] in the tentative budget so staging writes never exceed [maxTotalBytes].
         * When [waitForTentative] is true (caller holds no tentative bytes), waits for other
         * workers' tentative reservations to commit or release if [bytes] still fits in the
         * committed budget (`maxTotalBytes - committedBytes`). Callers that already hold tentative
         * bytes pass `waitForTentative = false` so concurrent workers can never deadlock.
         */
        fun reserveTentative(bytes: Long, waitForTentative: Boolean = true): Boolean {
            if (bytes < 0L) return false
            budgetLock.lock()
            try {
                while (true) {
                    if (shouldStop()) return false
                    if (bytes > maxTotalBytes - committedBytes) {
                        return false
                    }
                    if (bytes <= maxTotalBytes - committedBytes - tentativeBytes) {
                        tentativeBytes += bytes
                        return true
                    }
                    if (!waitForTentative || tentativeBytes == 0L) {
                        return false
                    }
                    try {
                        budgetChanged.await(50L, java.util.concurrent.TimeUnit.MILLISECONDS)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                        return false
                    }
                }
            } finally {
                budgetLock.unlock()
            }
        }

        fun commitTentative(bytes: Long) {
            if (bytes <= 0L) return
            budgetLock.lock()
            try {
                val moved = minOf(bytes, tentativeBytes)
                tentativeBytes -= moved
                committedBytes += moved
                budgetChanged.signalAll()
            } finally {
                budgetLock.unlock()
            }
        }

        fun releaseTentative(bytes: Long) {
            if (bytes <= 0L) return
            budgetLock.lock()
            try {
                tentativeBytes = (tentativeBytes - bytes).coerceAtLeast(0L)
                budgetChanged.signalAll()
            } finally {
                budgetLock.unlock()
            }
        }

        fun recordError(error: Throwable) {
            val isSecurity = error is BundleDiffReconstructionException.SecurityRejected || error is SecurityException
            var updated = false
            while (true) {
                val existing = recordedError.get()
                val existingIsSecurity =
                    existing is BundleDiffReconstructionException.SecurityRejected || existing is SecurityException
                if (existing == null) {
                    if (recordedError.compareAndSet(null, error)) {
                        updated = true
                        break
                    }
                } else if (isSecurity && !existingIsSecurity) {
                    if (recordedError.compareAndSet(existing, error)) {
                        updated = true
                        break
                    }
                } else {
                    break
                }
            }
            if (updated) {
                budgetLock.lock()
                try {
                    budgetChanged.signalAll()
                } finally {
                    budgetLock.unlock()
                }
            }
        }

        fun currentCommittedBytes(): Long {
            budgetLock.lock()
            try {
                return committedBytes
            } finally {
                budgetLock.unlock()
            }
        }
        fun firstError(): Throwable? = recordedError.get()
    }

    private data class PlannedReuseItem(
        val relPath: String,
        val expectedHash: String,
        val destFile: File,
        val sourceHints: List<String>,
        val preferApkHintFirst: Boolean,
    )

    fun reconstruct(
        stagingDir: File,
        manifest: BundleDiffManifest,
        candidateBundleDirs: List<File>,
        sha256OfFile: (String) -> String?,
        builtinCopy: (relativePath: String, sourceHints: List<String>, destinationFile: File, expectedHash: String) -> Boolean,
        fileSystem: BundleFileSystem,
        builtinExtractBase: (basePath: String, targetRelativePath: String, sourceHints: List<String>, destinationFile: File, expectedBaseSha256: String, expectedBaseSize: Int) -> Boolean = { _, _, _, _, _, _ -> false },
        maxEntries: Int = MAX_BUNDLE_ENTRIES,
        maxTotalBytes: Long = MAX_BUNDLE_UNCOMPRESSED_BYTES,
        reuseConcurrency: Int = defaultReuseConcurrency(manifest.reusedFiles.size),
        telemetry: BundleDiffPerfTelemetry? = null,
        isCancelled: (() -> Boolean)? = null,
        caseInsensitivePaths: Boolean = false,
        builtinCopyWithBudget: ((relativePath: String, sourceHints: List<String>, destinationFile: File, expectedHash: String, reserveBytes: (Long) -> Boolean, releaseBytes: (Long) -> Unit) -> Boolean)? = null,
    ) {
        val totalDeclaredEntries = manifest.changedFiles.size + manifest.reusedFiles.size + manifest.patchedFiles.size
        if (totalDeclaredEntries > maxEntries) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "reconstructed entry count exceeds maximum allowed ($maxEntries)",
            )
        }
        validateDestinationPathsDisjoint(manifest, caseInsensitive = caseInsensitivePaths)

        val orderedReused = manifest.reusedFiles.entries.toList()
        val effectiveWorkers = if (orderedReused.size >= 4) {
            reuseConcurrency.coerceIn(1, minOf(4, orderedReused.size))
        } else {
            1
        }
        telemetry?.setPlan(
            changed = manifest.changedFiles.size,
            reused = manifest.reusedFiles.size,
            patched = manifest.patchedFiles.size,
            workers = effectiveWorkers,
            candidateDirs = candidateBundleDirs.size,
        )

        val timedSha256: (String) -> String? = { path ->
            val t0 = BundleDiffPerfTelemetry.nowNs()
            val res = sha256OfFile(path)
            telemetry?.addDigest(t0)
            res
        }

        var cumulativeEntries = 0
        var cumulativeBytes = 0L

        val metadataFile = File(stagingDir, "metadata.json")
        if (metadataFile.exists() && metadataFile.isFile) {
            cumulativeEntries += 1
            if (cumulativeEntries > maxEntries) {
                throw BundleDiffReconstructionException.SecurityRejected(
                    "reconstructed entry count exceeds maximum allowed ($maxEntries)",
                )
            }
            val metaSize = exactRegularFileSize(metadataFile)
                ?: throw BundleDiffReconstructionException.FallbackRequired("failed to read metadata size")
            if (metaSize > maxTotalBytes - cumulativeBytes) {
                throw BundleDiffReconstructionException.SecurityRejected(
                    "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                )
            }
            cumulativeBytes += metaSize
        }

        // 1. Verify every changedFile exists in stagingDir and matches expected sha256.
        val changedStart = BundleDiffPerfTelemetry.nowNs()
        for ((relPath, expectedHash) in manifest.changedFiles) {
            if (isCancelled?.invoke() == true) {
                throw BundleDiffReconstructionException.FallbackRequired("reconstruction cancelled")
            }
            cumulativeEntries += 1
            if (cumulativeEntries > maxEntries) {
                throw BundleDiffReconstructionException.SecurityRejected(
                    "reconstructed entry count exceeds maximum allowed ($maxEntries)",
                )
            }
            val stagedFile = confinedExistingFile(stagingDir, relPath, fileSystem)
                ?: throw BundleDiffReconstructionException.FallbackRequired("changed file missing or unsafe: $relPath")
            val fileSize = exactRegularFileSize(stagedFile)
                ?: throw BundleDiffReconstructionException.FallbackRequired("failed to read changed file size: $relPath")
            if (fileSize > maxTotalBytes - cumulativeBytes) {
                throw BundleDiffReconstructionException.SecurityRejected(
                    "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                )
            }
            cumulativeBytes += fileSize
            telemetry?.recordChangedBytes(fileSize)
            val actualHash = timedSha256(stagedFile.absolutePath)
            if (actualHash == null || !constantTimeEqualHex(actualHash, expectedHash)) {
                throw BundleDiffReconstructionException.FallbackRequired("changed file sha256 mismatch: $relPath")
            }
        }
        telemetry?.addChanged(changedStart)

        // 2. Reconstruct every reusedFile from local OTA dirs or built-in app bundle.
        // Pre-validate destinations and pre-create unique parent directories serially before spawning workers.
        val reuseStart = BundleDiffPerfTelemetry.nowNs()
        if (cumulativeEntries + orderedReused.size > maxEntries) {
            throw BundleDiffReconstructionException.SecurityRejected(
                "reconstructed entry count exceeds maximum allowed ($maxEntries)",
            )
        }
        val plannedReused = ArrayList<PlannedReuseItem>(orderedReused.size)
        val createdParents = HashSet<String>()
        for ((relPath, expectedHash) in orderedReused) {
            val destFile = confinedDestinationFile(stagingDir, relPath, fileSystem)
                ?: throw BundleDiffReconstructionException.SecurityRejected(
                    "unsafe destination path for reused file: $relPath",
                )
            if (destFile.exists()) {
                destFile.delete()
            }
            val parent = destFile.parentFile
            if (parent != null && createdParents.add(parent.absolutePath)) {
                if (!parent.exists() && !parent.mkdirs()) {
                    throw BundleDiffReconstructionException.FallbackRequired("failed to create staging dir for $relPath")
                }
            }
            if (confinedDestinationFile(stagingDir, relPath, fileSystem) == null) {
                throw BundleDiffReconstructionException.SecurityRejected("symlink appeared along destination path: $relPath")
            }
            val hints = manifest.reuseSources[relPath].orEmpty()
            plannedReused.add(
                PlannedReuseItem(
                    relPath = relPath,
                    expectedHash = expectedHash,
                    destFile = destFile,
                    sourceHints = hints,
                    preferApkHintFirst = hasExplicitApkSourceHint(hints),
                ),
            )
        }
        cumulativeEntries += plannedReused.size

        val coordinator = AtomicReuseCoordinator(
            initialBytes = cumulativeBytes,
            maxTotalBytes = maxTotalBytes,
            isCancelled = isCancelled,
        )

        fun tryHistoryReuse(item: PlannedReuseItem, copyBuffer: ByteArray): Long? {
            for (candidateDir in candidateBundleDirs) {
                if (coordinator.shouldStop()) return null
                val sourceFile = confinedExistingFile(candidateDir, item.relPath, fileSystem) ?: continue
                val sourceHash = timedSha256(sourceFile.absolutePath) ?: continue
                if (!constantTimeEqualHex(sourceHash, item.expectedHash)) continue
                val sourceSize = exactRegularFileSize(sourceFile) ?: continue
                if (!coordinator.reserveTentative(sourceSize, waitForTentative = true)) {
                    if (!coordinator.shouldStop()) {
                        coordinator.recordError(
                            BundleDiffReconstructionException.SecurityRejected(
                                "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                            ),
                        )
                    }
                    return null
                }
                if (coordinator.shouldStop()) {
                    coordinator.releaseTentative(sourceSize)
                    return null
                }
                try {
                    val copyT0 = BundleDiffPerfTelemetry.nowNs()
                    val ok = copyFileAndVerify(sourceFile, item.destFile, item.expectedHash, timedSha256, copyBuffer)
                    telemetry?.addCopy(copyT0)
                    if (ok) {
                        val destSize = exactRegularFileSize(item.destFile)
                        if (destSize == null) {
                            item.destFile.delete()
                            coordinator.releaseTentative(sourceSize)
                            continue
                        }
                        if (destSize > sourceSize) {
                            if (!coordinator.reserveTentative(destSize - sourceSize, waitForTentative = false)) {
                                item.destFile.delete()
                                coordinator.releaseTentative(sourceSize)
                                if (!coordinator.shouldStop()) {
                                    // Re-check against committed budget (waiting for other tentative holders) before rejecting.
                                    if (!coordinator.reserveTentative(destSize, waitForTentative = true)) {
                                        if (!coordinator.shouldStop()) {
                                            coordinator.recordError(
                                                BundleDiffReconstructionException.SecurityRejected(
                                                    "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                                                ),
                                            )
                                        }
                                        return null
                                    }
                                    coordinator.releaseTentative(destSize)
                                }
                                continue
                            }
                        } else if (destSize < sourceSize) {
                            coordinator.releaseTentative(sourceSize - destSize)
                        }
                        coordinator.commitTentative(destSize)
                        return destSize
                    }
                    coordinator.releaseTentative(sourceSize)
                } catch (t: Throwable) {
                    if (item.destFile.exists()) item.destFile.delete()
                    coordinator.releaseTentative(sourceSize)
                    throw t
                }
            }
            return null
        }

        fun tryBuiltinReuse(item: PlannedReuseItem): Long? {
            if (coordinator.shouldStop()) return null
            if (builtinCopyWithBudget != null) {
                var reservedForItem = 0L
                var deniedDueToStop = false
                val reserveForItem: (Long) -> Boolean = { bytes ->
                    val ok = coordinator.reserveTentative(bytes, waitForTentative = (reservedForItem == 0L))
                    if (ok) {
                        reservedForItem += bytes
                    } else if (coordinator.shouldStop()) {
                        deniedDueToStop = true
                    }
                    ok
                }
                val releaseForItem: (Long) -> Unit = { bytes ->
                    val toRelease = minOf(bytes, reservedForItem)
                    if (toRelease > 0L) {
                        reservedForItem -= toRelease
                        coordinator.releaseTentative(toRelease)
                    }
                }
                try {
                    val copyT0 = BundleDiffPerfTelemetry.nowNs()
                    val ok = builtinCopyWithBudget(
                        item.relPath,
                        item.sourceHints,
                        item.destFile,
                        item.expectedHash,
                        reserveForItem,
                        releaseForItem,
                    )
                    telemetry?.addCopy(copyT0)
                    if (ok) {
                        val copiedSize = exactRegularFileSize(item.destFile)
                        if (copiedSize == null) {
                            if (item.destFile.exists()) item.destFile.delete()
                            releaseForItem(reservedForItem)
                            return null
                        }
                        if (copiedSize > reservedForItem) {
                            if (!reserveForItem(copiedSize - reservedForItem)) {
                                item.destFile.delete()
                                releaseForItem(reservedForItem)
                                if (!coordinator.shouldStop()) {
                                    if (!coordinator.reserveTentative(copiedSize, waitForTentative = true)) {
                                        if (!coordinator.shouldStop()) {
                                            coordinator.recordError(
                                                BundleDiffReconstructionException.SecurityRejected(
                                                    "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                                                ),
                                            )
                                        }
                                        return null
                                    }
                                    coordinator.releaseTentative(copiedSize)
                                }
                                return null
                            }
                        } else if (copiedSize < reservedForItem) {
                            releaseForItem(reservedForItem - copiedSize)
                        }
                        val copiedHash = timedSha256(item.destFile.absolutePath)
                        if (copiedHash != null && constantTimeEqualHex(copiedHash, item.expectedHash)) {
                            val toCommit = reservedForItem
                            reservedForItem = 0L
                            coordinator.commitTentative(toCommit)
                            return copiedSize
                        }
                        item.destFile.delete()
                        releaseForItem(reservedForItem)
                    } else {
                        if (item.destFile.exists()) item.destFile.delete()
                        releaseForItem(reservedForItem)
                    }
                } catch (t: Throwable) {
                    if (item.destFile.exists()) item.destFile.delete()
                    releaseForItem(reservedForItem)
                    if (deniedDueToStop && t is BundleDiffReconstructionException.SecurityRejected && coordinator.shouldStop()) {
                        return null
                    }
                    throw t
                }
                return null
            }
            try {
                val copyT0 = BundleDiffPerfTelemetry.nowNs()
                val ok = builtinCopy(item.relPath, item.sourceHints, item.destFile, item.expectedHash)
                telemetry?.addCopy(copyT0)
                if (ok) {
                    val copiedSize = exactRegularFileSize(item.destFile)
                    if (copiedSize == null) {
                        if (item.destFile.exists()) item.destFile.delete()
                        return null
                    }
                    if (!coordinator.reserveTentative(copiedSize, waitForTentative = true)) {
                        item.destFile.delete()
                        if (!coordinator.shouldStop()) {
                            coordinator.recordError(
                                BundleDiffReconstructionException.SecurityRejected(
                                    "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                                ),
                            )
                        }
                        return null
                    }
                    val copiedHash = try {
                        timedSha256(item.destFile.absolutePath)
                    } catch (t: Throwable) {
                        if (item.destFile.exists()) item.destFile.delete()
                        coordinator.releaseTentative(copiedSize)
                        throw t
                    }
                    if (copiedHash != null && constantTimeEqualHex(copiedHash, item.expectedHash)) {
                        coordinator.commitTentative(copiedSize)
                        return copiedSize
                    }
                    item.destFile.delete()
                    coordinator.releaseTentative(copiedSize)
                } else if (item.destFile.exists()) {
                    item.destFile.delete()
                }
            } catch (t: Throwable) {
                if (item.destFile.exists()) item.destFile.delete()
                throw t
            }
            return null
        }

        val workerBody = Runnable {
            try {
                val copyBuffer = acquireIoBuffer()
                while (true) {
                    val idx = coordinator.nextWorkIndex(plannedReused.size)
                    if (idx < 0) return@Runnable
                    val item = plannedReused[idx]
                    var copiedBytes: Long? = null
                    var fromBuiltin = false
                    var hitHintFirst = false

                    if (item.preferApkHintFirst) {
                        val builtinBytes = tryBuiltinReuse(item)
                        if (builtinBytes != null) {
                            copiedBytes = builtinBytes
                            fromBuiltin = true
                            hitHintFirst = true
                        } else if (!coordinator.shouldStop()) {
                            copiedBytes = tryHistoryReuse(item, copyBuffer)
                        }
                    } else {
                        val historyBytes = tryHistoryReuse(item, copyBuffer)
                        if (historyBytes != null) {
                            copiedBytes = historyBytes
                        } else if (!coordinator.shouldStop()) {
                            val builtinBytes = tryBuiltinReuse(item)
                            if (builtinBytes != null) {
                                copiedBytes = builtinBytes
                                fromBuiltin = true
                            }
                        }
                    }

                    if (coordinator.shouldStop()) {
                        if (copiedBytes == null && item.destFile.exists()) {
                            item.destFile.delete()
                        }
                        return@Runnable
                    }
                    if (copiedBytes == null) {
                        coordinator.recordError(
                            BundleDiffReconstructionException.FallbackRequired(
                                "reused file unavailable or hash mismatch: ${item.relPath}",
                            ),
                        )
                        return@Runnable
                    }
                    telemetry?.recordReuseHit(
                        fromBuiltin = fromBuiltin,
                        bytes = copiedBytes,
                        hintFirst = hitHintFirst,
                    )
                }
            } catch (t: Throwable) {
                coordinator.recordError(t)
            }
        }

        if (effectiveWorkers > 1) {
            val threads = ArrayList<Thread>(effectiveWorkers)
            try {
                for (w in 0 until effectiveWorkers) {
                    val t = Thread(workerBody, "ota-diff-reuse-$w")
                    t.isDaemon = true
                    t.start()
                    threads.add(t)
                }
            } finally {
                // Always wait for every started worker to stop before leaving reconstruct().
                var interrupted = false
                for (t in threads) {
                    while (t.isAlive) {
                        try {
                            t.join()
                        } catch (_: InterruptedException) {
                            interrupted = true
                        }
                    }
                }
                if (interrupted) Thread.currentThread().interrupt()
            }
        } else {
            workerBody.run()
        }
        telemetry?.addReuse(reuseStart)

        coordinator.firstError()?.let { err ->
            when (err) {
                is BundleDiffReconstructionException -> throw err
                is SecurityException -> throw BundleDiffReconstructionException.SecurityRejected(
                    err.message ?: "security exception in reuse worker",
                )
                is Error -> throw err
                else -> throw BundleDiffReconstructionException.FallbackRequired(
                    "reused file worker failed (${err.javaClass.simpleName}): ${err.message ?: "unknown"}",
                )
            }
        }
        if (isCancelled?.invoke() == true) {
            throw BundleDiffReconstructionException.FallbackRequired("reconstruction cancelled")
        }
        cumulativeBytes = coordinator.currentCommittedBytes()

        // 3. Reconstruct every patchedFile via streaming BSDIFFZ1 from verified local/built-in base.
        val patchStart = BundleDiffPerfTelemetry.nowNs()
        val patchesDir = File(stagingDir, PATCHES_DIR_NAME)
        for ((relPath, entry) in manifest.patchedFiles) {
            if (isCancelled?.invoke() == true) {
                throw BundleDiffReconstructionException.FallbackRequired("reconstruction cancelled")
            }
            cumulativeEntries += 1
            if (cumulativeEntries > maxEntries) {
                throw BundleDiffReconstructionException.SecurityRejected(
                    "reconstructed entry count exceeds maximum allowed ($maxEntries)",
                )
            }
            val destFile = confinedDestinationFile(stagingDir, relPath, fileSystem)
                ?: throw BundleDiffReconstructionException.SecurityRejected(
                    "unsafe destination path for patched file: $relPath",
                )
            val stagedPatchFile = confinedExistingFile(stagingDir, entry.patchPath, fileSystem, allowPatchPath = true)
                ?: throw BundleDiffReconstructionException.FallbackRequired("patch file missing or unsafe: ${entry.patchPath}")
            val patchActualSize = stagedPatchFile.length().coerceAtLeast(0L)
            if (patchActualSize > BundleBsPatch.MAX_PATCH_FILE_BYTES.toLong()) {
                throw BundleDiffReconstructionException.SecurityRejected("patch file exceeds limit: ${entry.patchPath}")
            }
            val actualPatchSha = timedSha256(stagedPatchFile.absolutePath)
            if (patchActualSize != entry.patchSize.toLong() ||
                actualPatchSha == null ||
                !constantTimeEqualHex(actualPatchSha, entry.patchSha256)
            ) {
                throw BundleDiffReconstructionException.FallbackRequired("patch file size or sha256 mismatch: ${entry.patchPath}")
            }
            val remainingBudget = maxTotalBytes - cumulativeBytes
            if (entry.targetSize.toLong() > remainingBudget) {
                throw BundleDiffReconstructionException.SecurityRejected(
                    "reconstructed bundle size exceeds maximum allowed ($maxTotalBytes)",
                )
            }

            var resolvedBaseFile: File? = null
            var baseFromBuiltin = false
            var createdTempBaseFile: File? = null
            val baseRelCandidates = if (entry.basePath == relPath) listOf(entry.basePath) else listOf(entry.basePath, relPath)
            outer@ for (candidateDir in candidateBundleDirs) {
                for (candidateRel in baseRelCandidates) {
                    val candidateFile = confinedExistingFile(candidateDir, candidateRel, fileSystem) ?: continue
                    if (candidateFile.length() != entry.baseSize.toLong()) continue
                    val actualBaseSha = timedSha256(candidateFile.absolutePath) ?: continue
                    if (constantTimeEqualHex(actualBaseSha, entry.baseSha256)) {
                        resolvedBaseFile = candidateFile
                        break@outer
                    }
                }
            }

            try {
                if (resolvedBaseFile == null) {
                    val patchesType = fileSystem.lstat(patchesDir)?.type
                    if (patchesType == BundleFileType.SYMLINK) {
                        throw BundleDiffReconstructionException.SecurityRejected(
                            "symlink detected at .patches directory",
                        )
                    }
                    if (patchesType == null && !patchesDir.mkdirs()) {
                        throw BundleDiffReconstructionException.FallbackRequired(
                            "failed to create .patches scratch directory",
                        )
                    }
                    val uniqueTempBase = File.createTempFile("apk-base-", ".tmp", patchesDir)
                    createdTempBaseFile = uniqueTempBase
                    val copyT0 = BundleDiffPerfTelemetry.nowNs()
                    val extracted = builtinExtractBase(
                        entry.basePath,
                        relPath,
                        entry.baseSourcePaths,
                        uniqueTempBase,
                        entry.baseSha256,
                        entry.baseSize,
                    )
                    telemetry?.addCopy(copyT0)
                    if (extracted &&
                        uniqueTempBase.isFile &&
                        uniqueTempBase.length() == entry.baseSize.toLong() &&
                        timedSha256(uniqueTempBase.absolutePath)?.let { constantTimeEqualHex(it, entry.baseSha256) } == true
                    ) {
                        resolvedBaseFile = uniqueTempBase
                        baseFromBuiltin = true
                    } else {
                        uniqueTempBase.delete()
                        createdTempBaseFile = null
                    }
                }

                val baseFile = resolvedBaseFile
                    ?: throw BundleDiffReconstructionException.FallbackRequired(
                        "patch base file unavailable or hash mismatch: ${entry.basePath}",
                    )
                telemetry?.recordPatchBaseHit(fromBuiltin = baseFromBuiltin)

                if (destFile.exists()) destFile.delete()
                val parent = destFile.parentFile
                if (parent != null && !parent.exists() && !parent.mkdirs()) {
                    throw BundleDiffReconstructionException.FallbackRequired("failed to create staging dir for $relPath")
                }
                if (confinedDestinationFile(stagingDir, relPath, fileSystem) == null) {
                    throw BundleDiffReconstructionException.SecurityRejected("symlink appeared along destination path: $relPath")
                }

                val bsStart = BundleDiffPerfTelemetry.nowNs()
                val writtenBytes = BundleBsPatch.applyToFile(
                    oldFile = baseFile,
                    patchFile = stagedPatchFile,
                    destFile = destFile,
                    maxPatchBytes = BundleBsPatch.MAX_PATCH_FILE_BYTES,
                    maxInputBytes = BundleBsPatch.MAX_PATCH_INPUT_BYTES,
                    maxOutputBytes = minOf(BundleBsPatch.MAX_PATCH_OUTPUT_BYTES.toLong(), remainingBudget).toInt(),
                    expectedNewSize = entry.targetSize,
                )
                telemetry?.addBsPatch(bsStart)
                val actualTargetSha = timedSha256(destFile.absolutePath)
                if (writtenBytes != entry.targetSize ||
                    actualTargetSha == null ||
                    !constantTimeEqualHex(actualTargetSha, entry.hash)
                ) {
                    destFile.delete()
                    throw BundleDiffReconstructionException.FallbackRequired("patched output size or sha256 mismatch: $relPath")
                }
                cumulativeBytes += writtenBytes.toLong()
                telemetry?.recordPatchedBytes(writtenBytes.toLong())
            } finally {
                createdTempBaseFile?.delete()
            }
        }
        telemetry?.addPatch(patchStart)
    }

    fun removePatchesDirectory(stagingDir: File, fileSystem: BundleFileSystem) {
        val patchesDir = File(stagingDir, PATCHES_DIR_NAME)
        val type = fileSystem.lstat(patchesDir)?.type ?: return
        if (type == BundleFileType.SYMLINK) {
            throw BundleDiffReconstructionException.SecurityRejected("symlink detected at .patches directory")
        }
        deleteEntryWithoutFollowingLinks(patchesDir, fileSystem)
    }

    private fun copyFileAndVerify(
        source: File,
        destination: File,
        expectedHash: String,
        sha256OfFile: (String) -> String?,
        buffer: ByteArray = ByteArray(IO_BUFFER_SIZE),
    ): Boolean {
        return try {
            FileInputStream(source).use { input ->
                FileOutputStream(destination).use { output ->
                    while (true) {
                        val count = input.read(buffer)
                        if (count <= 0) break
                        output.write(buffer, 0, count)
                    }
                }
            }
            val copiedHash = sha256OfFile(destination.absolutePath)
            if (copiedHash != null && constantTimeEqualHex(copiedHash, expectedHash)) {
                true
            } else {
                destination.delete()
                false
            }
        } catch (_: Exception) {
            destination.delete()
            false
        }
    }

    private class StrictJsonParser(private val input: String) {
        private companion object {
            const val MAX_DEPTH = 32
        }

        private var pos = 0
        private var depth = 0

        fun parseRootObject(): Map<String, Any?> {
            skipWhitespace()
            val obj = parseObject()
            skipWhitespace()
            if (pos != input.length) {
                throw IllegalArgumentException("Trailing characters after JSON object")
            }
            return obj
        }

        private fun parseValue(): Any? {
            skipWhitespace()
            if (pos >= input.length) throw IllegalArgumentException("Unexpected EOF")
            return when (input[pos]) {
                '{' -> parseObject()
                '[' -> parseArray()
                '"' -> parseString()
                't' -> parseLiteral("true", true)
                'f' -> parseLiteral("false", false)
                'n' -> parseLiteral("null", null)
                '-', in '0'..'9' -> parseNumber()
                else -> throw IllegalArgumentException("Unexpected char at $pos")
            }
        }

        private fun parseObject(): Map<String, Any?> {
            if (depth >= MAX_DEPTH) {
                throw IllegalArgumentException("JSON nesting depth exceeds maximum ($MAX_DEPTH)")
            }
            depth++
            try {
                expect('{')
                skipWhitespace()
                val map = LinkedHashMap<String, Any?>()
                if (peek() == '}') {
                    pos++
                    return map
                }
                while (true) {
                    skipWhitespace()
                    val key = parseString()
                    skipWhitespace()
                    expect(':')
                    val value = parseValue()
                    map[key] = value
                    skipWhitespace()
                    when (peek()) {
                        ',' -> pos++
                        '}' -> {
                            pos++
                            return map
                        }
                        else -> throw IllegalArgumentException("Expected , or } at $pos")
                    }
                }
            } finally {
                depth--
            }
        }

        private fun parseArray(): List<Any?> {
            if (depth >= MAX_DEPTH) {
                throw IllegalArgumentException("JSON nesting depth exceeds maximum ($MAX_DEPTH)")
            }
            depth++
            try {
                expect('[')
                skipWhitespace()
                val list = ArrayList<Any?>()
                if (peek() == ']') {
                    pos++
                    return list
                }
                while (true) {
                    list.add(parseValue())
                    skipWhitespace()
                    when (peek()) {
                        ',' -> pos++
                        ']' -> {
                            pos++
                            return list
                        }
                        else -> throw IllegalArgumentException("Expected , or ] at $pos")
                    }
                }
            } finally {
                depth--
            }
        }

        private fun parseString(): String {
            expect('"')
            val sb = StringBuilder()
            while (pos < input.length) {
                val c = input[pos++]
                when {
                    c == '"' -> return sb.toString()
                    c == '\\' -> {
                        if (pos >= input.length) throw IllegalArgumentException("Unterminated escape")
                        val esc = input[pos++]
                        when (esc) {
                            '"' -> sb.append('"')
                            '\\' -> sb.append('\\')
                            '/' -> sb.append('/')
                            'b' -> sb.append('\b')
                            'f' -> sb.append('\u000C')
                            'n' -> sb.append('\n')
                            'r' -> sb.append('\r')
                            't' -> sb.append('\t')
                            'u' -> {
                                if (pos + 4 > input.length) throw IllegalArgumentException("Invalid unicode escape")
                                val hex = input.substring(pos, pos + 4)
                                sb.append(hex.toInt(16).toChar())
                                pos += 4
                            }
                            else -> throw IllegalArgumentException("Invalid escape: \\$esc")
                        }
                    }
                    c.code < 0x20 -> throw IllegalArgumentException("Unescaped control character in string")
                    else -> sb.append(c)
                }
            }
            throw IllegalArgumentException("Unterminated string")
        }

        private fun parseNumber(): Number {
            val start = pos
            if (input[pos] == '-') pos++
            if (pos >= input.length || input[pos] !in '0'..'9') {
                throw IllegalArgumentException("Invalid number at $start")
            }
            if (input[pos] == '0') {
                pos++
            } else {
                while (pos < input.length && input[pos] in '0'..'9') pos++
            }
            var isFloat = false
            if (pos < input.length && input[pos] == '.') {
                isFloat = true
                pos++
                if (pos >= input.length || input[pos] !in '0'..'9') {
                    throw IllegalArgumentException("Invalid fraction at $start")
                }
                while (pos < input.length && input[pos] in '0'..'9') pos++
            }
            if (pos < input.length && (input[pos] == 'e' || input[pos] == 'E')) {
                isFloat = true
                pos++
                if (pos < input.length && (input[pos] == '+' || input[pos] == '-')) pos++
                if (pos >= input.length || input[pos] !in '0'..'9') {
                    throw IllegalArgumentException("Invalid exponent at $start")
                }
                while (pos < input.length && input[pos] in '0'..'9') pos++
            }
            val raw = input.substring(start, pos)
            return if (isFloat) raw.toDouble() else raw.toLong()
        }

        private fun <T> parseLiteral(literal: String, value: T): T {
            if (!input.startsWith(literal, pos)) {
                throw IllegalArgumentException("Invalid literal at $pos")
            }
            pos += literal.length
            return value
        }

        private fun skipWhitespace() {
            while (pos < input.length) {
                when (input[pos]) {
                    ' ', '\t', '\n', '\r' -> pos++
                    else -> return
                }
            }
        }

        private fun expect(ch: Char) {
            if (pos >= input.length || input[pos] != ch) {
                throw IllegalArgumentException("Expected $ch at $pos")
            }
            pos++
        }

        private fun peek(): Char? = if (pos < input.length) input[pos] else null
    }
}
