import CoreGraphics
import Foundation

nonisolated struct Transcript: Sendable {
    let text: String
    /// NSTextView 使用 UTF-16。合字对应一个范围，辅助平面字符可能占两个代码单元。
    let ranges: [String: NSRange]
    /// 词条起点含行首空位。仅「复制连续正文」使用。
    var entryStarts: Set<Int> = []

    static func build(
        _ doc: AnnotationDecoder.Document, layout: PageLayout?, circled: Set<String> = []
    ) -> Self? {
        guard let raw = doc.transcription?.value, !raw.isEmpty else { return nil }
        let text = raw.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        // 读序无法可靠对齐时仍允许阅读和复制转写，不生成猜测的字格位置。
        return aligned(text, doc: doc, layout: layout, circled: circled) ?? Self(text: text, ranges: [:])
    }

    private static func aligned(
        _ text: String, doc: AnnotationDecoder.Document, layout: PageLayout?, circled: Set<String>
    ) -> Self? {
        guard let order = doc.reading_order?.value, !order.isEmpty else { return nil }
        let columns = (doc.columns ?? []).compactMap(\.value).filter { $0.class == "body-column" }
            .sorted { ($0.order ?? 0) < ($1.order ?? 0) }
        var lines = text.components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        guard columns.count == lines.count else { return nil }
        var glyphs: [String: AnnotationDecoder.Glyph] = [:]
        for entry in doc.glyphs ?? [] {
            guard let glyph = entry.value, glyphs.updateValue(glyph, forKey: glyph.id) == nil else { return nil }
        }
        var result = ""
        var ranges: [String: NSRange] = [:]
        let centered = Set((doc.cells ?? []).compactMap { entry -> String? in
            guard let cell = entry.value, let grid = cell.gridBox(in: layout?.grid ?? .init()),
                  grid.minX.truncatingRemainder(dividingBy: 1) == 0.5 else { return nil }
            return cell.id
        })
        var entryStarts = Set<Int>()
        var ancient = false
        var afterCircle = false
        var cursor = 0
        var offset = 0
        for (index, column) in columns.enumerated() {
            guard column.order == index, let id = column.id else { return nil }
            if index > 0 { result += "\n\n"; offset += 2 }
            let gaps = layout?.columns.first { $0.id == id }?.cells.filter { $0.text.isEmpty } ?? []
            var spaces: [Int] = []
            let line = Array(lines[index].unicodeScalars.filter { !CharacterSet.punctuationCharacters.contains($0) })
            var start = 0
            func appendSpaces() {
                while start < line.count, line[start].properties.isWhitespace {
                    spaces.append(offset)
                    result += " "
                    start += 1
                    offset += 1
                }
            }
            var previous: String?
            while cursor < order.count {
                guard let glyph = glyphs[order[cursor]], let raw = glyph.text else { return nil }
                if glyph.column_id != id { break }
                glyphs.removeValue(forKey: glyph.id)
                cursor += 1
                let value = raw.unicodeScalars.filter { !CharacterSet.punctuationCharacters.contains($0) }
                if value.isEmpty { continue }
                if let previous, previous != glyph.size_class { result += "\n"; offset += 1 }
                // 居中「古文」后的异体大字，以及跨列圈字后的字头，均与前文连读。
                if glyph.size_class == "small" { ancient = centered.contains(glyph.cell_id) }
                if glyph.size_class == "large", previous != "large", !ancient, !afterCircle, offset > 0 {
                    entryStarts.insert(offset)
                }
                afterCircle = glyph.circled == true || circled.contains(glyph.id)
                previous = glyph.size_class
                appendSpaces()
                guard line[start...].starts(with: value), ranges[glyph.cell_id] == nil else { return nil }
                let word = String(value)
                let length = word.utf16.count
                ranges[glyph.cell_id] = NSRange(location: offset, length: length)
                result += word
                offset += length
                start += value.count
            }
            appendSpaces()
            guard start == line.count else { return nil }
            if spaces.count == gaps.count {
                for (slot, position) in zip(gaps, spaces) {
                    ranges[slot.id] = NSRange(location: position, length: 1)
                }
            }
        }
        guard cursor == order.count, glyphs.isEmpty else { return nil }
        return Self(text: result, ranges: ranges, entryStarts: entryStarts)
    }
}
