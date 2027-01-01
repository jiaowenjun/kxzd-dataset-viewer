import AppKit
import CoreGraphics
import CoreText
import Foundation
import Observation
import SwiftUI

@MainActor @Observable
final class CorrectionList {
    private(set) var showing = false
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

    func show(_ destination: CorrectionDestination) {
        filter = destination.filter
        query = destination.query
        byTime = destination.byTime
        descending = destination.descending
        show(destination.id)
    }

    func show(_ id: String? = nil) {
        showing = true
        pendingID = id
        if let id, let record = records.first(where: { $0.id == id }) {
            selected = record
            pendingID = nil
        } else { revision = UUID() }
    }

    func hide() {
        guard showing else { return }
        showing = false
        pendingID = nil
        selected = nil
        loading = false
        revision = UUID()
    }

    func refresh() async {
        guard showing, !ReaderSample.isolated else { return }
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
            if !Task.isCancelled, revision == token { self.error = error.localizedDescription }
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
            if list.loading { ProgressView().controlSize(.small).accessibilityLabel("正在读取公开勘误") }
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

/// 字形保持直立，按完整字符排版，避免拆开扩展区汉字或异体字序列。
private struct ProofLocation: View {
    static let width: CGFloat = 28
    let title: String
    let fonts: BookFonts
    let availableHeight: CGFloat

    var body: some View {
        let characters = Array(title)
        let pitch = min(20 * 1.06, availableHeight / CGFloat(max(1, characters.count)))
        VStack(spacing: 0) {
            ForEach(characters.indices, id: \.self) { index in
                let character = characters[index]
                Text(verbatim: String(character))
                    .font(font(for: character, size: pitch / 1.06))
                    .foregroundStyle(character == "·" ? .secondary : .primary)
                    .fixedSize()
                    .frame(height: pitch)
            }
        }
        .frame(width: Self.width)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("选文位置，\(title)")
    }

    private func font(for character: Character, size: CGFloat) -> Font {
        guard character != "·", let scalar = character.unicodeScalars.first else {
            return .system(size: size, weight: .medium)
        }
        let face = fonts.resolve(scalar, large: true)
        return Font(CTFontCreateCopyWithAttributes(face.font, size, nil, nil))
    }
}

/// 两侧按同一高度适配各自的裁片，缩放与点击使用同一组坐标。
private struct ProofComparison: View {
    let location: CorrectionLocation
    let fonts: BookFonts
    let image: CGImage
    let replica: ReplicaPage
    let before: ReplicaPage?
    let crop: CorrectionCrop
    let transcript: NSString
    let marked: Set<String>
    let toggle: ((String) -> Void)?

    var body: some View {
        GeometryReader { proxy in
            let scanRatio = crop.scanBounds.width / crop.scanBounds.height
            let replicaRatio = crop.replicaBounds.width / crop.replicaBounds.height
            let copies: CGFloat = before == nil ? 1 : 2
            let title = location.verticalLabel
            let spacing: CGFloat = 28
            let titleSpace = title.isEmpty ? 0 : ProofLocation.width + spacing
            let width = max(1, proxy.size.width - copies * spacing - titleSpace)
            let availableHeight = max(1, proxy.size.height - 24)
            let height = min(availableHeight, width / (scanRatio + copies * replicaRatio))
            HStack(spacing: spacing) {
                if !title.isEmpty {
                    ProofLocation(title: title, fonts: fonts, availableHeight: availableHeight)
                        .padding(.top, 20) // 对齐图像中心，避开上方图注。
                }
                ProofCrop(image: image, replica: nil, crop: crop, transcript: transcript, marked: marked, toggle: toggle,
                          caption: "原图", height: height)
                if let before {
                    ProofCrop(image: nil, replica: before, crop: crop, transcript: transcript, marked: marked, toggle: nil,
                              caption: "修订前", height: height, priorVersion: true)
                }
                ProofCrop(image: nil, replica: replica, crop: crop, transcript: transcript, marked: marked, toggle: toggle,
                          caption: before == nil ? "复刻排版" : "修订后", height: height)
            }
            .frame(width: proxy.size.width, height: proxy.size.height)
        }
    }
}

private struct ProofCrop: View {
    let image: CGImage?
    let replica: ReplicaPage?
    let crop: CorrectionCrop
    let transcript: NSString
    let marked: Set<String>
    let toggle: ((String) -> Void)?
    let caption: String
    let height: CGFloat
    var priorVersion = false

    var body: some View {
        let side: SelectionPaper = image == nil ? .replica : .scan
        let rect = image == nil ? crop.replicaBounds : crop.scanBounds
        let scale = height / rect.height
        let width = rect.width * scale
        let transform = CGAffineTransform(a: scale, b: 0, c: 0, d: scale,
                                          tx: -rect.minX * scale, ty: -rect.minY * scale)
        VStack(spacing: 6) {
            Text(caption).foregroundStyle(.secondary).font(.callout).fixedSize()
            ZStack(alignment: .topLeading) {
                if let image {
                    let scan = Image(decorative: image, scale: 1).resizable()
                        .frame(width: width, height: height)
                    scan
                    if crop.crossesColumns {
                        // 原图只处理选区外的部分，保留选中字格的原始墨迹。
                        let unit = crop.scanUnit * scale
                        scan.blur(radius: unit * 0.03, opaque: true)
                            .overlay(Color.black.opacity(0.4))
                            .mask {
                                Canvas { context, size in
                                    context.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
                                    context.blendMode = .destinationOut
                                    context.concatenate(transform)
                                    for cell in crop.cells where !cell.scanBox.isNull {
                                        var path = Path()
                                        path.addLines(cell.polygon)
                                        path.closeSubpath()
                                        context.fill(path, with: .color(.white))
                                    }
                                }
                                .blur(radius: unit * 0.04, opaque: true)
                            }
                    }
                } else if let replica {
                    ReplicaRenderer(replica: replica, transform: transform, selection: SelectionProjection(), crop: crop)
                }
                ForEach(Array(crop.cells.enumerated()), id: \.element.id) { index, cell in
                    if !cell.box(on: side).isEmpty {
                        let box = cell.box(on: side).applying(transform)
                        let outline = Path { path in
                            if side == .scan {
                                path.addLines(cell.polygon.map {
                                    CGPoint(x: ($0.x - cell.scanBox.minX) * scale, y: ($0.y - cell.scanBox.minY) * scale)
                                })
                                path.closeSubpath()
                            } else { path.addRect(CGRect(origin: .zero, size: box.size)) }
                        }
                        let selected = marked.contains(cell.id)
                        Button { toggle?(cell.id) } label: {
                            outline.fill(.clear).frame(width: box.width, height: box.height).contentShape(outline)
                        }
                        .buttonStyle(.plain)
                        .focusable(toggle != nil && (side == .replica || cell.replicaBox.isEmpty))
                        .accessibilityLabel(Text(ReaderAccessibility.cell(index, range: cell.range, in: transcript)))
                        .accessibilityHint(toggle == nil ? "" : "切换重点标记")
                        .accessibilityHidden((side == .scan && !cell.replicaBox.isEmpty) || priorVersion)
                        .accessibilityValue(selected ? "已标记" : "未标记")
                        .disabled(toggle == nil)
                        .overlay {
                            if selected {
                                outline.stroke(Color(cgColor: CorrectionPalette.marker),
                                               style: StrokeStyle(lineWidth: CorrectionPalette.lineWidth, lineJoin: .round))
                                    .allowsHitTesting(false)
                            }
                        }
                        .position(x: box.midX, y: box.midY)
                    }
                }
            }
            .frame(width: width, height: height)
            .clipped()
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
    @State private var prepared: PreparedPage?
    @State private var before: ReplicaPage?
    @State private var crop: CorrectionCrop?
    @State private var document: PageDocument?
    @State private var submitting = false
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
            if let image, let prepared, let replica = prepared.replica, let crop {
                ProofComparison(location: location, fonts: prepared.fonts, image: image, replica: replica,
                                before: before, crop: crop, transcript: (document?.transcript?.text ?? "") as NSString, marked: marked, toggle: handler)
                    .frame(minHeight: 220)
                if crop.cells.contains(where: { $0.scanBox.isNull }) {
                    Label("部分字格缺少原图坐标", systemImage: "exclamationmark.triangle")
                }
            } else if busy { ProgressView("正在准备对比图…").frame(maxWidth: .infinity, minHeight: 140) }
            if !request.draft {
                if let original = record.original, original != record.selectedText {
                    Text("原文　" + original).lineLimit(3).textSelection(.enabled)
                }
                ScrollView {
                    Text(record.selectedText).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                }
                .frame(maxHeight: 78)
            }
            if let error { Label(error, systemImage: "exclamationmark.triangle") }
            HStack {
                if !request.draft { Text(record.resolvedAt ?? record.submittedAt ?? "").foregroundStyle(.secondary) }
                if let id = record.id {
                    ShareLink(item: CorrectionDestination.detail(id)) {
                        Label("分享勘误", systemImage: "square.and.arrow.up")
                    }
                }
                Spacer()
                Button(request.draft && !sent ? "取消" : "关闭") { dismiss() }
                    .keyboardShortcut(.cancelAction).disabled(submitting)
                if request.draft {
                    Button(sent ? "已提交" : "公开提交") { submit() }
                        .buttonStyle(.glassProminent).disabled(busy || sent || document == nil)
                        .accessibilityHint("选文、位置和标记将公开显示在 weimo.ink。")
                } else if let link = record.link {
                    Button("查看原文") { dismiss(); locate(link) }.buttonStyle(.glassProminent)
                }
            }
        }
        .padding(22)
        .frame(minWidth: 580, idealWidth: before == nil ? 710 : 850, minHeight: 510, idealHeight: 550)
        .interactiveDismissDisabled(submitting)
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
            guard prepared.replica != nil else { throw LibraryError("无法加载复刻排版。") }
            let cells = Array(doc.selectionIndex.selected(selection, in: text))
            let bounds = CorrectionCrop(cells: cells, layout: layout, scanSize: CGSize(width: scan.width, height: scan.height))
            guard !bounds.scanBounds.isEmpty, !bounds.replicaBounds.isEmpty,
                  let scanCrop = scan.cropping(to: bounds.scanBounds) else {
                throw LibraryError("此选区没有对应坐标。")
            }
            crop = bounds
            image = scanCrop
            self.prepared = prepared
            document = doc
            if request.draft {
                location.headword = await CorrectionHeadword.find(doc, selection: selection, book: request.book, page: record.page)
            } else if record.status == "resolved", let original = record.original, original != record.selectedText {
                let values = record.restoredText(in: text, cells: cells, original: original)
                before = ReplicaPage(layout: layout, fonts: prepared.fonts, replacements: values)
            }
        } catch { self.error = error.localizedDescription }
    }

    private func submit() {
        guard !sent, !busy, let document, let range = request.record.range.selection,
              let input = CorrectionRecord(page: request.record.page, selection: range, document: document,
                                           marked: marked, location: location) else { return }
        busy = true
        submitting = true
        error = nil
        Task {
            defer { busy = false; submitting = false }
            do {
                try await CorrectionService().submit(input)
                sent = true
                submitted()
            } catch { self.error = error.localizedDescription }
        }
    }
}
