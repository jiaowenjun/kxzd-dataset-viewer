import Foundation
import Observation

/// 搜索词、键盘选中行、结果和上次打开的位置都属于当前窗口。只共享只读的正文与字体。
@MainActor @Observable
final class BookSearchSession {
    var presented = false
    var active: Int?
    var invalidLocation = false
    private(set) var query = ""
    private(set) var term: [UInt16] = []
    private(set) var results = SearchResults()
    private(set) var fonts: BookFonts?
    private(set) var error: String?
    private(set) var skipped = 0
    private(set) var loadID: UUID?
    private(set) var queryID: UUID?
    var busy: Bool { loadID != nil || queryID != nil }
    @ObservationIgnored private var index: BookSearchIndex?
    @ObservationIgnored private var picked: Int?
    @ObservationIgnored private var restore = false
    @ObservationIgnored private var rebuild = false

    func open(text: String? = nil, rebuilding: Bool = false) {
        if let text { edit(text) }
        presented = true
        error = nil
        restore = true
        rebuild = rebuilding
        queryID = nil
        loadID = UUID()
    }

    func edit(_ text: String) {
        query = text
        let next = SearchText.compact(text)
        guard next != term else { return }
        term = next
        active = nil
        picked = nil
        restore = false
        results = SearchResults()
        queryID = loadID == nil && index != nil && !next.isEmpty ? UUID() : nil
    }

    func prepare(for dataset: LocalDataset, store: BookSearchStore = .shared) async {
        guard let id = loadID else { return }
        do {
            async let faces = BookFontCache.shared.fonts(at: dataset.fontRoot)
            let book = try await store.index(for: dataset, rebuild: rebuild)
            let loaded = await faces
            guard !Task.isCancelled, loadID == id else { return }
            index = book
            fonts = loaded
            skipped = book.skipped
            loadID = nil
            if !term.isEmpty { queryID = UUID() }
        } catch {
            guard !Task.isCancelled, loadID == id else { return }
            self.error = error.localizedDescription
            index = nil
            loadID = nil
            results = SearchResults()
            active = nil
        }
    }

    @concurrent
    private static func find(_ term: [UInt16], in book: BookSearchIndex) async throws -> SearchResults {
        try Task.checkCancellation()
        return try book.search(term)
    }

    func run(target: @MainActor () -> Int) async {
        guard let index, let id = queryID else { return }
        do {
            let found = try await Self.find(term, in: index)
            guard !Task.isCancelled, queryID == id else { return }
            results = found
            active = restore ? found.restoredRow(target: target(), picked: picked) : nil
            restore = false
            queryID = nil
        } catch {
            guard !Task.isCancelled, queryID == id else { return }
            self.error = error.localizedDescription
            queryID = nil
        }
    }

    func move(_ step: Int) {
        guard !busy else { return }
        active = results.moving(active, by: step)
    }

    var current: SearchHit? {
        let row = active ?? 0
        return !busy && results.hits.indices.contains(row) ? results.hits[row] : nil
    }

    func choose(_ hit: SearchHit) {
        picked = hit.page
        presented = false
    }
}
