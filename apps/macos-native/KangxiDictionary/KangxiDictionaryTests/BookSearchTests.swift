import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct BookSearchTests {
    private func leaf(_ page: Int, _ text: String, _ register: String? = nil) -> SearchLeaf {
        SearchLeaf(page: page, text: text, register: register)
    }

    private func results(_ query: String, in rows: [SearchLeaf]) throws -> SearchResults {
        try BookSearchIndex(collections: [rows]).search(SearchText.compact(query))
    }

    @Test func compactSearchMapsAcrossColumnsAndSupplementaryCharacters() throws {
        let rows = [leaf(312, "一萬物\n廣韻 𠀤\u{F0000}", "{子集上 一部 一}")]
        let hit = try #require(try results("萬 \t物　廣韻𠀤\u{F0000}", in: rows).hits.first)
        #expect(hit.heading == "子集上 · 一部")
        let display = "一\n萬物\n\n廣韻 𠀤\u{F0000}"
        let range = try #require(hit.destination.selections(in: display).first)
        #expect(range.range == NSRange(location: 2, length: 11))
        #expect((display as NSString).substring(with: range.range) == "萬物\n\n廣韻 𠀤\u{F0000}")
        #expect(try results("万物", in: rows).total == 0)
        #expect(try results(" \n\u{feff}", in: rows).total == 0)
        #expect(try results("𠀤", in: rows).total == 1)
    }

    @Test func crossPageHitSelectsOnlyTheTerminalPrefixEvenWhenRepeated() throws {
        let rows = [leaf(319, "又集韻其他又集韻"), leaf(320, "其古作丌註詳八部")]
        let match = try #require(try results("又集韻其古作丌", in: rows).hits.first)
        #expect(match.pageLabel == "319–320")
        #expect(match.parts.map(\.match) == ["又集韻", "其古作丌"])
        #expect(match.parts[0].before == "又集韻其他")
        #expect(match.parts[1].after == "註詳八部")
        let page = "又集韻其他\n又集 韻"
        let ranges = match.destination.selections(in: page)
        #expect(ranges.map(\.range) == [NSRange(location: 6, length: 4)])
        #expect(match.destination.selections(in: page + "增").isEmpty)
        #expect(try results("集韻", in: rows).hits.first?.pageLabel == "319")
    }

    @Test func onlyConsecutivePagesWithinASectionCanJoin() throws {
        let rows = [
            leaf(312, "甲", "{子集上 一部 一}"), leaf(313, "乙"), leaf(314, "丙"),
            leaf(315, "丁", "{子集上 丨部 一}"), leaf(316, "戊", "{子集中 一}"), leaf(318, "己")
        ]
        let adjacent = try results("甲乙丙", in: rows)
        #expect(adjacent.hits.first?.parts.map(\.page) == [312, 313, 314])
        for query in ["丙丁", "丁戊", "戊己"] { #expect(try results(query, in: rows).total == 0) }
        let separate = BookSearchIndex(collections: [[leaf(776, "子")], [leaf(777, "丑")]])
        #expect(try separate.search(SearchText.compact("子丑")).total == 0)
        #expect(try results("甲乙", in: [leaf(312, "甲"), leaf(313, ""), leaf(314, "乙")]).total == 0)
    }

    @Test func totalAndNavigationCountPagesWhileLocalHighlightsDoNotOverlap() throws {
        let rows = (310...440).map { leaf($0, "甲甲甲甲") }
        let found = try results("甲甲", in: rows)
        #expect(found.total == 131 && found.hits.count == 100)
        #expect(found.hits.first?.page == 310 && found.hits.last?.page == 409)
        #expect(found.neighbor(of: 310, toward: .previous) == nil)
        #expect(found.neighbor(of: 312, toward: .previous)?.page == 311)
        #expect(found.neighbor(of: 312, toward: .next)?.page == 313)
        #expect(found.neighbor(of: 409, toward: .next) == nil)
        #expect(found.restoredRow(target: 340, picked: 312) == 30)
        #expect(found.restoredRow(target: 440, picked: 312) == 2)
        #expect(found.moving(nil, by: -1) == 99 && found.moving(99, by: 1) == 0)
        let hit = try #require(found.hits.first)
        let ranges = hit.destination.selections(in: "甲甲\n甲甲")
        #expect(ranges.map(\.range) == [NSRange(location: 0, length: 2), NSRange(location: 3, length: 2)])
        #expect(hit.destination.selections(in: "乙甲甲甲").isEmpty)
    }

    @Test func snippetsKeepSurrogatePairsAndBoundContextToThePage() throws {
        let prefix = "前𠀤" + String(repeating: "中", count: 21)
        let suffix = String(repeating: "後", count: 33) + "𠀤末"
        let rows = [leaf(310, "上頁"), leaf(311, prefix + "韻" + suffix), leaf(312, "下頁")]
        let part = try #require(try results("韻", in: rows).hits.first?.parts.first)
        #expect(part.before.hasPrefix("…𠀤") && part.after.hasSuffix("後…"))
        #expect(!part.after.contains("�") && !part.before.contains("�"))
        #expect(!part.before.contains("上頁") && !part.after.contains("下頁"))
    }

    @Test func desktopRowsAreValidatedAgainstReadablePages() throws {
        let json = #"""
        [[8,"卷首",null],[312,"一","{子集上 一部 一}"],[313,"二",null],[329,"空",null]]
        """#
        let rows = try SearchSource.desktopRows(Data(json.utf8), pages: [312, 313])
        #expect(rows == [leaf(312, "一", "{子集上 一部 一}"), leaf(313, "二")])
        for bad in [#"[[312,"一",null]]"#, #"[[312,"一",null],[312,"二",null]]"#,
                    #"[[313,"二",null],[312,"一",null]]"#, #"[[312,"",null],[313,"二",null]]"#, "broken"] {
            let invalid = try? SearchSource.desktopRows(Data(bad.utf8), pages: [312, 313])
            #expect(invalid == nil)
        }
    }

    @Test func cacheTracksReplacementAndFailureCanBeRetried() async throws {
        let directory = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        let folder = directory.appending(path: "data/子集")
        let source = folder.appending(path: "labels/annotations/kwyd-00312.json")
        let cache = directory.appending(path: "test-cache")
        try FileManager.default.createDirectory(at: source.deletingLastPathComponent(), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        func replace(_ text: String) throws {
            let json = """
            {"schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
            "page_id":"kwyd-00312","source":{"source_page":312},"transcription":"\(text)"}
            """
            try Data(json.utf8).write(to: source, options: .atomic)
        }
        let volume = Volume(id: "zi", name: "子集", order: 1, manifest: "子集/manifest.json")
        let entry = CollectionManifest.Page(page: 312, page_id: "kwyd-00312", image_status: "missing", image: nil)
        let collection = LocalCollection(volume: volume, folder: folder, pages: [entry], withoutAnnotation: [], blankPages: [])
        let dataset = LocalDataset(root: directory, collections: [collection], skipped: [])
        let store = BookSearchStore(cacheDirectory: cache)
        let missing = try? await store.index(for: dataset)
        #expect(missing == nil)
        try replace("初")
        let initial = try await store.index(for: dataset)
        #expect(try initial.search(SearchText.compact("初")).total == 1)
        let files = try FileManager.default.contentsOfDirectory(at: cache, includingPropertiesForKeys: nil)
        let cached = try #require(files.first)
        try Data("broken".utf8).write(to: cached)
        let recovered = try await BookSearchStore(cacheDirectory: cache).index(for: dataset)
        #expect(recovered.count == 1)
        try replace("新")
        let newer = try await store.index(for: dataset)
        #expect(try newer.search(SearchText.compact("新")).total == 1)
        #expect(try newer.search(SearchText.compact("初")).total == 0)
        #expect(!FileManager.default.fileExists(atPath: directory.appending(path: ".kxzd-reader").path))
    }

    @Test @MainActor func inputMethodAndWindowStateStayIndependent() {
        let first = BookSearchSession()
        let other = BookSearchSession()
        first.open(text: "韻")
        other.open(text: "會")
        let input = BookSearchField.Field()
        input.search = first
        let editor = NSTextView()
        editor.setMarkedText("yun", selectedRange: NSRange(location: 3, length: 0),
                             replacementRange: NSRange(location: 0, length: 0))
        let cancel = #selector(NSResponder.cancelOperation(_:))
        let handled = input.control(input, textView: editor, doCommandBy: cancel)
        #expect(!handled && first.presented)
        editor.unmarkText()
        let closed = input.control(input, textView: editor, doCommandBy: cancel)
        #expect(closed && !first.presented && first.query == "韻")
        first.edit("")
        #expect(first.term.isEmpty && first.results.hits.isEmpty)
        #expect(other.presented && other.query == "會")
    }
}
