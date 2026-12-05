import ExpoModulesCore
import Vision
import UIKit

// On-device receipt text (iOS): Apple's Vision text reader, built into iOS, so nothing is downloaded or bundled.
public class ReceiptOcrModule: Module {
  public func definition() -> ModuleDefinition {
    Name("ReceiptOcr")
    AsyncFunction("recognize") { (uri: String, promise: Promise) in
      guard let url = URL(string: uri), let data = try? Data(contentsOf: url), let image = UIImage(data: data), let cg = image.cgImage else {
        return promise.reject("ERR_OCR", "could not open the photo")
      }
      let request = VNRecognizeTextRequest { req, err in
        if let err = err { return promise.reject("ERR_OCR", err.localizedDescription) }
        let obs = (req.results as? [VNRecognizedTextObservation]) ?? []
        // Vision boxes are 0-1 with the origin bottom-left: flip y so rows read top to bottom
        let items = obs.compactMap { o -> (y: Double, x: Double, h: Double, text: String)? in
          guard let t = o.topCandidates(1).first?.string else { return nil }
          let b = o.boundingBox
          return (1 - Double(b.midY), Double(b.minX), Double(b.height), t)
        }.sorted { $0.y < $1.y }
        let h = items.isEmpty ? 0.02 : items.map { $0.h }.reduce(0, +) / Double(items.count)
        // receipts print the label left and the price right as separate pieces: join pieces at the same height into one row
        var rows: [[(y: Double, x: Double, h: Double, text: String)]] = []
        for it in items {
          if let first = rows.last?.first, abs(first.y - it.y) < h * 0.6 { rows[rows.count - 1].append(it) } else { rows.append([it]) }
        }
        promise.resolve(rows.map { $0.sorted { $0.x < $1.x }.map { $0.text }.joined(separator: "  ") }.joined(separator: "\n"))
      }
      request.recognitionLevel = .accurate
      request.usesLanguageCorrection = false // keeps numbers and codes as printed
      let orientation = CGImagePropertyOrientation(rawValue: UInt32(image.imageOrientation.exifValue)) ?? .up
      DispatchQueue.global(qos: .userInitiated).async {
        do { try VNImageRequestHandler(cgImage: cg, orientation: orientation).perform([request]) }
        catch { promise.reject("ERR_OCR", error.localizedDescription) }
      }
    }
  }
}

private extension UIImage.Orientation {
  // UIKit's orientation in EXIF numbering, which Vision expects
  var exifValue: Int {
    switch self { case .up: 1; case .down: 3; case .left: 8; case .right: 6; case .upMirrored: 2; case .downMirrored: 4; case .leftMirrored: 5; case .rightMirrored: 7; @unknown default: 1 }
  }
}
