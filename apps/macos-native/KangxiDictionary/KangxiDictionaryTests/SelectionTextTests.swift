import Foundation
import Testing
@testable import KangxiDictionary

struct SelectionTextTests {
    // 列间换行、半格小注、跨列圈字。仅用合成文字和网格，不依赖外部数据。
    private func transcript(centered: Bool, circle: Bool) throws -> Transcript {
        let x = centered ? 14.5 : 15.0
        let mark = circle ? #"{"class":"circle","target_glyph_ids":["B"]}"# : ""
        let data = Data("""
        {
          "schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
          "source":{"source_page":310},"page_id":"p",
          "image":{"width":100,"height":160,"sha256":"abc",
                   "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
          "page_layout":{"grid_profile":"kangxi-wuyingdian-v1"},
          "columns":[
            {"id":"r","class":"body-column","order":0,"grid_bbox":[14,0,16,24]},
            {"id":"m","class":"body-column","order":1,"grid_bbox":[12,0,14,24]},
            {"id":"l","class":"body-column","order":2,"grid_bbox":[10,0,12,24]}
          ],
          "cells":[
            {"id":"a","column_id":"r","empty":false,"glyph_id":"A","grid_bbox":[14,0,16,2]},
            {"id":"s","column_id":"r","empty":false,"glyph_id":"S","grid_bbox":[\(x),2,\(x + 1),3]},
            {"id":"b","column_id":"m","empty":false,"glyph_id":"B","grid_bbox":[12,0,14,2]},
            {"id":"c","column_id":"l","empty":false,"glyph_id":"C","grid_bbox":[10,0,12,2]}
          ],
          "glyphs":[
            {"id":"A","cell_id":"a","column_id":"r","text":"甲","size_class":"large"},
            {"id":"S","cell_id":"s","column_id":"r","text":"古","size_class":"small"},
            {"id":"B","cell_id":"b","column_id":"m","text":"增","size_class":"large"},
            {"id":"C","cell_id":"c","column_id":"l","text":"乙","size_class":"large"}
          ],
          "marks":[\(mark)],"reading_order":["A","S","B","C"],"transcription":"甲古\\n增\\n乙"
        }
        """.utf8)
        return try #require(AnnotationDecoder.decodePage(data, page: 310, pageID: "p", scan: nil)?.transcript)
    }

    @Test func normalCopyPreservesAllColumnAndSizeBreaks() throws {
        let text = try transcript(centered: false, circle: false)
        let all = ReaderSelection(range: NSRange(location: 0, length: text.text.utf16.count), backward: true)
        #expect(text.selectedText(all) == "甲\n古\n\n增\n\n乙")
        #expect(text.selectedText(all, continuous: true) == "甲古\n增\n乙")
    }

    @Test func continuousCopyKeepsCenteredVariantsAndCircledPrefixesTogether() throws {
        let centered = try transcript(centered: true, circle: false)
        let circle = try transcript(centered: false, circle: true)
        let both = try transcript(centered: true, circle: true)
        let all = ReaderSelection(range: NSRange(location: 0, length: centered.text.utf16.count))
        // 居中小字后的异体大字可以跨越多列，直到下一段普通小字。
        #expect(centered.selectedText(all, continuous: true) == "甲古增乙")
        #expect(circle.selectedText(all, continuous: true) == "甲古\n增乙")
        #expect(both.selectedText(all, continuous: true) == "甲古增乙")
    }

    @Test func continuousCopyKeepsSpacesAndDropsOnlyLayoutBreaks() {
        let text = Transcript(text: "甲\n  𠀤\n\n乙 ", ranges: ["a": NSRange(location: 0, length: 1)], entryStarts: [8])
        let middle = ReaderSelection(range: NSRange(location: 1, length: 7))
        let all = ReaderSelection(range: NSRange(location: 0, length: 10))
        #expect(text.selectedText(middle, continuous: true) == "  𠀤")
        #expect(text.selectedText(all, continuous: true) == "甲  𠀤\n乙 ")
        #expect(text.selectedText(all) == text.text)
    }

    @Test func invalidOffsetsCannotSplitSurrogatesOrOverflow() {
        let text = Transcript(text: "𠀤\u{E706}丁", ranges: [:])
        for range in [NSRange(location: 0, length: 1), NSRange(location: 1, length: 1),
                      NSRange(location: 2, length: Int.max), NSRange(location: NSNotFound, length: 1),
                      NSRange(location: -1, length: 2), NSRange(location: 0, length: 0)] {
            #expect(text.selectedText(ReaderSelection(range: range)) == nil)
        }
        let full = ReaderSelection(range: NSRange(location: 0, length: 3))
        #expect(text.selectedText(full) == "𠀤\u{E706}")
    }

    @Test func unreliableMappingLeavesLineBreaksUntouched() {
        let text = Transcript(text: "甲\n\n乙", ranges: [:])
        let all = ReaderSelection(range: NSRange(location: 0, length: 4))
        #expect(text.selectedText(all, continuous: true) == text.text)
    }
}
