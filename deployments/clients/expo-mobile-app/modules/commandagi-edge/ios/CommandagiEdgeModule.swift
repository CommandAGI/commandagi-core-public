import Contacts
import EventKit
import ExpoModulesCore
import UIKit

public final class CommandagiEdgeModule: Module {
  private let contacts = AppleContactsProvider()
  private let calendar = AppleCalendarProvider()
  private let documents = AppleDocumentPickerProvider()
  private let photos = ApplePhotoPickerProvider()
  private var contactsObserver: NSObjectProtocol?
  private var calendarObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("CommandagiEdge")
    Events("onMediaPlaybackChanged", "onContactsChanged", "onCalendarStoreChanged")

    OnStartObserving {
      self.startPersonalDataObservers()
    }

    OnStopObserving {
      self.stopPersonalDataObservers()
    }

    OnDestroy {
      self.stopPersonalDataObservers()
      self.contacts.cancelPicker()
      self.documents.cancel()
      self.photos.cancel()
    }

    // iOS does not expose a general API for reading or acting on other apps' notifications.
    // Keeping this explicit prevents a linked module from being mistaken for capability.
    AsyncFunction("notificationStatus") { () -> [String: Any] in
      self.unsupportedNotificationStatus()
    }

    AsyncFunction("openNotificationSettings") { () -> Bool in false }

    AsyncFunction("setNotificationSharingEnabled") { (_: Bool) -> [String: Any] in
      self.unsupportedNotificationStatus()
    }

    AsyncFunction("listNotifications") { (_: Int) throws -> [[String: Any]] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "notification_center_unavailable_on_ios"]
      )
    }

    AsyncFunction("openNotification") { (_: String) throws -> [String: Any] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "notification_center_unavailable_on_ios"]
      )
    }

    AsyncFunction("replyToNotification") {
      (_: String, _: String, _: String) throws -> [String: Any] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "notification_center_unavailable_on_ios"]
      )
    }

    AsyncFunction("replyToNotificationForPackages") {
      (_: String, _: String, _: String, _: [String]) throws -> [String: Any] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "notification_center_unavailable_on_ios"]
      )
    }

    AsyncFunction("dismissNotification") { (_: String) throws -> [String: Any] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "notification_center_unavailable_on_ios"]
      )
    }

    // iOS does not expose general control of other applications' media sessions. Apple-library or
    // CommandAGI-owned playback is a distinct future binding, not an Android-session emulation.
    AsyncFunction("mediaSessionStatus") { () -> [String: Any] in
      [
        "provider": "ios-unavailable",
        "platformSupported": false,
        "sharingEnabled": false,
        "permissionGranted": false,
        "serviceConnected": false,
        "activeSessionCount": 0,
      ]
    }
    AsyncFunction("setMediaSessionSharingEnabled") { (_: Bool) -> [String: Any] in
      [
        "provider": "ios-unavailable",
        "platformSupported": false,
        "sharingEnabled": false,
        "permissionGranted": false,
        "serviceConnected": false,
        "activeSessionCount": 0,
      ]
    }
    AsyncFunction("listMediaSessions") { () throws -> [String: Any] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "media_session_unavailable_on_ios"]
      )
    }
    AsyncFunction("controlMediaSession") {
      (_: String, _: Double, _: String, _: Double?) throws -> [String: Any] in
      throw NSError(
        domain: "CommandagiEdge",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "media_session_unavailable_on_ios"]
      )
    }

    AsyncFunction("deviceContextSnapshot") { () -> [String: Any] in
      let device = UIDevice.current
      device.isBatteryMonitoringEnabled = true
      let process = ProcessInfo.processInfo
      var body: [String: Any] = [
        "platform": "ios",
        "osVersion": device.systemVersion,
        "model": device.model,
        "locale": Locale.current.identifier,
        "timeZone": TimeZone.current.identifier,
        "powerSaveMode": process.isLowPowerModeEnabled,
        "thermalState": process.thermalState.rawValue,
        "batteryState": device.batteryState.rawValue,
      ]
      if device.batteryLevel >= 0 {
        body["batteryLevel"] = Double(device.batteryLevel)
      } else {
        body["batteryLevel"] = NSNull()
      }
      return body
    }

    AsyncFunction("contactsStatus") { () -> [String: Any] in
      self.contacts.status()
    }

    AsyncFunction("authorizeContacts") { (promise: Promise) in
      self.contacts.authorize(promise)
    }

    AsyncFunction("setContactsSharingEnabled") { (enabled: Bool) -> [String: Any] in
      self.contacts.setEnabled(enabled)
    }

    AsyncFunction("searchContacts") { (query: String, limit: Int) throws -> [[String: Any]] in
      try self.contacts.search(query, limit: limit)
    }

    AsyncFunction("upsertContact") { (contact: [String: Any]) throws -> [String: Any] in
      try self.contacts.upsert(contact)
    }

    AsyncFunction("pickContacts") { (promise: Promise) in
      do {
        guard let presenter = currentViewController() else {
          throw NSError(
            domain: "CommandagiEdge",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "contact_picker_requires_foreground"]
          )
        }
        try self.contacts.presentPicker(from: presenter, promise: promise)
      } catch {
        promise.reject("ERR_CONTACT_PICKER", error.localizedDescription)
      }
    }

    AsyncFunction("calendarStatus") { () -> [String: Any] in
      self.calendar.status()
    }

    AsyncFunction("authorizeCalendarReminders") { (promise: Promise) in
      self.calendar.authorize(promise)
    }

    AsyncFunction("setCalendarRemindersSharingEnabled") { (enabled: Bool) -> [String: Any] in
      self.calendar.setEnabled(enabled)
    }

    AsyncFunction("queryCalendar") {
      (fromMs: Double, toMs: Double, limit: Int, promise: Promise) in
      self.calendar.query(fromMs: fromMs, toMs: toMs, limit: limit, promise: promise)
    }

    AsyncFunction("upsertCalendarEvent") { (event: [String: Any]) throws -> [String: Any] in
      try self.calendar.upsertEvent(event)
    }

    AsyncFunction("upsertReminder") { (reminder: [String: Any]) throws -> [String: Any] in
      try self.calendar.upsertReminder(reminder)
    }

    // Foreground-only. The picker copies exactly one bounded file into memory; it never returns a
    // provider URL or persists a security-scoped bookmark.
    AsyncFunction("pickDocument") { (promise: Promise) in
      do {
        guard let presenter = currentViewController() else {
          throw NSError(
            domain: "CommandagiEdge",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "document_picker_requires_foreground"]
          )
        }
        try self.documents.present(from: presenter, promise: promise)
      } catch {
        promise.reject("ERR_DOCUMENT_PICKER", error.localizedDescription)
      }
    }

    // Foreground-only PHPicker handoff. The picker returns one rerasterized, metadata-free JPEG;
    // cancellation resolves null and no Photos-library permission or persistent asset grant is held.
    AsyncFunction("pickPhoto") { (promise: Promise) in
      do {
        guard let presenter = currentViewController() else {
          throw NSError(
            domain: "CommandagiEdge",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "photo_picker_requires_foreground"]
          )
        }
        try self.photos.present(from: presenter, promise: promise)
      } catch {
        promise.reject("ERR_PHOTO_PICKER", error.localizedDescription)
      }
    }

  }

  private func unsupportedNotificationStatus() -> [String: Any] {
    [
      "provider": "ios-unavailable",
      "platformSupported": false,
      "sharingEnabled": false,
      "permissionGranted": false,
      "serviceConnected": false,
      "note": "iOS does not expose other apps' notification center to third-party applications.",
    ]
  }

  private func startPersonalDataObservers() {
    if contactsObserver == nil {
      contactsObserver = NotificationCenter.default.addObserver(
        forName: .CNContactStoreDidChange,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        guard let self, self.contacts.status()["sharingEnabled"] as? Bool == true else { return }
        self.sendEvent(
          "onContactsChanged",
          ["observedAt": Date().timeIntervalSince1970 * 1000]
        )
      }
    }
    if calendarObserver == nil {
      calendarObserver = NotificationCenter.default.addObserver(
        forName: .EKEventStoreChanged,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        guard let self, self.calendar.status()["sharingEnabled"] as? Bool == true else { return }
        self.sendEvent(
          "onCalendarStoreChanged",
          ["observedAt": Date().timeIntervalSince1970 * 1000]
        )
      }
    }
  }

  private func stopPersonalDataObservers() {
    if let contactsObserver {
      NotificationCenter.default.removeObserver(contactsObserver)
      self.contactsObserver = nil
    }
    if let calendarObserver {
      NotificationCenter.default.removeObserver(calendarObserver)
      self.calendarObserver = nil
    }
  }
}

private func currentViewController() -> UIViewController? {
  let window = UIApplication.shared.connectedScenes
    .compactMap { $0 as? UIWindowScene }
    .flatMap(\.windows)
    .first { $0.isKeyWindow }
  var controller = window?.rootViewController
  while let presented = controller?.presentedViewController {
    controller = presented
  }
  if let navigation = controller as? UINavigationController {
    return navigation.visibleViewController ?? navigation
  }
  if let tabs = controller as? UITabBarController {
    return tabs.selectedViewController ?? tabs
  }
  return controller
}
