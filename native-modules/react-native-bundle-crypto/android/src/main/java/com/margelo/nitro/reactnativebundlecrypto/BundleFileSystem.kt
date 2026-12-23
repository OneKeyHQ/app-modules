package com.margelo.nitro.reactnativebundlecrypto

import java.io.File
import java.io.IOException

enum class BundleFileType { REGULAR, DIRECTORY, SYMLINK, OTHER }

data class BundleFileStat(val type: BundleFileType, val size: Long)

class BundleFileSystemException(cause: Throwable) : IOException(cause)

interface BundleFileSystem {
  fun lstat(file: File): BundleFileStat?

  fun isSymbolicLink(file: File): Boolean = lstat(file)?.type == BundleFileType.SYMLINK

  fun rename(source: File, destination: File)
}

fun BundleFileSystem.deleteWithoutFollowingLinks(entry: File): Boolean {
  return try {
    val rootStat = lstat(entry) ?: return true
    if (rootStat.type != BundleFileType.DIRECTORY) {
      return entry.delete() || lstat(entry) == null
    }
    // Walk without following links, including an abandoned symlink entry.
    val pending = ArrayDeque<Pair<File, Boolean>>()
    pending.addLast(entry to false)
    var allDeleted = true
    while (pending.isNotEmpty()) {
      val (file, visited) = pending.removeLast()
      val stat = lstat(file) ?: continue
      if (!visited && stat.type == BundleFileType.DIRECTORY) {
        val children = file.listFiles()
        if (children == null) {
          allDeleted = false
          continue
        }
        pending.addLast(file to true)
        for (child in children) pending.addLast(child to false)
      } else {
        if (!file.delete() && lstat(file) != null) {
          allDeleted = false
        }
      }
    }
    allDeleted && lstat(entry) == null
  } catch (_: IOException) {
    false
  }
}
