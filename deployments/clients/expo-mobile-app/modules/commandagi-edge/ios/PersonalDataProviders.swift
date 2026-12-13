import Contacts
import EventKit
import ExpoModulesCore
import Foundation
import UIKit

final class AppleContactsProvider: NSObject, CNContactPickerDelegate {
  private let store = CNContactStore()
  private let enabledKey = "commandagi.edge.contacts.enabled"
  private var pickerPromise: Promise?

  func status() -> [String: Any] {
    let permission = permissionName(CNContactStore.authorizationStatus(for: .contacts))
    return [
      "provider": "apple-contacts",
      "platformSupported": true,
      "sharingEnabled": UserDefaults.standard.bool(forKey: enabledKey) && canReadContacts(),
      "permissionStatus": permission,
    ]
  }

  func authorize(_ promise: Promise) {
    store.requestAccess(for: .contacts) { [weak self] granted, error in
      guard let self else { return }
      UserDefaults.standard.set(granted, forKey: self.enabledKey)
      if let error {
        promise.reject("ERR_CONTACTS_AUTHORIZATION", error.localizedDescription)
      } else {
        promise.resolve(self.status())
      }
    }
  }

  func setEnabled(_ enabled: Bool) -> [String: Any] {
    UserDefaults.standard.set(enabled, forKey: enabledKey)
    return status()
  }

  func search(_ query: String, limit: Int) throws -> [[String: Any]] {
    try requireSharing()
    let keys = contactKeys()
    let request = CNContactFetchRequest(keysToFetch: keys)
    request.sortOrder = .userDefault
    if !query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
      request.predicate = CNContact.predicateForContacts(matchingName: String(query.prefix(256)))
    }
    var contacts: [[String: Any]] = []
    try store.enumerateContacts(with: request) { contact, stop in
      contacts.append(normalizeContact(contact))
      if contacts.count >= max(1, min(limit, 100)) {
        stop.pointee = true
      }
    }
    return contacts
  }

  func upsert(_ input: [String: Any]) throws -> [String: Any] {
    try requireSharing()
    let mutable: CNMutableContact
    if let identifier = bounded(input["id"]), !identifier.isEmpty {
      let existing = try store.unifiedContact(withIdentifier: identifier, keysToFetch: contactKeys())
      guard let copy = existing.mutableCopy() as? CNMutableContact else {
        throw providerError("contact_is_not_mutable")
      }
      mutable = copy
    } else {
      mutable = CNMutableContact()
    }
    mutable.givenName = bounded(input["givenName"])
    mutable.familyName = bounded(input["familyName"])
    mutable.middleName = bounded(input["middleName"])
    mutable.nickname = bounded(input["nickname"])
    mutable.organizationName = bounded(input["organizationName"])
    mutable.jobTitle = bounded(input["jobTitle"])
    mutable.phoneNumbers = labeled(input["phoneNumbers"]).map {
      CNLabeledValue(label: $0.label, value: CNPhoneNumber(stringValue: $0.value))
    }
    mutable.emailAddresses = labeled(input["emailAddresses"]).map {
      CNLabeledValue(label: $0.label, value: $0.value as NSString)
    }
    let request = CNSaveRequest()
    if mutable.identifier.isEmpty {
      request.add(mutable, toContainerWithIdentifier: nil)
    } else {
      request.update(mutable)
    }
    try store.execute(request)
    return normalizeContact(mutable)
  }

  func presentPicker(from presenter: UIViewController, promise: Promise) throws {
    try requireSharing()
    guard pickerPromise == nil else { throw providerError("contact_picker_busy") }
    pickerPromise = promise
    let picker = CNContactPickerViewController()
    picker.delegate = self
    picker.displayedPropertyKeys = [CNContactPhoneNumbersKey, CNContactEmailAddressesKey]
    presenter.present(picker, animated: true)
  }

  func contactPicker(_ picker: CNContactPickerViewController, didSelect contacts: [CNContact]) {
    finishPicker(contacts.map(normalizeContact))
  }

  func contactPickerDidCancel(_ picker: CNContactPickerViewController) {
    finishPicker([])
  }

  func cancelPicker() {
    pickerPromise?.reject("ERR_CONTACT_PICKER_CANCELLED", "The contact picker was closed")
    pickerPromise = nil
  }

  private func finishPicker(_ contacts: [[String: Any]]) {
    pickerPromise?.resolve(Array(contacts.prefix(100)))
    pickerPromise = nil
  }

  private func canReadContacts() -> Bool {
    let status = CNContactStore.authorizationStatus(for: .contacts)
    if status == .authorized { return true }
    // Newer Apple systems can grant a selected-contact subset. Avoid compile-time coupling to a
    // newer enum case while still allowing the store to enforce that subset.
    return status.rawValue > CNAuthorizationStatus.authorized.rawValue
  }

  private func requireSharing() throws {
    guard UserDefaults.standard.bool(forKey: enabledKey) else {
      throw providerError("contacts_not_connected")
    }
    guard canReadContacts() else { throw providerError("contacts_permission_not_granted") }
  }
}

final class AppleCalendarProvider {
  private let store = EKEventStore()
  private let enabledKey = "commandagi.edge.calendar-reminders.enabled"

  func status() -> [String: Any] {
    let events = EKEventStore.authorizationStatus(for: .event)
    let reminders = EKEventStore.authorizationStatus(for: .reminder)
    return [
      "provider": "apple-eventkit",
      "platformSupported": true,
      "sharingEnabled":
        UserDefaults.standard.bool(forKey: enabledKey) &&
        (canWrite(events) || canWrite(reminders)),
      "eventsPermission": eventKitPermissionName(events),
      "remindersPermission": eventKitPermissionName(reminders),
      "remindersSupported": true,
      "note": "Invitation participation status is read-only in EventKit.",
    ]
  }

  func authorize(_ promise: Promise) {
    let group = DispatchGroup()
    let lock = NSLock()
    var grantedAny = false
    var firstError: Error?
    group.enter()
    requestAccess(to: .event) { granted, error in
      lock.lock()
      grantedAny = grantedAny || granted
      firstError = firstError ?? error
      lock.unlock()
      group.leave()
    }
    group.enter()
    requestAccess(to: .reminder) { granted, error in
      lock.lock()
      grantedAny = grantedAny || granted
      firstError = firstError ?? error
      lock.unlock()
      group.leave()
    }
    group.notify(queue: .main) {
      UserDefaults.standard.set(grantedAny, forKey: self.enabledKey)
      if !grantedAny, let firstError {
        promise.reject("ERR_CALENDAR_AUTHORIZATION", firstError.localizedDescription)
      } else {
        promise.resolve(self.status())
      }
    }
  }

  func setEnabled(_ enabled: Bool) -> [String: Any] {
    UserDefaults.standard.set(enabled, forKey: enabledKey)
    return status()
  }

  func query(fromMs: Double, toMs: Double, limit: Int, promise: Promise) {
    do {
      try requireConnected()
      let from = Date(timeIntervalSince1970: fromMs / 1000)
      let to = Date(timeIntervalSince1970: toMs / 1000)
      guard from < to else { throw providerError("calendar_query_invalid_range") }
      let maximum = max(1, min(limit, 100))
      let readsEvents = canRead(EKEventStore.authorizationStatus(for: .event))
      let readsReminders = canRead(EKEventStore.authorizationStatus(for: .reminder))
      guard readsEvents || readsReminders else {
        throw providerError("calendar_read_permission_not_granted")
      }
      var events: [[String: Any]] = []
      if readsEvents {
        let predicate = store.predicateForEvents(withStart: from, end: to, calendars: nil)
        events = store.events(matching: predicate)
          .sorted { $0.startDate < $1.startDate }
          .prefix(maximum)
          .map(normalizeEvent)
      }
      guard readsReminders, events.count < maximum else {
        promise.resolve(result(fromMs, toMs, events, []))
        return
      }
      let predicate = store.predicateForIncompleteReminders(
        withDueDateStarting: from,
        ending: to,
        calendars: nil
      )
      store.fetchReminders(matching: predicate) { reminders in
        let remaining = maximum - events.count
        let normalized = (reminders ?? [])
          .sorted { reminderDate($0) < reminderDate($1) }
          .prefix(remaining)
          .map(normalizeReminder)
        promise.resolve(self.result(fromMs, toMs, events, normalized))
      }
    } catch {
      promise.reject("ERR_CALENDAR_QUERY", error.localizedDescription)
    }
  }

  func upsertEvent(_ input: [String: Any]) throws -> [String: Any] {
    try requireConnected()
    guard canWrite(EKEventStore.authorizationStatus(for: .event)) else {
      throw providerError("calendar_events_permission_not_granted")
    }
    let event: EKEvent
    if let identifier = bounded(input["id"]), !identifier.isEmpty {
      guard let existing = store.event(withIdentifier: identifier) else {
        throw providerError("calendar_event_not_found")
      }
      event = existing
    } else {
      event = EKEvent(eventStore: store)
    }
    event.title = bounded(input["title"]).isEmpty ? "Untitled event" : bounded(input["title"])
    event.notes = optional(input["notes"])
    event.location = optional(input["location"])
    event.timeZone = optional(input["timeZone"]).flatMap { TimeZone(identifier: $0) }
    event.isAllDay = input["allDay"] as? Bool ?? false
    guard let start = milliseconds(input["start"]) else {
      throw providerError("calendar_event_start_required")
    }
    event.startDate = start
    event.endDate = milliseconds(input["end"]) ?? start.addingTimeInterval(3600)
    guard event.endDate > event.startDate else { throw providerError("calendar_event_invalid_range") }
    event.calendar = try calendar(input["calendarId"], entity: .event)
    try store.save(event, span: .thisEvent, commit: true)
    return normalizeEvent(event)
  }

  func upsertReminder(_ input: [String: Any]) throws -> [String: Any] {
    try requireConnected()
    guard canWrite(EKEventStore.authorizationStatus(for: .reminder)) else {
      throw providerError("calendar_reminders_permission_not_granted")
    }
    let reminder: EKReminder
    if let identifier = bounded(input["id"]), !identifier.isEmpty {
      guard let existing = store.calendarItem(withIdentifier: identifier) as? EKReminder else {
        throw providerError("calendar_reminder_not_found")
      }
      reminder = existing
    } else {
      reminder = EKReminder(eventStore: store)
    }
    reminder.title = bounded(input["title"]).isEmpty ? "Reminder" : bounded(input["title"])
    reminder.notes = optional(input["notes"])
    reminder.isCompleted = input["completed"] as? Bool ?? false
    reminder.calendar = try calendar(input["calendarId"], entity: .reminder)
    if let due = milliseconds(input["due"]) {
      reminder.dueDateComponents = Calendar.current.dateComponents(
        [.year, .month, .day, .hour, .minute, .second, .timeZone],
        from: due
      )
    } else {
      reminder.dueDateComponents = nil
    }
    try store.save(reminder, commit: true)
    return normalizeReminder(reminder)
  }

  private func result(
    _ from: Double,
    _ to: Double,
    _ events: [[String: Any]],
    _ reminders: [[String: Any]]
  ) -> [String: Any] {
    [
      "from": from,
      "to": to,
      "events": events,
      "reminders": reminders,
      "remindersSupported": true,
    ]
  }

  private func requestAccess(
    to entity: EKEntityType,
    completion: @escaping (Bool, Error?) -> Void
  ) {
    if #available(iOS 17.0, *) {
      if entity == .event {
        store.requestFullAccessToEvents(completion: completion)
      } else {
        store.requestFullAccessToReminders(completion: completion)
      }
    } else {
      store.requestAccess(to: entity, completion: completion)
    }
  }

  private func calendar(_ value: Any?, entity: EKEntityType) throws -> EKCalendar {
    if let identifier = optional(value),
       let calendar = store.calendar(withIdentifier: identifier) {
      return calendar
    }
    let fallback =
      entity == .event ? store.defaultCalendarForNewEvents : store.defaultCalendarForNewReminders()
    guard let fallback else { throw providerError("calendar_has_no_writable_calendar") }
    return fallback
  }

  private func requireConnected() throws {
    guard UserDefaults.standard.bool(forKey: enabledKey) else {
      throw providerError("calendar_not_connected")
    }
  }
}

private func contactKeys() -> [CNKeyDescriptor] {
  [
    CNContactIdentifierKey,
    CNContactGivenNameKey,
    CNContactFamilyNameKey,
    CNContactMiddleNameKey,
    CNContactNicknameKey,
    CNContactFormatter.descriptorForRequiredKeys(for: .fullName),
    CNContactOrganizationNameKey,
    CNContactJobTitleKey,
    CNContactPhoneNumbersKey,
    CNContactEmailAddressesKey,
  ] as [CNKeyDescriptor]
}

private func normalizeContact(_ contact: CNContact) -> [String: Any] {
  var result: [String: Any] = [
    "id": String(contact.identifier.prefix(512)),
    "phoneNumbers": contact.phoneNumbers.prefix(20).map {
      ["label": localizedLabel($0.label), "value": bounded($0.value.stringValue)]
    },
    "emailAddresses": contact.emailAddresses.prefix(20).map {
      ["label": localizedLabel($0.label), "value": bounded($0.value as String)]
    },
  ]
  put(&result, "givenName", contact.givenName)
  put(&result, "familyName", contact.familyName)
  put(&result, "middleName", contact.middleName)
  put(&result, "nickname", contact.nickname)
  put(&result, "displayName", CNContactFormatter.string(from: contact, style: .fullName) ?? "")
  put(&result, "organizationName", contact.organizationName)
  put(&result, "jobTitle", contact.jobTitle)
  return result
}

private func normalizeEvent(_ event: EKEvent) -> [String: Any] {
  var result: [String: Any] = [
    "id": String((event.eventIdentifier ?? "").prefix(512)),
    "calendarId": String((event.calendar?.calendarIdentifier ?? "").prefix(512)),
    "title": bounded(event.title),
    "start": event.startDate.timeIntervalSince1970 * 1000,
    "end": event.endDate.timeIntervalSince1970 * 1000,
    "allDay": event.isAllDay,
    "status": eventStatus(event.status),
    "availability": eventAvailability(event.availability),
    "alarms": (event.alarms ?? []).prefix(20).map { ["relativeOffset": $0.relativeOffset] },
    "recurrenceRules": (event.recurrenceRules ?? []).prefix(10).map {
      ["frequency": recurrenceFrequency($0.frequency), "interval": $0.interval]
    },
  ]
  put(&result, "notes", event.notes ?? "")
  put(&result, "location", event.location ?? "")
  put(&result, "timeZone", event.timeZone?.identifier ?? "")
  if let organizer = event.organizer {
    result["organizer"] = ["name": bounded(organizer.name ?? ""), "isCurrentUser": organizer.isCurrentUser]
  }
  result["attendees"] = (event.attendees ?? []).prefix(50).map {
    [
      "name": bounded($0.name ?? ""),
      "status": participantStatus($0.participantStatus),
      "isCurrentUser": $0.isCurrentUser,
    ] as [String: Any]
  }
  return result
}

private func normalizeReminder(_ reminder: EKReminder) -> [String: Any] {
  var result: [String: Any] = [
    "id": String(reminder.calendarItemIdentifier.prefix(512)),
    "calendarId": String((reminder.calendar?.calendarIdentifier ?? "").prefix(512)),
    "title": bounded(reminder.title),
    "completed": reminder.isCompleted,
    "priority": reminder.priority,
    "alarms": (reminder.alarms ?? []).prefix(20).map { ["relativeOffset": $0.relativeOffset] },
  ]
  put(&result, "notes", reminder.notes ?? "")
  if let due = reminder.dueDateComponents?.date {
    result["due"] = due.timeIntervalSince1970 * 1000
  }
  if let completionDate = reminder.completionDate {
    result["completionDate"] = completionDate.timeIntervalSince1970 * 1000
  }
  return result
}

private func permissionName(_ status: CNAuthorizationStatus) -> String {
  switch status {
  case .notDetermined: return "undetermined"
  case .restricted: return "restricted"
  case .denied: return "denied"
  case .authorized: return "granted"
  @unknown default: return "limited"
  }
}

private func eventKitPermissionName(_ status: EKAuthorizationStatus) -> String {
  if #available(iOS 17.0, *) {
    if status == .fullAccess { return "granted" }
    if status == .writeOnly { return "write-only" }
  }
  switch status {
  case .notDetermined: return "undetermined"
  case .restricted: return "restricted"
  case .denied: return "denied"
  case .authorized: return "granted"
  @unknown default: return "unknown"
  }
}

private func canRead(_ status: EKAuthorizationStatus) -> Bool {
  if status == .authorized { return true }
  if #available(iOS 17.0, *) { return status == .fullAccess }
  return false
}

private func canWrite(_ status: EKAuthorizationStatus) -> Bool {
  if canRead(status) { return true }
  if #available(iOS 17.0, *) { return status == .writeOnly }
  return false
}

private func labeled(_ value: Any?) -> [(label: String, value: String)] {
  guard let values = value as? [[String: Any]] else { return [] }
  return values.prefix(20).compactMap {
    let value = bounded($0["value"])
    guard !value.isEmpty else { return nil }
    return (bounded($0["label"]).isEmpty ? CNLabelOther : bounded($0["label"]), value)
  }
}

private func localizedLabel(_ label: String?) -> String {
  guard let label else { return "" }
  return bounded(CNLabeledValue<NSString>.localizedString(forLabel: label))
}

private func bounded(_ value: Any?) -> String {
  String(describing: value ?? "")
    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    .trimmingCharacters(in: .whitespacesAndNewlines)
    .prefix(1024)
    .description
}

private func optional(_ value: Any?) -> String? {
  let value = bounded(value)
  return value.isEmpty ? nil : value
}

private func milliseconds(_ value: Any?) -> Date? {
  guard let number = value as? NSNumber, number.doubleValue.isFinite else { return nil }
  return Date(timeIntervalSince1970: number.doubleValue / 1000)
}

private func put(_ target: inout [String: Any], _ key: String, _ value: String) {
  let value = bounded(value)
  if !value.isEmpty { target[key] = value }
}

private func providerError(_ message: String) -> NSError {
  NSError(
    domain: "CommandagiEdge.PersonalData",
    code: 1,
    userInfo: [NSLocalizedDescriptionKey: message]
  )
}

private func reminderDate(_ reminder: EKReminder) -> Date {
  reminder.dueDateComponents?.date ?? .distantFuture
}

private func recurrenceFrequency(_ value: EKRecurrenceFrequency) -> String {
  switch value {
  case .daily: return "daily"
  case .weekly: return "weekly"
  case .monthly: return "monthly"
  case .yearly: return "yearly"
  @unknown default: return "unknown"
  }
}

private func participantStatus(_ value: EKParticipantStatus) -> String {
  switch value {
  case .unknown: return "unknown"
  case .pending: return "pending"
  case .accepted: return "accepted"
  case .declined: return "declined"
  case .tentative: return "tentative"
  case .delegated: return "delegated"
  case .completed: return "completed"
  case .inProcess: return "in-process"
  @unknown default: return "unknown"
  }
}

private func eventStatus(_ value: EKEventStatus) -> String {
  switch value {
  case .none: return "none"
  case .confirmed: return "confirmed"
  case .tentative: return "tentative"
  case .canceled: return "cancelled"
  @unknown default: return "unknown"
  }
}

private func eventAvailability(_ value: EKEventAvailability) -> String {
  switch value {
  case .notSupported: return "unsupported"
  case .busy: return "busy"
  case .free: return "free"
  case .tentative: return "tentative"
  case .unavailable: return "unavailable"
  @unknown default: return "unknown"
  }
}
