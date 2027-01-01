import SwiftUI

// 使用系统搜索框，保留输入法组合、清空按钮和查找快捷键的行为。
struct BookSearchField: NSViewRepresentable {
    @Binding var text: String
    var prompt: String
    var focus = 0
    var submit: () -> Void = {}

    class Coordinator: NSObject, NSSearchFieldDelegate {
        var field: BookSearchField
        var focused = 0
        init(_ field: BookSearchField) { self.field = field }
        func controlTextDidChange(_ obj: Notification) {
            guard let view = obj.object as? NSSearchField, (view.currentEditor() as? NSTextView)?.hasMarkedText() != true else { return }
            field.text = view.stringValue
        }
        @objc func commit(_ sender: NSSearchField) {
            if field.text != sender.stringValue { field.text = sender.stringValue }
            if !sender.stringValue.isEmpty { field.submit() }
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(self) }
    func makeNSView(context: Context) -> NSSearchField {
        let view = NSSearchField()
        view.sendsWholeSearchString = true
        view.delegate = context.coordinator
        view.target = context.coordinator
        view.action = #selector(Coordinator.commit(_:))
        view.setContentHuggingPriority(.defaultLow, for: .horizontal)
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }
    func updateNSView(_ view: NSSearchField, context: Context) {
        let coordinator = context.coordinator
        coordinator.field = self
        view.placeholderString = prompt
        view.setAccessibilityLabel(prompt)
        if (view.currentEditor() as? NSTextView)?.hasMarkedText() != true, !view.stringValue.utf16.elementsEqual(text.utf16) {
            view.stringValue = text
        }
        if focus > 0, focus != coordinator.focused {
            coordinator.focused = focus
            DispatchQueue.main.async { view.window?.makeFirstResponder(view); view.selectText(nil) }
        }
    }
}

struct ReaderSidebar: View {
    @ObservedObject var reader: Reader
    @State private var filter = ""
    @State private var expanded = Set<String>()

    var body: some View {
        VStack(spacing: 10) {
            Picker("导航", selection: $reader.section) {
                ForEach(SidebarSection.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }
            .labelsHidden().pickerStyle(.segmented).padding(.horizontal, 12)
            if reader.section == .corrections {
                CorrectionsList(reader: reader)
            } else {
                if reader.section == .chapters {
                    BookSearchField(text: $reader.query, prompt: "搜索正文", focus: reader.focusRequest) {
                        if let first = reader.results.hits.first { reader.jump(first) }
                    }
                    .padding(.horizontal, 12)
                } else {
                    BookSearchField(text: $filter, prompt: "输入字或 Unicode 码位").padding(.horizontal, 12)
                }
                if let index = reader.index {
                    if reader.section == .rare {
                        rare(index)
                    } else if BookIndex.compact(reader.query).isEmpty {
                        contents(index)
                    } else {
                        matches
                    }
                    if index.skipped > 0 {
                        Text(reader.book?.online != nil ? "仅检索本地和已缓存的书页" : "已跳过 \(index.skipped) 页缺失或无效的标注").font(.caption).foregroundStyle(.secondary)
                    }
                } else if let problem = reader.indexProblem {
                    Spacer()
                    Text(problem).foregroundStyle(.secondary).padding()
                    Button("重试") { reader.reload() }
                    Spacer()
                } else {
                    Spacer()
                    ProgressView(value: reader.indexProgress ?? 0) { Text("正在建立本地索引…") }
                        .padding(.horizontal, 26).controlSize(.small)
                    Spacer()
                }
            }
            Divider()
            HStack {
                Button(action: reader.choose) { Label("打开", systemImage: "folder") }
                    .help("打开本地数据集 (⌘O)")
                Spacer()
                Button { reader.showDownloads = true } label: {
                    Label("下载管理", systemImage: "arrow.down.circle")
                }
            }
            .padding(.horizontal, 16).padding(.bottom, 12).buttonStyle(.borderless)
        }
        .padding(.top, 8)
    }

    private func reveal(_ item: ContentsNode) -> Binding<Bool> {
        Binding(get: { expanded.contains(item.id) }, set: {
            if $0 { expanded.insert(item.id) } else { expanded.remove(item.id) }
        })
    }

    private func chapter(_ item: ContentsNode, icon: String, current: [String]) -> some View {
        let active = current.last == item.id
        return Button { reader.go(item.page) } label: {
            HStack {
                Label(item.title, systemImage: icon).lineLimit(1)
                Spacer()
                Text(String(item.page)).font(.caption).monospacedDigit().foregroundStyle(.secondary)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fontWeight(current.contains(item.id) ? .semibold : .regular)
        .listRowBackground(active ? Color.accentColor.opacity(0.2) : Color.clear)
        .id(item.id)
    }

    private func contents(_ index: BookIndex) -> some View {
        let path = reader.trail.map(\.id)
        return ScrollViewReader { proxy in
            List {
                ForEach(index.contents) { root in
                    DisclosureGroup(isExpanded: reveal(root)) {
                        ForEach(root.children) { volume in
                            if volume.children.isEmpty {
                                chapter(volume, icon: "book.closed", current: path)
                            } else {
                                DisclosureGroup(isExpanded: reveal(volume)) {
                                    ForEach(volume.children) { part in
                                        chapter(part, icon: "bookmark", current: path)
                                    }
                                } label: { chapter(volume, icon: "book.closed", current: path) }
                            }
                        }
                    } label: { chapter(root, icon: "books.vertical", current: path) }
                }
            }
            .listStyle(.sidebar)
            .task(id: path) {
                expanded.formUnion(path)
                await Task.yield()
                if let id = path.last { proxy.scrollTo(id, anchor: .center) }
            }
        }
    }

    private var matches: some View {
        let results = reader.results
        return VStack(spacing: 6) {
            HStack {
                if reader.searching { ProgressView().controlSize(.small) }
                else {
                    Text(results.total > results.hits.count
                         ? "\(results.total) 页，显示前 \(results.hits.count) 页" : "找到 \(results.total) 页")
                }
                Spacer()
                Button { reader.nextHit(-1) } label: { Image(systemName: "chevron.up") }.help("上一处 (⇧⌘G)")
                Button { reader.nextHit(1) } label: { Image(systemName: "chevron.down") }.help("下一处 (⌘G)")
            }
            .disabled(results.hits.isEmpty).font(.callout).foregroundStyle(.secondary)
            .padding(.horizontal, 15).buttonStyle(.borderless)
            ScrollViewReader { proxy in
                List(results.hits) { hit in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            ForEach(hit.parts) { piece in
                                Button("第 \(piece.page) 页") { reader.jump(hit, part: piece) }
                                    .buttonStyle(.link)
                            }
                        }.font(.callout)
                        Button { reader.jump(hit) } label: {
                            (glyphText(hit.before, fonts: reader.book?.fonts) +
                             glyphText(hit.word, fonts: reader.book?.fonts).foregroundColor(.accentColor).bold() +
                             glyphText(hit.after, fonts: reader.book?.fonts))
                            .lineLimit(3).lineSpacing(3).frame(maxWidth: .infinity, alignment: .leading)
                            .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                    .padding(.vertical, 6)
                    .listRowBackground(hit.id == reader.activeHit ? Color.accentColor.opacity(0.13) : Color.clear)
                }
                .listStyle(.sidebar)
                .onChange(of: reader.activeHit) { id in if let id { proxy.scrollTo(id) } }
            }
        }
    }

    private func rare(_ index: BookIndex) -> some View {
        let term = filter.trimmingCharacters(in: .whitespaces).uppercased()
        let items = index.rare.filter { term.isEmpty || $0.code.contains(term) || $0.string == term }
        return VStack(alignment: .leading, spacing: 4) {
            Text("私用区字形  ·  \(items.count) 字").font(.callout).foregroundStyle(.secondary).padding(.horizontal, 16)
            List(items) { item in
                HStack {
                    glyphText(item.string, fonts: reader.book?.fonts, size: 30).frame(width: 38, height: 38)
                    Text(item.code).monospaced()
                    Spacer()
                    if item.pages.count == 1, let number = item.pages.first {
                        Button("第 \(number) 页") { reader.go(number, destination: .rare(item.string, 0)) }
                            .buttonStyle(.link)
                    } else {
                        Menu("\(item.pages.count) 处") {
                            ForEach(item.pages.indices, id: \.self) { i in
                                let number = item.pages[i]
                                let rank = item.pages.prefix(i).filter { $0 == number }.count
                                Button("第 \(number) 页 · 第 \(rank + 1) 处") {
                                    reader.go(number, destination: .rare(item.string, rank))
                                }
                            }
                        }.fixedSize()
                    }
                }
                .contextMenu {
                    Button("查找此字") { reader.showSearch(item.string) }
                    Button("复制码位") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.setString(item.code, forType: .string)
                    }
                }
            }.listStyle(.sidebar)
        }
    }
}

func glyphText(_ string: String, fonts: BookFonts?, size: CGFloat = 14) -> Text {
    guard let fonts, string.unicodeScalars.contains(where: { $0.properties.generalCategory == .privateUse })
    else { return Text(verbatim: string).font(.system(size: size)) }
    return string.unicodeScalars.reduce(Text("")) { result, scalar in
        let value = Text(verbatim: String(scalar))
        if scalar.properties.generalCategory == .privateUse {
            let face = fonts.resolve(scalar, large: false).0
            return result + value.font(Font(CTFontCreateCopyWithAttributes(face, size, nil, nil)))
        }
        return result + value.font(.system(size: size))
    }
}
