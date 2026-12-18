// Isolate untrusted PDF and image parsing from the desktop process.
import Foundation
import PDFKit
import Vision

func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.recognitionLevel = .accurate
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

let data = FileHandle.standardInput.readDataToEndOfFile()
var text = ""
if data.starts(with: Data("%PDF-".utf8)) {
    guard let pdf = PDFDocument(data: data), !pdf.isLocked, pdf.pageCount <= 200 else { exit(2) }
    for index in 0..<pdf.pageCount {
        try autoreleasepool {
            guard let page = pdf.page(at: index) else { exit(2) }
            var part = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            if part.isEmpty, let image = page.thumbnail(of: NSSize(width: 1800, height: 2200), for: .mediaBox).cgImage(forProposedRect: nil, context: nil, hints: nil) {
                part = try recognize(image)
            }
            if index > 0 { text += "\u{000C}" }
            text += part.replacingOccurrences(of: "\u{000C}", with: "\n")
        }
    }
} else {
    guard let src = CGImageSourceCreateWithData(data as CFData, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(src, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 4096
          ] as CFDictionary) else { exit(2) }
    text = try recognize(image)
}
print(text)
