import CoreGraphics
import Foundation
import SwiftUI

/// 与 Web 共用原图核对过的页码区间，包含首尾两页。空栏没有字格，不能靠文字列数推断栏数。
private nonisolated struct ColumnRules: Decodable {
    struct RowOverride: Decodable {
        let pages, rows: [Int]
        let spans: [ClosedRange<Int>]
    }

    let unruled: [ClosedRange<Int>]
    let radicalIndexes: [ClosedRange<Int>]
    let rhymeRowOverrides: [RowOverride]

    static let book: ColumnRules = {
        guard let url = Bundle.main.url(forResource: "column-rules", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let rules = try? JSONDecoder().decode(Self.self, from: data) else {
            assertionFailure("无法读取 column-rules.json")
            return Self(unruled: [], radicalIndexes: [], rhymeRowOverrides: [])
        }
        return rules
    }()
}

/// 《等韻》界栏和掌图。采用与 Web 版 RhymeRules 相同的版面坐标，指节文字来自字格。
nonisolated enum RhymeRules {
    static func path(for paper: ReplicaPaper) -> Path {
        let width = paper.grid.width / 2
        let height = paper.grid.height
        var path = Path()
        func line(_ x: CGFloat, _ y: CGFloat, _ endX: CGFloat, _ endY: CGFloat) {
            path.move(to: CGPoint(x: x, y: y))
            path.addLine(to: CGPoint(x: endX, y: endY))
        }
        func vertical(_ xs: [CGFloat], from top: CGFloat = 0) {
            for x in xs { line(x, top, x, height) }
        }
        func rows(_ left: Int, _ right: Int) {
            let overrides = ColumnRules.book.rhymeRowOverrides.filter { $0.pages.contains(paper.pageNumber) }
            for y in [2, 6, 10, 14] {
                let spans = overrides.first { $0.rows.contains(y) }?.spans ?? [left...right]
                for span in spans {
                    line(CGFloat(span.lowerBound), CGFloat(y), CGFloat(span.upperBound), CGFloat(y))
                }
            }
        }
        let odd = !paper.pageNumber.isMultiple(of: 2)
        switch paper.grid.chart {
        case .text, nil:
            let rules = ColumnRules.book
            guard !rules.unruled.contains(where: { $0.contains(paper.pageNumber) }) else { return path }
            if paper.grid.extended || rules.radicalIndexes.contains(where: { $0.contains(paper.pageNumber) }) {
                vertical((1..<Int(width)).map { CGFloat($0) })
            }
        case .sounds:
            break
        case .end:
            vertical([5, 9])
        case .mixed:
            // 在 8 × 16 的等距底图中只给左半幅画线。
            for x in 1...4 {
                let position = CGFloat(x) * width / 8
                line(position, 0, position, height)
            }
        case .palm:
            vertical([1, 5, 6, 7])
            vertical([2, 3, 4], from: 8)
            line(1, 8, 5, 8)
            path.addPath(palm, transform: CGAffineTransform(translationX: 1, y: 0))
        case .chapter:
            vertical(odd ? [18] : [1])
            vertical(odd ? [2, 6, 10, 14] : [3, 7, 12, 17], from: 2)
            rows(odd ? 0 : 1, odd ? 18 : 19)
        case .guide:
            vertical([9])
            vertical([1, 2, 3, 4, 5, 6, 7, 8], from: 1)
            for y in stride(from: 1, through: 15, by: 2) { line(0, CGFloat(y), 9, CGFloat(y)) }
        case .table:
            vertical(odd ? [4, 8, 12] : [1, 2, 4, 8])
            rows(odd ? 0 : 1, odd ? 12 : 13)
            if [283, 284].contains(paper.pageNumber) {
                let clouds: [(CGFloat, CGFloat)] = odd ? [(0, 4), (4, 4), (8, 4)] : [(2, 2), (4, 4), (8, 5)]
                for (x, span) in clouds {
                    let transform = CGAffineTransform(translationX: x, y: 11).scaledBy(x: span / 4, y: 1)
                    path.addPath(cloud, transform: transform)
                }
            }
        }
        let inner = paper.inner
        return path.applying(CGAffineTransform(translationX: inner.minX, y: inner.minY)
            .scaledBy(x: inner.width / width, y: inner.height / height))
    }

    private static let cloud = Path { p in
        p.move(to: .zero)
        for (cx, cy, x, y): (CGFloat, CGFloat, CGFloat, CGFloat) in [
            (0.4, 0, 0.66, 0.27), (1.1, 0.15, 1.38, 0.55), (1.8, 0.47, 2, 0.95),
            (2.2, 0.47, 2.62, 0.55), (2.9, 0.15, 3.34, 0.27), (3.6, 0, 4, 0)
        ] {
            p.addQuadCurve(to: CGPoint(x: x, y: y), control: CGPoint(x: cx, y: cy))
        }
    }

    private static let palm = Path { p in
        func move(_ x: CGFloat, _ y: CGFloat) { p.move(to: CGPoint(x: x, y: y)) }
        func line(_ x: CGFloat, _ y: CGFloat) { p.addLine(to: CGPoint(x: x, y: y)) }
        func curve(_ cx: CGFloat, _ cy: CGFloat, _ x: CGFloat, _ y: CGFloat) {
            p.addQuadCurve(to: CGPoint(x: x, y: y), control: CGPoint(x: cx, y: cy))
        }
        move(1.5, 6.6)
        curve(0.6, 5.6, 0.62, 2.45)
        line(0.68, 2)
        curve(0.9, 2.15, 1.05, 3.48)
        curve(1.37, 3.7, 1.3, 4.25)
        curve(1.55, 4.35, 1.39, 5.14)
        move(0.62, 3.32)
        curve(0.9, 3.05, 0.69, 2.07)
        move(1.35, 4.15)
        curve(1.43, 3.91, 1.5, 1)
        curve(1.71, -0.06, 2, 0.98)
        curve(2.23, -0.25, 2.5, 0.91)
        curve(2.77, -0.2, 2.94, 1.45)
        curve(3.12, 0.63, 3.26, 1.71)
        line(3.35, 4.45)
        curve(3.4, 5.8, 2.8, 6.6)
        line(1.5, 6.6)
        move(1.5, 1.1)
        curve(1.71, 0.55, 2, 1.08)
        move(2, 0.98)
        curve(2.23, 0.38, 2.5, 1)
        move(2.5, 0.91)
        curve(2.77, 0.37, 2.94, 1.45)
        move(2, 1)
        line(1.96, 4)
        move(2.5, 0.95)
        line(2.52, 4)
        move(2.94, 1.4)
        line(2.99, 3.94)
        move(2.92, 4)
        curve(2.01, 4.92, 2.76, 6)
        move(1.42, 4.1)
        curve(2.44, 4.75, 1.48, 6)
        move(1.5, 6.6)
        curve(1.5, 6.9, 1, 7.28)
        curve(0.69, 7.4, 0.94, 7.8)
        curve(1.05, 7.9, 1.29, 7.68)
        curve(1.49, 7.84, 1.68, 7.68)
        curve(1.86, 7.83, 2.04, 7.68)
        curve(2.22, 7.84, 2.4, 7.68)
        curve(2.61, 7.82, 2.95, 7.68)
        curve(3.58, 8, 3.17, 7.28)
        line(2.8, 6.6)
        move(1.36, 6.95)
        line(2.98, 6.9)
        move(0.98, 7.28)
        line(1.26, 7.24)
        line(1.46, 6.98)
        line(1.57, 7.26)
        line(1.78, 7)
        line(1.89, 7.31)
        line(2.08, 7)
        line(2.23, 7.3)
        line(2.39, 7)
        line(2.55, 7.31)
        line(2.7, 7)
        line(2.86, 7.28)
        line(2.95, 7)
        line(3.15, 7.28)
        for dy: CGFloat in [0, 0.06] {
            for y: CGFloat in [1.65, 2.55, 3.55] {
                move(1.5, y + dy)
                curve(1.75, y + dy - 0.05, 2, y + dy)
                curve(2.25, y + dy + 0.05, 2.5, y + dy)
                curve(2.75, y + dy - 0.05, 2.95, y + dy)
            }
            for y: CGFloat in [2.05, 2.74, 3.7] {
                move(2.98, y + dy)
                line(3.28, y + dy)
            }
        }
    }
}
