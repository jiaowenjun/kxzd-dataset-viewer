import Foundation
import Testing
@testable import KangxiDictionary

struct OfflineRecoveryTests {
    @Test func registerIndexRequiresExactReadableOrder() throws {
        let good = #"[[54,"总目"],[310,"{子集上 一}"],[312,"{子集上 一部 一}"]]"#
        let rows = try #require(RegisterIndex.decode(Data(good.utf8), pages: [310, 312]))
        #expect(rows.map(\.page) == [310, 312])
        #expect(ContentsNode.path(for: 313, in: ContentsNode.build(from: rows)).last?.title == "一部")
        for bad in ["[]", "bad", #"[[310,"{子集上 一}"],[310,"{子集上 二}"]]"#,
                    #"[[310,"{子集上 一}"],[312,""]]"#, #"[[310,"{子集上 一}"],[312,"{乱码}"]]"#,
                    #"[[312,"{子集上 二}"],[310,"{子集上 一}"]]"#, #"[[310,"甲"],[312,"乙",0]]"#] {
            #expect(RegisterIndex.decode(Data(bad.utf8), pages: [310, 312]) == nil)
        }
    }

    @Test func corruptOrOutdatedIndexFallsBackToAnnotations() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let folder = root.appending(path: "data/子集")
        let labels = folder.appending(path: "labels/annotations")
        let cache = root.appending(path: ".kxzd-reader/子集.registers.json")
        let manager = FileManager.default
        try manager.createDirectory(at: labels, withIntermediateDirectories: true)
        defer { try? manager.removeItem(at: root) }
        try manager.createDirectory(at: cache.deletingLastPathComponent(), withIntermediateDirectories: true)
        let record = InstallRecord(revision: String(repeating: "a", count: 40), state: "done",
                                   names: ["子集"], completed: ["子集"])
        try LibraryDisk.write(record, InstallRecord.path, in: root)
        try Data().write(to: folder.appending(path: "manifest.json"))
        try Data().write(to: folder.appending(path: "labels/coverage.json"))
        let doc = #"{"page_id":"kwyd-00312","layout_detection":{"fish_tail_column":{"source_register":"{子集上 一部 一}"}}}"#
        let label = labels.appending(path: "kwyd-00312.json")
        try Data(doc.utf8).write(to: label)
        let entry = CollectionManifest.Page(page: 312, page_id: "kwyd-00312", image_status: "missing", image: nil)
        let volume = Volume(id: "zi", name: "子集", order: 1, manifest: "子集/manifest.json")
        let collection = LocalCollection(volume: volume, folder: folder, pages: [entry], withoutAnnotation: [], blankPages: [])
        let cached = Data(#"[[312,"{子集上 一部 一}"]]"#.utf8)
        try cached.write(to: cache)
        #expect(try RegisterIndex.load([entry], collection: collection, root: root)?.count == 1)
        try Data("broken".utf8).write(to: cache)
        let recovered = try await DatasetService.contents(for: collection, in: root)
        #expect(ContentsNode.path(for: 312, in: recovered.nodes).last?.title == "一部")
        try cached.write(to: cache)
        try manager.setAttributes([.modificationDate: Date(timeIntervalSince1970: 1_600_000_000)], ofItemAtPath: cache.path)
        #expect(try RegisterIndex.load([entry], collection: collection, root: root) == nil)
        try manager.removeItem(at: label)
        let missing = try await DatasetService.contents(for: collection, in: root)
        #expect(missing.skipped == 1 && missing.nodes.isEmpty)
        #expect(try Data(contentsOf: cache) == cached)
    }

    @Test func missingImageStillAllowsOfflineTextAndReattachedDrive() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        let folder = root.appending(path: "data/子集")
        let labels = folder.appending(path: "labels/annotations")
        let scan = CollectionManifest.Page.Scan(path: "images/312.jpg", width: 20, height: 40, sha256: "abc")
        let entry = CollectionManifest.Page(page: 312, page_id: "kwyd-00312", image_status: "available", image: scan)
        let volume = Volume(id: "zi", name: "子集", order: 1, manifest: "子集/manifest.json")
        let collection = LocalCollection(volume: volume, folder: folder, pages: [entry], withoutAnnotation: [], blankPages: [])
        let dataset = LocalDataset(root: root, collections: [collection], skipped: ["丑集"])
        do {
            _ = try await DatasetService.loadPage(page: 312, in: dataset)
            Issue.record("没有磁盘时不应加载成功")
        } catch {
            #expect(error.localizedDescription.contains("磁盘"))
        }
        try FileManager.default.createDirectory(at: labels, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let doc = #"""
        {"schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
         "page_id":"kwyd-00312","source":{"source_page":312},"transcription":"康熙字典",
         "image":{"width":20,"height":40,"sha256":"abc","coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"}}
        """#
        try Data(doc.utf8).write(to: labels.appending(path: "kwyd-00312.json"))
        let page = try await DatasetService.loadPage(page: 312, in: dataset)
        #expect(page?.image == nil && page?.imageError != nil)
        #expect(page?.document?.transcript?.text == "康熙字典")
        let book = try await BookSearchStore(cacheDirectory: nil).index(for: dataset)
        #expect(try book.search(SearchText.compact("字典")).total == 1)
    }
}
