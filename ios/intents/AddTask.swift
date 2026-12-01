// "Add Task" for Shortcuts, Siri and the Action button: asks for the task in
// the system's own prompt over whatever is on screen (or takes the text a
// shortcut hands it, the share sheet's input say) and adds it without opening
// the app. The text reads as in the app's quick add; the task is saved as the
// widgets save a tick (ios/widgets/Live.swift): queued in the app group, sent
// to its server at once, taken over by the app when it comes forward.
// Built into the app only (scripts/ios-widgets.mjs).

#if os(iOS)
  import AppIntents
  import Foundation
  import WidgetKit

  @available(iOS 17.0, *)
  struct AddTask: AppIntent {
    static var title: LocalizedStringResource = "Add Task"
    static var description = IntentDescription("Adds a task to Vitro Tasks. Dates, ^deadline, !priority, #list and at Place work as in the app's quick add.")
    static var openAppWhenRun: Bool = false

    @Parameter(title: "Task", requestValueDialog: IntentDialog("What needs doing?"))
    var text: String

    @Parameter(title: "Description")
    var notes: String?

    static var parameterSummary: some ParameterSummary {
      Summary("Add \(\.$text) to Vitro Tasks") {
        \.$notes
      }
    }

    init() {}

    func perform() async throws -> some IntentResult & ProvidesDialog {
      let added = await Live.shared.add(text, notes: notes ?? "")
      WidgetCenter.shared.reloadAllTimelines()
      if added { return .result(dialog: "Added to Vitro Tasks.") }
      return .result(dialog: "Nothing to add: the task has no title.")
    }
  }

  /// Ready in Shortcuts (and for Siri) without building a shortcut first.
  @available(iOS 17.0, *)
  struct VitroShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
      AppShortcut(
        intent: AddTask(),
        phrases: ["Add a task in \(.applicationName)", "New \(.applicationName) task"],
        shortTitle: "Add Task",
        systemImageName: "plus.circle"
      )
    }
  }
#endif
