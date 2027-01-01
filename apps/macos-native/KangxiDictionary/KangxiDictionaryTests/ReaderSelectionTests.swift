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
