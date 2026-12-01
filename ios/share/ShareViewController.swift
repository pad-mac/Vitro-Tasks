// The share sheet's "Vitro Tasks" (also Shortcuts' "Share with Apps"): a small
// add card over the app being shared from (Safari, Mail, Notes …), and nothing
// else drawn: the extension asks for a full-screen, see-through presentation
// (NSExtensionShareWantsFullScreenPresentation, scripts/ios-widgets.mjs), and
// since iOS 26 the sheet iOS still wraps it in is cleared (clearCard). The
// shared text, or a page's title, is the title (a file: its name); a link goes
// into the description. The title reads as in the app's
// quick add (tomorrow 14:00, ^fri, !high, #list, at Place). The task is saved
// as the widgets save a tick (ios/widgets/Live.swift): queued in the app group,
// sent to its server at once, and taken over by the app when it comes forward.

import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WidgetKit

@objc(ShareViewController)
final class ShareViewController: UIViewController {
  private let model = ComposeModel()

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
    model.finish = { [weak self] added in
      guard let context = self?.extensionContext else { return }
      if added {
        WidgetCenter.shared.reloadAllTimelines()
        context.completeRequest(returningItems: nil)
      } else {
        context.cancelRequest(withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
      }
    }
    let host = UIHostingController(rootView: ComposeView(model: model))
    host.view.backgroundColor = .clear
    host.view.isOpaque = false
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
    read()
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    clearCard()
  }

  override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    clearCard()
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    clearCard()
  }

  /// Since iOS 26 the sheet a share extension is shown in is made in its own process, under this
  /// view: its backgrounds are cleared, so only the card shows over the app. (No private class or
  /// API: it only walks the views above this one. Before iOS 26 there is nothing of ours to clear.)
  private func clearCard() {
    guard #available(iOS 26, *) else { return }
    var below: UIView = view
    while let v = below.superview {
      if let filled = v.backgroundColor, filled != .clear {
        // The sheet's own material and grabber sit beside the content.
        for other in v.subviews where other !== below { other.isHidden = true }
        v.backgroundColor = .clear
      }
      v.layer.shadowOpacity = 0
      below = v
    }
  }

  /// What was shared: a link (with the page's title, when the app gives one) and/or text.
  private func read() {
    let items = (extensionContext?.inputItems as? [NSExtensionItem]) ?? []
    let model = self.model
    let titles = items.compactMap { ($0.attributedTitle ?? $0.attributedContentText)?.string.trimmingCharacters(in: .whitespacesAndNewlines) }
    if let title = titles.first(where: { !$0.isEmpty }) { model.prefill(title: title) }
    for provider in items.flatMap({ $0.attachments ?? [] }) {
      if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) || (!provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) && !provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier)) {
        // A file, a picture, a contact …: its name is the title (the extension takes anything, so
        // that Shortcuts' "Share with Apps" lists it).
        if let name = provider.suggestedName, !name.isEmpty {
          DispatchQueue.main.async { model.take(name: name) }
        }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
        provider.loadItem(forTypeIdentifier: UTType.url.identifier) { [weak model] item, _ in
          let url = (item as? URL) ?? (item as? String).flatMap(URL.init(string:)) ?? (item as? Data).flatMap { URL(dataRepresentation: $0, relativeTo: nil) }
          guard let url else { return }
          DispatchQueue.main.async { model?.take(url: url) }
        }
      } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
        provider.loadItem(forTypeIdentifier: UTType.plainText.identifier) { [weak model] item, _ in
          let text = (item as? String) ?? (item as? Data).flatMap { String(data: $0, encoding: .utf8) }
          guard let text else { return }
          DispatchQueue.main.async { model?.take(text: text) }
        }
      }
    }
  }
}

final class ComposeModel: ObservableObject {
  @Published var title = ""
  @Published var url: URL?
  @Published var saving = false
  @Published var failed = false
  var finish: (Bool) -> Void = { _ in }
  /// The page's title, for the link in the description.
  private var pageTitle: String?

  /// Only into an empty field: what the person typed meanwhile stays.
  func prefill(title: String) {
    pageTitle = title
    if self.title.isEmpty { self.title = title }
  }

  func take(name: String) {
    if title.isEmpty { title = (name as NSString).deletingPathExtension }
  }

  func take(url: URL) {
    if url.isFileURL { return take(name: url.lastPathComponent) }
    // A link shared as text ("Look at https://…") is a link all the same.
    self.url = url
    if title.isEmpty { title = pageTitle ?? url.host ?? "" }
  }

  func take(text: String) {
    let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if let url = URL(string: trimmed), url.scheme?.hasPrefix("http") == true, !trimmed.contains(" ") {
      return take(url: url)
    }
    if title.isEmpty || title == pageTitle { title = trimmed.components(separatedBy: .newlines).first ?? trimmed }
    // More than one line: the rest goes into the description.
    let rest = trimmed.components(separatedBy: .newlines).dropFirst().joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    if !rest.isEmpty { extra = rest }
  }

  private var extra = ""

  /// The description: the link (as the page's title, linked) and any further text.
  var notes: String {
    var out: [String] = []
    if let url {
      let label = (pageTitle?.isEmpty == false ? pageTitle! : url.host ?? url.absoluteString).replacingOccurrences(of: "]", with: ")")
      out.append("[\(label)](\(url.absoluteString))")
    }
    if !extra.isEmpty { out.append(extra) }
    return out.joined(separator: "\n")
  }

  @MainActor
  func save() {
    guard !saving, !title.trimmingCharacters(in: .whitespaces).isEmpty else { return }
    saving = true
    let text = title
    let notes = self.notes
    Task {
      let ok = await Live.shared.add(text, notes: notes)
      await MainActor.run {
        saving = false
        if ok { finish(true) } else { failed = true }
      }
    }
  }
}

struct ComposeView: View {
  @ObservedObject var model: ComposeModel
  @FocusState private var focused: Bool
  @Environment(\.colorScheme) private var scheme

  var body: some View {
    ZStack(alignment: .bottom) {
      // Only the card is drawn: the app shared from stays as it is. A tap on it cancels
      // (a scrim too faint to see catches the tap).
      Color.black.opacity(0.001)
        .ignoresSafeArea()
        .contentShape(Rectangle())
        .onTapGesture { model.finish(false) }
      VStack(alignment: .leading, spacing: 12) {
        HStack(spacing: 10) {
          TextField("What needs doing?", text: $model.title)
            .font(.system(size: 17))
            .focused($focused)
            .submitLabel(.done)
            .onSubmit { model.save() }
          Button(action: { model.save() }) {
            Image(systemName: model.saving ? "ellipsis" : "arrow.up")
              .font(.system(size: 17, weight: .semibold))
              .foregroundStyle(Color(uiColor: .systemBackground))
              .frame(width: 36, height: 36)
              .background(Circle().fill(model.title.trimmingCharacters(in: .whitespaces).isEmpty ? Color.secondary.opacity(0.4) : Color.primary.opacity(0.85)))
          }
          .buttonStyle(.plain)
          .disabled(model.saving)
        }
        if let url = model.url {
          HStack(spacing: 6) {
            Image(systemName: "link").font(.system(size: 12, weight: .medium))
            Text(url.host ?? url.absoluteString).lineLimit(1).truncationMode(.middle)
          }
          .font(.system(size: 13))
          .foregroundStyle(.secondary)
          .padding(.horizontal, 10)
          .frame(height: 26)
          .background(Capsule().fill(Color.primary.opacity(0.07)))
        }
        HStack {
          Text(model.failed ? "Nothing to add: the title is empty" : "tomorrow 14:00 · ^fri · !high · #list")
            .font(.system(size: 12))
            .foregroundStyle(model.failed ? Color.red : Color.secondary)
            .lineLimit(1)
          Spacer()
          Button("Cancel") { model.finish(false) }
            .font(.system(size: 15))
            .foregroundStyle(.secondary)
        }
      }
      .padding(16)
      .background(
        RoundedRectangle(cornerRadius: 24, style: .continuous)
          .fill(Color(uiColor: scheme == .dark ? .secondarySystemBackground : .systemBackground))
          .shadow(color: .black.opacity(0.18), radius: 18, y: 6)
      )
      .padding(.horizontal, 10)
      .padding(.bottom, 8)
    }
    .onAppear { focused = true }
  }
}
