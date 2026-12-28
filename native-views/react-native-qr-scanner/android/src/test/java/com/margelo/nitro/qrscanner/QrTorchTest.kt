package com.margelo.nitro.qrscanner

import androidx.camera.core.TorchState
import androidx.lifecycle.MutableLiveData
import com.google.common.util.concurrent.SettableFuture
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class QrTorchTest {
  private val state = MutableLiveData(TorchState.OFF)
  private val requests = mutableListOf<Boolean>()
  private val operations = mutableListOf<SettableFuture<Void?>>()
  private val reports = mutableListOf<Pair<Boolean, Boolean>>()

  private fun bind() = QrTorch(3.0, state, { enabled ->
    requests += enabled
    state.value = if (enabled) TorchState.ON else TorchState.OFF
    SettableFuture.create<Void?>().also { operations += it }
  }, { it.run() }) { generation, available, enabled ->
    assertEquals(3.0, generation, 0.0)
    reports += available to enabled
  }

  @Test
  fun frozenReadyCaptureReportsUnavailableWithOrWithoutAnExistingBinding() {
    val listener: (Double, Boolean, Boolean) -> Unit = { id, available, enabled ->
      assertEquals(3.0, id, 0.0)
      reports += available to enabled
    }
    val unbound: QrTorch? = null
    unbound.release(3.0, ready = false, listener)
    assertEquals(0, reports.size)
    unbound.release(3.0, ready = true, listener)
    assertEquals(listOf(false to false), reports)
    val torch = bind()
    reports.clear()
    torch.release(3.0, ready = true, listener)
    assertEquals(listOf(false to false), reports)
    assertFalse(state.hasObservers())
  }

  @Test
  fun aNewBindingNeverInheritsAnEnabledTorch() {
    state.value = TorchState.ON
    val torch = bind()
    assertEquals(listOf(false), requests)
    operations.single().set(null)
    assertEquals(listOf(true to false), reports)
    torch.close()
  }

  @Test
  fun waitsForConfirmationAndObservesExternalChanges() {
    val torch = bind()
    torch.set(true)
    assertEquals(listOf(true to false), reports)
    operations.single().set(null)
    assertEquals(true to true, reports.last())
    state.value = TorchState.OFF
    assertEquals(true to false, reports.last())
    torch.close()
    assertFalse(state.hasObservers())
  }

  @Test
  fun failedEnableAndSupersededCompletionReadOnlyTheLatestState() {
    val torch = bind()
    torch.set(true)
    state.value = TorchState.OFF
    operations[0].setException(IllegalStateException())
    assertEquals(true to false, reports.last())
    torch.set(true)
    torch.set(false)
    operations[1].set(null)
    assertEquals(2, reports.size)
    operations[2].set(null)
    assertEquals(true to false, reports.last())
    torch.close()
  }

  @Test
  fun rollsBackAnOptimisticEnableAfterRejection() {
    val torch = bind()
    torch.set(true)
    operations[0].setException(IllegalStateException())
    assertEquals(listOf(true, false), requests)
    operations[1].set(null)
    assertEquals(listOf(true to false, true to false), reports)
    torch.close()
  }

  @Test
  fun stopDuringEnableRequestsOffAndIgnoresLateUpdates() {
    val torch = bind()
    torch.set(true)
    torch.close()
    operations[0].set(null)
    torch.set(true)
    state.value = TorchState.ON
    assertEquals(listOf(true, false), requests)
    assertEquals(listOf(true to false, false to false), reports)
    assertFalse(state.hasObservers())
  }
}
