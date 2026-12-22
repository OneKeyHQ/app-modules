package com.margelo.nitro.reactnativesharing

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Test

class SharingIntentTest {
  @Test
  fun omittedAndExplicitNewTaskIsolateRecipient() {
    val expected = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK
    assertEquals(expected, targetIntentFlags(null))
    assertEquals(expected, targetIntentFlags(AndroidLaunchMode.NEWTASK))
  }

  @Test
  fun currentTaskKeepsReadGrantWithoutForcingNewTask() {
    assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, targetIntentFlags(AndroidLaunchMode.CURRENTTASK))
  }
}
