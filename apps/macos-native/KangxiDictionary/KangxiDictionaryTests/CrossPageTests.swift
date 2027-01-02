import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

@MainActor struct CrossPageTests {
    private func hit() throws -> SearchDestination {
        let index = BookSearchIndex(collections: [[
            SearchLeaf(page: 1180, text: "吳越春又吳越春", register: nil),
            SearchLeaf(page: 1181, text: "秋又秋", register: nil)
        ]])
        let result = try index.search(SearchText.compact("吳越春秋"))
        return try #require(result.hits.first?.destination)
    }

    @Test func continuationOnlySelectsTheInitialOccurrenceAndUsesWholeText() throws {
        let start = try hit()
        let end = try #require(start.onPage(1181))
        #expect(start.selections(in: "吳越春又吳越春").map(\.range) == [NSRange(location: 4, length: 3)])
        #expect(end.selections(in: "又秋").isEmpty)
        #expect(end.onPage(1182) == nil)
        #expect(end.onPage(1180) == start)
        let session = SelectionController(document: PageDocument(
            annotations: ScanAnnotations(), layout: nil, transcript: Transcript(text: " 秋又秋", ranges: [:])))
        try #require(session.locate(.search(end)))
        #expect(session.value?.range == NSRange(location: 1, length: 1))
        #expect(session.projection.textMarks.isEmpty)
        #expect(session.copyText() == "吳越春秋")
        var query = ""
        session.onSearch = { query = $0 }
        session.searchSelection()
        #expect(query == "吳越春秋")
        let link = try #require(ReaderLink(url: session.link(page: 1181).url))
        let target = try #require(link.target)
        session.clear()
        #expect(session.crossPage == nil)
        #expect(session.locate(target))
        #expect(session.searchQuery == "吳越春秋")
        session.set(ReaderSelection(range: NSRange(location: 3, length: 1)))
        #expect(session.copyText() == "秋")
        #expect(session.crossPage == nil)
    }

    @Test func pendingTurnsKeepOnlyTheRequestedPart() throws {
        let root = URL(fileURLWithPath: "/fixture")
        let rows = (1180...1182).map { CollectionManifest.Page(page: $0, page_id: CorrectionRecord.identifier($0),
                                                              image_status: "not_available", image: nil) }
        let volume = Volume(id: "test", name: "丑集", order: 0, manifest: "丑集/manifest.json")
        let dataset = LocalDataset(root: root, collections: [
            LocalCollection(volume: volume, folder: root, pages: rows, withoutAnnotation: [], blankPages: [])
        ], skipped: [])
        var position = try #require(ReadingPosition(dataset: dataset))
        let start = try hit()
        position.locate(.search(start), on: 1180) { _ in false }
        let old = try #require(position.request)
        position.turn(.next)
        let end = try #require(start.onPage(1181))
        #expect(position.request?.selectionTarget == .search(end))
        position.finish(old, with: .unavailable)
        #expect(position.target == 1181)
        position.turn(.previous)
        #expect(position.request?.selectionTarget == .search(start))
        position.turn(.next)
        position.turn(.next)
        #expect(position.request?.selectionTarget == nil)
        position.turn(.previous, continuing: start)
        #expect(position.request?.selectionTarget == nil)
    }

    // 可选的真实数据验收。只组装请求，不联网、不写剪贴板或用户的阅读进度。
    @Test(.enabled(if: ProcessInfo.processInfo.environment["KXZD_CROSS_PAGE_DATASET"] != nil))
    func realPagesAndAppKitMenu() async throws {
        let path = try #require(ProcessInfo.processInfo.environment["KXZD_CROSS_PAGE_DATASET"])
        let book = try await DatasetService.open(.selected(URL(fileURLWithPath: path))).dataset
        let index = try await BookSearchStore(cacheDirectory: nil).index(for: book)
        let results = try index.search(SearchText.compact("吳越春秋"))
        let result = try #require(results.hits.first { $0.page == 1180 })
        var position = try #require(ReadingPosition(dataset: book))
        position.locate(.search(result.destination), on: 1180) { _ in false }
        for page in [1180, 1181, 1180] {
            let request = try #require(position.request)
            try #require(request.page == page)
            let loaded = try await DatasetService.loadPage(page: page, in: book)
            let current = try #require(loaded)
            let doc = try #require(current.document)
            position.finish(request, with: .loaded(current))
            let session = SelectionController(document: doc)
            let target = try #require(request.selectionTarget)
            try #require(session.locate(target))
            let local = try #require(session.value)
            #expect(local.range == (page == 1180 ? NSRange(location: 401, length: 3) : NSRange(location: 0, length: 1)))
            #expect(session.copyText() == "吳越春秋")
            var query = ""
            var draft: CorrectionRecord?
            session.onSearch = { query = $0 }
            session.onProofread = {
                draft = CorrectionRecord(page: page, selection: $0, document: doc, marked: [], location: .init())
            }
            let menu = NSHostingMenu(rootView: SelectionMenu(selection: session, contextual: true))
            let search = menu.indexOfItem(withTitle: "搜索所选文字")
            let proof = menu.indexOfItem(withTitle: "提交勘误…")
            try #require(search >= 0 && proof >= 0)
            menu.performActionForItem(at: search)
            menu.performActionForItem(at: proof)
            #expect(query == "吳越春秋")
            let record = try #require(draft)
            if page == 1181 {
                let input = CorrectionRequest(book: book, record: record, loaded: current, crossPage: session.crossPage)
                let previews = try await input.previews()
                #expect(previews.map(\.page) == [1180, 1181])
                let marked: Set<String> = ["cell-p1180-b7-l1-run-0-g23", "cell-p1181-b0-l0-run-0-g0"]
                let combined = try #require(CorrectionPreview.submission(previews, marked: marked, location: .init()))
                #expect(combined.selectedText == "吳越春秋")
                #expect(combined.markedSpans == [[2, 3], [3, 4]])
                #expect(combined.segments?.map(\.selectedText) == ["吳越春", "秋"])
            }
            position.turn(page == 1180 ? .next : .previous, continuing: session.crossPage)
        }
    }

    @Test func correctionLinksValidateEveryPageAndOffset() throws {
        let parts = [
            SearchPart(page: 1180, match: "吳越春", range: .init(start: 1, end: 4, direction: "forward")),
            SearchPart(page: 1181, match: "秋", range: .init(start: 0, end: 1, direction: "forward"))
        ]
        let link = try #require(ReaderLink(page: 1180, parts: parts, correction: "id"))
        #expect(ReaderLink(url: link.url) == link)
        guard case let .search(dest) = link.target else { Issue.record("缺少跨页目标"); return }
        #expect(dest.selections(in: "原吳越春").count == 1)
        #expect(dest.selections(in: "改原吳越春").isEmpty)
        #expect(dest.onPage(1181)?.selections(in: " 秋").isEmpty == true)
        #expect(ReaderLink(page: 1180, parts: parts.reversed(), correction: "id") == nil)
    }
}
