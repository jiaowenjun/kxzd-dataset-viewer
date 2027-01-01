import CoreGraphics
import Foundation
import SwiftUI

/// 路径以各自纸面左上角为原点。每层合并为一条路径，平移和缩放时复用。
nonisolated struct ScanAnnotations: Sendable {
    var bodyFrame: CGRect?
    var humanFrame = false
    private(set) var layers: [AnnotationLayer: Drawing] = [:]

    // 仅用于对照模式的选项面板。数量优先取原图，补入仅在复刻页可用的图层。
    static func combining(_ scan: Self?, _ replica: Self?) -> Self? {
        guard var summary = scan else { return replica }
        if let replica {
            for (key, drawing) in replica.layers where summary.layers[key] == nil {
                summary.layers[key] = drawing
            }
        }
        return summary
    }

    func available(in group: AnnotationLayer.Group) -> [AnnotationLayer] {
        group.layers.filter { layers[$0] != nil }
    }

    struct Drawing: Sendable {
        var count = 0
        var outline = Path()
        var titleFill = Path()

        mutating func append(_ points: [CGPoint], titleEdges: Set<OpenEdge>?) {
            count += 1
            if let titleEdges, points.count == 4 {
                // 跨列书名的描边可能只有两条竖线，底色始终使用完整的圆角框。
                outline.addTitle(points, open: titleEdges)
                titleFill.addTitle(points, open: [])
            } else {
                outline.addPolygon(points)
                if titleEdges != nil { titleFill.addPolygon(points) }
            }
        }
    }

    enum OpenEdge: String, Decodable, Sendable { case top, bottom }

    mutating func append(_ points: [CGPoint], to layer: AnnotationLayer, open: Set<OpenEdge> = []) {
        guard points.count >= 3 else { return }
        layers[layer, default: Drawing()].append(points, titleEdges: layer == .bookTitle ? open : nil)
    }
}

private extension Path {
    nonisolated mutating func addPolygon(_ points: [CGPoint]) {
        move(to: points[0])
        for point in points.dropFirst() { addLine(to: point) }
        closeSubpath()
    }

    // 点序为左上、右上、右下、左下。开放端无横线、无圆角。
    nonisolated mutating func addTitle(_ points: [CGPoint], open: Set<ScanAnnotations.OpenEdge>) {
        let tl = points[0], tr = points[1], br = points[2], bl = points[3]
        let radius = 0.3 * hypot(tr.x - tl.x, tr.y - tl.y)
        if open.contains(.top) && open.contains(.bottom) {
            move(to: bl)
            addLine(to: tl)
            move(to: tr)
            addLine(to: br)
        } else if open.contains(.top) {
            move(to: tr)
            addCorner(from: tr, at: br, to: bl, radius: radius)
            addCorner(from: br, at: bl, to: tl, radius: radius)
            addLine(to: tl)
        } else if open.contains(.bottom) {
            move(to: bl)
            addCorner(from: bl, at: tl, to: tr, radius: radius)
            addCorner(from: tl, at: tr, to: br, radius: radius)
            addLine(to: br)
        } else {
            move(to: CGPoint(x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2))
            addCorner(from: tl, at: tr, to: br, radius: radius)
            addCorner(from: tr, at: br, to: bl, radius: radius)
            addCorner(from: br, at: bl, to: tl, radius: radius)
            addCorner(from: bl, at: tl, to: tr, radius: radius)
            closeSubpath()
        }
    }

    nonisolated mutating func addCorner(from: CGPoint, at: CGPoint, to: CGPoint, radius: CGFloat) {
        let a = hypot(from.x - at.x, from.y - at.y)
        let b = hypot(to.x - at.x, to.y - at.y)
        let r = min(radius, a / 2, b / 2)
        guard r > 0 else { addLine(to: at); return }
        addLine(to: CGPoint(x: at.x + (from.x - at.x) * r / a, y: at.y + (from.y - at.y) * r / a))
        addQuadCurve(
            to: CGPoint(x: at.x + (to.x - at.x) * r / b, y: at.y + (to.y - at.y) * r / b),
            control: at
        )
    }
}
