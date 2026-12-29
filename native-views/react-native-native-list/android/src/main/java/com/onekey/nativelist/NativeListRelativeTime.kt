package com.margelo.nitro.nativelist

import android.os.Handler
import android.os.Looper
import java.util.Collections
import java.util.TimeZone
import java.util.WeakHashMap
import kotlin.math.abs
import org.json.JSONObject

internal class NativeListRelativeTime private constructor(
  private val timestamp: Long,
  val field: String,
  private val units: List<String>,
) {
  companion object {
    fun from(column: JSONObject): NativeListRelativeTime? {
      val descriptor = column.optJSONObject("relativeTime") ?: return null
      val ms = (descriptor.opt("timestampMs") as? Number)?.toDouble() ?: return null
      if (abs(ms) > 8.64e15 || ms.toLong().toDouble() != ms) return null
      val field = when (descriptor.optString("line")) {
        "primary" -> "text"
        "secondary" -> "secondaryText"
        else -> return null
      }
      if ((column.opt(field) as? String).isNullOrEmpty() ||
        (column.optJSONArray("${field}Segments")?.length() ?: 0) > 0) return null
      val units = descriptor.optJSONArray("units") ?: return null
      if (units.length() != 6) return null
      val suffixes = List(6) { (units.opt(it) as? String)?.takeIf { s -> s.length in 1..32 } ?: return null }
      return NativeListRelativeTime(ms.toLong(), field, suffixes)
    }
  }

  fun text(now: Long, zone: TimeZone = TimeZone.getDefault()): String {
    val seconds = abs(now - timestamp) / 1000
    if (seconds < 60) return "$seconds${units[0]}"
    if (seconds < 3600) return "${seconds / 60}${units[1]}"
    if (seconds < 86400) return "${seconds / 3600}${units[2]}"
    val days = abs(now + zone.getOffset(now) - timestamp - zone.getOffset(timestamp)) / 86_400_000
    return when {
      days < 30 -> "$days${units[3]}"
      days < 360 -> "${days / 30}${units[4]}"
      else -> "${maxOf(1L, days / 365)}${units[5]}"
    }
  }
}

/** One UI-thread callback for attached visible cells across all lists. */
internal object NativeListRelativeClock : Runnable {
  private val handler = Handler(Looper.getMainLooper())
  private val rows = Collections.newSetFromMap(WeakHashMap<NativeListBoundedTableView, Boolean>())

  fun setDisplayed(row: NativeListBoundedTableView, displayed: Boolean) {
    if (displayed) {
      val start = rows.isEmpty()
      rows.add(row)
      row.updateRelativeTime(System.currentTimeMillis())
      if (start) handler.postDelayed(this, 1000)
    } else if (rows.remove(row) && rows.isEmpty()) {
      handler.removeCallbacks(this)
    }
  }

  override fun run() {
    val now = System.currentTimeMillis()
    for (row in rows) row.updateRelativeTime(now)
    if (rows.isNotEmpty()) handler.postDelayed(this, 1000)
  }
}
