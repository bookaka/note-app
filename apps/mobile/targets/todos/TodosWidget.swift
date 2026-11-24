// The iOS to-do widget (P10, P12): shows the open to-dos the app wrote into the shared App Group
// (key "todos", the same JSON as the Android widget). Tapping a circle marks the to-do done: the
// widget cannot run the app's code, so it queues the tap (key "todoChecks") and hides the item at
// once; the app applies the queued taps the next time it runs. Tapping a note opens it in the app.
import AppIntents
import SwiftUI
import WidgetKit

let appGroup = "group.dev.note.spike"
let snapshotKey = "todos"
let checksKey = "todoChecks"

struct Labels: Codable {
  let title: String
  let empty: String
  let more: String
}

struct Item: Codable, Identifiable {
  let key: String
  let text: String
  var id: String { key }
}

struct WidgetNote: Codable, Identifiable {
  let id: String
  let title: String
  var open: [Item]
  var openCount: Int
  var doneCount: Int
}

struct Snapshot: Codable {
  let version: Int
  let space: String
  let updatedAt: Double
  var notes: [WidgetNote]
  let pinned: Bool
  let labels: Labels
}

struct QueuedCheck: Codable {
  let noteId: String
  let key: String
}

func defaults() -> UserDefaults? { UserDefaults(suiteName: appGroup) }

func readSnapshot() -> Snapshot? {
  guard let raw = defaults()?.string(forKey: snapshotKey),
        let data = raw.data(using: .utf8),
        let snap = try? JSONDecoder().decode(Snapshot.self, from: data),
        snap.version == 2 else { return nil }
  return snap
}

/// Marks a to-do done from the widget: queue it for the app, hide it from the snapshot now.
struct CheckTodoIntent: AppIntent {
  static var title: LocalizedStringResource = "Mark to-do done"
  static var isDiscoverable: Bool = false

  @Parameter(title: "Note") var noteId: String
  @Parameter(title: "Item") var key: String

  init() {}
  init(noteId: String, key: String) {
    self.noteId = noteId
    self.key = key
  }

  func perform() async throws -> some IntentResult {
    guard let store = defaults() else { return .result() }
    var queue: [QueuedCheck] = []
    if let raw = store.string(forKey: checksKey), let data = raw.data(using: .utf8) {
      queue = (try? JSONDecoder().decode([QueuedCheck].self, from: data)) ?? []
    }
    if !queue.contains(where: { $0.noteId == noteId && $0.key == key }) && queue.count < 200 {
      queue.append(QueuedCheck(noteId: noteId, key: key))
    }
    if let data = try? JSONEncoder().encode(queue) {
      store.set(String(decoding: data, as: UTF8.self), forKey: checksKey)
    }
    if var snap = readSnapshot(), let n = snap.notes.firstIndex(where: { $0.id == noteId }),
       let i = snap.notes[n].open.firstIndex(where: { $0.key == key }) {
      snap.notes[n].open.remove(at: i)
      snap.notes[n].openCount -= 1
      snap.notes[n].doneCount += 1
      if let data = try? JSONEncoder().encode(snap) {
        store.set(String(decoding: data, as: UTF8.self), forKey: snapshotKey)
      }
    }
    return .result()
  }
}

struct Entry: TimelineEntry {
  let date: Date
  let snapshot: Snapshot?
}

struct Provider: TimelineProvider {
  func placeholder(in context: Context) -> Entry { Entry(date: Date(), snapshot: nil) }
  func getSnapshot(in context: Context, completion: @escaping (Entry) -> Void) {
    completion(Entry(date: Date(), snapshot: readSnapshot()))
  }
  func getTimeline(in context: Context, completion: @escaping (Timeline<Entry>) -> Void) {
    // The app (or a tap) asks for a reload whenever the to-dos change; nothing to refresh on a timer.
    completion(Timeline(entries: [Entry(date: Date(), snapshot: readSnapshot())], policy: .never))
  }
}

struct TodosView: View {
  let entry: Entry
  @Environment(\.widgetFamily) var family

  var body: some View {
    let labels = entry.snapshot?.labels ?? Labels(title: "To-do", empty: "Nothing to do", more: "{count} more")
    let notes = Array((entry.snapshot?.notes ?? []).prefix(family == .systemSmall ? 1 : 3))
    VStack(alignment: .leading, spacing: 4) {
      Text(labels.title).font(.headline)
      if notes.isEmpty {
        Text(labels.empty).font(.caption).foregroundStyle(.secondary)
      }
      ForEach(notes) { note in
        VStack(alignment: .leading, spacing: 2) {
          Link(destination: URL(string: "notespike://note/\(note.id)")!) {
            Text(note.title.isEmpty ? "…" : note.title).font(.subheadline.bold())
              .foregroundStyle(Color("$accent")).lineLimit(1)
          }
          ForEach(note.open) { item in
            HStack(spacing: 6) {
              Button(intent: CheckTodoIntent(noteId: note.id, key: item.key)) {
                Image(systemName: "circle").foregroundStyle(Color("$accent"))
              }
              .buttonStyle(.plain)
              Text(item.text).font(.caption).lineLimit(1)
            }
          }
          if note.openCount > note.open.count {
            Text(labels.more.replacingOccurrences(of: "{count}", with: String(note.openCount - note.open.count)))
              .font(.caption2).foregroundStyle(.secondary)
          }
        }
      }
      Spacer(minLength: 0)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .containerBackground(Color("$widgetBackground"), for: .widget)
  }
}

@main
struct TodosWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "TodosWidget", provider: Provider()) { entry in
      TodosView(entry: entry)
    }
    .configurationDisplayName("To-do")
    .description("Open to-dos from your notes")
    .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
  }
}
