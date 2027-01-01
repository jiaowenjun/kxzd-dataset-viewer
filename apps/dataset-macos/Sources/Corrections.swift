import SwiftUI

struct Correction: Encodable {
    struct Position: Codable {
        let start, end: Int
        let direction: String
    }
    struct Location: Codable {
        let volume, radical, headword: String
        var label: String { [volume, radical, headword].filter { !$0.isEmpty }.joined(separator: " · ") }
    }

    let pageId: String
    let page: Int
    let range: Position
    let selectedText: String
    let markedCellIds: [String]
    let markedSpans: [[Int]]
    let location: Location

    init?(ref: PageRef, doc: Document, range: NSRange, marked: Set<String>, trail: [ContentsNode], previous: String? = nil) {
        guard range.length > 0, Range(range, in: doc.text) != nil else { return nil }
        pageId = ref.id
        page = ref.number
        self.range = .init(start: range.location, end: NSMaxRange(range), direction: "none")
        selectedText = (doc.text as NSString).substring(with: range)
        let cells = doc.cells.filter { marked.contains($0.id) && $0.intersects(range) }
        markedCellIds = cells.map(\.id)
        markedSpans = cells.map {
            let span = NSIntersectionRange($0.range, range)
            return [span.location - range.location, NSMaxRange(span) - range.location]
        }
        let parts = doc.register.split(separator: " ").map(String.init)
        let volume = trail.dropFirst().first?.title ?? parts.first ?? ref.volume
        let radical = trail.dropFirst(2).first?.title ?? parts.first { $0.hasSuffix("部") } ?? ""
        let headword = doc.headword(at: range.location) ?? previous
        location = Location(volume: volume, radical: radical, headword: headword ?? "")
    }
}

struct CorrectionRecord: Decodable, Identifiable {
    let id, selectedText, status, submittedAt: String
    let page: Int
    let range: Correction.Position
    let location: Correction.Location
    var selection: NSRange? {
        guard range.start >= 0, range.end > range.start,
              range.end - range.start == selectedText.utf16.count else { return nil }
        return NSRange(location: range.start, length: range.end - range.start)
    }
}

enum CorrectionService {
    private struct Response: Decodable {
        let schemaVersion, rangeEncoding: String
        let records: [CorrectionRecord]
    }
    private static let session = URLSession(configuration: .ephemeral)
    private static let url = URL(string: "https://weimo.ink/kxzd-dataset/__app/corrections")!

    private static func perform(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw ReaderError("勘误服务请求失败（\((response as? HTTPURLResponse)?.statusCode ?? 0)）。")
        }
        return data
    }

    static func fetch() async throws -> [CorrectionRecord] {
        let bytes = try await perform(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
        let data = try JSONDecoder().decode(Response.self, from: bytes)
        guard data.schemaVersion == "kxzd-correction-record/v7", data.rangeEncoding == "utf-16-half-open" else {
            throw ReaderError("无法识别勘误记录格式。")
        }
        return data.records.filter { $0.selection != nil }.sorted { $0.submittedAt > $1.submittedAt }
    }

    static func send(_ submission: Correction) async throws {
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(submission)
        _ = try await perform(request)
    }
}

struct CorrectionsList: View {
    @ObservedObject var reader: Reader
    @State private var records = [CorrectionRecord]()
    @State private var problem: String?
    @State private var loading = true
    @State private var status = ""
    @State private var term = ""
    private let names = ["unresolved": "待处理", "resolved": "已处理", "rejected": "未采纳"]

    var body: some View {
        let items = records.filter {
            (status.isEmpty || status == $0.status) &&
            (term.isEmpty || $0.selectedText.contains(term) || $0.location.label.contains(term) || String($0.page).contains(term))
        }
        VStack {
            BookSearchField(text: $term, prompt: "搜索原文、位置或页码").padding(.horizontal, 12)
            HStack {
                Picker("状态", selection: $status) {
                    Text("全部状态").tag("")
                    ForEach(["unresolved", "resolved", "rejected"], id: \.self) { Text(names[$0] ?? $0).tag($0) }
                }.labelsHidden()
                Text("\(items.count) 条").foregroundStyle(.secondary).fixedSize()
                Button { reader.correctionRefresh += 1 } label: { Image(systemName: "arrow.clockwise") }
                    .disabled(loading).help("刷新公开勘误记录")
            }.padding(.horizontal, 12)
            if loading {
                ProgressView("读取公开勘误…").controlSize(.small).padding()
            } else if let problem {
                Text(problem).foregroundStyle(.secondary).padding()
            }
            List(items) { record in
                Button {
                    if let selection = record.selection {
                        reader.go(record.page, destination: .selection(selection, record.selectedText))
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text("第 \(record.page) 页")
                            Spacer()
                            Text(names[record.status] ?? record.status)
                        }.foregroundStyle(.secondary).font(.callout)
                        glyphText(record.selectedText.replacingOccurrences(of: "\n", with: ""), fonts: reader.book?.fonts)
                            .lineLimit(3)
                        Text(record.location.label).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                    }
                    .padding(.vertical, 6).contentShape(Rectangle())
                }.buttonStyle(.plain)
            }.listStyle(.sidebar)
        }
        .task(id: reader.correctionRefresh) {
            loading = true
            problem = nil
            do {
                let result = try await CorrectionService.fetch()
                guard !Task.isCancelled else { return }
                records = result
            } catch {
                guard !Task.isCancelled else { return }
                problem = error.localizedDescription
            }
            loading = false
        }
    }
}

struct CorrectionSheet: View {
    let book: Dataset
    let page: LoadedPage
    let doc: Document
    let range: NSRange
    let trail: [ContentsNode]
    let onSubmit: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var previous: String?
    @State private var marked = Set<String>()
    @State private var sending = false
    @State private var sent = false
    @State private var problem: String?

    var body: some View {
        let item = Correction(ref: page.ref, doc: doc, range: range, marked: marked, trail: trail, previous: previous)
        VStack(alignment: .leading, spacing: 14) {
            Text(sent ? "已提交勘误" : "核对选字").font(.title2.bold())
            Text("第 \(page.ref.number) 页  ·  \(item?.location.label ?? doc.register)").foregroundStyle(.secondary)
            ScrollView {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 8)], spacing: 10) {
                    ForEach(doc.cells.filter { $0.intersects(range) }, id: \.id) { cell in
                        crop(cell)
                    }
                }.padding(4)
            }.frame(maxHeight: 300)
            if let problem { Text(problem).foregroundStyle(.red).textSelection(.enabled) }
            if !sent {
                Text("点选可疑字格。提交后，选区原文、位置和标记将在 weimo.ink 公开。")
                    .font(.callout).foregroundStyle(.secondary)
            }
            HStack {
                if !sent { Text("已标记 \(marked.count) 格").foregroundStyle(.secondary) }
                Spacer()
                if sending { ProgressView().controlSize(.small) }
                Button(sent ? "完成" : "取消") { dismiss() }.keyboardShortcut(.cancelAction).disabled(sending)
                if !sent {
                    Button("公开提交") {
                        guard let item else { return }
                        sending = true
                        problem = nil
                        Task {
                            defer { sending = false }
                            do {
                                try await CorrectionService.send(item)
                                sent = true
                                onSubmit()
                            } catch { problem = error.localizedDescription }
                        }
                    }.disabled(item == nil || sending).buttonStyle(.borderedProminent)
                }
            }
        }
        .frame(width: 510).padding(24).interactiveDismissDisabled(sending)
        .task {
            guard !doc.isDirectory, doc.headword(at: range.location) == nil,
                  let position = book.index(of: page.ref.number) else { return }
            previous = await Self.previousHeadword(book, before: position)
        }
    }

    // 只回查本机已有标注，不为确定字头隐式联网，也不跨过目录页。
    nonisolated private static func previousHeadword(_ book: Dataset, before position: Int) async -> String? {
        for ref in book.pages.prefix(position).reversed() {
            guard !Task.isCancelled, let data = try? Data(contentsOf: ref.annotation),
                  let raw = try? JSONDecoder().decode(Annotation.self, from: data),
                  let doc = try? Document(raw, for: ref), !doc.isDirectory else { break }
            if let word = doc.headword(at: doc.text.utf16.count) { return word }
        }
        return nil
    }

    private func crop(_ cell: ReadingCell) -> some View {
        let chosen = marked.contains(cell.id)
        return Button {
            if chosen { marked.remove(cell.id) } else { marked.insert(cell.id) }
        } label: {
            VStack {
                if let bounds = cell.outline?.boundingBoxOfPath, let image = page.scan?.cropping(to: bounds.integral) {
                    Image(decorative: image, scale: 1).resizable().scaledToFit().frame(width: 48, height: 48)
                } else {
                    Image(systemName: "photo").frame(width: 48, height: 48).foregroundStyle(.secondary)
                }
                glyphText(cell.text, fonts: page.fonts, size: 18)
            }.padding(7).background(chosen ? Color.accentColor.opacity(0.2) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
                .overlay(alignment: .topTrailing) {
                    if chosen { Image(systemName: "checkmark.circle.fill").foregroundStyle(Color.accentColor) }
                }
                .contentShape(Rectangle())
        }.buttonStyle(.plain).disabled(sending || sent).accessibilityValue(chosen ? "已标记" : "未标记")
    }
}
