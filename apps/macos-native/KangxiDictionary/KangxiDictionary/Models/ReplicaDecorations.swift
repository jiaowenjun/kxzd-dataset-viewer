import CoreGraphics
import Foundation
import SwiftUI

nonisolated enum RhymeMark: String, Sendable {
    case open = "○", dot = "⊙", solid = "●", left = "◐", right = "◑", bottom = "◒", top = "◓"

    func fill(in rect: CGRect) -> Path {
        var path = Path()
        switch self {
        case .open: break
        case .solid: path.addEllipse(in: rect)
        case .dot: path.addEllipse(in: rect.insetBy(dx: 0.34 * rect.width, dy: 0.34 * rect.height))
        default:
            let start: Double = switch self {
            case .left: 90
            case .right: -90
            case .top: 180
            default: 0
            }
            path.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: rect.width / 2,
                        startAngle: .degrees(start), endAngle: .degrees(start + 180), clockwise: false)
            path.closeSubpath()
        }
        return path
    }
}

/// 复刻字形、清浊符号和合字小框仍属于原字格，选文时跟随字色。
nonisolated struct ReplicaDecorations: Sendable {
    struct Shape: Sendable {
        let cellID: String
        let fill: Path
        let stroke: Path
    }
    let rules: Path
    let seamBoxes: [CGRect]
    var shapes: [Shape] = []

    init(paper: ReplicaPaper, layout: PageLayout) {
        rules = RhymeRules.path(for: paper, layout: layout)
        seamBoxes = layout.seams.map(paper.seamBox)
    }

    mutating func typeset(
        _ cell: PageLayout.Cell, text: String, box: CGRect, paper: ReplicaPaper, fonts: BookFonts,
        letters: inout [ReplicaPage.Letter], rings: inout [ReplicaPage.Ring]
    ) {
        let chart = paper.grid.chart
        let w = box.width, h = box.height
        func square(_ d: CGFloat) -> CGRect {
            CGRect(x: box.midX - d / 2, y: box.midY - d / 2, width: d, height: d)
        }
        func put(_ scalar: Unicode.Scalar, _ x: CGFloat, _ y: CGFloat, _ size: CGFloat,
                 aspect: CGFloat = 1, large: Bool = false) {
            let center = CGPoint(x: box.minX + x * w, y: box.minY + y * h)
            let face = fonts.resolve(scalar, large: large, rhyme: chart != nil)
            letters.append(.init(cellID: cell.id, face: face, center: center, width: size * aspect, height: size))
        }
        if cell.large && !cell.circled && !cell.ligature && (153...174).contains(paper.pageNumber),
           let path = PrintedForms.outline(page: paper.pageNumber, text: text, in: box) {
            shapes.append(Shape(cellID: cell.id, fill: path, stroke: Path()))
            return
        }
        if let composition = cell.composition {
            // 保留原格的选区与读序，仅改变格内的各码点位置。
            if composition == .diagonal && chart != .chapter {
                shapes.append(Shape(cellID: cell.id, fill: Path(), stroke: Path(box)))
            }
            for (i, scalar) in text.unicodeScalars.enumerated() {
                switch composition {
                case .diagonal:
                    let size = chart == .chapter ? w * 0.55 : min(w * 0.45, h * 0.43)
                    put(scalar, i == 0 ? 0.75 : 0.25, i == 0 ? 0.25 : 0.75, size)
                case .horizontal:
                    put(scalar, i == 0 ? 0.8 : 0.3, 0.5, w * (i == 0 ? 0.37 : 0.64))
                case .twoColumns:
                    put(scalar, i < 2 ? 0.75 : 0.25, i.isMultiple(of: 2) ? 0.25 : 0.75, min(w * 0.47, h * 0.48))
                }
            }
            return
        }
        if chart != nil && cell.large && !cell.circled, let mark = RhymeMark(rawValue: text) {
            let d = cell.raised ? min(w * 0.65, h * 0.6) : min(w * 0.72, h * 0.62)
            let rect = square(d)
            shapes.append(Shape(cellID: cell.id, fill: mark.fill(in: rect), stroke: Path(ellipseIn: rect)))
            return
        }

        var size = min(w * 0.94, h * 0.92)
        var aspect: CGFloat = 1
        if !cell.large {
            size = min(w * 0.92, h * 0.92)
        } else if cell.circled {
            let d = chart == nil ? min(w, h) * 0.85 : min(w * 0.7, h * 0.59)
            rings.append(.init(cellID: cell.id, rect: square(d)))
            size = d * (chart == nil ? 0.8 : 0.7)
        } else if chart == .chapter {
            size = h * 0.77
            aspect = 0.76
        } else if chart == .table {
            let caption = paper.pageNumber == 284 && cell.box.minX == 20 && (11...13).contains(cell.box.minY)
            size = h * (caption ? 0.975 : 0.82)
            aspect = caption ? 1 : 0.88
        } else if chart == .palm && cell.box.minY < 8 && [4, 6].contains(cell.box.minX) {
            size = h * 0.55
        } else if chart == .mixed {
            size = cell.box.minX < 8 ? h * 0.92 : h * 0.82
        } else if chart == .sounds {
            size = min(w * 0.92, h * 0.82)
        }
        let count = CGFloat(text.unicodeScalars.count)
        let preferLarge = cell.large && !paper.grid.smallFace && !(cell.circled && chart != nil)
        for (i, scalar) in text.unicodeScalars.enumerated() where !scalar.properties.isWhitespace {
            let height = count > 1 ? min(size, h / count * 0.94) : size
            put(scalar, 0.5, (CGFloat(i) + 0.5) / count, height, aspect: aspect * size / height, large: preferLarge)
        }
    }
}

/// 与 Web 共用《辨似》的逐页轮廓。资源是 128 × 128 坐标的闭合折线，同一字在不同页的印形可能不同。
private nonisolated enum PrintedForms {
    static let outlines: [String: [String: String]] = {
        guard let url = Bundle.main.url(forResource: "biansi-outlines", withExtension: "json"),
              let data = try? Data(contentsOf: url) else { return [:] }
        return (try? JSONDecoder().decode([String: [String: String]].self, from: data)) ?? [:]
    }()

    static func outline(page: Int, text: String, in box: CGRect) -> Path? {
        guard let source = outlines[String(page)]?[text] else { return nil }
        let scale = min(box.width, box.height) / 128
        var path = Path()
        for contour in source.split(separator: "Z") {
            let values = contour.split { $0 == "M" || $0.isWhitespace }.compactMap { Int($0) }
            guard values.count >= 4, values.count.isMultiple(of: 2) else { return nil }
            for i in stride(from: 0, to: values.count, by: 2) {
                let point = CGPoint(x: box.midX + CGFloat(values[i] - 64) * scale,
                                    y: box.midY + CGFloat(values[i + 1] - 64) * scale)
                if i == 0 { path.move(to: point) }
                else { path.addLine(to: point) }
            }
            path.closeSubpath()
        }
        return path
    }
}
