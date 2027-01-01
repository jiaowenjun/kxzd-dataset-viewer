import CoreGraphics
import SwiftUI

/// 对应桌面端 dataset.css 的 .ocr-highlight、.ocr-text::selection 和 matrix.css 的 [data-selected]。
nonisolated enum SelectionPalette {
    static let scanFill = color(0xffed27, alpha: 0.45)
    static let scanBorder = color(0x713605)
    static let scanLineWidth: CGFloat = 1.8
    static let background = color(0xffdf78)
    static let ink = color(0x261900)

    private static func color(_ rgb: Int, alpha: CGFloat = 1) -> CGColor {
        CGColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
                blue: CGFloat(rgb & 255) / 255, alpha: alpha)
    }
}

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
    private(set) var replicaIDs = Set<String>()
    private(set) var caret = false

    init() {}

    init(_ selection: ReaderSelection, index: PageSelectionIndex, text: String) {
        caret = selection.caret
        for cell in index.selected(selection, in: text) {
            scan.append(cell, on: .scan, backward: selection.backward)
            replica.append(cell, on: .replica, backward: selection.backward)
            if !cell.replicaBox.isNull { replicaIDs.insert(cell.id) }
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
