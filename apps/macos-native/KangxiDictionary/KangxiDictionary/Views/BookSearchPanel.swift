import Accessibility
import AppKit
import CoreText
import SwiftUI

extension FocusedValues {
    @Entry var bookSearch: BookSearchSession?
}

struct BookSearchCommands: Commands {
    @FocusedValue(\.bookSearch) private var search
    @FocusedValue(\.readerActions) private var reader

    var body: some Commands {
        CommandGroup(after: .textEditing) {
            Button("筛选侧边栏…") { reader?.filter() }
                .keyboardShortcut("f")
                .disabled(reader == nil)
            Button("搜索全书…") { search?.open() }
                .keyboardShortcut("f", modifiers: [.command, .shift])
                .disabled(search == nil)
        }
    }
}

struct BookSearchToolbar: ToolbarContent {
    @Bindable var search: BookSearchSession
    let target: Int
    let choose: (SearchHit) -> Void

    var body: some ToolbarContent {
        ToolbarItem(placement: .navigation) {
            Button("搜索全书", systemImage: "magnifyingglass") {
                if search.presented { search.presented = false }
                else { search.open() }
            }
            .help("搜索全书（⇧⌘F）")
            .accessibilityIdentifier("reader.searchButton")
            .popover(isPresented: $search.presented, arrowEdge: .bottom) {
                BookSearchPanel(search: search, choose: choose)
            }
        }
        if !search.results.hits.isEmpty {
            ToolbarItemGroup(placement: .principal) {
                step(.next, "下一条搜索结果", "chevron.left")
                step(.previous, "上一条搜索结果", "chevron.right")
            }
        }
    }

    private func step(_ direction: PageTurn, _ title: String, _ symbol: String) -> some View {
        let hit = search.results.neighbor(of: target, toward: direction)
        let label = hit.map { "\(title)（第 \($0.page) 页）" } ?? title
        return Button(label, systemImage: symbol) { if let hit { choose(hit) } }
            .labelStyle(.iconOnly)
            .help(label)
            .disabled(hit == nil || search.busy)
    }
}

private struct BookSearchPanel: View {
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    let search: BookSearchSession
    let choose: (SearchHit) -> Void

    var body: some View {
        VStack(spacing: 8) {
            BookSearchField(search: search, choose: choose)
                .frame(height: 28)
                .padding(.horizontal, 4)
            if let error = search.error {
                retry(error)
            } else if search.busy {
                HStack {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    Text(search.loadID == nil ? "正在搜索…" : "正在读取全书正文…")
                }
                .padding(8)
            } else {
                if !search.results.hits.isEmpty {
                    results
                    if search.results.total > search.results.hits.count {
                        Text("共 \(search.results.total) 页命中，列出前 \(search.results.hits.count) 页")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                } else if !search.term.isEmpty {
                    Text("没有找到「\(search.query)」")
                        .lineLimit(2).foregroundStyle(.secondary).padding(8)
                }
                if search.skipped > 0 {
                    retry("有 \(search.skipped) 页正文无法读取，已跳过。")
                }
            }
        }
        .task(id: announcement) {
            guard voiceOver, let message = announcement else { return }
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, search.presented, message == announcement else { return }
            AccessibilityNotification.Announcement(message).post()
        }
        .frame(width: 350)
        .padding(10)
    }

    private var announcement: String? {
        guard voiceOver, !search.busy, !search.term.isEmpty else { return nil }
        if let error = search.error { return error }
        let count = "共 \(search.results.total) 页命中"
        guard let index = search.active, let hit = search.current else { return count }
        return "\(count)，第 \(index + 1) 条，\(hit.spokenResult)"
    }

    private func retry(_ message: String) -> some View {
        HStack {
            Text(message).foregroundStyle(.secondary)
            Button("重试") { search.open(rebuilding: true) }
        }
        .font(.callout)
    }

    private var results: some View {
        let hits = search.results.hits
        return ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(Array(hits.enumerated()), id: \.element.page) { index, hit in
                        SearchResultRow(hit: hit, term: search.term, fonts: search.fonts,
                                        selected: index == search.active) { choose(hit) }
                            .id(index)
                    }
                }
            }
            .frame(height: min(380, CGFloat(hits.count) * SearchResultRow.height))
            .onChange(of: search.active, initial: true) { old, row in
                if let row { proxy.scrollTo(row, anchor: old == row ? .center : nil) }
            }
        }
    }
}

/// 保持第一响应者在系统搜索框中。组字期间方向键、回车和 Esc 全部留给输入法。
struct BookSearchField: NSViewRepresentable {
    let search: BookSearchSession
    let choose: (SearchHit) -> Void

    final class Field: NSSearchField, NSSearchFieldDelegate {
        var search: BookSearchSession?
        var choose: ((SearchHit) -> Void)?

        // NSSearchField 的清除图标不能独立接收 Tab。只在键盘导航时给原图标加一个
        // 可聚焦的系统按钮，鼠标仍直接由搜索框处理。
        private final class ClearButton: NSButton {
            override var acceptsFirstResponder: Bool { true }
            override var focusRingMaskBounds: NSRect { bounds.insetBy(dx: 3, dy: 3) }
            override func drawFocusRingMask() { NSBezierPath(ovalIn: focusRingMaskBounds).fill() }

            override func resignFirstResponder() -> Bool {
                guard super.resignFirstResponder() else { return false }
                isHidden = true
                return true
            }

            override func keyDown(with event: NSEvent) {
                guard let field = superview as? Field else { return }
                switch event.keyCode {
                case 48:
                    if event.modifierFlags.contains(.shift) { window?.makeFirstResponder(field) }
                    else { window?.selectNextKeyView(self) }
                case 36, 76, 49: field.clearQuery()
                case 53: field.search?.presented = false
                default: super.keyDown(with: event)
                }
            }
        }

        private lazy var clearButton: ClearButton = {
            let button = ClearButton(title: "", target: self, action: #selector(clearQuery))
            button.setAccessibilityLabel("清除搜索内容")
            button.isBordered = false
            button.focusRingType = .exterior
            addSubview(button)
            return button
        }()

        @objc private func clearQuery() {
            stringValue = ""
            search?.edit("")
            window?.makeFirstResponder(self)
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard window != nil else { return }
            Task { @MainActor [weak self] in
                guard let self, let window = self.window else { return }
                window.makeFirstResponder(self)
                selectText(nil)
            }
        }

        func controlTextDidChange(_ notification: Notification) { changed() }

        @objc func changed() {
            guard (currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            search?.edit(stringValue)
        }

        func control(_ control: NSControl, textView: NSTextView, doCommandBy selector: Selector) -> Bool {
            guard let search, !textView.hasMarkedText() else { return false }
            switch selector {
            case #selector(NSResponder.moveDown(_:)): search.move(1)
            case #selector(NSResponder.moveUp(_:)): search.move(-1)
            case #selector(NSResponder.insertTab(_:)), #selector(NSResponder.insertBacktab(_:)):
                guard selector == #selector(NSResponder.insertTab(_:)), !stringValue.isEmpty else { return false }
                if let window {
                    clearButton.frame = cancelButtonBounds
                    clearButton.isHidden = false
                    window.makeFirstResponder(clearButton)
                }
            case #selector(NSResponder.insertNewline(_:)):
                if let hit = search.current { choose?(hit) }
            case #selector(NSResponder.cancelOperation(_:)): search.presented = false
            default: return false
            }
            return true
        }
    }

    func makeNSView(context: Context) -> Field {
        let view = Field()
        view.delegate = view
        view.target = view
        view.action = #selector(Field.changed)
        view.sendsSearchStringImmediately = true
        view.placeholderString = "搜索本书内容"
        view.setAccessibilityLabel("搜索本书内容")
        view.setAccessibilityIdentifier("reader.search")
        view.recentsAutosaveName = nil
        view.maximumRecents = 0
        return view
    }

    func updateNSView(_ field: Field, context: Context) {
        field.search = search
        field.choose = choose
        let value = search.query
        let fonts = search.fonts
        guard (field.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
        if field.stringValue != value { field.stringValue = value }
        if let face = fonts?.small {
            let font = CTFontCreateCopyWithAttributes(face, 16, nil, nil) as NSFont
            if field.font != font { field.font = font }
        }
    }
}

private struct SearchResultRow: View {
    static let height: CGFloat = 78
    let hit: SearchHit
    let term: [UInt16]
    let fonts: BookFonts?
    let selected: Bool
    let choose: () -> Void
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiate
    @Environment(\.colorSchemeContrast) private var contrast
    @State private var hovered = false

    var body: some View {
        let dark = scheme == .dark
        let accent = Color(cgColor: dark ? SearchPalette.darkAccent : SearchPalette.accent)
        let ink = dark ? Color(cgColor: SearchPalette.darkInk) : .white
        return Button(action: choose) {
            VStack(alignment: .leading, spacing: 4) {
                HStack {
                    if selected && differentiate { Image(systemName: "checkmark") }
                    Text(hit.heading).fontWeight(.semibold)
                    Spacer()
                    Text(hit.pageLabel).monospacedDigit().opacity(contrast == .increased ? 1 : 0.78)
                }
                Text(SearchExcerpt.make(hit, term: term, fonts: fonts, dark: dark, selected: selected, underline: differentiate || contrast == .increased))
                    .font(.system(size: 16)).lineLimit(2).multilineTextAlignment(.leading)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 10)
            .frame(height: Self.height)
            .foregroundStyle(selected ? ink : Color.primary)
            .background(selected ? accent : Color.primary.opacity(hovered ? 0.08 : 0),
                        in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(hit.spokenResult))
        .accessibilityIdentifier("reader.hit.\(hit.page)")
        .onHover { hovered = $0 }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// 只为进入可见区域的行排版。武英殿小字优先，按 Unicode 标量补齐扩展区和私用区。
enum SearchExcerpt {
    static func make(_ hit: SearchHit, term: [UInt16], fonts: BookFonts?, dark: Bool, selected: Bool, underline: Bool = false) -> AttributedString {
        let text = NSMutableAttributedString()
        let yellow = NSColor(cgColor: dark && !selected ? SelectionPalette.darkMark : SelectionPalette.background)!
        var highlights: [NSRange] = []
        var breaks: [NSRange] = []
        func append(_ string: String, match: Bool = false) {
            let start = text.length
            text.append(NSAttributedString(string: string))
            if match {
                highlights.append(NSRange(location: start, length: text.length - start))
            } else if !string.isEmpty {
                try? SearchText.scan(Array(string.utf16), for: term, overlapping: false) { offset in
                    highlights.append(NSRange(location: start + offset, length: term.count))
                }
            }
        }
        for part in hit.parts {
            if part.page != hit.page {
                let label = " \(part.page) "
                breaks.append(NSRange(location: text.length, length: label.utf16.count))
                text.append(NSAttributedString(string: label))
            }
            append(part.before)
            append(part.match, match: true)
            append(part.after)
        }
        if let fonts {
            var offset = 0
            var resolved: [ObjectIdentifier: NSFont] = [:]
            for scalar in text.string.unicodeScalars {
                let length = scalar.utf16.count
                let face = fonts.resolve(scalar, large: false).font
                let key = ObjectIdentifier(face)
                let font = resolved[key] ?? (CTFontCreateCopyWithAttributes(face, 16, nil, nil) as NSFont)
                resolved[key] = font
                text.addAttribute(.font, value: font, range: NSRange(location: offset, length: length))
                offset += length
            }
        }
        for span in highlights {
            text.addAttribute(.backgroundColor, value: yellow, range: span)
            if underline { text.addAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, range: span) }
            if selected { text.addAttribute(.foregroundColor, value: NSColor(cgColor: SearchPalette.darkInk)!, range: span) }
        }
        for span in breaks {
            text.addAttributes([.backgroundColor: NSColor.gray.withAlphaComponent(0.22),
                                .font: NSFont.systemFont(ofSize: 11)], range: span)
        }
        return AttributedString(text)
    }
}
