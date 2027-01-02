import CoreGraphics
import CoreText
import SwiftUI

struct ReplicaRenderer: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiate
    @Environment(\.colorSchemeContrast) private var contrast
    let replica: ReplicaPage
    let transform: CGAffineTransform
    let selection: SelectionProjection
    var crop: CorrectionCrop? = nil

    var body: some View {
        let scheme = colorScheme
        // 仅为可见阅读区创建画布，放大时重绘矢量字形。
        Canvas { context, _ in
            context.withCGContext { cg in
                replica.draw(in: cg, transform: transform, colorScheme: scheme, selection: selection, crop: crop,
                             enhanced: contrast == .increased, differentiate: differentiate)
            }
        }
    }
}

extension ReplicaPage {
    nonisolated func draw(
        in context: CGContext, transform: CGAffineTransform, colorScheme: ColorScheme,
        selection: SelectionProjection = SelectionProjection(), crop: CorrectionCrop? = nil,
        enhanced: Bool = false, differentiate: Bool = false
    ) {
        guard transform.a > 0 else { return }
        context.saveGState()
        defer { context.restoreGState() }
        context.concatenate(transform)
        context.clip(to: ReplicaPaper.page)
        let dark = colorScheme == .dark
        let ink = enhanced ? CGColor(gray: dark ? 1 : 0, alpha: 1) : (dark ? DarkReaderPalette.ink : CGColor(gray: 0.13, alpha: 1))
        let background = dark ? DarkReaderPalette.paper : CGColor(red: 0.993, green: 0.977, blue: 0.933, alpha: 1)
        context.setFillColor(background)
        context.fill(ReplicaPaper.page)
        // 抬头字格伸出版框，桌面端这部分以阅读区底色衬底。
        if dark && !paper.raised.isEmpty {
            context.setFillColor(DarkReaderPalette.canvas)
            context.fill(paper.raised)
        }
        // 实心底色必须先于书名框、圈线和字形绘制，合字共用同一格。
        if !selection.replicaMarks.isEmpty {
            context.setFillColor(dark ? SelectionPalette.darkMark : SelectionPalette.mark)
            context.addPath(selection.replicaMarks.cgPath)
            context.fillPath()
        }
        if !selection.caret, !selection.replica.path.isEmpty {
            context.setFillColor(SelectionPalette.background)
            context.addPath(selection.replica.path.cgPath)
            context.fillPath()
        }
        if (differentiate || enhanced) && selection.searchHit {
            context.saveGState()
            context.setStrokeColor(ink)
            context.setLineWidth(1.5 / transform.a)
            context.setLineDash(phase: 0, lengths: [3 / transform.a, 2 / transform.a])
            context.addPath(selection.replicaMarks.cgPath)
            context.strokePath()
            context.restoreGState()
        }
        context.setStrokeColor(ink)
        context.setFillColor(ink)
        context.setLineJoin(.round)
        if let crop {
            context.setLineWidth(1 / transform.a)
            context.setAlpha(CorrectionPalette.contextOpacity)
            context.addPath(crop.surroundingTitles.outline.cgPath)
            context.strokePath()
            context.setAlpha(1)
            context.addPath(crop.titles.outline.cgPath)
            context.strokePath()
        } else {
            paper.drawRules(in: context, scale: transform.a)
            if !decorations.rules.isEmpty {
                context.setAlpha(paper.grid.chart == nil ? 0.55 : 0.75)
                context.addPath(decorations.rules.cgPath)
                context.strokePath()
                context.setAlpha(1)
            }
            if let titles = annotations.layers[.bookTitle] {
                context.addPath(titles.outline.cgPath)
                context.strokePath()
            }
        }
        for shape in decorations.shapes {
            context.saveGState()
            if let crop { context.setAlpha(crop.opacity(of: shape.cellID)) }
            if !selection.caret && selection.replicaIDs.contains(shape.cellID) {
                context.setFillColor(SelectionPalette.ink)
                context.setStrokeColor(SelectionPalette.ink)
            }
            context.addPath(shape.fill.cgPath)
            context.fillPath(using: .evenOdd)
            context.addPath(shape.stroke.cgPath)
            context.strokePath()
            context.restoreGState()
        }
        if crop == nil && !decorations.seamBoxes.isEmpty {
            context.setFillColor(background)
            context.fill(decorations.seamBoxes)
            context.setFillColor(ink)
        }
        // 圈线继承所在字的墨色，深色模式下选中后也能在黄底上看清。
        for ring in rings {
            if let crop { context.setAlpha(crop.opacity(of: ring.cellID)) }
            let selected = !selection.caret && selection.replicaIDs.contains(ring.cellID)
            context.setStrokeColor(selected ? SelectionPalette.ink : ink)
            context.strokeEllipse(in: ring.rect)
        }
        if crop != nil { context.setAlpha(1) }
        let clip = context.boundingBoxOfClipPath
        for letter in letters {
            let center = letter.center
            guard clip.insetBy(dx: -letter.width, dy: -letter.height).contains(center) else { continue }
            let font = letter.face.font
            var glyph = letter.face.glyph
            var origin = letter.origin
            context.saveGState()
            if let crop { context.setAlpha(crop.opacity(of: letter.cellID)) }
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
        if dark {
            let width = 1 / transform.a
            context.setBlendMode(.normal)
            context.setStrokeColor(DarkReaderPalette.paperBorder)
            context.stroke(ReplicaPaper.page.insetBy(dx: width / 2, dy: width / 2), width: width)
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
