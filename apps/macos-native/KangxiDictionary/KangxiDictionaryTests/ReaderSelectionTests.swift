import AppKit
import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct ReaderSelectionTests {
    // 右列大字、空位、小字，左列合字。原图字格可倾斜，声明顺序与正文无关。
    private let fixture = #"""
    {
      "schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
      "source":{"source_page":312},"page_id":"p",
      "image":{"width":100,"height":160,"sha256":"abc",
               "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
      "page_layout":{"grid_profile":"kangxi-wuyingdian-v1"},
      "columns":[
        {"id":"l","class":"body-column","grid_bbox":[12,0,14,24],"order":1},
        {"id":"r","class":"body-column","grid_bbox":[14,0,16,24],"order":0}
      ],
      "cells":[
        {"id":"d","column_id":"l","empty":false,"glyph_id":"D","grid_bbox":[12,0,14,2],"bbox_xyxy":[10,10,50,50]},
        {"id":"c","column_id":"r","empty":false,"glyph_id":"C","grid_bbox":[15,3,16,4],"bbox_xyxy":[70,70,90,90]},
        {"id":"b","column_id":"r","empty":true,"grid_bbox":[15,2,16,3],"bbox_xyxy":[70,50,90,70]},
        {"id":"a","column_id":"r","empty":false,"glyph_id":"A","grid_bbox":[14,0,16,2],
         "geometry":{"type":"polygon","points":[[55,10],[90,10],[85,50],[50,50]]}}
      ],
      "glyphs":[
        {"id":"D","cell_id":"d","column_id":"l","text":"十五","ligature":true,"size_class":"large"},
        {"id":"C","cell_id":"c","column_id":"r","text":"𠀤","size_class":"small"},
        {"id":"A","cell_id":"a","column_id":"r","text":"甲","size_class":"large"}
      ],
      "reading_order":["A","C","D"],"transcription":"甲 𠀤\n十五"
    }
    """#

    private func document(_ raw: String? = nil) throws -> PageDocument {
        try #require(AnnotationDecoder.decodePage(Data((raw ?? fixture).utf8), page: 312, pageID: "p", scan: nil))
    }

    private func correction() throws -> CorrectionRecord {
        let doc = try document()
        let selected = ReaderSelection(range: NSRange(location: 3, length: 6), backward: true)
        return try #require(CorrectionRecord(page: 312, selection: selected, document: doc,
            marked: ["a", "c", "d"], location: .init(volume: "子集上", radical: "一部", headword: "甲")))
    }

    @Test func offlineSubmissionCanBeRetriedWithoutLosingMarks() async throws {
        let record = try correction()
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [OfflineSubmission.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        do {
            try await CorrectionService(session: session).submit(record)
            Issue.record("断网时不能显示提交成功")
        } catch {
            #expect(error.localizedDescription.contains("联网后可重试"))
        }
        let retry = try CorrectionService.request(record)
        let body = try #require(retry.httpBody)
        let payload = try JSONDecoder().decode(CorrectionRecord.self, from: body)
        #expect(payload.selectedText == record.selectedText && !payload.markedCellIds.isEmpty)
        #expect(payload.markedCellIds == record.markedCellIds)
    }

    @Test func correctionLocationPreservesOrderAndOmitsMissingParts() {
        let location = CorrectionLocation(volume: "子集中", radical: "人部", headword: "人")
        #expect(location.verticalLabel == "子集中·人部·人")
        #expect(location.label == "子集中 · 人部 · 人")
        #expect(CorrectionLocation(volume: "子集上", headword: "𠀤").verticalLabel == "子集上·𠀤")
        #expect(CorrectionLocation(radical: "一部").verticalLabel == "一部")
        #expect(CorrectionLocation().verticalLabel.isEmpty)
    }

    @Test func correctionUsesOnlyTheSelectedCellIDsAndRelativeUTF16Spans() throws {
        let record = try correction()
        #expect(record.pageId == "kwyd-00312")
        #expect(record.selectedText == "𠀤\n\n十五")
        #expect(record.range.direction == "backward")
        #expect(record.markedCellIds == ["c", "d"])
        #expect(record.markedSpans == [[0, 2], [4, 6]])
    }

    @Test func crossPageCorrectionKeepsLocalAndCombinedUTF16Marks() throws {
        let first = try correction()
        let doc = try document()
        let second = try #require(CorrectionRecord(page: 313, selection: ReaderSelection(range: NSRange(location: 0, length: 1)),
                                                   document: doc, marked: ["a"], location: first.location))
        let record = try #require(CorrectionRecord.joining([first, second]))
        #expect(record.range == first.range)
        #expect(record.selectedText == "𠀤\n\n十五甲")
        #expect(record.markedSpans == [[0, 2], [4, 6], [6, 7]])
        #expect(record.segments?.last?.markedSpans == [[0, 1]])
        #expect(CorrectionRecord.joining([first])?.segments == nil)
        #expect(CorrectionRecord.joining([second, first]) == nil)
        let data = try #require(CorrectionService.request(record).httpBody)
        let decoded = try JSONDecoder().decode(CorrectionRecord.self, from: data)
        #expect(decoded.link == record.link)
        #expect(decoded.markedCellIds == ["c", "d", "a"])
    }

    @Test func correctionClipsLigatureMarkAtSelection() throws {
        let doc = try document()
        let selected = ReaderSelection(range: NSRange(location: 8, length: 1))
        let record = try #require(CorrectionRecord(page: 312, selection: selected, document: doc,
                                                   marked: ["d"], location: .init()))
        #expect(record.selectedText == "五")
        #expect(record.markedSpans == [[0, 1]])
        let cells = doc.selectionIndex.cells.filter { $0.id == "d" }
        let body = try #require(doc.transcript?.text)
        #expect(record.restoredText(in: body, cells: cells, original: "三") == ["d": "十三"])
        #expect(record.restoredText(in: "旧版", cells: cells, original: "三").isEmpty)
    }

    @Test func correctionRequiresVisibleContent() throws {
        let doc = try document()
        for span in [NSRange(location: 1, length: 0), NSRange(location: 1, length: 1), NSRange(location: 4, length: 1)] {
            let input = CorrectionRecord(page: 312, selection: ReaderSelection(range: span), document: doc,
                                         marked: [], location: .init())
            #expect(input == nil)
        }
    }

    @Test func headwordFollowsTheEntryAndSkipsSmallText() throws {
        let doc = try document()
        #expect(CorrectionHeadword.local(doc, offset: 2) == "甲")
        #expect(CorrectionHeadword.local(doc, offset: 7) == "十五")
    }

    @Test func submissionContainsNoFilesOrServerManagedFields() throws {
        let input = try CorrectionService.request(correction())
        #expect(input.httpMethod == "POST")
        #expect(input.url?.absoluteString == "https://weimo.ink/kxzd-dataset/__app/corrections")
        let bytes = try #require(input.httpBody)
        let fields = try #require(try JSONSerialization.jsonObject(with: bytes) as? [String: Any])
        #expect(Set(fields.keys) == Set(["pageId", "page", "range", "selectedText", "markedCellIds", "markedSpans", "location"]))
    }

    @Test func submittedRecordCannotBeResubmitted() throws {
        var record = try correction()
        record.id = "already-public"
        #expect((try? CorrectionService.request(record)) == nil)
        #expect(record.link?.correction == record.id)
    }

    @Test func listRequiresV7AndUTF16() throws {
        var record = try correction()
        record.id = "a"
        let row = String(decoding: try JSONEncoder().encode(record), as: UTF8.self)
        let payload = "{\"schemaVersion\":\"kxzd-correction-record/v7\",\"rangeEncoding\":\"utf-16-half-open\",\"records\":[\(row)]}"
        #expect(try CorrectionService.decode(Data(payload.utf8)).count == 1)
        for invalid in [payload.replacingOccurrences(of: "v7", with: "v6"),
                        payload.replacingOccurrences(of: "utf-16", with: "utf-8"),
                        payload.replacingOccurrences(of: "kwyd-00312", with: "kwyd-00313")] {
            #expect((try? CorrectionService.decode(Data(invalid.utf8))) == nil)
        }
    }

    @Test func correctionsFilterAndSortByResolutionTime() throws {
        var a = try correction()
        a.id = "a"; a.status = "resolved"; a.resolvedAt = "2026-12-28"
        var b = try correction()
        b.id = "b"; b.status = "unresolved"; b.submittedAt = "2026-12-26"
        let ordered = CorrectionRecord.visible([b, a], query: "甲", status: "", byTime: true, descending: true)
        #expect(ordered.compactMap(\.id) == ["a", "b"])
        let pending = CorrectionRecord.visible([a, b], query: "𠀤", status: "unresolved", byTime: false, descending: false)
        #expect(pending.compactMap(\.id) == ["b"])
    }

    @Test @MainActor func sharingFollowsTheDisplayedPageAndCurrentSelection() throws {
        let session = SelectionController(document: try document())
        #expect(session.sharingURL(for: nil) == nil)
        #expect(session.sharingURL(for: 312) == nil)
        session.pageNumber = 312
        #expect(session.sharingURL(for: 312) == ReaderLink(page: 312).url)
        let record = try correction()
        let target = try #require(record.link?.target)
        try #require(session.locate(target))
        let url = try #require(session.sharingURL(for: 312))
        #expect(ReaderLink(url: url)?.target == target)
        #expect(session.sharingURL(for: 313) == nil)
        session.clear()
        #expect(session.sharingURL(for: 312) == ReaderLink(page: 312).url)
    }

    @Test @MainActor func recordsCanReturnToTheSameDetailAfterLocatingTheOriginal() throws {
        var record = try correction()
        record.id = "abc"
        let list = CorrectionList()
        list.records = [record]
        list.show("abc")
        let link = try #require(list.selected?.link)
        list.hide()
        #expect(!list.showing && list.selected == nil)
        list.show(link.correction)
        #expect(list.selected?.id == "abc" && list.pendingID == nil)
        #expect(list.showing && list.selected?.link == link)
    }

    @Test @MainActor func correctionAndWebLinkUseSameRange() throws {
        let record = try correction()
        let session = SelectionController(document: try document())
        let target = try #require(record.link?.target)
        #expect(session.locate(target))
        #expect(session.link(page: 312).target == target)
        var forwarded: ReaderSelection?
        session.onProofread = { forwarded = $0 }
        session.proofread()
        #expect(forwarded == record.range.selection)
    }

    @Test func correctionSingleColumnCropsTightlyAndKeepsWholeLigatures() throws {
        let doc = try document()
        let layout = try #require(doc.layout)
        let b = try #require(doc.selectionIndex["b"])
        let c = try #require(doc.selectionIndex["c"])
        let d = try #require(doc.selectionIndex["d"])
        let size = CGSize(width: 100, height: 160)
        let crop = CorrectionCrop(cells: [b, c], layout: layout, scanSize: size)
        #expect(!crop.crossesColumns)
        #expect(crop.replicaBounds == b.replicaBox.union(c.replicaBox).integral)
        #expect(crop.scanBounds == CGRect(x: 70, y: 50, width: 20, height: 40))
        #expect(crop.opacity(of: "c") == 1 && crop.opacity(of: "d") == 0)
        let ligature = CorrectionCrop(cells: [d], layout: layout, scanSize: size)
        #expect(!ligature.crossesColumns && ligature.replicaBounds == d.replicaBox.integral)
    }

    @Test func correctionDistinguishesLargeAndSmallColumnsAtTheSameX() throws {
        let raw = fixture.replacingOccurrences(of: "[15,2,16,3]", with: "[14,2,15,3]")
            .replacingOccurrences(of: "[15,3,16,4]", with: "[14,3,15,4]")
        let doc = try document(raw)
        let layout = try #require(doc.layout)
        let cells = doc.selectionIndex.cells.filter { $0.id != "d" }
        let crop = CorrectionCrop(cells: cells, layout: layout, scanSize: CGSize(width: 100, height: 160))
        #expect(crop.crossesColumns)
        #expect(crop.opacity(of: "a") == 1 && crop.opacity(of: "d") == 0.24)
        #expect(crop.opacity(of: nil) == 0)
        #expect(crop.scanBounds == CGRect(x: 49, y: 9, width: 42, height: 82))
        let marker: [CGFloat] = [240.0 / 255, 150.0 / 255, 150.0 / 255, 1]
        #expect(CorrectionPalette.marker.components == marker && CorrectionPalette.lineWidth == 3)
    }

    @Test func correctionSplitsTitlesWithoutDrawingACrossbarAtTheSelectionEdge() throws {
        let doc = try document()
        let base = try #require(doc.layout)
        let title = PageLayout.Title(box: CGRect(x: 15, y: 2, width: 1, height: 2), edges: [.top])
        let layout = PageLayout(columns: base.columns, titles: [title], register: base.register, spineLeft: base.spineLeft)
        let c = try #require(doc.selectionIndex["c"])
        let d = try #require(doc.selectionIndex["d"])
        let crop = CorrectionCrop(cells: [c, d], layout: layout, scanSize: CGSize(width: 100, height: 160))
        #expect(crop.titles.count == 1 && crop.surroundingTitles.count == 1)
        let top = CGPoint(x: c.replicaBox.midX, y: c.replicaBox.minY)
        let bottom = CGPoint(x: c.replicaBox.midX, y: c.replicaBox.maxY)
        let active = crop.titles.outline.strokedPath(StrokeStyle(lineWidth: 2))
        let dim = crop.surroundingTitles.outline.strokedPath(StrokeStyle(lineWidth: 2))
        #expect(!active.contains(top) && !dim.contains(top))
        #expect(active.contains(bottom))
    }

    @Test func correctionUsesNormalInkAndFadedContextWithoutYellowInBothThemes() throws {
        let doc = try document()
        let layout = try #require(doc.layout)
        let page = ReplicaPage(layout: layout, fonts: BookFonts(large: nil, small: nil))
        let a = try #require(doc.selectionIndex["a"])
        let c = try #require(doc.selectionIndex["c"])
        let d = try #require(doc.selectionIndex["d"])
        let crop = CorrectionCrop(cells: [c, d], layout: layout, scanSize: CGSize(width: 100, height: 160))
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        for scheme in [ColorScheme.light, .dark] {
            for cell in [a, d] {
                let box = cell.replicaBox
                let width = Int(box.width), height = Int(box.height)
                let context = try #require(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                    bytesPerRow: width * 4, space: space, bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue |
                    CGImageAlphaInfo.premultipliedLast.rawValue))
                page.draw(in: context, transform: CGAffineTransform(translationX: -box.minX, y: -box.minY),
                          colorScheme: scheme, crop: crop)
                context.flush()
                let bytes = try #require(context.data?.assumingMemoryBound(to: UInt8.self))
                var contrast = 0, yellow = 0
                for i in stride(from: 0, to: width * height * 4, by: 4) {
                    let red = Int(bytes[i])
                    contrast = max(contrast, scheme == .dark ? red - 23 : 253 - red)
                    if red == 255 && bytes[i + 1] == 223 && bytes[i + 2] == 120 { yellow += 1 }
                }
                #expect(yellow == 0)
                if cell.id == d.id { #expect(contrast > 150) }
                else { #expect((35...75).contains(contrast)) }
            }
        }
    }

    @Test func hitsUseScanPolygonAndHalfOpenGridEdges() throws {
        let index = try document().selectionIndex
        #expect(index.cells.map(\.id) == ["a", "b", "c", "d"])
        #expect(index.hit(CGPoint(x: 51, y: 11), on: .scan) == nil)
        #expect(index.hit(CGPoint(x: 56, y: 11), on: .scan)?.id == "a")
        #expect(index.hit(CGPoint(x: 80, y: 50), on: .scan) == nil)
        #expect(index.hit(CGPoint(x: 80, y: 70), on: .scan)?.id == "c")
        #expect(index.hit(CGPoint(x: 90, y: 70), on: .scan) == nil)
        for cell in index.cells {
            let box = cell.replicaBox
            let hit = index.hit(CGPoint(x: box.midX, y: box.midY), on: .replica)
            #expect(hit?.id == (cell.empty ? nil : cell.id))
        }
    }

    @Test func reverseDragUsesReadingOrderAndIncludesInteriorSpaces() throws {
        let doc = try document()
        let index = doc.selectionIndex
        let transcript = try #require(doc.transcript)
        let a = try #require(index["a"])
        let d = try #require(index["d"])
        let forward = ReaderSelection.between(a.range, d.range)
        let reverse = ReaderSelection.between(d.range, a.range)
        #expect(forward.range == reverse.range)
        #expect(!forward.backward && reverse.backward)
        #expect(index.anchor(for: reverse, in: transcript.text)?.id == "d")
        #expect(index.anchor(for: forward, in: transcript.text)?.id == "a")
        #expect(transcript.selectedText(reverse) == "甲\n 𠀤\n\n十五")
        let drawing = SelectionProjection(reverse, index: index, text: transcript.text)
        #expect(drawing.scan.path.contains(CGPoint(x: 78, y: 60)))
        #expect(drawing.scan.head == a.scanBox)
        #expect(drawing.replica.head == a.replicaBox)
        #expect(doc.annotations.layers[.smallGlyph]?.count == 1)
        let gap = try #require(index["b"]?.replicaBox)
        #expect(drawing.replica.path.contains(CGPoint(x: gap.midX, y: gap.midY)))
    }

    @Test func scanHighlightUsesDesktopFillAndFixedBrownBorder() {
        let fill: [CGFloat] = [1, 237.0 / 255, 39.0 / 255, 0.45]
        let border: [CGFloat] = [113.0 / 255, 54.0 / 255, 5.0 / 255, 1]
        #expect(SelectionPalette.scanFill.components == fill)
        #expect(SelectionPalette.scanBorder.components == border)
        #expect(SelectionPalette.scanLineWidth == 1.8)
    }

    @Test func replicaRendersBothLigatureGlyphsOverSolidYellow() throws {
        try checkLigatureColors(.light)
        try checkLigatureColors(.dark)
    }

    private func checkLigatureColors(_ scheme: ColorScheme) throws {
        let doc = try document()
        let text = try #require(doc.transcript)
        let layout = try #require(doc.layout)
        let replica = ReplicaPage(layout: layout, fonts: BookFonts(large: nil, small: nil))
        let cell = try #require(doc.selectionIndex["d"])
        let selection = ReaderSelection(range: NSRange(location: cell.range.location + 1, length: 1))
        let drawing = SelectionProjection(selection, index: doc.selectionIndex, text: text.text)
        #expect(drawing.replicaIDs == ["d"])
        let box = cell.replicaBox
        let width = Int(box.width), height = Int(box.height)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
            space: space, bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        replica.draw(in: context, transform: CGAffineTransform(translationX: -box.minX, y: -box.minY),
                     colorScheme: scheme, selection: drawing)
        context.flush()
        let bytes = try #require(context.data?.assumingMemoryBound(to: UInt8.self))
        for half in 0...1 {
            var paper = 0, ink = 0
            for y in (height * half / 2)..<(height * (half + 1) / 2) {
                for x in 0..<width {
                    let i = 4 * (y * width + x)
                    let rgb = (bytes[i], bytes[i + 1], bytes[i + 2])
                    if rgb == (255, 223, 120) { paper += 1 }
                    if rgb == (38, 25, 0) { ink += 1 }
                }
            }
            #expect(paper > 0 && ink > 0)
        }
    }

    @Test func partialLigatureProjectsToOneCellButCopiesOneCharacter() throws {
        let doc = try document()
        let transcript = try #require(doc.transcript)
        let index = doc.selectionIndex
        let cell = try #require(index["d"])
        let part = ReaderSelection(range: NSRange(location: cell.range.location + 1, length: 1))
        #expect(index.selected(part, in: transcript.text).map(\.id) == ["d"])
        #expect(transcript.selectedText(part) == "五")
        #expect(transcript.selectedText(part, continuous: true) == "五")
        #expect(transcript.selectedText(ReaderSelection(range: cell.range)) == "十五")
    }

    @Test func caretProjectsCompleteCharactersButNeverBlankLines() throws {
        let doc = try document()
        let transcript = try #require(doc.transcript)
        func ids(_ head: Int) -> [String] {
            let caret = ReaderSelection(range: NSRange(location: head, length: 0))
            return doc.selectionIndex.selected(caret, in: transcript.text).map(\.id)
        }
        #expect(ids(0) == ["a"])
        #expect(ids(1) == ["a"])
        #expect(ids(5) == ["c"])
        #expect(ids(6).isEmpty)
        #expect(ids(7) == ["d"])
        #expect(ids(9) == ["d"])
        #expect(ids(10).isEmpty)
    }

    @Test func locateVerifiesGlyphCellAndExpectedText() throws {
        let doc = try document()
        let index = doc.selectionIndex
        let text = try #require(doc.transcript)
        let byID = try #require(index.resolve(.cell("c"), transcript: text))
        #expect(index.resolve(.glyph("C"), transcript: text) == byID)
        #expect(index.resolve(.text(byID, expected: "𠀤"), transcript: text) == byID)
        #expect(index.resolve(.text(byID, expected: "并"), transcript: text) == nil)
        #expect(index.resolve(.glyph("missing"), transcript: text) == nil)
        #expect(index.resolve(.cell("b"), transcript: text) == nil)
    }

    @Test func textAndReplicaSurviveMissingScanCoordinates() throws {
        let doc = try document(fixture.replacingOccurrences(of: #""id":"C""#, with:
            #""geometry_status":{"cell":"unannotated"},"id":"C""#))
        let index = doc.selectionIndex
        let cell = try #require(index["c"])
        let body = try #require(doc.transcript)
        let selection = ReaderSelection(range: cell.range)
        let drawing = SelectionProjection(selection, index: index, text: body.text)
        #expect(drawing.scan.path.isEmpty)
        #expect(!drawing.replica.path.isEmpty)
        #expect(body.selectedText(selection) == "𠀤")
        #expect(index.hit(CGPoint(x: 75, y: 80), on: .scan) == nil)
    }

    @Test func brokenReadOrderDisablesMappingAndKeepsRawText() throws {
        let doc = try document(fixture.replacingOccurrences(of: #""A","C","D""#, with: #""A","A","D""#))
        #expect(doc.selectionIndex.cells.isEmpty)
        #expect(doc.transcript?.text == "甲 𠀤\n十五")
        #expect(doc.annotations.layers[.largeGlyph]?.count == 2)
    }

    @Test func scanDragStaysPanUnlessDoubleClickedOrExtended() throws {
        let index = try document().selectionIndex
        let a = try #require(index["a"])
        let d = try #require(index["d"])
        func begin(_ side: SelectionPaper, _ clicks: Int = 1, option: Bool = false,
                   shift: Bool = false, blank: Bool = false) -> PaperGesture {
            PaperGesture.begin(on: side, hit: blank ? nil : a, clicks: clicks, option: option, shift: shift, anchor: d)
        }
        let caret = ReaderSelection(range: NSRange(location: 1, length: 0))
        #expect(begin(.scan) == .pendingClick(caret))
        #expect(begin(.replica) == .select(anchor: "a", initial: caret))
        for paper in [SelectionPaper.scan, .replica] {
            #expect(begin(paper, 2) == .select(anchor: "a", initial: ReaderSelection(range: a.range)))
            #expect(begin(paper, shift: true) == .select(anchor: "d", initial: .between(d.range, a.range)))
            #expect(begin(paper, 2, option: true) == .pan)
            #expect(begin(paper, blank: true) == .pendingClick(nil))
        }
    }

    @Test func edgeScrollIsBoundedAndStopsAwayFromEdges() {
        let bounds = CGRect(x: 0, y: 0, width: 600, height: 800)
        #expect(PaperGesture.edgeDelta(at: CGPoint(x: 100, y: 100), in: bounds) == .zero)
        let topRight = PaperGesture.edgeDelta(at: CGPoint(x: 598, y: 4), in: bounds)
        #expect(topRight.x < 0 && topRight.y > 0)
        #expect(PaperGesture.edgeDelta(at: CGPoint(x: -1000, y: 2000), in: bounds) == CGPoint(x: 22, y: -22))
    }

    @Test func locationKeepsZoomAndRevealsTheActiveEnd() throws {
        let doc = try document()
        let view = ScanViewport(page: CGRect(x: 0, y: 0, width: 100, height: 160), bodyFrame: nil,
                                size: CGSize(width: 420, height: 620), safeArea: EdgeInsets(), fullScreen: false)
        let text = try #require(doc.transcript)
        let full = ReaderSelection(range: NSRange(location: 0, length: text.text.utf16.count), backward: true)
        let drawing = SelectionProjection(full, index: doc.selectionIndex, text: text.text).scan
        let start = ScanSettings(zoom: .custom(2.5), progress: CGPoint(x: 0, y: 1))
        let end = view.location(for: drawing, settings: start, centered: false)
            .applying(to: start, alongside: nil, centered: false)
        #expect(start.zoom == end.zoom && start != end)
        let active = drawing.head.applying(view.annotationTransform(in: view.rect(for: end)))
        #expect(active.minY >= 3.999 && active.maxX <= 408.001)
        #expect(view.location(for: drawing, settings: end, centered: false)
            .applying(to: end, alongside: nil, centered: false) == end)
        let fit = ScanSettings()
        #expect(view.location(for: drawing, settings: fit, centered: true)
            .applying(to: fit, alongside: nil, centered: true) == fit)
        // 300% 时这个字格比视口还宽，只能优先居中，不能为了容纳它缩小整页。
        let oversized = ScanSettings(zoom: .custom(3), progress: .zero)
        let located = view.location(for: drawing, settings: oversized, centered: true)
            .applying(to: oversized, alongside: nil, centered: true)
        let large = drawing.head.applying(view.annotationTransform(in: view.rect(for: located)))
        #expect(abs(large.midX - 210) < 0.001 && located.zoom == oversized.zoom)
    }

    @Test func bothPapersUseOverlappingVisibleRanges() {
        let left = SelectionLocation.Axis(origin: 0, limit: 0, length: 100,
                                          start: 80, end: 110, minimum: 0, maximum: 60)
        let right = SelectionLocation.Axis(origin: 0, limit: 0, length: 100,
                                           start: 70, end: 100, minimum: 0, maximum: 40)
        #expect(left.position(with: right, centered: false) == 0.6)
        #expect(left.position(with: right, centered: true) == 0.65)
        #expect(right.position(with: left, centered: false) == 0.6)
    }

    @Test @MainActor func sessionsIsolateWindowsAndDeferRevealDuringDrag() throws {
        let doc = try document()
        let first = SelectionController(document: doc)
        let second = SelectionController(document: doc)
        let range = try #require(doc.selectionIndex["a"]?.range)
        first.set(ReaderSelection(range: range), from: .replica, dragging: true)
        #expect(first.reveal == nil && first.canCopy)
        #expect(second.value == nil)
        first.set(first.value, from: .replica)
        #expect(first.reveal?.source == .replica)
        first.locate()
        #expect(first.reveal?.centered == true)
        #expect(first.locate(.glyph("D")))
        first.clear()
        #expect(first.value == nil && first.projection.replica.path.isEmpty && first.reveal == nil)
        second.selectAll()
        #expect(second.value?.range.length == doc.transcript?.text.utf16.count)
        #expect(!first.canCopy)
    }

    @MainActor private func paperMenu(
        _ session: SelectionController, choose: @escaping (ScanZoom) -> Void = { _ in }
    ) -> NSMenu {
        let actions = ScanZoomActions(selected: .page, ratio: 1, hasFrame: true, choose: choose)
        return NSHostingMenu(rootView: ReaderContextMenu(selection: session) {
            ScanZoomMenu(actions: actions, placement: .context)
        })
    }

    @Test @MainActor func paperMenuUsesZoomForMissingTextAndCarets() throws {
        let session = SelectionController(document: try document())
        let titles = ["放大", "缩小", "", "适合整页", "适合版框", "实际尺寸"]
        #expect(paperMenu(SelectionController()).items.map(\.title) == titles)
        #expect(paperMenu(session).items.map(\.title) == titles)
        session.set(ReaderSelection(range: NSRange(location: 1, length: 0)))
        var zoom: ScanZoom?
        let menu = paperMenu(session) { zoom = $0 }
        try #require(menu.items.map(\.title) == titles)
        menu.performActionForItem(at: 4)
        #expect(zoom == .frame)
        #expect(session.value?.caret == true)
    }

    @Test @MainActor func selectedMenuTargetsTheOriginalRangeAndWindow() throws {
        let doc = try document()
        let session = SelectionController(document: doc)
        let other = SelectionController(document: doc)
        var query: String?
        var correction: ReaderSelection?
        session.onSearch = { query = $0 }
        session.onProofread = { correction = $0 }
        session.pageNumber = 312
        let range = ReaderSelection(range: NSRange(location: 3, length: 6), backward: true)
        session.set(range, from: .replica)
        let menu = paperMenu(session)
        try #require(menu.items.map(\.title) == ["复制", "搜索所选文字", "", "提交勘误…"])
        #expect(menu.items[2].isSeparatorItem)
        menu.performActionForItem(at: 1)
        menu.performActionForItem(at: 3)
        #expect(query == "𠀤十五")
        #expect(correction == range && session.value == range)
        #expect(paperMenu(other).items.first?.title == "放大")
        session.clear()
        #expect(paperMenu(session).items.first?.title == "放大")
    }

    @Test @MainActor func selectedMenuOmitsUnavailableCommandsAndEmptyGroups() throws {
        let broken = try document(fixture.replacingOccurrences(of: #""A","C","D""#, with: #""A","A","D""#))
        let raw = SelectionController(document: broken)
        raw.selectAll()
        #expect(paperMenu(raw).items.map(\.title) == ["复制"])
        raw.onSearch = { _ in }
        raw.pageNumber = 312
        raw.onProofread = { _ in }
        #expect(paperMenu(raw).items.map(\.title) == ["复制", "搜索所选文字"])
        #expect(!raw.canJoin)

        let session = SelectionController(document: try document())
        session.onSearch = { _ in }
        session.onProofread = { _ in }
        session.set(ReaderSelection(range: NSRange(location: 1, length: 2)))
        #expect(paperMenu(session).items.map(\.title) == ["复制"])
    }

    @Test @MainActor func continuousCopyOnlyAppearsForDistinctOutputInReadingMenu() throws {
        let session = SelectionController(document: try document())
        session.pageNumber = 312
        func titles() -> [String] {
            NSHostingMenu(rootView: SelectionMenu(selection: session)).items.map(\.title)
        }
        for range in [NSRange(location: 0, length: 0), NSRange(location: 3, length: 2),
                      NSRange(location: 5, length: 2), NSRange(location: 8, length: 1)] {
            session.set(ReaderSelection(range: range))
            #expect(!titles().contains("复制连续正文"))
        }
        let reverse = ReaderSelection(range: NSRange(location: 3, length: 6), backward: true)
        session.set(reverse)
        #expect(titles().prefix(2) == ["复制", "复制连续正文"])
        #expect(!titles().contains("复制阅读链接"))
        #expect(paperMenu(session).items.map(\.title) == ["复制"])
        #expect(session.transcript?.selectedText(reverse) == "𠀤\n\n十五")
        #expect(session.sharingURL(for: 312) == session.link(page: 312).url)
        #expect(session.value == reverse)
    }

    @Test @MainActor func selectedMenuKeepsCorrectionAvailableWithoutSearch() throws {
        let session = SelectionController(document: try document())
        session.onProofread = { _ in }
        session.selectAll()
        #expect(paperMenu(session).items.map(\.title) == ["复制", "", "提交勘误…"])
    }

    @Test @MainActor func textMenuResizesOrUsesTheExactSharedSelection() throws {
        let session = SelectionController(document: try document())
        let view = TranscriptView.TextView(frame: CGRect(x: 0, y: 0, width: 320, height: 420))
        view.string = try #require(session.transcript?.text)
        view.isEditable = false
        view.session = session
        var size: CGFloat = 20
        view.fontSizeBinding = Binding(get: { size }, set: { size = $0 })
        let event = try #require(NSEvent.mouseEvent(with: .rightMouseDown, location: .zero, modifierFlags: [],
                                                   timestamp: 0, windowNumber: 0, context: nil,
                                                   eventNumber: 0, clickCount: 1, pressure: 0))
        let menu = try #require(view.menu(for: event))
        try #require(menu.items.map(\.title) == ["增大字号", "减小字号", "恢复默认字号"])
        menu.performActionForItem(at: 0)
        #expect(size == 22 && session.value == nil)
        session.onSearch = { _ in }
        session.pageNumber = 312
        // 仅选合字「十五」中的「五」，打开菜单不能扩展为整个字格。
        let partial = ReaderSelection(range: NSRange(location: 8, length: 1))
        session.set(partial)
        view.synchronize(session, refreshed: true)
        for _ in 0..<2 {
            let selected = try #require(view.menu(for: event))
            #expect(selected.items.map(\.title) == paperMenu(session).items.map(\.title))
            #expect(view.selectedRange() == partial.range && session.value == partial)
        }
        session.clear()
        view.synchronize(session, refreshed: false)
        #expect(view.menu(for: event)?.items.map(\.title) == menu.items.map(\.title))
    }

    @Test @MainActor func readingMenuRetainsSelectionManagementCommands() throws {
        let session = SelectionController(document: try document())
        session.selectAll()
        let menu = NSHostingMenu(rootView: SelectionMenu(selection: session))
        try #require(menu.items.map(\.title).suffix(4) == ["全选", "", "定位选区", "清除选区"])
        menu.performActionForItem(at: menu.numberOfItems - 2)
        #expect(session.reveal?.centered == true)
        menu.performActionForItem(at: menu.numberOfItems - 1)
        #expect(session.value == nil)
    }

    @Test @MainActor func nativeTextReflectsPaperSelectionWithoutTakingFocus() throws {
        let doc = try document()
        let session = SelectionController(document: doc)
        let text = TranscriptView.TextView(frame: CGRect(x: 0, y: 0, width: 360, height: 480))
        text.isEditable = false
        text.isSelectable = true
        text.string = try #require(doc.transcript?.text)
        text.session = session
        text.delegate = text
        #expect(session.locate(.cell("c")))
        text.synchronize(session, refreshed: true)
        #expect(text.selectedRange() == session.value?.range)
        text.moveLeft(nil)
        #expect(text.selectedRange() == NSRange(location: 3, length: 0))
        session.clear()
        text.synchronize(session, refreshed: false)
        #expect(text.selectedRange().length == 0)
        #expect(text.window == nil)
    }

    @Test @MainActor func textColorsFollowAppearanceWithoutReplacingTheSelection() throws {
        let doc = try document()
        let session = SelectionController(document: doc)
        let view = TranscriptView.TextView(frame: CGRect(x: 0, y: 0, width: 360, height: 480))
        view.string = try #require(doc.transcript?.text)
        view.textColor = TranscriptView.TextView.bodyInk
        let layout = try #require(view.textLayoutManager)
        let content = try #require(layout.textContentManager)
        let dark = try #require(NSAppearance(named: .darkAqua))
        let light = try #require(NSAppearance(named: .aqua))
        func resolved(_ color: NSColor?, in appearance: NSAppearance) -> NSColor? {
            var result: NSColor?
            appearance.performAsCurrentDrawingAppearance { result = color?.usingColorSpace(.sRGB) }
            return result
        }
        func temporary(_ key: NSAttributedString.Key) -> NSColor? {
            var value: NSColor?
            layout.enumerateRenderingAttributes(from: content.documentRange.location, reverse: false) { _, attrs, _ in
                value = attrs[key] as? NSColor
                return false
            }
            return value
        }
        #expect(session.locate(.cell("a")))
        view.synchronize(session, refreshed: true)
        let selected = view.selectedRange()
        for appearance in [dark, light, dark] {
            view.appearance = appearance
            let body = resolved(view.textColor, in: appearance)
            let expected = appearance === dark ? NSColor(cgColor: DarkReaderPalette.text) : resolved(.textColor, in: light)
            #expect(body == expected)
            #expect(view.selectedRange() == selected)
            #expect(temporary(.foregroundColor) == NSColor(cgColor: SelectionPalette.ink))
            #expect(temporary(.backgroundColor) == NSColor(cgColor: SelectionPalette.background))
        }
        session.set(ReaderSelection(range: NSRange(location: 1, length: 0)))
        view.synchronize(session, refreshed: false)
        #expect(resolved(temporary(.foregroundColor), in: dark) == NSColor(cgColor: DarkReaderPalette.caretInk))
        #expect(resolved(temporary(.backgroundColor), in: dark) == NSColor(cgColor: DarkReaderPalette.caretFill))
        session.clear()
        view.synchronize(session, refreshed: false)
        #expect(temporary(.foregroundColor) == nil && temporary(.backgroundColor) == nil)
    }

    @Test @MainActor func linkedTextHighlightIsTemporaryAndClearsWithoutChangingTheText() throws {
        let doc = try document()
        let session = SelectionController(document: doc)
        let view = TranscriptView.TextView(frame: CGRect(x: 0, y: 0, width: 360, height: 480))
        let body = try #require(doc.transcript?.text)
        view.string = body
        view.isEditable = false
        view.isSelectable = true
        let layout = try #require(view.textLayoutManager)
        let content = try #require(layout.textContentManager)
        func background() -> NSColor? {
            var color: NSColor?
            layout.enumerateRenderingAttributes(from: content.documentRange.location, reverse: false) { _, attrs, _ in
                color = attrs[.backgroundColor] as? NSColor
                return false
            }
            return color
        }
        #expect(session.locate(.cell("a")))
        view.synchronize(session, refreshed: true)
        #expect(background() == NSColor(srgbRed: 1, green: 223 / 255, blue: 120 / 255, alpha: 1))
        let ink = view.selectedTextAttributes[.foregroundColor] as? NSColor
        #expect(ink == NSColor(srgbRed: 38 / 255, green: 25 / 255, blue: 0, alpha: 1))
        #expect(view.textStorage?.attribute(.backgroundColor, at: 0, effectiveRange: nil) == nil)
        session.clear()
        view.synchronize(session, refreshed: false)
        #expect(background() == nil && view.string == body)
    }

    @Test @MainActor func searchSharesOneActiveSelectionAndMarksAcrossPapersAndText() throws {
        let doc = try document(fixture.replacingOccurrences(of: "十五", with: "甲五"))
        let session = SelectionController(document: doc)
        let body = try #require(doc.transcript?.text)
        let a = try #require(session.index["a"])
        let d = try #require(session.index["d"])
        let target = SearchDestination.single(term: SearchText.compact("甲"), offset: 0)
        #expect(session.locate(.search(target)))
        #expect(session.value?.range == a.range)
        #expect(session.projection.scanMarks.contains(CGPoint(x: d.scanBox.midX, y: d.scanBox.midY)))
        #expect(session.projection.replicaMarks.contains(CGPoint(x: d.replicaBox.midX, y: d.replicaBox.midY)))
        let view = TranscriptView.TextView(frame: CGRect(x: 0, y: 0, width: 320, height: 420))
        view.string = body
        let layout = try #require(view.textLayoutManager)
        let content = try #require(layout.textContentManager)
        func fill(at offset: Int) throws -> NSColor? {
            let start = try #require(content.location(content.documentRange.location, offsetBy: offset))
            var color: NSColor?
            layout.enumerateRenderingAttributes(from: start, reverse: false) { _, attrs, _ in
                color = attrs[.backgroundColor] as? NSColor
                return false
            }
            return color
        }
        view.synchronize(session, refreshed: true)
        #expect(try fill(at: d.range.location) == NSColor(cgColor: SelectionPalette.mark))
        let next = try #require(session.mark(at: d))
        #expect(next.range.length == 1 && d.range.length == 2)
        session.set(next, from: .scan)
        view.synchronize(session, refreshed: false)
        #expect(view.selectedRange() == next.range)
        #expect(try fill(at: d.range.location) == NSColor(cgColor: SelectionPalette.background))
        #expect(try fill(at: a.range.location) == NSColor(cgColor: SelectionPalette.mark))
        #expect(session.projection.replicaIDs == ["d"] && session.projection.textMarks == [a.range])
        #expect(session.searchQuery == "甲")
        session.selectAll()
        view.synchronize(session, refreshed: false)
        #expect(session.projection.textMarks.isEmpty && session.projection.scanMarks.isEmpty)
        var searched: String?
        session.onSearch = { searched = $0 }
        session.searchSelection()
        #expect(searched == "甲 𠀤甲五")
        session.clear()
        view.synchronize(session, refreshed: false)
        #expect(try fill(at: a.range.location) == nil)
        #expect(view.string == body && session.searchQuery == nil)
    }

    @Test @MainActor func scanHighlightsShareTheSameScaleAndTranslation() throws {
        let box = CGRect(x: 8, y: 8, width: 12, height: 12)
        var drawing = SelectionProjection.Drawing()
        drawing.path = Path(box.offsetBy(dx: 20, dy: 0))
        let overlay = ScanSelectionOverlay(
            drawing: drawing, marks: Path(box),
            transform: CGAffineTransform(a: 2, b: 0, c: 0, d: 2, tx: 10, ty: 8)
        )
        let renderer = ImageRenderer(content: overlay.frame(width: 100, height: 100))
        renderer.scale = 1
        let image = try #require(renderer.cgImage)
        let bitmap = NSBitmapImageRep(cgImage: image)
        func alpha(_ x: Int, _ y: Int) -> CGFloat {
            bitmap.colorAt(x: x, y: y)?.alphaComponent ?? -1
        }
        #expect(alpha(14, 14) == 0)
        #expect(abs(alpha(38, 36) - SelectionPalette.scanMark.alpha) < 0.01)
        #expect(abs(alpha(78, 36) - SelectionPalette.scanFill.alpha) < 0.01)
    }

    @Test @MainActor func searchUsesTheFirstCellForRevealAndRejectsStaleOffsets() throws {
        let doc = try document()
        let session = SelectionController(document: doc)
        let term = SearchText.compact("甲𠀤")
        #expect(session.locate(.search(SearchDestination.single(term: term, offset: 0))))
        #expect(session.projection.scan.head == session.index["a"]?.scanBox)
        #expect(session.projection.replica.head == session.index["a"]?.replicaBox)
        #expect(session.searchQuery == "甲 𠀤")
        let before = session.value
        let bad = SearchDestination.single(term: term, offset: 1)
        #expect(!session.locate(.search(bad)) && session.value == before)
    }

    @Test @MainActor func pairedPapersHitTheSameCellAtTheirNewPositions() throws {
        let session = SelectionController(document: try document())
        let cell = try #require(session.index["d"])
        let bounds = CGRect(x: 0, y: 0, width: 800, height: 500)
        let window = NSWindow(contentRect: bounds, styleMask: .borderless, backing: .buffered, defer: true)
        let input = ScanInteraction.InputView(frame: bounds)
        window.contentView?.addSubview(input)
        func viewport(_ page: CGRect) -> ScanViewport {
            ScanViewport(page: page, bodyFrame: nil, size: bounds.size, safeArea: EdgeInsets(), fullScreen: true)
        }
        let settings = ScanSettings()
        let pair = ScanViewport.facingPages(
            scan: viewport(CGRect(x: 0, y: 0, width: 100, height: 160)), replica: viewport(ReplicaPaper.page),
            besideText: false, settings: settings
        )
        for side: SelectionPaper in [.scan, .replica] {
            let view = try #require(side == .scan ? pair.scan : pair.replica)
            let rect = view.rect(for: settings)
            #expect(side == .scan ? rect.midX > bounds.midX : rect.midX < bounds.midX)
            input.interaction = ScanInteraction(
                viewport: view, settings: .constant(settings), side: side, selection: session,
                turn: { _ in }, focusReader: {}
            )
            let box = cell.box(on: side).applying(view.annotationTransform(in: rect))
            let point = input.convert(CGPoint(x: box.midX, y: box.midY), to: nil)
            func click(_ type: NSEvent.EventType) throws -> NSEvent {
                try #require(NSEvent.mouseEvent(with: type, location: point, modifierFlags: [], timestamp: 0,
                                               windowNumber: window.windowNumber, context: nil,
                                               eventNumber: 1, clickCount: 2, pressure: 1))
            }
            session.clear()
            input.mouseDown(with: try click(.leftMouseDown))
            input.mouseUp(with: try click(.leftMouseUp))
            #expect(session.value?.range == cell.range)
            #expect(session.reveal?.source == side)
        }
    }

    @Test @MainActor func nativeMouseEventsDistinguishPanningFromSelection() throws {
        let doc = try document()
        let session = SelectionController(document: doc)
        let bounds = CGRect(x: 0, y: 0, width: 400, height: 500)
        let window = NSWindow(contentRect: bounds, styleMask: .borderless, backing: .buffered, defer: true)
        let input = ScanInteraction.InputView(frame: bounds)
        window.contentView?.addSubview(input)
        let viewport = ScanViewport(page: CGRect(x: 0, y: 0, width: 100, height: 160), bodyFrame: nil,
                                    size: bounds.size, safeArea: EdgeInsets(), fullScreen: true)
        var settings = ScanSettings(zoom: .custom(1.25))
        input.interaction = ScanInteraction(
            viewport: viewport, settings: Binding(get: { settings }, set: { settings = $0 }),
            side: .scan, selection: session, turn: { _ in }, focusReader: {}
        )
        func event(_ kind: NSEvent.EventType, _ id: String, _ clicks: Int) throws -> NSEvent {
            let cell = try #require(session.index[id])
            let box = cell.scanBox.applying(viewport.annotationTransform(in: viewport.rect(for: settings)))
            let point = input.convert(CGPoint(x: box.midX, y: box.midY), to: nil)
            return try #require(NSEvent.mouseEvent(
                with: kind, location: point, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber,
                context: nil, eventNumber: 1, clickCount: clicks, pressure: 1
            ))
        }
        input.mouseDown(with: try event(.leftMouseDown, "c", 2))
        input.mouseDragged(with: try event(.leftMouseDragged, "d", 2))
        input.mouseUp(with: try event(.leftMouseUp, "d", 2))
        let selected = try #require(session.value)
        #expect(doc.transcript?.selectedText(selected) == "𠀤\n\n十五")
        #expect(settings.progress == nil)
        input.mouseDown(with: try event(.leftMouseDown, "d", 1))
        input.mouseDragged(with: try event(.leftMouseDragged, "c", 1))
        input.mouseUp(with: try event(.leftMouseUp, "c", 1))
        #expect(settings.progress != nil && session.value == selected)
        #expect(!window.isVisible)
    }
}

private final class OfflineSubmission: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)) }
    override func stopLoading() {}
}
