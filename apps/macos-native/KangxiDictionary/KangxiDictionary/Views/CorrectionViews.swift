import AppKit
import CoreGraphics
import Foundation
import Observation
import SwiftUI

@MainActor @Observable
final class CorrectionList {
    var showing = false
    var selected: CorrectionRecord?
    var records: [CorrectionRecord] = []
    var loading = false
    var error: String?
    var filter = ""
    var query = ""
    var byTime = false
    var descending = false
    var pendingID: String?
    var revision = UUID()

    func show(_ id: String? = nil) {
        showing = true
        pendingID = id
        if let id, let record = records.first(where: { $0.id == id }) {
            selected = record
            pendingID = nil
        } else { revision = UUID() }
    }

    func refresh() async {
        loading = true
        let token = revision
        defer { if revision == token { loading = false } }
        error = nil
        do {
            let result = try await CorrectionService().records()
            guard !Task.isCancelled, revision == token else { return }
            records = result
            if let id = pendingID {
                selected = result.first { $0.id == id }
                if selected == nil { error = "找不到对应的勘误记录。" }
                pendingID = nil
            }
        } catch {
            if !Task.isCancelled { self.error = error.localizedDescription }
        }
    }
}

struct CorrectionSidebar: View {
    @Bindable var list: CorrectionList

    var body: some View {
        let items = CorrectionRecord.visible(list.records, query: list.query, status: list.filter,
                                             byTime: list.byTime, descending: list.descending)
        VStack(spacing: 4) {
            HStack {
                Picker("状态", selection: $list.filter) {
                    Text("全部").tag("")
                    Text("待修").tag("unresolved")
                    Text("已修").tag("resolved")
                    Text("驳回").tag("rejected")
                }.labelsHidden()
                Menu("排序", systemImage: "arrow.up.arrow.down") {
                    Picker("排序", selection: Binding(get: { list.byTime }, set: {
                        list.byTime = $0
                        list.descending = $0
                    })) {
                        Text("页码").tag(false)
                        Text("日期").tag(true)
                    }
                    Toggle("降序", isOn: $list.descending)
                }.labelStyle(.iconOnly).fixedSize()
                Button("刷新", systemImage: "arrow.clockwise") { list.revision = UUID() }
                    .labelStyle(.iconOnly).disabled(list.loading)
            }.padding(.horizontal, 12)
            if list.loading { ProgressView().controlSize(.small) }
            if let error = list.error { Text(error).foregroundStyle(.secondary).padding(.horizontal) }
            List(items, id: \.id) { record in
                Button { list.selected = record } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack {
                            Text("第 \(String(record.page)) 页")
                            Spacer()
                            Text(record.statusName)
                        }.font(.caption).foregroundStyle(.secondary)
                        Text(record.location.label).fontWeight(.medium).lineLimit(1)
                        Text(record.selectedText.replacingOccurrences(of: "\n", with: "")).lineLimit(2)
                    }.contentShape(Rectangle())
                }.buttonStyle(.plain)
            }
            Text("共 \(items.count) 条公开记录").font(.caption).foregroundStyle(.secondary).padding(.bottom, 8)
        }
        .task(id: list.revision) { await list.refresh() }
    }
}

struct CorrectionRequest: Identifiable {
    let id = UUID()
    let book: LocalDataset
    let record: CorrectionRecord
    let loaded: LoadedPage?
    var draft: Bool { record.id == nil }
}

/// 使用未缩放的纸面坐标。两侧各自裁切，选择状态只按 cell_id 关联。
private struct ProofCrop: View {
    let image: CGImage?
    let replica: ReplicaPage?
    let cells: [PageSelectionIndex.Cell]
    let marked: Set<String>
    let toggle: ((String) -> Void)?
    let caption: String

    var body: some View {
        let side: SelectionPaper = image == nil ? .replica : .scan
        let rect = cells.reduce(CGRect.null) { $0.union($1.box(on: side)) }
        VStack {
            Text(caption).foregroundStyle(.secondary).font(.callout)
            GeometryReader { proxy in
                if !rect.isNull, rect.width > 0, rect.height > 0 {
                    let scale = min(proxy.size.width / (rect.width * 1.1), proxy.size.height / (rect.height * 1.1))
                    let transform = CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                        tx: proxy.size.width / 2 - rect.midX * scale, ty: proxy.size.height / 2 - rect.midY * scale)
                    ZStack(alignment: .topLeading) {
                        if let image {
                            let w = CGFloat(image.width) * scale, h = CGFloat(image.height) * scale
                            Image(decorative: image, scale: 1).resizable()
                                .frame(width: w, height: h)
                                .position(x: transform.tx + w / 2, y: transform.ty + h / 2)
                        } else if let replica {
                            ReplicaRenderer(replica: replica, transform: transform, selection: SelectionProjection())
                        }
                        ForEach(cells, id: \.id) { cell in
                            let box = cell.box(on: side).applying(transform)
                            if !box.isNull {
                                let selected = marked.contains(cell.id)
                                Button { toggle?(cell.id) } label: {
                                    Rectangle().fill(selected ? Color.orange.opacity(0.35) : .clear)
                                        .overlay(Rectangle().strokeBorder(selected ? Color.red : .secondary.opacity(0.25),
                                                                          lineWidth: selected ? 2 : 0.5))
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("字格 \(cell.id)")
                                .accessibilityValue(selected ? "已标记" : "未标记")
                                .disabled(toggle == nil)
                                .frame(width: box.width, height: box.height)
                                .position(x: box.midX, y: box.midY)
                            }
                        }
                    }
                    .frame(width: proxy.size.width, height: proxy.size.height)
                    .clipped()
                } else { Text("此选区没有对应坐标") }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10))
        }
    }
}

struct CorrectionDialog: View {
    let request: CorrectionRequest
    let locate: (ReaderLink) -> Void
    let submitted: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var marked: Set<String> = []
    @State private var location = CorrectionLocation()
    @State private var image: CGImage?
    @State private var replica: ReplicaPage?
    @State private var before: ReplicaPage?
    @State private var cells: [PageSelectionIndex.Cell] = []
    @State private var document: PageDocument?
    @State private var busy = true
    @State private var sent = false
    @State private var error: String?

    var body: some View {
        let record = request.record
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(request.draft ? "提交勘误" : "勘误详情 · \(record.statusName)").font(.title2.bold())
                Spacer()
                Text("第 \(String(record.page)) 页").monospacedDigit()
            }
            Text(location.label).font(.headline)
            if let image, let replica {
                HStack {
                    ProofCrop(image: image, replica: nil, cells: cells, marked: marked, toggle: handler, caption: "原图")
                    if let before {
                        ProofCrop(image: nil, replica: before, cells: cells, marked: marked, toggle: nil, caption: "修订前")
                    }
                    ProofCrop(image: nil, replica: replica, cells: cells, marked: marked, toggle: handler,
                              caption: before == nil ? "复刻排版" : "修订后")
                }.frame(minHeight: 220)
                if cells.contains(where: { $0.scanBox.isNull }) {
                    Label("部分字格缺少原图坐标", systemImage: "exclamationmark.triangle")
                }
            } else if busy { ProgressView().frame(maxWidth: .infinity, minHeight: 140) }
            if !request.draft, let original = record.original, original != record.selectedText {
                Text("原文　" + original).lineLimit(3).textSelection(.enabled)
            }
            ScrollView { Text(record.selectedText).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
                .frame(maxHeight: 78)
            if let error { Text(error).foregroundStyle(.orange) }
            if request.draft {
                Text("点击任一侧的字格标记重点。提交后，选文、位置和标记将公开显示在 weimo.ink，不上传图片或本地路径。")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                if !request.draft { Text(record.resolvedAt ?? record.submittedAt ?? "").foregroundStyle(.secondary) }
                if let id = record.id {
                    ShareLink(item: CorrectionDestination.detail(id)) {
                        Label("分享勘误", systemImage: "square.and.arrow.up")
                    }
                }
                Spacer()
                Button(request.draft && !sent ? "取消" : "关闭") { dismiss() }
                    .keyboardShortcut(.cancelAction).disabled(busy && document != nil)
                if request.draft {
                    Button(sent ? "已提交" : "公开提交") { submit() }
                        .buttonStyle(.glassProminent).disabled(busy || sent || document == nil)
                } else if let link = record.link {
                    Button("查看原文") { dismiss(); locate(link) }.buttonStyle(.glassProminent)
                }
            }
        }
        .padding(22)
        .frame(minWidth: 580, idealWidth: before == nil ? 710 : 850, minHeight: 510, idealHeight: 550)
        .interactiveDismissDisabled(busy && document != nil)
        .task(id: request.id) { await load() }
    }

    private var handler: ((String) -> Void)? {
        guard request.draft && !busy && !sent else { return nil }
        return { id in if !marked.insert(id).inserted { marked.remove(id) } }
    }

    private func load() async {
        let record = request.record
        marked = Set(record.markedCellIds)
        location = record.location
        defer { busy = false }
        do {
            var current = request.loaded
            if current == nil {
                current = try await DatasetService.loadPage(page: record.page, in: request.book, prepareText: true)
            }
            guard let current, let scan = current.image, let doc = current.document, let layout = doc.layout,
                  let text = doc.transcript?.text, let selection = record.range.selection,
                  selection.valid(in: text),
                  (text as NSString).substring(with: selection.range).utf16.elementsEqual(record.selectedText.utf16) else {
                throw LibraryError("本页资源缺失或原文与记录不一致，未套用标记。")
            }
            let prepared: PreparedPage
            if let ready = current.prepared { prepared = ready }
            else { prepared = try await PreparedPage.prepare(doc, root: request.book.fontRoot) }
            guard let paper = prepared.replica else { throw LibraryError("无法加载复刻排版。") }
            cells = Array(doc.selectionIndex.selected(selection, in: text))
            image = scan
            replica = paper
            if request.draft {
                location.headword = await CorrectionHeadword.find(doc, selection: selection, book: request.book, page: record.page)
            } else if record.status == "resolved", let original = record.original, original != record.selectedText {
                let values = record.restoredText(in: text, cells: cells, original: original)
                before = ReplicaPage(layout: layout, fonts: prepared.fonts, replacements: values)
            }
            document = doc
        } catch { self.error = error.localizedDescription }
    }

    private func submit() {
        guard !sent, !busy, let document, let range = request.record.range.selection,
              let input = CorrectionRecord(page: request.record.page, selection: range, document: document,
                                           marked: marked, location: location) else { return }
        busy = true
        error = nil
        Task {
            defer { busy = false }
            do {
                try await CorrectionService().submit(input)
                sent = true
                submitted()
            } catch { self.error = error.localizedDescription }
        }
    }
}
