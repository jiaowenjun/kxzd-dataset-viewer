import CoreGraphics
import Foundation

extension AnnotationDecoder.Region {
    /// 像素框可能倾斜，此处只接受武英殿本的逻辑网格。
    nonisolated var grid: CGRect? {
        guard let b = grid_bbox?.value, b.count == 4, b.allSatisfy(\.isFinite),
              0 <= b[0], b[0] < b[2], b[2] <= 16, b[1] < b[3], b[3] <= 24,
              (b[0] * 2).rounded() == b[0] * 2, (b[2] - b[0]).rounded() == b[2] - b[0],
              b[1].rounded() == b[1], b[3].rounded() == b[3],
              b[1] >= 0 || (b[1] == -2 && b[3] == 0 && b[2] - b[0] == 2)
        else { return nil }
        return CGRect(x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1])
    }
}

extension PageLayout {
    nonisolated static func build(_ doc: AnnotationDecoder.Document, circled: Set<String>) -> Self? {
        guard doc.page_layout?.value?.grid_profile == "kangxi-wuyingdian-v1",
              let entries = doc.glyphs, !entries.isEmpty, let cells = doc.cells else { return nil }
        var columns: [String: CGRect] = [:]
        var starts = Set<CGFloat>()
        for entry in doc.columns ?? [] {
            guard let column = entry.value else { return nil }
            guard column.class == "body-column" else { continue }
            guard let id = column.id, let rect = column.grid, rect.width == 2,
                  rect.minX.truncatingRemainder(dividingBy: 2) == 0, starts.insert(rect.minX).inserted,
                  columns.updateValue(rect, forKey: id) == nil else { return nil }
        }

        var glyphs: [String: AnnotationDecoder.Glyph] = [:]
        for entry in entries {
            guard let glyph = entry.value, glyphs.updateValue(glyph, forKey: glyph.id) == nil else { return nil }
        }
        var grouped: [String: [Cell]] = [:]
        var ids = Set<String>()
        var occupied = Set<Int>()
        for entry in cells {
            guard let cell = entry.value, let id = cell.id, ids.insert(id).inserted,
                  let column = cell.column_id, let band = columns[column],
                  let box = cell.grid, box.minX >= band.minX, box.maxX <= band.maxX,
                  (box.width == 1 || box.width == 2), box.height == box.width else { return nil }
            // 横向按半格量化，短注居中时也不能与其他字格重叠。
            for y in Int(box.minY)..<Int(box.maxY) {
                for x in Int(box.minX * 2)..<Int(box.maxX * 2) {
                    guard occupied.insert(y * 32 + x).inserted else { return nil }
                }
            }
            let value: Cell
            if cell.empty == true {
                guard cell.glyph_id == nil else { return nil }
                value = Cell(id: id, box: box, text: "", circled: false, ligature: false)
            } else {
                guard cell.empty == false, let key = cell.glyph_id, let glyph = glyphs.removeValue(forKey: key),
                      glyph.cell_id == id, glyph.column_id == column,
                      glyph.size_class == (box.width == 1 ? "small" : "large"),
                      let text = glyph.text, !text.isEmpty else { return nil }
                value = Cell(id: id, box: box, text: text,
                             circled: box.width == 2 && (glyph.circled == true || circled.contains(key)),
                             ligature: glyph.ligature == true)
            }
            grouped[column, default: []].append(value)
        }
        guard glyphs.isEmpty else { return nil }
        let bands = columns.map { id, box in
            makeColumn(id: id, box: box, cells: grouped[id] ?? [])
        }.sorted { $0.box.minX > $1.box.minX }
        let titles = (doc.marks ?? []).compactMap { entry -> Title? in
            guard let mark = entry.value, mark.class == "book-title-box",
                  let box = mark.grid, box.minY >= 0 else { return nil }
            return Title(box: box, edges: mark.open_edges ?? [])
        }
        let tail = doc.layout_detection?.value?.fish_tail_column
        let left = tail?.side.map { $0 == "left" } ?? doc.source.source_page.isMultiple(of: 2)
        return Self(columns: bands, titles: titles, register: PageRegister(tail?.source_register), spineLeft: left)
    }

    // 同一小列内相邻的格子组成一行。保留空格和间断，半格居中的短注单独成行。
    private nonisolated static func makeColumn(id: String, box: CGRect, cells: [Cell]) -> Column {
        var items: [(box: CGRect, cells: [Cell])] = []
        for cell in cells.sorted(by: { precedes($0.box, $1.box) }) {
            if !cell.large, let i = items.indices.last, items[i].box.width == 1,
               items[i].box.minX == cell.box.minX, items[i].box.maxY == cell.box.minY {
                items[i].box.size.height += 1
                items[i].cells.append(cell)
            } else {
                items.append((cell.box, [cell]))
            }
        }
        items.sort { a, b in
            a.box.minY == b.box.minY ? a.box.minX > b.box.minX : a.box.minY < b.box.minY
        }
        return Column(id: id, box: box, cells: items.flatMap(\.cells), runs: items.map(\.box).filter { $0.width == 1 })
    }

    private nonisolated static func precedes(_ a: CGRect, _ b: CGRect) -> Bool {
        a.minX == b.minX ? a.minY < b.minY : a.minX > b.minX
    }
}
