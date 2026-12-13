import ExpoModulesCore
import Foundation
import ImageIO
import PhotosUI
import UIKit
import UniformTypeIdentifiers

/// Foreground-only PHPicker bridge for one owner-selected image.
///
/// The selected representation is decoded and rerasterized before crossing the Expo bridge. That
/// removes the provider URL and source metadata (including EXIF and location), normalizes
/// orientation, and guarantees a JPEG no larger than 512 KiB. Nothing is retained after completion.
final class ApplePhotoPickerProvider: NSObject, PHPickerViewControllerDelegate {
  private static let maxBytes = 512 * 1024
  // 2048 keeps peak pixel-buffer pressure proportionate to the 512 KiB transport ceiling. Larger
  // source images are sampled down before orientation normalization and rerasterization.
  private static let maxDecodeDimension = 2048
  private static let jpegQualities: [CGFloat] = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2]

  private let lock = NSLock()
  private var pickerPromise: Promise?
  private var selectionToken: UUID?
  private var loadProgress: Progress?
  private weak var activePicker: PHPickerViewController?

  func present(from presenter: UIViewController, promise: Promise) throws {
    lock.lock()
    guard pickerPromise == nil else {
      lock.unlock()
      throw photoPickerError("photo_picker_busy")
    }
    pickerPromise = promise
    selectionToken = UUID()
    lock.unlock()

    var configuration = PHPickerConfiguration(photoLibrary: .shared())
    configuration.filter = .images
    configuration.selectionLimit = 1
    configuration.preferredAssetRepresentationMode = .current
    let picker = PHPickerViewController(configuration: configuration)
    picker.delegate = self
    activePicker = picker
    presenter.present(picker, animated: true)
  }

  func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
    picker.dismiss(animated: true)
    guard results.count == 1, let result = results.first else {
      finishCurrent(with: NSNull())
      return
    }
    let provider = result.itemProvider
    guard provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) else {
      rejectCurrent(code: "ERR_PHOTO_PICKER_READ", message: "photo_selection_not_an_image")
      return
    }

    lock.lock()
    let token = selectionToken
    lock.unlock()
    guard let token else { return }

    let progress = provider.loadFileRepresentation(
      forTypeIdentifier: UTType.image.identifier
    ) { [weak self] url, error in
      guard let self else { return }
      if let error {
        self.reject(
          token: token,
          code: "ERR_PHOTO_PICKER_READ",
          message: error.localizedDescription
        )
        return
      }
      guard let url else {
        self.reject(
          token: token,
          code: "ERR_PHOTO_PICKER_READ",
          message: "photo_selection_unreadable"
        )
        return
      }
      do {
        // The provider-owned URL is valid only during this callback. Decode and transcode it now;
        // neither the URL nor any source metadata is retained or returned.
        let selected = try autoreleasepool { try self.normalizedJPEG(from: url) }
        self.finish(token: token, with: selected)
      } catch {
        self.reject(
          token: token,
          code: "ERR_PHOTO_PICKER_READ",
          message: error.localizedDescription
        )
      }
    }

    lock.lock()
    if selectionToken == token {
      loadProgress = progress
      lock.unlock()
    } else {
      lock.unlock()
      progress.cancel()
    }
  }

  func cancel() {
    lock.lock()
    let promise = pickerPromise
    let progress = loadProgress
    let picker = activePicker
    pickerPromise = nil
    selectionToken = nil
    loadProgress = nil
    activePicker = nil
    lock.unlock()
    progress?.cancel()
    DispatchQueue.main.async {
      picker?.dismiss(animated: false)
    }
    promise?.reject("ERR_PHOTO_PICKER_CANCELLED", "The photo picker was closed")
  }

  private func finishCurrent(with value: Any) {
    lock.lock()
    let token = selectionToken
    lock.unlock()
    guard let token else { return }
    finish(token: token, with: value)
  }

  private func rejectCurrent(code: String, message: String) {
    lock.lock()
    let token = selectionToken
    lock.unlock()
    guard let token else { return }
    reject(token: token, code: code, message: message)
  }

  private func finish(token: UUID, with value: Any) {
    DispatchQueue.main.async {
      self.lock.lock()
      guard self.selectionToken == token else {
        self.lock.unlock()
        return
      }
      let promise = self.pickerPromise
      self.pickerPromise = nil
      self.selectionToken = nil
      self.loadProgress = nil
      self.activePicker = nil
      self.lock.unlock()
      promise?.resolve(value)
    }
  }

  private func reject(token: UUID, code: String, message: String) {
    DispatchQueue.main.async {
      self.lock.lock()
      guard self.selectionToken == token else {
        self.lock.unlock()
        return
      }
      let promise = self.pickerPromise
      self.pickerPromise = nil
      self.selectionToken = nil
      self.loadProgress = nil
      self.activePicker = nil
      self.lock.unlock()
      promise?.reject(code, message)
    }
  }

  private func normalizedJPEG(from url: URL) throws -> [String: Any] {
    guard let source = CGImageSourceCreateWithURL(
      url as CFURL,
      [kCGImageSourceShouldCache: false] as CFDictionary
    ) else {
      throw photoPickerError("photo_selection_unreadable")
    }
    let thumbnailOptions: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: Self.maxDecodeDimension,
      kCGImageSourceShouldCacheImmediately: true,
    ]
    guard let image = CGImageSourceCreateThumbnailAtIndex(
      source,
      0,
      thumbnailOptions as CFDictionary
    ) else {
      throw photoPickerError("photo_selection_decode_failed")
    }
    return try encodeBoundedJPEG(image)
  }

  private func encodeBoundedJPEG(_ source: CGImage) throws -> [String: Any] {
    var width = source.width
    var height = source.height
    guard width > 0, height > 0 else {
      throw photoPickerError("photo_selection_dimensions_invalid")
    }

    for _ in 0..<12 {
      let image = rerasterize(source, width: width, height: height)
      var smallest: Data?
      for quality in Self.jpegQualities {
        guard let data = image.jpegData(compressionQuality: quality) else { continue }
        smallest = data
        if !data.isEmpty, data.count <= Self.maxBytes {
          return [
            "base64": data.base64EncodedString(),
            "width": width,
            "height": height,
            "sizeBytes": data.count,
            "mediaType": "image/jpeg",
          ]
        }
      }

      guard let smallest, width > 1 || height > 1 else {
        throw photoPickerError("photo_selection_transcode_failed")
      }
      let estimatedScale = sqrt(CGFloat(Self.maxBytes) / CGFloat(max(1, smallest.count))) * 0.9
      let scale = min(0.85, max(0.1, estimatedScale))
      let nextWidth = width > 1 ? max(1, min(width - 1, Int(CGFloat(width) * scale))) : 1
      let nextHeight = height > 1 ? max(1, min(height - 1, Int(CGFloat(height) * scale))) : 1
      width = nextWidth
      height = nextHeight
    }
    throw photoPickerError("photo_selection_too_large")
  }

  private func rerasterize(_ source: CGImage, width: Int, height: Int) -> UIImage {
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let size = CGSize(width: width, height: height)
    return UIGraphicsImageRenderer(size: size, format: format).image { context in
      UIColor.white.setFill()
      context.fill(CGRect(origin: .zero, size: size))
      UIImage(cgImage: source, scale: 1, orientation: .up)
        .draw(in: CGRect(origin: .zero, size: size))
    }
  }
}

private func photoPickerError(_ description: String) -> NSError {
  NSError(
    domain: "CommandagiEdge",
    code: 1,
    userInfo: [NSLocalizedDescriptionKey: description]
  )
}
