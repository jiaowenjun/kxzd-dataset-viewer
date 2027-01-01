import CoreGraphics
import CoreText
import SwiftUI

struct ReplicaRenderer: View {
    let replica: ReplicaPage
    let transform: CGAffineTransform
    let selection: SelectionProjection

    var body: some View {
        // 仅为可见阅读区创建画布，放大时重绘矢量字形。
        Canvas { context, _ in
            context.withCGContext { cg in
                replica.draw(in: cg, transform: transform, selection: selection)
            }
        }
    }
}

extension ReplicaPage {
    nonisolated func draw(
        in context: CGContext, transform: CGAffineTransform, selection: SelectionProjection = SelectionProjection()
    ) {
        guard transform.a > 0 else { return }
        context.saveGState()
        defer { context.restoreGState() }
        context.concatenate(transform)
        context.clip(to: ReplicaPaper.page)
        context.setFillColor(red: 0.993, green: 0.977, blue: 0.933, alpha: 1)
        context.fill(ReplicaPaper.page)
        // 实心底色必须先于书名框、圈线和字形绘制，合字共用同一格。
        if !selection.caret, !selection.replica.path.isEmpty {
            context.setFillColor(SelectionPalette.background)
            context.addPath(selection.replica.path.cgPath)
            context.fillPath()
        }
        context.setStrokeColor(gray: 0.13, alpha: 1)
        context.setFillColor(gray: 0.13, alpha: 1)
        context.setLineJoin(.round)
        paper.drawRules(in: context, scale: transform.a)
        if let titles = annotations.layers[.bookTitle] {
            context.addPath(titles.outline.cgPath)
            context.strokePath()
        }
        for ring in rings { context.strokeEllipse(in: ring) }
        let clip = context.boundingBoxOfClipPath
        for letter in letters {
            let center = letter.center
            guard clip.insetBy(dx: -letter.width, dy: -letter.height).contains(center) else { continue }
            let font = letter.face.font
            var glyph = letter.face.glyph
            var origin = letter.origin
            context.saveGState()
            if !selection.caret, let id = letter.cellID, selection.replicaIDs.contains(id) {
                context.setFillColor(SelectionPalette.ink)
            }
            context.translateBy(x: center.x, y: center.y)
            context.scaleBy(x: letter.width, y: -letter.height)
            context.textMatrix = .identity
            CTFontDrawGlyphs(font, &glyph, &origin, 1, context)
            context.restoreGState()
        }
        if selection.caret {
            context.setBlendMode(.difference)
            context.setFillColor(gray: 1, alpha: 1)
            context.addPath(selection.replica.path.cgPath)
            context.fillPath()
        }
    }
}

private extension ReplicaPaper {
    nonisolated func drawRules(in context: CGContext, scale: CGFloat) {
        let thin = 1 / scale
        let unit = Self.page.width / 1904
        let thick = max(2 / scale, 17 * unit + thin)
        let margin = max(0, 20 * unit - thin) + thick / 2
        let edge = spineLeft ? spine.minX : spine.maxX
        let side = spineLeft ? inner.maxX : inner.minX
        // 沿书脑一侧敞开。抬头延伸上边线，避免穿过字形。
        for inset: CGFloat in [margin, 0] {
            let top = inner.minY - inset
            let left = spineLeft ? edge : side - inset
            let right = spineLeft ? side + inset : edge
            context.setLineWidth(inset > 0 ? thick : thin)
            context.move(to: CGPoint(x: left, y: top))
            for box in raised {
                let bump = box.insetBy(dx: -inset, dy: -inset)
                context.addLine(to: CGPoint(x: bump.minX, y: top))
                context.addLine(to: bump.origin)
                context.addLine(to: CGPoint(x: bump.maxX, y: bump.minY))
                context.addLine(to: CGPoint(x: bump.maxX, y: top))
            }
            context.addLine(to: CGPoint(x: right, y: top))
            let outer = spineLeft ? right : left
            context.move(to: CGPoint(x: outer, y: top))
            context.addLine(to: CGPoint(x: outer, y: inner.maxY + inset))
            context.addLine(to: CGPoint(x: edge, y: inner.maxY + inset))
            context.strokePath()
        }
        let adjacent = spineLeft ? spine.maxX : spine.minX
        let y = spine.minY + 0.21 * spine.height
        context.move(to: CGPoint(x: adjacent, y: inner.minY))
        context.addLine(to: CGPoint(x: adjacent, y: inner.maxY))
        for line in [y, ruleY] {
            context.move(to: CGPoint(x: edge, y: line))
            context.addLine(to: CGPoint(x: adjacent, y: line))
        }
        let fishTop = y + 11 * unit
        let foldEnd = CGPoint(x: edge, y: fishTop + 35 * unit)
        let bodyEnd = CGPoint(x: adjacent, y: fishTop + 65 * unit)
        context.move(to: CGPoint(x: edge, y: foldEnd.y + 12 * unit))
        context.addLine(to: CGPoint(x: adjacent, y: bodyEnd.y + 12 * unit))
        context.strokePath()
        context.move(to: CGPoint(x: edge, y: fishTop))
        context.addLine(to: CGPoint(x: adjacent, y: fishTop))
        context.addLine(to: bodyEnd)
        context.addLine(to: foldEnd)
        context.closePath()
        context.fillPath()
    }
}
