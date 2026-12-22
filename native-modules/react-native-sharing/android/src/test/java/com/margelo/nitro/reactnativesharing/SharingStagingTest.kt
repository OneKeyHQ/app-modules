package com.margelo.nitro.reactnativesharing

import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import java.io.File
import java.nio.file.Files
import java.util.UUID

class SharingStagingTest {
  @get:Rule val temp = TemporaryFolder()

  @Test fun copiesAreIndependentAndExpireAtBoundary() {
    val sourceRoot = temp.newFolder("files")
    val source = File(sourceRoot, "backup.zip").apply { writeText("synthetic") }
    val cache = temp.newFolder("cache").canonicalFile
    val root = File(cache, SharingStaging.DIRECTORY)
    var now = System.currentTimeMillis()
    val store = SharingStaging(root) { now }
    val first = store.stage(source, listOf(sourceRoot))
    val second = store.stage(source, listOf(sourceRoot))
    assertNotEquals(first.parentFile, second.parentFile)
    assertTrue(source.delete())
    assertEquals("synthetic", first.readText())
    now += SharingStaging.RETENTION_MS - 1
    store.cleanupExpired()
    assertTrue(first.exists())
    now += 1
    store.cleanupExpired()
    assertFalse(first.exists())
    assertFalse(second.exists())
  }

  @Test fun rejectsDirectoriesOutsideRootsAndSymlinkEscapes() {
    val sourceRoot = temp.newFolder("files")
    val outside = File(temp.newFolder("outside"), "test").apply { writeText("synthetic") }
    val link = File(sourceRoot, "link.zip")
    Files.createSymbolicLink(link.toPath(), outside.toPath())
    val store = SharingStaging(File(temp.newFolder("cache").canonicalFile, SharingStaging.DIRECTORY))
    listOf(sourceRoot, outside, link, File(sourceRoot, "missing")).forEach { source ->
      assertThrows(IllegalArgumentException::class.java) { store.stage(source, listOf(sourceRoot)) }
    }
  }

  @Test fun inRootSymlinkPreservesCallerBasenameAndCopiesTarget() {
    val sourceRoot = temp.newFolder("files")
    val target = File(sourceRoot, "blob-123").apply { writeText("synthetic") }
    val link = File(sourceRoot, "backup.zip")
    Files.createSymbolicLink(link.toPath(), target.toPath())
    val store = SharingStaging(File(temp.newFolder("cache").canonicalFile, SharingStaging.DIRECTORY))

    val staged = store.stage(link, listOf(sourceRoot))

    assertEquals("backup.zip", staged.name)
    assertEquals("synthetic", staged.readText())
    assertFalse(Files.isSymbolicLink(staged.toPath()))
    assertTrue(Files.isSymbolicLink(link.toPath()))
    assertEquals("synthetic", target.readText())
  }

  @Test fun cleanupSkipsUnknownNamesAndSymlinkDirectories() {
    val root = temp.newFolder("cache").canonicalFile
    val outside = File(temp.newFolder("other"), "keep.txt").apply { writeText("keep") }
    val unrelated = File(root, "unrelated").apply { mkdir(); File(this, "keep").writeText("keep") }
    val link = File(root, UUID.randomUUID().toString())
    Files.createSymbolicLink(link.toPath(), outside.parentFile!!.toPath())
    val now = System.currentTimeMillis()
    unrelated.setLastModified(now - SharingStaging.RETENTION_MS)
    SharingStaging(root) { now }.cleanupExpired()
    assertTrue(unrelated.exists())
    assertTrue(outside.exists())
    assertTrue(Files.isSymbolicLink(link.toPath()))
  }

  @Test fun cleanupRemovesOnlyExpiredOwnedCopiesAndKeepsFutureTimestamps() {
    val root = temp.newFolder("cache").canonicalFile
    val now = System.currentTimeMillis()
    val expired = File(root, UUID.randomUUID().toString()).apply { mkdir() }
    val fresh = File(root, UUID.randomUUID().toString()).apply { mkdir() }
    val future = File(root, UUID.randomUUID().toString()).apply { mkdir() }
    File(expired, "staged.txt").writeText("synthetic")
    File(fresh, "staged.txt").writeText("synthetic")
    File(future, "staged.txt").writeText("synthetic")
    assertTrue(expired.setLastModified(now - SharingStaging.RETENTION_MS))
    assertTrue(fresh.setLastModified(now - SharingStaging.RETENTION_MS + 1))
    assertTrue(future.setLastModified(now + SharingStaging.RETENTION_MS))
    SharingStaging(root) { now }.cleanupExpired()
    assertFalse(expired.exists())
    assertTrue(fresh.exists())
    assertTrue(future.exists())
  }

  @Test fun failedPresentationDiscardsOnlyStagedCopy() {
    val sourceRoot = temp.newFolder("files")
    val source = File(sourceRoot, "notes.csv").apply { writeText("synthetic") }
    val root = File(temp.newFolder("cache").canonicalFile, SharingStaging.DIRECTORY)
    val store = SharingStaging(root)
    val file = store.stage(source, listOf(sourceRoot))
    store.discard(file.parentFile!!)
    assertFalse(file.exists())
    assertEquals("synthetic", source.readText())
  }
}
