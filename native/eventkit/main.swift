import EventKit
import Foundation

struct HelperError: Error {
    let message: String
}

func fail(_ message: String) -> HelperError {
    HelperError(message: message)
}

func stringValue(_ value: Any?) -> String? {
    if let value = value as? String {
        return value
    }
    if let value = value as? NSNumber {
        return value.stringValue
    }
    return nil
}

func boolValue(_ value: Any?) -> Bool {
    if let value = value as? Bool {
        return value
    }
    if let value = value as? NSNumber {
        return value.boolValue
    }
    return false
}

func requiredString(_ input: [String: Any], _ key: String) throws -> String {
    guard let value = stringValue(input[key]), !value.isEmpty else {
        throw fail("\(key) fehlt")
    }
    return value
}

func optionalString(_ input: [String: Any], _ key: String) -> String? {
    guard let value = stringValue(input[key]), !value.isEmpty else {
        return nil
    }
    return value
}

func isoDate(_ input: [String: Any], _ key: String, required: Bool = true) throws -> Date? {
    guard let raw = stringValue(input[key]), !raw.isEmpty else {
        if required {
            throw fail("\(key) fehlt")
        }
        return nil
    }

    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: raw) {
        return date
    }

    formatter.formatOptions = [.withInternetDateTime]
    if let date = formatter.date(from: raw) {
        return date
    }

    throw fail("\(key) ist kein ISO-Datum")
}

func isoString(_ date: Date?) -> String? {
    guard let date else {
        return nil
    }
    let formatter = ISO8601DateFormatter()
    formatter.timeZone = TimeZone(identifier: "Europe/Berlin")
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.string(from: date)
}

func berlinCalendar() -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = TimeZone(identifier: "Europe/Berlin") ?? .current
    return calendar
}

func isoString(_ components: DateComponents?) -> String? {
    guard let components, let date = berlinCalendar().date(from: components) else {
        return nil
    }
    return isoString(date)
}

func componentsBerlin(_ date: Date) -> DateComponents {
    var components = berlinCalendar().dateComponents([.year, .month, .day, .hour, .minute], from: date)
    components.timeZone = TimeZone(identifier: "Europe/Berlin")
    return components
}

func authorizationName(_ status: EKAuthorizationStatus) -> String {
    switch status {
    case .notDetermined:
        return "notDetermined"
    case .restricted:
        return "restricted"
    case .denied:
        return "denied"
    case .authorized:
        return "authorized"
    case .fullAccess:
        return "fullAccess"
    case .writeOnly:
        return "writeOnly"
    @unknown default:
        return "unknown"
    }
}

func permissionStatus(_ store: EKEventStore) -> [String: Any] {
    [
        "reminders": authorizationName(EKEventStore.authorizationStatus(for: .reminder)),
        "calendars": authorizationName(EKEventStore.authorizationStatus(for: .event))
    ]
}

final class SendableBox<Value>: @unchecked Sendable {
    var value: Value

    init(_ value: Value) {
        self.value = value
    }
}

func requestAccess(_ entityType: EKEntityType, store: EKEventStore) {
    let finished = SendableBox(false)

    switch entityType {
    case .reminder:
        store.requestFullAccessToReminders { _, _ in
            finished.value = true
        }
    case .event:
        store.requestFullAccessToEvents { _, _ in
            finished.value = true
        }
    default:
        finished.value = true
    }

    let deadline = Date().addingTimeInterval(120)
    while !finished.value && Date() < deadline {
        RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.1))
    }
}

func sourceScore(_ source: EKSource?, allowsModify: Bool) -> Int {
    var score = 0
    if let title = source?.title.lowercased(), title.contains("icloud") {
        score += 0
    } else if source?.sourceType == .calDAV {
        score += 2
    } else {
        score += 4
    }
    if !allowsModify {
        score += 10
    }
    return score
}

func preferredSource(_ store: EKEventStore, entityType: EKEntityType) -> EKSource? {
    let sources = store.calendars(for: entityType).compactMap { $0.source }
    if let iCloud = sources.first(where: { $0.title.lowercased().contains("icloud") }) {
        return iCloud
    }
    if let calDAV = sources.first(where: { $0.sourceType == .calDAV }) {
        return calDAV
    }
    if let first = sources.first {
        return first
    }

    switch entityType {
    case .reminder:
        return store.defaultCalendarForNewReminders()?.source
    case .event:
        return store.defaultCalendarForNewEvents?.source
    default:
        return nil
    }
}

func findCalendar(_ store: EKEventStore, entityType: EKEntityType, id: String) -> EKCalendar? {
    store.calendars(for: entityType).first { $0.calendarIdentifier == id }
}

func reminderListJSON(_ calendar: EKCalendar) -> [String: Any] {
    [
        "id": calendar.calendarIdentifier,
        "title": calendar.title,
        "source": calendar.source.title
    ]
}

func calendarJSON(_ calendar: EKCalendar) -> [String: Any] {
    [
        "id": calendar.calendarIdentifier,
        "title": calendar.title,
        "source": calendar.source.title,
        "allowsModify": calendar.allowsContentModifications
    ]
}

func ensureCalendar(_ store: EKEventStore, entityType: EKEntityType, title: String) throws -> EKCalendar {
    let candidates = store.calendars(for: entityType)
        .filter { $0.title == title }
        .sorted { sourceScore($0.source, allowsModify: $0.allowsContentModifications) < sourceScore($1.source, allowsModify: $1.allowsContentModifications) }
    if let existing = candidates.first {
        return existing
    }

    guard let source = preferredSource(store, entityType: entityType) else {
        throw fail("Keine iCloud-Quelle für \(title)")
    }

    let calendar = EKCalendar(for: entityType, eventStore: store)
    calendar.title = title
    calendar.source = source
    try store.saveCalendar(calendar, commit: true)
    return calendar
}

func reminderJSON(_ reminder: EKReminder) -> [String: Any] {
    var result: [String: Any] = [
        "externalId": reminder.calendarItemIdentifier,
        "title": reminder.title ?? "",
        "completed": reminder.isCompleted
    ]
    if let due = isoString(reminder.dueDateComponents) {
        result["due"] = due
    }
    if let completionDate = isoString(reminder.completionDate) {
        result["completionDate"] = completionDate
    }
    if let lastModified = isoString(reminder.lastModifiedDate) {
        result["lastModified"] = lastModified
    }
    return result
}

func recurrenceRule(_ value: Any?) -> EKRecurrenceRule? {
    guard let value = stringValue(value), !value.isEmpty else {
        return nil
    }
    switch value {
    case "daily":
        return EKRecurrenceRule(recurrenceWith: .daily, interval: 1, end: nil)
    case "weekly":
        return EKRecurrenceRule(recurrenceWith: .weekly, interval: 1, end: nil)
    default:
        return nil
    }
}

func saveReminder(_ store: EKEventStore, input: [String: Any]) throws -> [String: Any] {
    let listId = try requiredString(input, "listId")
    guard let list = findCalendar(store, entityType: .reminder, id: listId) else {
        throw fail("Erinnerungsliste nicht gefunden")
    }

    let externalId = optionalString(input, "externalId")
    var reminder: EKReminder
    if let externalId, let item = store.calendarItem(withIdentifier: externalId) {
        guard let existing = item as? EKReminder else {
            throw fail("externalId gehört zu einem anderen Kalenderelement")
        }
        reminder = existing
    } else {
        reminder = EKReminder(eventStore: store)
    }

    reminder.calendar = list
    reminder.title = try requiredString(input, "title")
    reminder.notes = optionalString(input, "notes")
    if let due = try isoDate(input, "due") {
        reminder.dueDateComponents = componentsBerlin(due)
    }
    reminder.recurrenceRules = recurrenceRule(input["recurrence"]).map { [$0] }
    let completed = boolValue(input["completed"])
    reminder.isCompleted = completed
    reminder.completionDate = completed ? (reminder.completionDate ?? Date()) : nil

    try store.save(reminder, commit: true)
    return ["externalId": reminder.calendarItemIdentifier]
}

func deleteReminder(_ store: EKEventStore, input: [String: Any]) throws -> [String: Any] {
    let externalId = try requiredString(input, "externalId")
    guard let item = store.calendarItem(withIdentifier: externalId) else {
        return ["deleted": false]
    }
    guard let reminder = item as? EKReminder else {
        throw fail("externalId gehört zu keinem Reminder")
    }
    try store.remove(reminder, commit: true)
    return ["deleted": true]
}

func fetchReminders(_ store: EKEventStore, input: [String: Any]) throws -> [String: Any] {
    let listId = try requiredString(input, "listId")
    guard let list = findCalendar(store, entityType: .reminder, id: listId) else {
        throw fail("Erinnerungsliste nicht gefunden")
    }

    let predicate = store.predicateForReminders(in: [list])
    let finished = SendableBox(false)
    let fetched = SendableBox<[EKReminder]>([])
    store.fetchReminders(matching: predicate) { reminders in
        fetched.value = reminders ?? []
        finished.value = true
    }

    let deadline = Date().addingTimeInterval(30)
    while !finished.value && Date() < deadline {
        RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.1))
    }
    if !finished.value {
        throw fail("Apple-Erinnerungen brauchen zu lange")
    }

    return ["reminders": fetched.value.map(reminderJSON)]
}

func eventJSON(_ event: EKEvent) -> [String: Any] {
    let result: [String: Any] = [
        "externalId": event.calendarItemIdentifier,
        "title": event.title ?? "",
        "start": isoString(event.startDate) ?? "",
        "end": isoString(event.endDate) ?? "",
        "allDay": event.isAllDay,
        "calendar": event.calendar.title,
        "location": event.location ?? NSNull()
    ]
    return result
}

func eventCalendars(_ store: EKEventStore, input: [String: Any]) throws -> [EKCalendar]? {
    guard let raw = input["calendarIds"] else {
        return nil
    }
    guard let ids = raw as? [Any] else {
        throw fail("calendarIds muss eine Liste sein")
    }
    var calendars: [EKCalendar] = []
    for value in ids {
        guard let id = stringValue(value), !id.isEmpty else {
            continue
        }
        if let calendar = findCalendar(store, entityType: .event, id: id) {
            calendars.append(calendar)
        }
    }
    return calendars
}

func listEvents(_ store: EKEventStore, input: [String: Any]) throws -> [String: Any] {
    guard let from = try isoDate(input, "from"), let to = try isoDate(input, "to") else {
        throw fail("from/to fehlt")
    }
    let calendars = try eventCalendars(store, input: input)
    if calendars?.isEmpty == true {
        return ["events": []]
    }
    let predicate = store.predicateForEvents(withStart: from, end: to, calendars: calendars)
    return ["events": store.events(matching: predicate).map(eventJSON)]
}

func saveEvent(_ store: EKEventStore, input: [String: Any]) throws -> [String: Any] {
    let calendarId = try requiredString(input, "calendarId")
    guard let calendar = findCalendar(store, entityType: .event, id: calendarId) else {
        throw fail("Kalender nicht gefunden")
    }
    guard calendar.allowsContentModifications else {
        throw fail("Kalender erlaubt keine Änderungen")
    }
    guard let start = try isoDate(input, "start"), let end = try isoDate(input, "end") else {
        throw fail("start/end fehlt")
    }

    let externalId = optionalString(input, "externalId")
    var event: EKEvent
    if let externalId, let item = store.calendarItem(withIdentifier: externalId) {
        guard let existing = item as? EKEvent else {
            throw fail("externalId gehört zu einem anderen Kalenderelement")
        }
        event = existing
    } else {
        event = EKEvent(eventStore: store)
    }

    event.calendar = calendar
    event.title = try requiredString(input, "title")
    event.startDate = start
    event.endDate = end
    event.isAllDay = false
    event.notes = optionalString(input, "notes")
    event.location = optionalString(input, "location")

    try store.save(event, span: .thisEvent, commit: true)
    return ["externalId": event.calendarItemIdentifier]
}

func deleteEvent(_ store: EKEventStore, input: [String: Any]) throws -> [String: Any] {
    let externalId = try requiredString(input, "externalId")
    guard let item = store.calendarItem(withIdentifier: externalId) else {
        return ["deleted": false]
    }
    guard let event = item as? EKEvent else {
        throw fail("externalId gehört zu keinem Event")
    }
    try store.remove(event, span: .thisEvent, commit: true)
    return ["deleted": true]
}

func dispatch(_ command: String, _ input: [String: Any], _ store: EKEventStore) throws -> [String: Any] {
    switch command {
    case "status":
        return permissionStatus(store)
    case "request":
        requestAccess(.reminder, store: store)
        requestAccess(.event, store: store)
        return permissionStatus(store)
    case "lists":
        return [
            "reminderLists": store.calendars(for: .reminder).map(reminderListJSON),
            "calendars": store.calendars(for: .event).map(calendarJSON)
        ]
    case "ensure":
        let reminderListTitle = try requiredString(input, "reminderListTitle")
        let calendarTitle = try requiredString(input, "calendarTitle")
        let reminderList = try ensureCalendar(store, entityType: .reminder, title: reminderListTitle)
        let calendar = try ensureCalendar(store, entityType: .event, title: calendarTitle)
        return [
            "reminderListId": reminderList.calendarIdentifier,
            "calendarId": calendar.calendarIdentifier
        ]
    case "reminders.upsert":
        return try saveReminder(store, input: input)
    case "reminders.delete":
        return try deleteReminder(store, input: input)
    case "reminders.fetch":
        return try fetchReminders(store, input: input)
    case "events.list":
        return try listEvents(store, input: input)
    case "events.upsert":
        return try saveEvent(store, input: input)
    case "events.delete":
        return try deleteEvent(store, input: input)
    default:
        throw fail("Unbekannter Befehl: \(command)")
    }
}

func writeJSON(_ object: [String: Any]) {
    var response = object
    if response["ok"] == nil {
        response["ok"] = true
    }
    do {
        let data = try JSONSerialization.data(withJSONObject: response, options: [.sortedKeys])
        FileHandle.standardOutput.write(data)
        FileHandle.standardOutput.write("\n".data(using: .utf8)!)
    } catch {
        let fallback = "{\"ok\":false,\"error\":\"JSON-Fehler\"}\n"
        FileHandle.standardOutput.write(fallback.data(using: .utf8)!)
    }
}

let arguments = Array(CommandLine.arguments.dropFirst())
let command = arguments.first ?? ""
let inputData = FileHandle.standardInput.readDataToEndOfFile()

var input: [String: Any] = [:]
if !inputData.isEmpty {
    do {
        let parsed = try JSONSerialization.jsonObject(with: inputData)
        if let object = parsed as? [String: Any] {
            input = object
        }
    } catch {
        writeJSON(["ok": false, "error": "Ungültiges JSON auf stdin"])
        exit(0)
    }
}

let store = EKEventStore()
do {
    let result = try dispatch(command, input, store)
    writeJSON(result)
} catch let error as HelperError {
    writeJSON(["ok": false, "error": error.message])
} catch {
    writeJSON(["ok": false, "error": error.localizedDescription])
}
