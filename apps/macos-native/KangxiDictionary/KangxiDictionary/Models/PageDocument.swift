import CoreGraphics
import Foundation

/// 同一份已校验的单页标注派生出三个独立的阅读结果。
nonisolated struct PageDocument: Sendable {
    let annotations: ScanAnnotations
    let layout: PageLayout?
    let transcript: Transcript?
    var selectionIndex = PageSelectionIndex()
}

/// 字格位置以小字为单位。按原书从右至左排列，各列内部按阅读片段排序。
nonisolated struct PageLayout: Sendable {
    struct Cell: Sendable {
        let id: String
        let box: CGRect
        let text: String
        let circled: Bool
        let ligature: Bool
        var large: Bool { box.width == 2 }
        var raised: Bool { box.minY < 0 }
    }

    struct Column: Sendable {
        let id: String
        let box: CGRect
        let cells: [Cell]
        let runs: [CGRect]
    }

    struct Title: Sendable {
        let box: CGRect
        let edges: Set<ScanAnnotations.OpenEdge>
    }

    let columns: [Column]
    let titles: [Title]
    let register: PageRegister
    let spineLeft: Bool
}

nonisolated struct PageRegister: Sendable {
    let volume, radical, strokes, leaf: String

    init(_ value: String?) {
        let fields: [String]
        if let value, value.first == "{", value.last == "}" {
            fields = value.dropFirst().dropLast().split(whereSeparator: \.isWhitespace).map(String.init)
        } else {
            fields = []
        }
        volume = fields.count >= 2 ? fields[0] : ""
        radical = fields.count >= 3 ? fields[1] : ""
        strokes = fields.count >= 4 ? fields[2..<(fields.count - 1)].joined(separator: " ") : ""
        leaf = fields.count >= 2 ? fields.last ?? "" : ""
    }
}
