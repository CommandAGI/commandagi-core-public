import ExpoModulesCore
import Foundation
import UniformTypeIdentifiers
import UIKit

/// Foreground-only, one-file picker whose result is copied immediately into bounded process memory.
///
/// `asCopy: true` intentionally avoids retaining a security-scoped bookmark or provider URL. The
/// JavaScript provider stores the returned bytes behind a five-minute, single-use opaque grant.
final class AppleDocumentPickerProvider: NSObject, UIDocumentPickerDelegate {
  private static let maxBytes = 512 * 1024
  private var pickerPromise: Promise?

  func present(from presenter: UIViewController, promise: Promise) throws {
    guard pickerPromise == nil else {
      throw documentPickerError("document_picker_busy")
    }
    pickerPromise = promise
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
    picker.allowsMultipleSelection = false
    picker.shouldShowFileExtensions = true
    picker.delegate = self
    presenter.present(picker, animated: true)
  }

  func documentPicker(
    _ controller: UIDocumentPickerViewController,
    didPickDocumentsAt urls: [URL]
  ) {
    guard let url = urls.first, urls.count == 1 else {
      finish(NSNull())
      return
    }
    do {
      finish(try copySelection(url))
    } catch {
      pickerPromise?.reject("ERR_DOCUMENT_PICKER_READ", error.localizedDescription)
      pickerPromise = nil
    }
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    finish(NSNull())
  }

  func cancel() {
    pickerPromise?.reject("ERR_DOCUMENT_PICKER_CANCELLED", "The document picker was closed")
    pickerPromise = nil
  }

  private func copySelection(_ url: URL) throws -> [String: Any] {
    let accessing = url.startAccessingSecurityScopedResource()
    defer {
      if accessing { url.stopAccessingSecurityScopedResource() }
    }

    let values = try url.resourceValues(forKeys: [
      .contentTypeKey,
      .fileSizeKey,
      .isDirectoryKey,
      .nameKey,
    ])
    if values.isDirectory == true {
      throw documentPickerError("document_directories_unsupported")
    }
    if let declaredSize = values.fileSize, declaredSize > Self.maxBytes {
      throw documentPickerError("document_too_large")
    }

    let handle = try FileHandle(forReadingFrom: url)
    defer { try? handle.close() }
    var data = Data()
    while true {
      let remaining = Self.maxBytes + 1 - data.count
      guard remaining > 0 else {
        throw documentPickerError("document_too_large")
      }
      guard let chunk = try handle.read(upToCount: min(64 * 1024, remaining)), !chunk.isEmpty
      else {
        break
      }
      data.append(chunk)
      if data.count > Self.maxBytes {
        throw documentPickerError("document_too_large")
      }
    }
    return [
      "name": values.name ?? url.lastPathComponent,
      "mediaType": values.contentType?.preferredMIMEType ?? "application/octet-stream",
      "sizeBytes": data.count,
      "base64": data.base64EncodedString(),
    ]
  }

  private func finish(_ value: Any) {
    pickerPromise?.resolve(value)
    pickerPromise = nil
  }
}

private func documentPickerError(_ description: String) -> NSError {
  NSError(
    domain: "CommandagiEdge",
    code: 1,
    userInfo: [NSLocalizedDescriptionKey: description]
  )
}
