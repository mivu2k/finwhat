package expo.modules.receiptocr

import android.net.Uri
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.text.TextRecognition
import com.google.mlkit.vision.text.latin.TextRecognizerOptions
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ReceiptOcrModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ReceiptOcr")
    AsyncFunction("recognize") { uri: String, promise: Promise ->
      val ctx = appContext.reactContext ?: return@AsyncFunction promise.reject("ERR_OCR", "no context", null)
      val image = try { InputImage.fromFilePath(ctx, Uri.parse(uri)) } catch (e: Exception) { return@AsyncFunction promise.reject("ERR_OCR", e.message, e) }
      TextRecognition.getClient(TextRecognizerOptions.DEFAULT_OPTIONS).process(image)
        // one string per printed line, sorted top to bottom so "Total ..... 400" stays on one line
        .addOnSuccessListener { r ->
          val lines = r.textBlocks.flatMap { it.lines }
          // a receipt photographed sideways or tilted: turn every line back upright (by the lines' average angle) before
          // sorting, so "Total ..... 6473.00" is still one row
          val a = Math.toRadians(lines.map { it.angle.toDouble() }.average().takeIf { !it.isNaN() } ?: 0.0)
          val c = Math.cos(a); val s = Math.sin(a)
          val rows = lines.map { l ->
            val b = l.boundingBox; val x = (b?.exactCenterX() ?: 0f).toDouble(); val y = (b?.exactCenterY() ?: 0f).toDouble()
            val w = (b?.width() ?: 0).toDouble(); val h = (b?.height() ?: 0).toDouble()
            // upright position; the line's left edge is its centre minus half its upright length
            val ux = x * c + y * s; val uy = -x * s + y * c
            Triple(uy.toInt(), (ux - Math.max(w, h) / 2).toInt(), l.text) to Math.min(w, h)
          }.sortedBy { it.first.first }
          promise.resolve(groupRows(rows.map { it.first }, rows.map { it.second }.average().takeIf { !it.isNaN() } ?: 20.0))
        }
        .addOnFailureListener { e -> promise.reject("ERR_OCR", e.message, e) }
    }
  }
  // receipts print the label left and the price right as separate blocks: join pieces at the same height into one row
  private fun groupRows(items: List<Triple<Int, Int, String>>, h: Double): String {
    val rows = mutableListOf<MutableList<Triple<Int, Int, String>>>()
    for (it in items) {
      val row = rows.lastOrNull()
      if (row != null && Math.abs(row.first().first - it.first) < h * 0.6) row.add(it) else rows.add(mutableListOf(it))
    }
    return rows.joinToString("\n") { r -> r.sortedBy { it.second }.joinToString("  ") { it.third } }
  }
}
