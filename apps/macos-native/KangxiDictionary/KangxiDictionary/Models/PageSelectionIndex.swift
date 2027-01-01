import CoreGraphics
import Foundation

nonisolated enum SelectionPaper: Sendable { case scan, replica }

/// 每页构建一次，按正文偏移排序。路径保留在各自纸面内，不依赖当前缩放或分栏。
nonisolated struct PageSelectionIndex: Sendable {
    struct Cell: Sendable {
        let id: String
        let glyphID: String?
        let range: NSRange
        let empty: Bool
        let polygon: [CGPoint]
        let scanBox: CGRect
        let replicaBox: CGRect

        func box(on paper: SelectionPaper) -> CGRect { paper == .scan ? scanBox : replicaBox }

        func contains(_ point: CGPoint, on paper: SelectionPaper) -> Bool {
            guard !empty, box(on: paper).contains(point) else { return false }
            if paper == .replica { return true }
            // 奇偶规则，邻格共享的边只归一侧。倾斜字格仍按顶点精确判断。
            guard var a = polygon.last else { return false }
            var inside = false
            for b in polygon {
                if (a.y > point.y) != (b.y > point.y),
                   point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x {
                    inside.toggle()
                }
                a = b
            }
            return inside
        }
    }

    let cells: [Cell]
    private let positions: [String: Int]

    init(transcript: Transcript? = nil, layout: PageLayout? = nil,
         polygons: [String: [CGPoint]] = [:], glyphIDs: [String: String] = [:]) {
        guard let transcript, !transcript.ranges.isEmpty else {
            cells = []
            positions = [:]
            return
        }
        var replica: [String: CGRect] = [:]
        if let layout {
            let paper = ReplicaPaper(layout: layout)
            for column in layout.columns {
                for cell in column.cells { replica[cell.id] = paper.project(cell.box) }
            }
        }
        let text = transcript.text as NSString
        let ordered = transcript.ranges.sorted { $0.value.location < $1.value.location }
        var entries: [Cell] = []
        var lookup: [String: Int] = [:]
        entries.reserveCapacity(ordered.count)
        for (id, range) in ordered {
            let points = polygons[id] ?? []
            let bounds = points.reduce(CGRect.null) { $0.union(CGRect(origin: $1, size: .zero)) }
            lookup[id] = entries.count
            entries.append(Cell(
                id: id, glyphID: glyphIDs[id], range: range, empty: text.character(at: range.location) == 32,
                polygon: points, scanBox: bounds, replicaBox: replica[id] ?? .null
            ))
        }
        cells = entries
        positions = lookup
    }

    subscript(id: String) -> Cell? { positions[id].map { cells[$0] } }

    func hit(_ point: CGPoint, on paper: SelectionPaper) -> Cell? {
        cells.first { $0.contains(point, on: paper) }
    }

    func selected(_ selection: ReaderSelection, in text: String) -> ArraySlice<Cell> {
        guard let range = selection.projectedRange(in: text) else { return [] }
        let end = NSMaxRange(range)
        var low = 0, high = cells.count
        while low < high {
            let mid = (low + high) / 2
            if NSMaxRange(cells[mid].range) <= range.location { low = mid + 1 }
            else { high = mid }
        }
        return cells[low...].prefix { $0.range.location < end }
    }

    func anchor(for selection: ReaderSelection?, in text: String) -> Cell? {
        guard let selection else { return nil }
        let matches = selected(selection, in: text)
        return selection.backward ? matches.last(where: { !$0.empty }) : matches.first(where: { !$0.empty })
    }

    func resolve(_ target: SelectionTarget, transcript: Transcript) -> ReaderSelection? {
        switch target {
        case .search(let destination):
            return destination.selections(in: transcript.text).first
        case .cell(let id):
            guard let cell = self[id], !cell.empty else { return nil }
            return ReaderSelection(range: cell.range)
        case .glyph(let id):
            let matches = cells.filter { $0.glyphID == id }
            guard matches.count == 1, let match = matches.first else { return nil }
            return ReaderSelection(range: match.range)
        case .text(let selection, let expected):
            guard let actual = transcript.selectedText(selection), actual.utf16.elementsEqual(expected.utf16)
            else { return nil }
            return selection
        }
    }
}
