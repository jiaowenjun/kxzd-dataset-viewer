import XCTest
import AppKit
import SwiftUI
@testable import KangxiReader

final class ReaderTests: XCTestCase {
    private func dataset() throws -> Dataset {
        let path = try XCTUnwrap(ProcessInfo.processInfo.environment["KXZD_TEST_DATASET"])
        XCTAssertTrue(path.hasPrefix("/"), "无效的测试路径 \(path)")
        guard FileManager.default.fileExists(atPath: path + "/data/catalog.json") else {
            throw XCTSkip("本地集成测试需要 KXZD_TEST_DATASET 指向完整数据集。当前路径为 \(path)")
        }
        return try Dataset.open(URL(fileURLWithPath: path).standardizedFileURL)
    }

    private func load(_ number: Int, from book: Dataset) throws -> LoadedPage {
        let position = try XCTUnwrap(book.index(of: number))
        return try LoadedPage(book.pages[position], fonts: book.fonts)
    }

    func testCatalogAndBlankPages() throws {
        let book = try dataset()
        XCTAssertEqual(book.pages.first?.number, 310)
        XCTAssertEqual(book.volumes.count, 13)
        XCTAssertEqual(book.pages.count, 6774)
        XCTAssertNil(book.index(of: 329))
        let index = try XCTUnwrap(book.index(of: 328))
        XCTAssertEqual(book.pages[index + 1].number, 330)
        XCTAssertNil(book.index(of: 309))
        XCTAssertTrue(book.fonts.complete)
    }

    func testGlyphsRoundTripAcrossViews() throws {
        let page = try load(312, from: dataset())
        XCTAssertEqual(page.scan?.width, 1891)
        XCTAssertEqual(page.scan?.height, 3284)
        let doc = try XCTUnwrap(page.document)
        XCTAssertTrue(doc.hasLayout)
        XCTAssertEqual(doc.cells.count, 236)
        XCTAssertEqual(doc.titles.count, 21)
        XCTAssertTrue(doc.titles.contains { $0.open_edges == ["bottom"] })
        let supplementary = try XCTUnwrap(doc.cells.first { $0.text == "𠀤" })
        XCTAssertEqual(supplementary.range.length, 2)
        for cell in doc.cells {
            XCTAssertEqual(Array(doc.selectedText(cell.range).utf16), Array(cell.text.utf16))
            let grid = try XCTUnwrap(cell.grid)
            let scan = try XCTUnwrap(cell.outline?.boundingBoxOfPath)
            XCTAssertEqual(doc.hit(.init(x: grid.midX, y: grid.midY), scan: false)?.id, cell.id)
            XCTAssertEqual(doc.hit(.init(x: scan.midX, y: scan.midY), scan: true)?.id, cell.id)
        }
    }

    func testSpecialCellsAndFrames() throws {
        let book = try dataset()
        let page = try load(362, from: book)
        let doc = try XCTUnwrap(page.document)
        let stacked = try XCTUnwrap(doc.cells.first { $0.text == "十一" && $0.circled })
        let partial = NSRange(location: stacked.range.location + 1, length: 1)
        XCTAssertTrue(stacked.intersects(partial))
        XCTAssertEqual(doc.selectedText(partial), "一")
        let raised = try load(3466, from: book)
        let cell = try XCTUnwrap(raised.document?.cells.first { $0.text == "御名" })
        let rect = try XCTUnwrap(cell.grid)
        XCTAssertEqual(rect.minY, -2)
        XCTAssertTrue(Paper(page: raised, scan: false).focus.contains(rect))
        XCTAssertTrue(Paper(page: raised, scan: true).focus.contains(try XCTUnwrap(cell.outline?.boundingBoxOfPath)))
    }

    func testCorruptIdentityAndUnavailableFiles() throws {
        let book = try dataset()
        let ref = book.pages[try XCTUnwrap(book.index(of: 312))]
        let bad = PageRef(number: 313, volume: ref.volume, annotation: ref.annotation,
                          scan: ref.scan, image: ref.image)
        let wrong = try LoadedPage(bad, fonts: book.fonts)
        XCTAssertNotNil(wrong.scan)
        XCTAssertNil(wrong.document)
        XCTAssertNotNil(wrong.annotationError)
        let missing = PageRef(number: ref.number, volume: ref.volume, annotation: ref.annotation,
                              scan: nil, image: ref.image)
        let partial = try LoadedPage(missing, fonts: book.fonts)
        XCTAssertNotNil(partial.document)
        XCTAssertNil(partial.scan)
        XCTAssertNotNil(partial.scanError)
        let hash = try XCTUnwrap(ref.image)
        let image = ImageInfo(path: hash.path, sha256: "bad", width: hash.width, height: hash.height)
        let mismatch = PageRef(number: ref.number, volume: ref.volume, annotation: ref.annotation,
                               scan: ref.scan, image: image)
        let rejected = try LoadedPage(mismatch, fonts: book.fonts)
        XCTAssertNil(rejected.document)
        XCTAssertNil(rejected.scan)
    }

    func testZoomPanAndHit() throws {
        let page = try load(312, from: dataset())
        let paper = Paper(page: page, scan: false)
        let bounds = CGRect(x: 0, y: 0, width: 540, height: 740)
        let camera = Camera(zoom: 2, pan: .init(x: 0.3, y: -0.2))
        let view = Viewport(paper: paper, bounds: bounds, camera: camera)
        let point = CGPoint(x: 9.5, y: 11.5)
        let screen = CGPoint(x: view.offset.x + view.scale * point.x,
                             y: view.offset.y + view.scale * point.y)
        XCTAssertEqual(view.unproject(screen).x, point.x, accuracy: 0.001)
        XCTAssertEqual(view.unproject(screen).y, point.y, accuracy: 0.001)
        let pan = view.pan(from: .zero, delta: .init(x: 10000, y: -10000))
        XCTAssertEqual(pan, .init(x: 1, y: -1))
    }

    @MainActor
    func testFastNavigationCommitsLastRequest() async throws {
        let root = try dataset().root
        let reader = Reader()
        reader.open(root, remember: false, requested: 328)
        try await settle(reader)
        XCTAssertEqual(reader.page?.ref.number, 328)
        reader.selectAll()
        XCTAssertFalse(reader.selected.isEmpty)
        reader.turn(1)
        XCTAssertEqual(reader.target, 330)
        reader.turn(1)
        reader.turn(1)
        XCTAssertEqual(reader.target, 332)
        try await settle(reader)
        XCTAssertEqual(reader.page?.ref.number, 332)
        XCTAssertEqual(reader.selection.length, 0)
        reader.go(329)
        XCTAssertNotNil(reader.issue)
        XCTAssertEqual(reader.page?.ref.number, 332)
    }

    @MainActor
    private func settle(_ reader: Reader) async throws {
        for _ in 0..<500 where reader.busy { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertFalse(reader.busy)
        XCTAssertNil(reader.issue)
    }

    @MainActor
    func testNativePanesAndTranscriptSelection() async throws {
        let reader = Reader()
        reader.open(try dataset().root, remember: false, requested: 312)
        try await settle(reader)
        let page = try XCTUnwrap(reader.page)
        let doc = try XCTUnwrap(page.document)
        let host = NSHostingView(rootView: ReaderWindow(reader: reader))
        host.frame = CGRect(x: 0, y: 0, width: 1120, height: 780)
        host.layoutSubtreeIfNeeded()
        func descendants(_ view: NSView) -> [NSView] {
            [view] + view.subviews.flatMap(descendants)
        }
        let panels = descendants(host).compactMap { $0 as? PageView }
        XCTAssertEqual(panels.count, 2)
        for panel in panels {
            XCTAssertGreaterThan(panel.bounds.width, 400)
            XCTAssertGreaterThan(panel.bounds.height, 650)
        }
        let selected = try XCTUnwrap(doc.cells.first { $0.text == "𠀤" })
        reader.selection = selected.range
        reader.mode = .text
        host.rootView = ReaderWindow(reader: reader)
        host.layoutSubtreeIfNeeded()
        let plain = try XCTUnwrap(descendants(host).compactMap { $0 as? NSTextView }.first)
        XCTAssertFalse(plain.isEditable)
        XCTAssertEqual(plain.selectedRange(), selected.range)
        XCTAssertEqual(plain.string, doc.text)
        let first = NSRange(location: 0, length: 4)
        plain.setSelectedRange(first)
        XCTAssertEqual(reader.selection, first)
        XCTAssertEqual(reader.selected, "康熙字典")
    }

    func testZoomLimits() {
        var camera = Camera()
        camera.magnify(12)
        XCTAssertEqual(camera.zoom, 6)
        camera.pan = CGPoint(x: 0.5, y: -0.5)
        camera.magnify(0.01)
        XCTAssertEqual(camera.zoom, 1)
        XCTAssertEqual(camera.pan, .zero)
    }
}
