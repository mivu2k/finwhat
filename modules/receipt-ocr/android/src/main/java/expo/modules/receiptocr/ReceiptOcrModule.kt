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
          val lines = r.textBlocks.flatMap { it.lines }.sortedBy { it.boundingBox?.centerY() ?: 0 }
          promise.resolve(groupRows(lines.map { Triple(it.boundingBox?.centerY() ?: 0, it.boundingBox?.left ?: 0, it.text) }, lines.map { it.boundingBox?.height() ?: 20 }.average()))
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
