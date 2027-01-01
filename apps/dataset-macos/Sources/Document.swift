import Foundation
import CoreGraphics

enum Layer: String, CaseIterable, Identifiable {
    case frame = "内框线", columns = "大字行", notes = "小字行", tail = "版心"
    case large = "大字", small = "小字", circle = "带圈大字", titles = "书名框"
    var id: Self { self }
}

private func box(_ values: [CGFloat]?) -> CGRect? {
    guard let b = values, b.count == 4, b[0] < b[2], b[1] < b[3] else { return nil }
    return CGRect(x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1])
}

struct Region: Decodable {
    struct Geometry: Decodable {
        let type: String
        let points: [[CGFloat]]?
        let xyxy: [CGFloat]?
    }
    let id: String?
    let `class`: String?
    let order: Int?
    let bbox_xyxy, grid_bbox: [CGFloat]?
    let geometry_status, glyph_id, column_id: String?
    let geometry: Geometry?
    let open_edges, target_glyph_ids: [String]?
    let empty: Bool?

    var grid: CGRect? { box(grid_bbox) }
    var outline: CGPath? {
        if geometry_status == "unannotated" { return nil }
        if let geometry, geometry.type == "polygon" {
            guard let pts = geometry.points, pts.count >= 3, pts.allSatisfy({ $0.count == 2 }) else { return nil }
            let path = CGMutablePath()
            path.addLines(between: pts.map { CGPoint(x: $0[0], y: $0[1]) })
            path.closeSubpath()
            return path
        }
        return box(geometry?.xyxy ?? bbox_xyxy).map { CGPath(rect: $0, transform: nil) }
    }
}

struct Annotation: Decodable {
    struct Glyph: Decodable {
        struct Status: Decodable { let cell: String? }
        let id, cell_id, column_id, text, size_class: String
        let circled: Bool?
        let geometry_status: Status?
    }
    struct Source: Decodable { let source_page: Int }
    struct Layout: Decodable {
        struct Tail: Decodable { let source_register: String? }
        let fish_tail_column: Tail?
    }
    struct Profile: Decodable { let grid_profile: String? }
    let schema_version, page_id, view_id: String
    let source: Source
    let image: ImageInfo
    let frame_annotation: Region?
    let layout_detection: Layout?
    let page_layout: Profile?
    let columns, regions, cells, marks: [Region]
    let glyphs: [Glyph]
    let reading_order: [String]
    let transcription: String
}

struct ReadingCell {
    let id, text: String
    let range: NSRange
    let grid: CGRect?
    let outline: CGPath?
    let large, circled: Bool

    func intersects(_ selection: NSRange) -> Bool {
        NSIntersectionRange(range, selection).length > 0
    }
}

struct Document {
    let register: String
    let text: String
    let cells: [ReadingCell]
    let selectionSpaces: [SelectionSpace]
    let entryStarts: Set<Int>
    let titles: [Region]
    let layers: [Layer: [CGPath]]
    let hasLayout: Bool
    let hasRaised: Bool
    let body: CGRect?

    init(_ page: Annotation, for ref: PageRef) throws {
        guard page.schema_version == "kangxi-page-annotation/2.0",
              page.page_id == ref.id, page.source.source_page == ref.number,
              page.view_id == "original-scan" else { throw ReaderError("页码、视图或标注版本不匹配。") }
        if let image = ref.image {
            guard image.width == page.image.width, image.height == page.image.height,
                  image.sha256 == page.image.sha256 else { throw ReaderError("标注与清单中的扫描图不匹配。") }
        }
        register = page.layout_detection?.fish_tail_column?.source_register?
            .trimmingCharacters(in: CharacterSet(charactersIn: "{} ")) ?? ""
        titles = page.marks.filter { $0.class == "book-title-box" }
        body = page.frame_annotation?.outline?.boundingBoxOfPath
        var paths = [Layer: [CGPath]]()
        if let path = page.frame_annotation?.outline { paths[.frame] = [path] }
        let columns = page.columns.filter { $0.class == "body-column" }.sorted { ($0.order ?? 0) < ($1.order ?? 0) }
        paths[.columns] = columns.compactMap(\.outline)
        paths[.tail] = page.columns.filter { $0.class == "fish-tail-column" }.compactMap(\.outline)
        paths[.notes] = page.regions.filter { $0.class == "small-text-run" }.compactMap(\.outline)
        let circled = Set(page.marks.filter { $0.class == "circle" }.flatMap { $0.target_glyph_ids ?? [] })
        let invalid = ReaderError("字格与正文读序不一致，已停止本页联动。")
        var glyphs = [String: Annotation.Glyph]()
        var slots = [String: Region]()
        for glyph in page.glyphs {
            guard glyphs.updateValue(glyph, forKey: glyph.id) == nil else { throw invalid }
        }
        for slot in page.cells {
            guard let id = slot.id, slots.updateValue(slot, forKey: id) == nil else { throw invalid }
        }

        // 标注中的 text_span_cp 不含空白。按阅读顺序重建带空格和换行的 UTF-16 选区。
        var lines = page.transcription.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        if lines.last == "" { lines.removeLast() }
        guard lines.count == columns.count else { throw invalid }
        var output = "", cells = [ReadingCell](), cursor = 0
        var highlights = [SelectionSpace]()
        let emptySlots = Dictionary(grouping: page.cells.filter { $0.empty == true }, by: \.column_id)
        var starts = Set<Int>(), ancient = false, afterCircle = false
        for (i, column) in columns.enumerated() {
            guard column.order == i, let columnID = column.id else { throw invalid }
            if i != 0 { output += "\n\n" }
            let line = lines[i].unicodeScalars.filter { !CharacterSet.punctuationCharacters.contains($0) }
            let blanks = emptySlots[columnID] ?? []
            var offsets = [Int]()
            var remainder = line[...]
            func spaces() {
                while remainder.first?.properties.isWhitespace == true {
                    offsets.append(output.utf16.count)
                    output += " "
                    remainder.removeFirst()
                }
            }
            var previous: String?
            while cursor < page.reading_order.count {
                let id = page.reading_order[cursor]
                guard let glyph = glyphs[id] else { throw invalid }
                if glyph.column_id != columnID { break }
                cursor += 1
                glyphs.removeValue(forKey: id)
                guard let slot = slots[glyph.cell_id], slot.glyph_id == id, slot.column_id == columnID,
                      slot.empty != true else { throw invalid }
                let value = String(glyph.text.unicodeScalars.filter { !CharacterSet.punctuationCharacters.contains($0) })
                if value.isEmpty { continue }
                if let previous, previous != glyph.size_class { output += "\n" }
                // 居中的“古文”之后是异体字。圈字可能跨列，均不另起词条。
                if glyph.size_class == "small" { ancient = slot.grid?.minX.truncatingRemainder(dividingBy: 1) == 0.5 }
                if glyph.size_class == "large", previous != "large", !ancient, !afterCircle, !output.isEmpty {
                    starts.insert(output.utf16.count)
                }
                afterCircle = glyph.circled == true || circled.contains(id)
                previous = glyph.size_class
                spaces()
                guard remainder.starts(with: value.unicodeScalars) else { throw invalid }
                remainder.removeFirst(value.unicodeScalars.count)
                let range = NSRange(location: output.utf16.count, length: value.utf16.count)
                output += value
                let outline = glyph.geometry_status?.cell == "unannotated" ? nil : slot.outline
                let large = glyph.size_class == "large", ring = glyph.circled == true || circled.contains(id)
                if let outline {
                    let layer: Layer = large ? (ring ? .circle : .large) : .small
                    paths[layer, default: []].append(outline)
                }
                cells.append(ReadingCell(id: glyph.cell_id, text: value, range: range,
                                         grid: slot.grid, outline: outline, large: large, circled: ring))
            }
            spaces()
            guard remainder.isEmpty else { throw invalid }
            if !blanks.isEmpty, blanks.count == offsets.count {
                let runs = page.regions.filter { $0.column_id == columnID && $0.class == "small-text-run" }
                for (slot, offset) in zip(SelectionSpace.ordered(blanks, runs: runs), offsets) {
                    highlights.append(SelectionSpace(slot, offset: offset))
                }
            }
        }
        guard cursor == page.reading_order.count, glyphs.isEmpty, !cells.isEmpty else { throw invalid }
        self.entryStarts = starts
        self.cells = cells
        for (first, last) in zip(cells, cells.dropFirst()) {
            if let gap = SelectionSpace(between: first, and: last, slots: slots) { highlights.append(gap) }
        }
        selectionSpaces = highlights
        self.text = output
        layers = paths
        hasRaised = cells.contains { ($0.grid?.minY ?? 0) < 0 }
        hasLayout = page.page_layout?.grid_profile == "kangxi-wuyingdian-v1" && cells.allSatisfy {
            guard let r = $0.grid else { return false }
            return r.minX >= 0 && r.maxX <= 16 && r.maxY <= 24 && r.minY >= -2 &&
                r.width == r.height && r.width == ($0.large ? 2 : 1)
        }
    }

    func hit(_ point: CGPoint, scan: Bool) -> ReadingCell? {
        cells.first { scan ? $0.outline?.contains(point, using: .evenOdd) == true : $0.grid?.contains(point) == true }
    }

    var isDirectory: Bool { !cells.contains { !$0.large } }

    func headword(at offset: Int) -> String? {
        guard !isDirectory else { return nil }
        for start in entryStarts.union([0]).sorted(by: >) where start <= offset {
            let run = cells.drop { NSMaxRange($0.range) <= start }.prefix { $0.large }
            if let head = run.last(where: { !$0.circled }), head.range.location <= offset { return head.text }
        }
        return nil
    }

    /// 跨列换行属于排版，复制时只保留真正的词条分隔。
    func copyText(_ range: NSRange) -> String {
        guard Range(range, in: text) != nil else { return "" }
        let end = NSMaxRange(range)
        let starts = [range.location] + entryStarts.filter { $0 > range.location && $0 < end }.sorted()
        return zip(starts, starts.dropFirst() + [end]).map {
            selectedText(NSRange(location: $0, length: $1 - $0))
        }.filter { !$0.isEmpty }.joined(separator: "\n")
    }

    func selectedText(_ range: NSRange) -> String {
        guard range.location != NSNotFound, NSMaxRange(range) <= text.utf16.count else { return "" }
        return (text as NSString).substring(with: range).replacingOccurrences(of: "\n", with: "")
    }
}
