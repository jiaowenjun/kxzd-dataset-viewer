import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct FrontMatterTests {
    private let fixture = #"""
    {
      "schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
      "source":{"source_page":195},"page_id":"kwyd-00195",
      "image":{"width":800,"height":1200,"sha256":"abc",
               "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
      "page_layout":{"schema_version":"kangxi-page-layout/1.0","grid_profile":"gj-page-grid-v1",
        "grid":{"width":28,"height":18,"large_cell_width":2,"large_cell_height":1},
        "rhyme":{"chart":"sounds","body_font":"small"}},
      "columns":[
        {"id":"r","class":"body-column","grid_bbox":[20,0,22,18],"order":0},
        {"id":"l","class":"body-column","grid_bbox":[18,0,20,18],"order":1}],
      "cells":[
        {"id":"a","column_id":"r","empty":false,"glyph_id":"A","grid_bbox":[20,2,22,3]},
        {"id":"b","column_id":"l","empty":false,"glyph_id":"B","grid_bbox":[18,1,20,2]}],
      "glyphs":[
        {"id":"A","cell_id":"a","column_id":"r","text":"牙業","composition":"diagonal-rl","size_class":"large"},
        {"id":"B","cell_id":"b","column_id":"l","text":"◓","size_class":"large"}],
      "reading_order":["A","B"],"transcription":"牙業\n◓",
      "seams":[{"id":"s","text":"*開","right_column_id":"r","left_column_id":"l","items":[
        {"index_cp":1,"grid_anchor":[20,3.5],"bbox_xyxy":[510,160,542,192]}]}]
    }
    """#

    private func decode(_ source: String) throws -> PageDocument {
        try #require(AnnotationDecoder.decodePage(Data(source.utf8), page: 195, pageID: "kwyd-00195", scan: nil))
    }

    private func replica(_ layout: PageLayout) -> ReplicaPage {
        ReplicaPage(layout: layout, fonts: BookFonts(large: nil, small: nil))
    }

    @Test func anchorsDoNotConsumeCharactersAndDiagonalUsesOneSelection() throws {
        let doc = try decode(fixture)
        let layout = try #require(doc.layout)
        let seam = try #require(layout.seams.first)
        #expect(seam.text == "開" && seam.center == CGPoint(x: 20, y: 3.5))
        #expect(doc.annotations.layers[.seam]?.outline.boundingRect == CGRect(x: 510, y: 160, width: 32, height: 32))
        let page = replica(layout)
        let box = try #require(page.annotations.layers[.seam]?.outline.boundingRect)
        #expect(abs(box.midX - page.paper.project(layout.columns[0].box).minX) < 0.001)
        #expect(doc.transcript?.text == "牙業\n\n◓")
        #expect(doc.selectionIndex.cells.count == 2)
        #expect(doc.selectionIndex["a"]?.range.length == 2)
        let pair = page.letters.filter { $0.cellID == "a" }
        try #require(pair.count == 2)
        #expect(pair[0].center.x > pair[1].center.x && pair[0].center.y < pair[1].center.y)
        #expect(page.decorations.shapes.count == 2)
        #expect(page.decorations.shapes.contains { $0.cellID == "b" && !$0.fill.isEmpty })
    }

    @Test func rejectsNonAdjacentOrInvalidSeamsWithoutLosingTheScan() throws {
        for (source, replacement) in [
            ("[20,3.5]", "[18,3.5]"), ("[20,3.5]", "[20,18]"),
            (#""index_cp":1"#, #""index_cp":0"#), (#""index_cp":1"#, #""index_cp":-1"#),
            ("kangxi-page-layout/1.0", "unknown"), (#""width":28"#, #""width":27"#)
        ] {
            let doc = try decode(fixture.replacingOccurrences(of: source, with: replacement))
            #expect(doc.layout == nil)
            #expect(doc.annotations.layers[.seam]?.count == 1)
            #expect(doc.transcript?.text.contains("牙業") == true)
        }
    }

    @Test func radicalIndexesIncludeUnoccupiedColumnsAndStopBeforeBodyText() {
        // 第 311 页只排「二部」「亠部」，原版仍有八栏。
        let columns = [14, 12].map { x in
            PageLayout.Column(id: String(x), box: CGRect(x: x, y: 0, width: 2, height: 24), cells: [], runs: [])
        }
        var layout = PageLayout(columns: columns, titles: [], register: PageRegister(nil), spineLeft: false)
        for n in [54, 85, 310, 311, 398, 558, 1309, 7218, 7390, 7412, 7536, 7563] {
            layout.page = n
            let paper = ReplicaPaper(layout: layout)
            var points: [CGPoint] = []
            RhymeRules.path(for: paper).forEach { element in
                switch element {
                case .move(let point), .line(let point): points.append(point)
                default: break
                }
            }
            let expected = (1...7).flatMap { i in
                let x = paper.inner.minX + CGFloat(i) * paper.inner.width / 8
                return [CGPoint(x: x, y: paper.inner.minY), CGPoint(x: x, y: paper.inner.maxY)]
            }
            #expect(points.count == expected.count)
            #expect(zip(points, expected).allSatisfy { abs($0.x - $1.x) < 0.001 && abs($0.y - $1.y) < 0.001 })
        }
        for n in [312, 400, 560, 1310, 7220, 7414, 7564] {
            layout.page = n
            #expect(replica(layout).decorations.rules.isEmpty)
        }
        layout.grid.extended = true
        for n in 8...26 {
            layout.page = n
            #expect(replica(layout).decorations.rules.isEmpty)
        }
        layout.page = 28
        #expect(!replica(layout).decorations.rules.isEmpty)
    }

    @Test func mixedColumnsHaveEqualHalfPagesAndAlignedBottoms() throws {
        let doc = try decode(fixture.replacingOccurrences(of: "sounds", with: "mixed")
            .replacingOccurrences(of: #""width":28"#, with: #""width":22"#))
        let paper = ReplicaPaper(layout: try #require(doc.layout))
        let verse = paper.project(CGRect(x: 0, y: 0, width: 8, height: 16))
        let sounds = paper.project(CGRect(x: 8, y: 0, width: 14, height: 18))
        #expect(abs(verse.width - sounds.width) < 0.001)
        #expect(abs(sounds.minX - verse.maxX) < 0.001)
        #expect(abs(sounds.maxY - verse.maxY) < 0.001)
        #expect(doc.selectionIndex["a"]?.replicaBox == paper.project(CGRect(x: 20, y: 2, width: 2, height: 1)))
    }

    @Test func alternativeCompositionsKeepReadingOrder() throws {
        for composition in ["two-columns", "horizontal-rl"] {
            let doc = try decode(fixture.replacingOccurrences(of: "diagonal-rl", with: composition))
            let letters = replica(try #require(doc.layout)).letters.filter { $0.cellID == "a" }
            try #require(letters.count == 2)
            if composition == "horizontal-rl" {
                #expect(letters[0].center.y == letters[1].center.y && letters[0].center.x > letters[1].center.x)
            } else {
                #expect(letters[0].center.x == letters[1].center.x && letters[0].center.y < letters[1].center.y)
            }
        }
    }

    @Test func palmCaptionsShareTheirBoxesWithTheOverlay() throws {
        var layout = try #require(decode(fixture).layout)
        layout.grid = .init(width: 16, height: 16, largeHeight: 1, extended: true, chart: .palm, smallFace: true)
        let cell = PageLayout.Cell(id: "p", box: CGRect(x: 4, y: 1, width: 2, height: 1),
                                   text: "上", circled: false, ligature: false)
        let hand = PageLayout(columns: [.init(id: "c", box: cell.box, cells: [cell], runs: [])],
                              titles: [], register: PageRegister(nil), spineLeft: true, page: 202, grid: layout.grid)
        let palm = replica(hand)
        let letter = try #require(palm.letters.first { $0.cellID == cell.id })
        let box = palm.paper.cellBox(cell)
        #expect(letter.center == CGPoint(x: box.midX, y: box.midY))
        #expect(box.midX > palm.paper.project(cell.box).midX)
        // SwiftUI.Path 把顶点存为单精度，比较四条边时保留千分之一纸面单位的余量。
        let outline = try #require(palm.annotations.layers[.largeGlyph]?.outline.boundingRect)
        #expect(abs(outline.minX - box.minX) < 0.001 && abs(outline.minY - box.minY) < 0.001)
        #expect(abs(outline.maxX - box.maxX) < 0.001 && abs(outline.maxY - box.maxY) < 0.001)
        var curves = 0
        palm.decorations.rules.forEach { if case .quadCurve = $0 { curves += 1 } }
        #expect(curves > 20)
    }

    @Test func ruledEndWithNoGlyphsPreservesRulesAndNote() throws {
        let end = try decode(#"""
        {
          "schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
          "source":{"source_page":195},"page_id":"kwyd-00195",
          "image":{"width":800,"height":1200,"sha256":"abc",
                   "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
          "page_layout":{"schema_version":"kangxi-page-layout/1.0",
            "grid":{"width":26,"height":18,"large_cell_width":2,"large_cell_height":1},
            "rhyme":{"chart":"end","body_font":"large"}},
          "cells":[],"glyphs":[],"transcription":"  ",
          "page_content":{"kind":"ruled_blank","note":"卷末空栏。","elements":[]}
        }
        """#)
        let layout = try #require(end.layout)
        #expect(!replica(layout).decorations.rules.isEmpty)
        #expect(end.content?.note == "卷末空栏。")
        #expect(end.transcript == nil && end.selectionIndex.cells.isEmpty)
    }

    @Test func frontDirectoryAndPageClassesAreIndependentOfTextSearch() throws {
        let volume = Volume(id: "zi", name: "子集", order: 1, manifest: "子集/manifest.json")
        let numbers = [1, 2, 3, 5, 6, 8, 28, 32, 38, 54, 86, 152, 182, 183, 190, 195, 293, 300, 301, 310]
        let excluded = [1, 182, 183, 300, 301]
        var last = 0
        let collection = try DatasetService.makeCollection(volume, folder: .temporaryDirectory, entries: numbers.map {
            CollectionManifest.Page(page: $0, page_id: CorrectionRecord.identifier($0),
                                    image_status: excluded.contains($0) ? "not_available" : "available",
                                    image: excluded.contains($0) ? nil : .init(path: "images/test.jpg", width: 10, height: 20, sha256: "abc"))
        }, omitted: excluded.map { .init(page: $0, status: "unannotated") }, lastPage: &last)
        let book = LocalDataset(root: .temporaryDirectory, collections: [collection], skipped: [])
        #expect(book.pageNumbers.first == 2 && book.neighbor(of: 2, toward: .next) == 5)
        #expect(book.page(293) != nil && book.page(182) == nil)
        #expect(DatasetService.nonBody.contains(293) && !DatasetService.nonBody.contains(195))
        #expect(collection.contentsRoots.map(\.page) == [8, 28, 32, 38, 54, 86, 152, 190, 310])
        #expect(ContentsNode.path(for: 195, in: collection.contentsRoots).last?.title == "等韻")
        #expect(TauriMigration.decode(Data(#"{"schema":1,"page":195}"#.utf8))?.page == 195)
        #expect(PageRegister("{一}").leaf == "一")
    }
}

struct FrontRuleTests {
    // 以大字格坐标核对实际绘制的直线，避免依赖窗口大小和纸面留白。
    private func lines(_ page: Int, width: Int, chart: PageLayout.Chart? = nil) -> [[Int]] {
        let height = chart == .chapter || chart == .table ? 18 : 16
        let grid = PageLayout.Grid(width: CGFloat(2 * width), height: CGFloat(height),
                                   largeHeight: 1, extended: true, chart: chart)
        let column = PageLayout.Column(id: "r", box: CGRect(x: grid.width - 2, y: 0, width: 2, height: grid.height),
                                       cells: [], runs: [])
        let layout = PageLayout(columns: [column], titles: [], register: PageRegister(nil), spineLeft: false,
                                page: page, grid: grid)
        let paper = ReplicaPaper(layout: layout)
        func point(_ p: CGPoint) -> [Int] {
            [Int(((p.x - paper.inner.minX) * CGFloat(width) / paper.inner.width).rounded()),
             Int(((p.y - paper.inner.minY) * grid.height / paper.inner.height).rounded())]
        }
        var start: [Int] = [], result: [[Int]] = []
        RhymeRules.path(for: paper).forEach { element in
            switch element {
            case .move(let p): start = point(p)
            case .line(let p): result.append(start + point(p))
            default: break
            }
        }
        return result
    }

    @Test func unoccupiedColumnsKeepTheirRules() {
        let eightColumns = (1...7).map { [$0, 0, $0, 16] }
        for page in [30, 36, 52, 86, 152, 174] {
            #expect(lines(page, width: 8) == eightColumns)
        }
        #expect(lines(190, width: 7, chart: .text).count == 6)
        #expect(lines(243, width: 10, chart: .text).count == 9)
        #expect(lines(26, width: 4).isEmpty)
        #expect(lines(195, width: 14, chart: .sounds).isEmpty)
    }

    @Test func horizontalRulesFollowPrintedMarginsAndGaps() {
        func rows(_ page: Int) -> [[Int]] {
            let chapter = page == 226
            return lines(page, width: chapter ? 19 : 13, chart: chapter ? .chapter : .table)
                .filter { $0[1] == $0[3] }
        }
        #expect(rows(226).map { $0[2] } == [19, 17, 19, 19])
        #expect(rows(254).suffix(2) == [[0, 14, 1, 14], [2, 14, 13, 14]])
        #expect(rows(258).map { $0[0] } == [0, 0, 0, 1])
        #expect(rows(268).map { $0[0] } == [1, 0, 0, 0])
        #expect(rows(269).map { $0[2] } == [12, 13, 13, 13])
        #expect(rows(284).map { $0[0] } == [0, 0, 0, 0])
        #expect(rows(288).map { $0[0] } == [1, 1, 1, 1])
    }
}
