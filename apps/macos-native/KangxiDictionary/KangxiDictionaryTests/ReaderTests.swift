import CoreGraphics
import CoreText
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct ReaderTests {
    // 声明顺序与读序相反。右列含抬头、圈字、半格短注和空位，左列含合字。
    private let fixture = #"""
    {
      "schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
      "source":{"source_page":316},"page_id":"kwyd-00316",
      "image":{"width":200,"height":400,"sha256":"abc",
               "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
      "page_layout":{"grid_profile":"kangxi-wuyingdian-v1"},
      "layout_detection":{"fish_tail_column":{"side":"left","source_register":"{子集上 一部 二 三畫 十二}"}},
      "columns":[
        {"id":"L","class":"body-column","grid_bbox":[12,0,14,24],"order":1},
        {"id":"R","class":"body-column","grid_bbox":[14,0,16,24],"order":0,"bbox_xyxy":[153,50,170,350]}
      ],
      "cells":[
        {"id":"l","column_id":"L","empty":false,"glyph_id":"a","grid_bbox":[12,0,14,2]},
        {"id":"g","column_id":"R","empty":true,"grid_bbox":[14.5,3,15.5,4]},
        {"id":"s","column_id":"R","empty":false,"glyph_id":"b","grid_bbox":[14.5,2,15.5,3]},
        {"id":"r","column_id":"R","empty":false,"glyph_id":"c","grid_bbox":[14,0,16,2]},
        {"id":"u","column_id":"R","empty":false,"glyph_id":"d","grid_bbox":[14,-2,16,0]}
      ],
      "glyphs":[
        {"id":"a","cell_id":"l","column_id":"L","text":"上下","ligature":true,"size_class":"large"},
        {"id":"b","cell_id":"s","column_id":"R","text":"\udb80\udc00","size_class":"small"},
        {"id":"c","cell_id":"r","column_id":"R","text":"𠀀","size_class":"large"},
        {"id":"d","cell_id":"u","column_id":"R","text":"天","size_class":"large"}
      ],
      "marks":[
        {"class":"circle","target_glyph_ids":["c"]},
        {"class":"book-title-box","grid_bbox":[14.5,2,15.5,3],"open_edges":["top","bottom"]}
      ],
      "reading_order":["d","c","b","a"],
      "transcription":"天，𠀀\udb80\udc00 \r\n上下。"
    }
    """#

    private func decode(_ body: String? = nil) throws -> PageDocument {
        try #require(AnnotationDecoder.decodePage(
            Data((body ?? fixture).utf8), page: 316, pageID: "kwyd-00316", scan: nil
        ))
    }

    @Test func gridBuildsRightToLeftColumnsAndPreservesHalfCells() throws {
        let layout = try #require(try decode().layout)
        #expect(layout.columns.map(\.id) == ["R", "L"])
        let first = try #require(layout.columns.first)
        #expect(first.cells.map(\.id) == ["u", "r", "s", "g"])
        #expect(first.cells.first?.raised == true)
        #expect(first.runs == [CGRect(x: 14.5, y: 2, width: 1, height: 2)])
        #expect(layout.columns.last?.cells.first?.ligature == true)
        #expect(layout.titles.first?.edges == [.top, .bottom])
    }

    @Test func transcriptUsesUTF16AndKeepsGapsAndLigatures() throws {
        let value = try #require(try decode().transcript)
        #expect(value.text == "天𠀀\n\u{F0000} \n\n上下")
        #expect(value.ranges["u"] == NSRange(location: 0, length: 1))
        #expect(value.ranges["r"] == NSRange(location: 1, length: 2))
        #expect(value.ranges["s"] == NSRange(location: 4, length: 2))
        #expect(value.ranges["g"] == NSRange(location: 6, length: 1))
        #expect(value.ranges["l"] == NSRange(location: 9, length: 2))
    }

    @Test func brokenReadOrderPreservesRawTranscriptionWithoutGuessingPositions() throws {
        let doc = try decode(fixture.replacingOccurrences(of: #""d","c""#, with: #""c","d""#))
        let value = try #require(doc.transcript)
        #expect(value.text == "天，𠀀\u{F0000} \n上下。")
        #expect(value.ranges.isEmpty)
        #expect(doc.layout != nil)
    }

    @Test func badGridOrReferencesDoNotSuppressScanOrTranscription() throws {
        for (original, invalid) in [
            ("kangxi-wuyingdian-v1", "unknown"),
            ("[14.5,2,15.5,3]", "[14.2,2,15.2,3]"),
            ("[14,-2,16,0]", "[14,-3,16,-1]"),
            ("[12,0,14,2]", "[13,0,15,2]"),
            ("[14.5,3,15.5,4]", "[15,2,16,3]"),
            (#""glyph_id":"a""#, #""glyph_id":"c""#),
            (#""id":"g""#, #""id":"s""#)
        ] {
            let doc = try decode(fixture.replacingOccurrences(of: original, with: invalid))
            #expect(doc.layout == nil)
            #expect(doc.transcript?.text.contains("上下") == true)
            #expect(doc.annotations.layers[.body]?.count == 1)
        }
    }

    @Test func missingTextStillAllowsTypesettingWithoutScanMetadata() throws {
        let doc = try decode(fixture.replacingOccurrences(of: "transcription", with: "missing"))
        #expect(doc.layout != nil)
        #expect(doc.transcript == nil)
        let wrong = CollectionManifest.Page.Scan(path: "page.jpg", width: 200, height: 400, sha256: "def")
        #expect(AnnotationDecoder.decodePage(
            Data(fixture.utf8), page: 316, pageID: "kwyd-00316", scan: wrong
        ) == nil)
    }

    @Test func registerAndSpineMirrorWithoutMirroringTheCharacters() throws {
        let layout = try #require(try decode().layout)
        let other = try decode(fixture.replacingOccurrences(of: #""side":"left""#, with: #""side":"right""#))
        let left = ReplicaPaper(layout: layout)
        let right = ReplicaPaper(layout: try #require(other.layout))
        #expect(left.spineLeft && !right.spineLeft)
        #expect(abs(left.inner.minX + right.inner.maxX - ReplicaPaper.page.width) < 0.001)
        #expect(abs(right.spine.maxX - ReplicaPaper.page.maxX) < 0.001)
        #expect(left.focus.minY < left.inner.minY)
        #expect(layout.register.volume == "子集上")
        #expect(layout.register.radical == "一部")
        #expect(layout.register.strokes == "二 三畫")
        #expect(layout.register.leaf == "十二")
        #expect(PageRegister("{補遺總目 一}").radical.isEmpty)
        #expect(PageRegister(nil).leaf.isEmpty)
    }

    @Test func replicaReusesSevenLayersAndNeverOverwritesOriginalPaths() throws {
        let doc = try decode()
        let layout = try #require(doc.layout)
        let sheet = ReplicaPaper(layout: layout)
        let annotations = sheet.outlines(for: layout)
        let counts = annotations.layers.mapValues(\.count)
        #expect(counts == [.frame: 1, .body: 2, .small: 1, .largeGlyph: 2,
                           .smallGlyph: 1, .bookTitle: 1, .circledGlyph: 1])
        let box = sheet.project(CGRect(x: 14.5, y: 2, width: 1, height: 1))
        #expect(annotations.layers[.smallGlyph]?.outline.contains(CGPoint(x: box.midX, y: box.midY)) == true)
        let panel = try #require(ScanAnnotations.combining(doc.annotations, annotations))
        #expect(panel.layers.count == 7)
        #expect(panel.layers[.body]?.count == 1)
        #expect(doc.annotations.layers.count == 1)
    }

    @Test func fontsPreferTheirOwnSizesThenFallBackWithoutInstallation() {
        let a = CTFontCreateWithName("Helvetica" as CFString, 1, nil)
        let b = CTFontCreateWithName("Times-Roman" as CFString, 1, nil)
        let both = BookFonts(large: a, small: b)
        #expect(both.complete)
        #expect(both.resolve("A", large: true).font === a)
        #expect(both.resolve("A", large: false).font === b)
        let missing = BookFonts(large: nil, small: b)
        #expect(!missing.complete)
        #expect(missing.resolve("A", large: true).font === b)
        let legacy = BookFonts(large: a, small: nil, planes: [0: b, 2: a, 15: a])
        #expect(legacy.complete)
        #expect(legacy.resolve("A", large: false).font === b)
        let system = BookFonts(large: nil, small: nil)
        #expect(system.resolve("A", large: false).glyph != 0)
    }

    @Test func preparedPageStacksLigaturesAndKeepsUTF16FontRuns() throws {
        let doc = try decode()
        let page = PreparedPage(document: doc, fonts: BookFonts(large: nil, small: nil))
        let replica = try #require(page.replica)
        #expect(replica.rings.count == 1)
        let cell = replica.paper.project(CGRect(x: 12, y: 0, width: 2, height: 2))
        let stacked = replica.letters.filter { cell.contains($0.center) }
        #expect(stacked.count == 2)
        #expect(stacked.first?.center.x == stacked.last?.center.x)
        #expect(stacked.allSatisfy { $0.height < cell.height / 2 })
        let str = try #require(doc.transcript?.text)
        let styled = page.runs.map { (str as NSString).substring(with: $0.range) }.joined()
        #expect(styled == "天𠀀\u{F0000}上下")
    }

    @Test func darkPaperAndCircledSelectionUseDesktopColors() throws {
        let doc = try decode()
        let replica = ReplicaPage(layout: try #require(doc.layout), fonts: BookFonts(large: nil, small: nil))
        let ring = try #require(replica.rings.first)
        let text = try #require(doc.transcript)
        let range = try #require(text.ranges["r"])
        let selection = SelectionProjection(ReaderSelection(range: range), index: doc.selectionIndex, text: text.text)
        let space = try #require(CGColorSpace(name: CGColorSpace.sRGB))
        let context = try #require(CGContext(
            data: nil, width: 8, height: 8, bitsPerComponent: 8, bytesPerRow: 32,
            space: space, bitmapInfo: CGBitmapInfo.byteOrder32Big.rawValue | CGImageAlphaInfo.premultipliedLast.rawValue
        ))
        // 只取圆圈左端的横截面，避开字形和字格边界，避免依赖当前系统字体。
        context.setShouldAntialias(false)
        let transform = CGAffineTransform(translationX: 4 - ring.rect.minX, y: 4 - ring.rect.midY)
        func colors(_ drawing: SelectionProjection) throws -> Set<Int> {
            replica.draw(in: context, transform: transform, colorScheme: .dark, selection: drawing)
            context.flush()
            let bytes = try #require(context.data?.assumingMemoryBound(to: UInt8.self))
            var result: Set<Int> = []
            for x in 0..<8 {
                let i = 4 * 32 + x * 4
                result.insert(Int(bytes[i]) << 16 | Int(bytes[i + 1]) << 8 | Int(bytes[i + 2]))
            }
            return result
        }
        let plain = try colors(SelectionProjection())
        let selected = try colors(selection)
        #expect(plain == [0x171717, 0xddd5c3])
        #expect(selected == [0xffdf78, 0x261900])
    }

    @Test func narrowComparisonRestoresThePreferredRatioAndMode() {
        for mode in [ReaderMode.compareReplica, .compareText] {
            let preferences = ReaderPreferences(mode: mode, split: 0.65)
            let narrow = ReaderPanes(width: 640, preferences: preferences)
            #expect(!narrow.divided && narrow.mode == (mode.includesText ? .text : .replica))
            let wide = ReaderPanes(width: 1201, preferences: preferences)
            #expect(wide.mode == mode && wide.left == 780 && wide.right == 420)
            #expect(ReaderPanes(width: 641, preferences: preferences).left == 320)
            #expect(ReaderPanes(width: 1001, preferences: preferences, translation: 500).right == 320)
            #expect(ReaderPanes(width: 2001, preferences: preferences, translation: -2000).ratio == 0.25)
        }
        #expect(!ReaderPanes(width: 1500, preferences: ReaderPreferences(mode: .text)).divided)
    }

    @Test func panningEitherPaperUsesTheSameRelativeEdgesAndZoom() {
        let scan = ScanViewport(
            page: CGRect(x: 0, y: 0, width: 1550, height: 3050), bodyFrame: nil,
            size: CGSize(width: 520, height: 650), safeArea: EdgeInsets(), fullScreen: true, trailingControls: 0
        )
        let replica = ScanViewport(page: ReplicaPaper.page, bodyFrame: nil,
                                   size: CGSize(width: 420, height: 650), safeArea: EdgeInsets(), fullScreen: true)
        let state = scan.magnify(ScanSettings(), by: 3, at: .zero)
        #expect(replica.ratio(for: state.zoom) == 3)
        let end = replica.pan(state, by: CGPoint(x: -5000, y: -5000))
        #expect(abs(scan.rect(for: end).maxX - 508) < 0.001)
        #expect(abs(scan.rect(for: end).maxY - 598) < 0.001)
        let start = scan.pan(end, by: CGPoint(x: 5000, y: 5000))
        #expect(abs(replica.rect(for: start).minX - 12) < 0.001)
        #expect(abs(replica.rect(for: start).minY - 4) < 0.001)
        #expect(replica.changing(start, to: .page) == ScanSettings())
        let vertical = ScanSettings(zoom: .custom(1.3), progress: CGPoint(x: 0.17, y: 0.25))
        #expect(scan.pan(vertical, by: CGPoint(x: 0, y: -20)).progress?.x == 0.17)
    }

    @Test func preferencesAreLocalToWindowAndCorruptionResetsDefaults() throws {
        let suite = "ReaderTests." + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        #expect(ReaderPreferences.load(from: defaults) == ReaderPreferences())
        let first = ReaderPreferences(mode: .compareText, fontSize: 24, split: 0.4)
        first.save(to: defaults)
        var second = ReaderPreferences.load(from: defaults)
        #expect(first == second)
        second.mode = .replica
        #expect(first.mode == .compareText)
        for invalid in [ReaderPreferences(fontSize: 0), ReaderPreferences(split: 1)] {
            invalid.save(to: defaults)
            #expect(ReaderPreferences.load(from: defaults) == ReaderPreferences())
        }
        defaults.set(Data([0]), forKey: ReaderPreferences.key)
        #expect(ReaderPreferences.load(from: defaults) == ReaderPreferences())
    }
}
