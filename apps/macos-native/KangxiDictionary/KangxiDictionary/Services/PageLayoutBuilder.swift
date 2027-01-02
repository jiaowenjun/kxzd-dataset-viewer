import CoreGraphics
import Foundation

extension AnnotationDecoder.Document.Profile {
    nonisolated var dimensions: PageLayout.Grid? {
        guard let grid else {
            return schema_version == nil && rhyme == nil && grid_profile == "kangxi-wuyingdian-v1" ? .init() : nil
        }
        guard schema_version == "kangxi-page-layout/1.0", grid.large_cell_width == 2,
              grid.width.isMultiple(of: 2), (2...128).contains(grid.width), (1...128).contains(grid.height),
              (1...3).contains(grid.large_cell_height),
              rhyme?.chart != .mixed || (grid.width == 22 && grid.height == 18) else { return nil }
        return .init(width: CGFloat(grid.width), height: CGFloat(grid.height),
                     largeHeight: CGFloat(grid.large_cell_height), extended: true,
                     chart: rhyme?.chart, smallFace: rhyme?.body_font == "small")
    }
}

extension AnnotationDecoder.Region {
    /// 署款允许小数横移，夹注可以占半行。抬头字只允许恰好高出版框一格。
    nonisolated func gridBox(in grid: PageLayout.Grid) -> CGRect? {
        guard let b = grid_bbox?.value, b.count == 4, b.allSatisfy(\.isFinite),
              0 <= b[0], b[0] < b[2], b[2] <= grid.width, b[1] < b[3], b[3] <= grid.height,
              grid.largeHeight == 3 || (b[0] * 2).rounded() == b[0] * 2,
              (b[2] - b[0]).rounded() == b[2] - b[0],
              (b[1] * 2).rounded() == b[1] * 2, (b[3] * 2).rounded() == b[3] * 2,
              b[1] >= 0 || (b[1] == -grid.largeHeight && b[3] == 0 && b[2] - b[0] == 2)
        else { return nil }
        return CGRect(x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1])
    }
}

extension PageLayout {
    nonisolated static func build(_ doc: AnnotationDecoder.Document, circled: Set<String>) -> Self? {
        guard let grid = doc.page_layout?.value?.dimensions,
              let entries = doc.glyphs, !entries.isEmpty || grid.chart == .end,
              let cells = doc.cells else { return nil }
        var columns: [String: CGRect] = [:]
        var starts = Set<CGFloat>()
        for entry in doc.columns ?? [] {
            guard let column = entry.value else { return nil }
            guard column.class == "body-column" else { continue }
            guard let id = column.id, let rect = column.gridBox(in: grid), rect.width == 2,
                  rect.minX.truncatingRemainder(dividingBy: 2) == 0, starts.insert(rect.minX).inserted,
                  columns.updateValue(rect, forKey: id) == nil else { return nil }
        }

        var glyphs: [String: AnnotationDecoder.Glyph] = [:]
        for entry in entries {
            guard let glyph = entry.value, glyphs.updateValue(glyph, forKey: glyph.id) == nil else { return nil }
        }
        var grouped: [String: [Cell]] = [:]
        var ids = Set<String>()
        var occupied: [Int: [Range<CGFloat>]] = [:]
        for entry in cells {
            guard let cell = entry.value, let id = cell.id, ids.insert(id).inserted,
                  let column = cell.column_id, let band = columns[column],
                  let box = cell.gridBox(in: grid), box.minX >= band.minX, box.maxX <= band.maxX,
                  (box.width == 1 && (box.height == 1 || (grid.largeHeight == 1 && box.height == 0.5)))
                    || (box.width == 2 && box.height == grid.largeHeight) else { return nil }
            // 逐半行检查真实横向区间，署款的分数坐标不能取整。
            let span = box.minX..<box.maxX
            for y in Int(box.minY * 2)..<Int(box.maxY * 2) {
                guard occupied[y]?.contains(where: { $0.overlaps(span) }) != true else { return nil }
                occupied[y, default: []].append(span)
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
                             ligature: glyph.ligature == true, composition: glyph.composition)
            }
            grouped[column, default: []].append(value)
        }
        guard glyphs.isEmpty else { return nil }
        let bands = columns.map { id, box in
            makeColumn(id: id, box: box, cells: grouped[id] ?? [])
        }.sorted { $0.box.minX > $1.box.minX }
        let titles = (doc.marks ?? []).compactMap { entry -> Title? in
            guard let mark = entry.value, mark.class == "book-title-box",
                  let box = mark.gridBox(in: grid), box.minY >= 0 else { return nil }
            return Title(box: box, edges: mark.open_edges ?? [])
        }
        // 接缝的横坐标由相邻两列共同约束，锚点表示字心。按码点索引，不占用正文格。
        var seams: [Seam] = []
        var seamIDs = Set<String>()
        for entry in doc.seams ?? [] {
            guard let seam = entry.value, seamIDs.insert(seam.id).inserted,
                  let right = columns[seam.right_column_id], let left = columns[seam.left_column_id],
                  left.maxX == right.minX else { return nil }
            let scalars = Array(seam.text.unicodeScalars)
            var used = Set<Int>()
            for item in seam.items {
                guard let part = item.value, let index = part.index_cp, used.insert(index).inserted,
                      scalars.indices.contains(index), scalars[index] != "*",
                      let pos = part.grid_anchor, pos.count == 2, pos[0] == right.minX,
                      pos[1] > 0, pos[1] < grid.height else { return nil }
                seams.append(Seam(text: String(scalars[index]), center: CGPoint(x: pos[0], y: pos[1])))
            }
        }
        let tail = doc.layout_detection?.value?.fish_tail_column
        let left = tail?.side.map { $0 == "left" } ?? doc.source.source_page.isMultiple(of: 2)
        return Self(columns: bands, titles: titles, register: PageRegister(tail?.source_register), spineLeft: left,
                    page: doc.source.source_page, grid: grid, seams: seams)
    }

    // 同一小列内相邻的格子组成一行。保留空格和间断，半格居中的短注单独成行。
    private nonisolated static func makeColumn(id: String, box: CGRect, cells: [Cell]) -> Column {
        var items: [(box: CGRect, cells: [Cell])] = []
        for cell in cells.sorted(by: { precedes($0.box, $1.box) }) {
            if !cell.large, let i = items.indices.last, items[i].box.width == 1,
               items[i].box.minX == cell.box.minX, items[i].box.maxY == cell.box.minY,
               items[i].cells.last?.box.height == cell.box.height {
                items[i].box.size.height += cell.box.height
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
