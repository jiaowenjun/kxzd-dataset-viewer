import Foundation
import CoreGraphics

/// 空格参与高亮，不作为选字端点、字数或勘误字格。
struct SelectionSpace {
    let grid: CGRect?
    let outline: CGPath?
    private let required: NSRange

    func included(in range: NSRange) -> Bool {
        range.location <= required.location && NSMaxRange(range) >= NSMaxRange(required)
    }

    init(_ slot: Region, offset: Int) {
        grid = slot.grid
        outline = slot.outline
        required = NSRange(location: offset, length: 1)
    }

    // 空格没有 glyph_id。按所在小字行的起点排序，同高先右后左，行内自上而下。
    static func ordered(_ spaces: [Region], runs: [Region]) -> [Region] {
        guard spaces.count > 1 else { return spaces }
        var positioned = [(slot: Region, top: CGFloat, left: CGFloat, row: CGFloat)]()
        for slot in spaces {
            guard let box = slot.grid else { return spaces }
            let run = runs.first {
                guard let bounds = $0.grid else { return false }
                return bounds.minX == box.minX && bounds.width == box.width && bounds.contains(box)
            }
            positioned.append((slot, run?.grid?.minY ?? box.minY, box.minX, box.minY))
        }
        return positioned.sorted {
            if $0.top != $1.top { return $0.top < $1.top }
            if $0.left != $1.left { return $0.left > $1.left }
            return $0.row < $1.row
        }.map(\.slot)
    }

    // 小字换大字等处有时只留出版面空位。仅在两侧字格都被选中时连接同列的一至两格，
    // 不向正文插入字符，以免改变复制、阅读链接及勘误的 UTF-16 偏移。
    init?(between first: ReadingCell, and last: ReadingCell, slots: [String: Region]) {
        guard let a = first.grid, let b = last.grid,
              a.maxY + 1 <= b.minY, b.minY <= a.maxY + 2 else { return nil }
        let left = max(a.minX, b.minX), right = min(a.maxX, b.maxX)
        guard left < right, let before = slots[first.id], let after = slots[last.id],
              before.column_id == after.column_id else { return nil }
        let gap = CGRect(x: left, y: a.maxY, width: right - left, height: b.minY - a.maxY)
        guard !slots.values.contains(where: {
            $0.column_id == before.column_id && $0.grid?.intersection(gap).isEmpty == false
        }) else { return nil }
        grid = gap
        let start = NSMaxRange(first.range) - 1
        required = NSRange(location: start, length: last.range.location + 1 - start)

        // 在相邻扫描多边形的相对边上取点，适应倾斜字格及大小字交界。
        if let p0 = before.edgePoint(left, bottom: true), let p1 = before.edgePoint(right, bottom: true),
           let p2 = after.edgePoint(right, bottom: false), let p3 = after.edgePoint(left, bottom: false),
           p0.y < p3.y, p1.y < p2.y, first.outline != nil, last.outline != nil {
            let path = CGMutablePath()
            path.addLines(between: [p0, p1, p2, p3])
            path.closeSubpath()
            outline = path
        } else {
            outline = nil
        }
    }
}

private extension Region {
    func edgePoint(_ x: CGFloat, bottom: Bool) -> CGPoint? {
        guard let grid else { return nil }
        let t = (x - grid.minX) / grid.width
        if let geometry, geometry.type == "polygon" {
            guard let points = geometry.points, points.count == 4, points.allSatisfy({ $0.count == 2 }) else { return nil }
            let a = points[bottom ? 3 : 0], b = points[bottom ? 2 : 1]
            return CGPoint(x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t)
        }
        guard let bounds = outline?.boundingBoxOfPath else { return nil }
        return CGPoint(x: bounds.minX + bounds.width * t, y: bottom ? bounds.maxY : bounds.minY)
    }
}
