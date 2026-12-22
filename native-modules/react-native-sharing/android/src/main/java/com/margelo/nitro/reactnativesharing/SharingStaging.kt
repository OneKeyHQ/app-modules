package com.margelo.nitro.reactnativesharing

import java.io.File
import java.util.UUID

internal class SharingStaging(private val root: File, private val now: () -> Long = System::currentTimeMillis) {
  companion object {
    const val DIRECTORY = "onekey-sharing"
    const val RETENTION_MS = 24L * 60 * 60 * 1000
  }

  private fun safeRoot(): Boolean = root.canonicalFile == root.absoluteFile

  private fun isOwnedDirectory(directory: File): Boolean {
    val isUuid = try {
      UUID.fromString(directory.name).toString() == directory.name
    } catch (_: IllegalArgumentException) {
      false
    }
    return isUuid && directory.isDirectory && directory.canonicalFile == directory.absoluteFile
  }

  fun cleanupExpired() {
    if (!safeRoot()) return
    val expirationTime = now() - RETENTION_MS
    root.listFiles()?.forEach { directory ->
      if (isOwnedDirectory(directory) && directory.lastModified() in 1L..expirationTime) {
        discard(directory)
      }
    }
  }

  fun discard(directory: File) {
    if (!safeRoot() || directory.parentFile != root || !isOwnedDirectory(directory)) return
    // A staging directory owns just one regular file; never recurse into a child directory.
    directory.listFiles()?.forEach { child -> child.delete() }
    directory.delete()
  }

  fun stage(source: File, allowedRoots: List<File>): File {
    val file = source.canonicalFile
    val allowed = allowedRoots.any { allowedRoot ->
      file.path.startsWith(allowedRoot.canonicalPath + File.separator)
    }
    if (!allowed || !file.isFile || !file.canRead()) {
      throw IllegalArgumentException("Unable to read local file")
    }
    if (!safeRoot() || (!root.isDirectory && !root.mkdirs())) {
      throw IllegalStateException("Unable to stage share file")
    }
    val directory = File(root, UUID.randomUUID().toString())
    if (!directory.mkdir()) throw IllegalStateException("Unable to stage share file")
    val staged = File(directory, source.name)
    try {
      file.copyTo(staged)
      if (!directory.setLastModified(now())) {
        throw IllegalStateException("Unable to record share file age")
      }
      return staged
    } catch (_: Exception) {
      discard(directory)
      throw IllegalStateException("Unable to stage share file")
    }
  }
}
