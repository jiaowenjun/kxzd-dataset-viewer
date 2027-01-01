import XCTest
@testable import KangxiReader

final class NavigationTests: XCTestCase {
    private func scratch() throws -> URL {
        let url = ReaderPaths.cache.appendingPathComponent("tests/\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        addTeardownBlock { try FileManager.default.removeItem(at: url) }
        return url
    }

    func testSectionBoundariesAndLiteralScalars() throws {
        let index = BookIndex([
            .init(page: 310, body: "甲\n乙𠀤", register: "{子集上 一部}"),
            .init(page: 311, body: "丙丙丙丁", register: "{子集上 一部}"),
            .init(page: 312, body: "戊己", register: "{子集上 𡯁部}"),
            .init(page: 314, body: "庚辛", register: "{子集上 𡯁部}"),
            .init(page: 315, body: "壬\u{F900}\u{F1E36}\u{F1E36}", register: "{子集中}")
        ])
        XCTAssertEqual(try index.search(" 甲乙 𠀤 丙").hits.first?.parts.map(\.page), [310, 311])
        XCTAssertEqual(try index.search("丙丙").total, 1)
        for term in ["丁戊", "己庚", "辛壬", " \n ", "\u{8C48}"] {
            XCTAssertEqual(try index.search(term).total, 0)
        }
        XCTAssertEqual(try index.search("\u{F900}").total, 1)
        XCTAssertEqual(ContentsNode.path(index.contents, at: 314).map(\.title), ["子集", "子集上", "尢部"])
        XCTAssertEqual(index.rare.first?.pages, [315, 315])
        XCTAssertEqual(index.rare.first?.code, "U+F1E36")
    }

    func testTransferHelperReadsEmptyFolderWithoutInstalling() async throws {
        let url = try scratch()
        let client = TransferClient(url)
        let reply = try await client.request(.init("status"))
        XCTAssertNil(reply.problem)
        XCTAssertEqual(reply.status.state, "none")
        XCTAssertEqual(reply.status.volumes.count, 13)
        XCTAssertEqual(reply.status.volumes.first?.name, "子集")
        XCTAssertFalse(reply.status.ready)
        let invalid = try await client.request(.init("start", names: ["未收录集"]))
        XCTAssertNotNil(invalid.problem)
        let again = try await client.request(.init("status"))
        XCTAssertEqual(again.status.version, reply.status.version)
        XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath: url.path).isEmpty)
    }

    func testInstallationGatesIncompleteCollections() throws {
        let folder = try scratch()
        func write(_ content: String, _ path: String) throws {
            let file = folder.appendingPathComponent(path)
            try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data(content.utf8).write(to: file)
        }
        try write(#"{"schema_version":"kxzd-collection-catalog/1.0","collections":[{"name":"子集","manifest":"子集/manifest.json"},{"name":"丑集","manifest":"丑集/manifest.json"}]}"#, "data/catalog.json")
        try write(#"{"schema_version":"kxzd-collection-manifest/1.0","collection_name":"子集","pages":[{"page":310,"page_id":"kwyd-00310"}]}"#, "data/子集/manifest.json")
        try write(#"{"schema_version":"kxzd-label-coverage/1.0","pages":[]}"#, "data/子集/labels/coverage.json")
        try write("{}", "data/丑集/manifest.json")
        try write(#"{"completed":["子集"]}"#, ".kxzd-modelscope.json")
        XCTAssertThrowsError(try Dataset.open(folder))
        try write(#"{"completed":["字体","子集"]}"#, ".kxzd-modelscope.json")
        XCTAssertEqual(try Dataset.open(folder).skipped, ["丑集"])
        try write("{}", ".kxzd-switch.json")
        XCTAssertThrowsError(try Dataset.open(folder))
    }

    func testPinnedOnlineCatalogAndCache() async throws {
        let cache = try scratch()
        let remote = try OnlineSource(local: nil, cache: cache)
        let book = try remote.catalog()
        XCTAssertEqual(book.pages.count, 6774)
        XCTAssertEqual(book.volumes.count, 13)
        XCTAssertNil(book.index(of: 329))
        if let url = Bundle.main.url(forResource: "online-index", withExtension: "json"),
           try Data(contentsOf: url).count > 2 {
            let index = try await IndexStore.load(book, cache: cache) { _, _ in }
            XCTAssertEqual(index.skipped, 0)
            XCTAssertEqual(index.rare.count, 191)
            XCTAssertEqual(index.contents.count, 14)
            XCTAssertEqual(try index.search("又集韻其古作丌").hits.first?.parts.map(\.page), [319, 320])
        }
        do {
            _ = try await remote.retrieve("../catalog.json")
            XCTFail("不允许清单外路径")
        } catch is ReaderError {}
        let row = try JSONDecoder().decode(OnlineSource.File.self, from:
            Data(#"["test",3,"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"]"#.utf8))
        XCTAssertTrue(row.matches(Data("abc".utf8)))
        XCTAssertFalse(row.matches(Data("abd".utf8)))
        XCTAssertFalse(row.matches(Data("abcd".utf8)))
    }
}
