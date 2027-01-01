import CoreGraphics
import SwiftUI

/// 选区与常规线框独立，只在端点改变时重新建立两份纸面路径。
nonisolated struct SelectionProjection {
    struct Drawing {
        var path = Path()
        var bounds = CGRect.null
        var head = CGRect.null

        mutating func append(_ cell: PageSelectionIndex.Cell, on paper: SelectionPaper, backward: Bool) {
            let box = cell.box(on: paper)
            guard !box.isNull else { return }
            if paper == .scan {
                path.addLines(cell.polygon)
                path.closeSubpath()
            } else {
                path.addRect(box)
            }
            bounds = bounds.union(box)
            if head.isNull || !backward { head = box }
        }
    }

    var scan = Drawing()
    var replica = Drawing()
    private(set) var scanMarks = Path()
    private(set) var replicaMarks = Path()
    private(set) var textMarks: [NSRange] = []
    private(set) var searchHit = false
    private(set) var replicaIDs = Set<String>()
    private(set) var caret = false

    init() {}

    init(_ selection: ReaderSelection, index: PageSelectionIndex, text: String, matches: [ReaderSelection] = []) {
        caret = selection.caret
        searchHit = !matches.isEmpty
        // 搜索从命中首字开始看，普通拖选则跟随活动端。
        let first = searchHit || selection.backward
        for cell in index.selected(selection, in: text) {
            scan.append(cell, on: .scan, backward: first)
            replica.append(cell, on: .replica, backward: first)
            if !cell.replicaBox.isNull { replicaIDs.insert(cell.id) }
        }
        guard matches.count > 1 else { return }
        var marked = Set<String>()
        for match in matches where match.range != selection.range {
            textMarks.append(match.range)
            for cell in index.selected(match, in: text) {
                // 合字内的多处文本命中共享纸面格，主选区优先。
                guard NSIntersectionRange(cell.range, selection.range).length == 0,
                      marked.insert(cell.id).inserted else { continue }
                if !cell.scanBox.isNull {
                    scanMarks.addLines(cell.polygon)
                    scanMarks.closeSubpath()
                }
                if !cell.replicaBox.isNull { replicaMarks.addRect(cell.replicaBox) }
            }
        }
    }
}

/// 由按下时的命中和修饰键确定手势。开始平移后，即使经过别的字格也不切换为选字。
nonisolated enum PaperGesture: Equatable {
    case pan
    case select(anchor: String, initial: ReaderSelection)
    case pendingClick(ReaderSelection?)

    static func begin(
        on paper: SelectionPaper, hit: PageSelectionIndex.Cell?, clicks: Int,
        option: Bool, shift: Bool, anchor: PageSelectionIndex.Cell?
    ) -> Self {
        if option { return .pan }
        guard let hit, !hit.empty else { return .pendingClick(nil) }
        if shift {
            let start = anchor ?? hit
            return .select(anchor: start.id, initial: .between(start.range, hit.range))
        }
        if clicks >= 2 { return .select(anchor: hit.id, initial: ReaderSelection(range: hit.range)) }
        let caret = ReaderSelection(range: NSRange(location: NSMaxRange(hit.range), length: 0))
        return paper == .scan ? .pendingClick(caret) : .select(anchor: hit.id, initial: caret)
    }

    static func edgeDelta(at point: CGPoint, in bounds: CGRect) -> CGPoint {
        func step(_ distance: CGFloat) -> CGFloat { min(22, max(0, 28 - distance) * 0.6) }
        return CGPoint(
            x: step(point.x - bounds.minX) - step(bounds.maxX - point.x),
            y: step(point.y - bounds.minY) - step(bounds.maxY - point.y)
        )
    }
}
