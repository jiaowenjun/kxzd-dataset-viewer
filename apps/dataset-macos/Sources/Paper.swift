import AppKit

extension Layer {
    var color: NSColor {
        switch self {
        case .frame: return .systemOrange
        case .columns: return .systemBlue
        case .notes: return .systemGreen
        case .tail: return .systemRed
        case .large: return .systemPurple
        case .small: return NSColor(srgbRed: 0, green: 0.62, blue: 0.72, alpha: 1)
        case .circle: return .systemIndigo
        case .titles: return .systemPink
        }
    }
}

struct Paper {
    let page: LoadedPage
    let scan: Bool

    // 两侧均采用左上原点。原图的单位为像素，复刻页的单位为小字格。
    var frame: CGRect {
        if scan, let image = page.scan {
            return CGRect(x: 0, y: 0, width: image.width, height: image.height)
        }
        let top: CGFloat = page.document?.hasRaised == true ? -2.7 : -0.7
        return CGRect(x: -0.95, y: top, width: 17.9, height: 24.7 - top)
    }

    var focus: CGRect {
        guard scan, let body = page.document?.body else { return frame }
        let raised = page.document?.hasRaised == true ? 2.75 : 0.0
        let crop = body.insetBy(dx: -body.width * 0.06, dy: -body.height * 0.03)
            .union(CGRect(x: body.minX, y: body.minY - body.height * raised / 24,
                          width: body.width, height: body.height))
        let visible = crop.intersection(frame)
        return visible.isEmpty ? frame : visible
    }

    func draw(_ ctx: CGContext, scale: CGFloat, selection: NSRange, layers: Set<Layer>, marks: [NSRange] = []) {
        if scan, let image = page.scan {
            ctx.saveGState()
            ctx.interpolationQuality = .high
            ctx.translateBy(x: 0, y: frame.height)
            ctx.scaleBy(x: 1, y: -1)
            ctx.draw(image, in: frame)
            ctx.restoreGState()
        } else {
            ctx.setFillColor(CGColor(red: 1, green: 0.989, blue: 0.945, alpha: 1))
            ctx.fill(frame)
        }
        guard let doc = page.document else { return }
        func highlight(_ grid: CGRect?, _ outline: CGPath?) {
            if scan, let outline {
                ctx.addPath(outline)
                ctx.fillPath()
            } else if !scan, let grid {
                ctx.fill(grid)
            }
        }
        if !marks.isEmpty {
            ctx.setFillColor(CGColor(red: 1, green: 0.8, blue: 0, alpha: 0.24))
            for cell in doc.cells where marks.contains(where: cell.intersects) && !cell.intersects(selection) {
                highlight(cell.grid, cell.outline)
            }
            for space in doc.selectionSpaces where !space.included(in: selection) && marks.contains(where: space.included) {
                highlight(space.grid, space.outline)
            }
        }
        if selection.length > 0 {
            ctx.setFillColor(CGColor(red: 1, green: 0.62, blue: 0.04, alpha: 0.39))
            for cell in doc.cells where cell.intersects(selection) {
                highlight(cell.grid, cell.outline)
            }
            for space in doc.selectionSpaces where space.included(in: selection) {
                highlight(space.grid, space.outline)
            }
        }
        if scan {
            ctx.setLineWidth(1.35 / scale)
            for layer in Layer.allCases where layers.contains(layer) {
                ctx.setStrokeColor(layer.color.cgColor)
                ctx.setLineDash(phase: 0, lengths: layer == .notes ? [5 / scale, 3 / scale] : [])
                if layer == .titles {
                    for title in doc.titles {
                        if let path = title.outline {
                            drawTitle(title, in: path.boundingBoxOfPath, ctx)
                        }
                    }
                } else {
                    for path in doc.layers[layer] ?? [] { ctx.addPath(path) }
                    ctx.strokePath()
                }
            }
        } else {
            drawLayout(doc, ctx, scale)
        }
    }

    private func drawLayout(_ doc: Document, _ ctx: CGContext, _ scale: CGFloat) {
        let ink = CGColor(red: 0.115, green: 0.095, blue: 0.07, alpha: 1)
        ctx.setFillColor(ink)
        ctx.setStrokeColor(ink)
        let thin = max(0.022, 0.7 / scale)
        let left = page.ref.number.isMultiple(of: 2)
        let edge: CGFloat = left ? 16.27 : -0.27
        let fold: CGFloat = left ? -0.95 : 16.95
        let raised = doc.cells.compactMap(\.grid).filter { $0.minY < 0 }.first

        // 书脑一侧开放，抬头字向上延展两格。
        func border(_ start: CGFloat, _ end: CGFloat, _ offset: CGFloat, _ line: CGFloat) {
            ctx.setLineWidth(line)
            ctx.move(to: CGPoint(x: start, y: -offset))
            if let r = raised {
                ctx.addLine(to: CGPoint(x: r.minX - offset, y: -offset))
                ctx.addLine(to: CGPoint(x: r.minX - offset, y: r.minY - offset))
                ctx.addLine(to: CGPoint(x: r.maxX + offset, y: r.minY - offset))
                ctx.addLine(to: CGPoint(x: r.maxX + offset, y: -offset))
            }
            ctx.addLine(to: CGPoint(x: end, y: -offset))
            ctx.strokePath()
            ctx.strokeLineSegments(between: [.init(x: start, y: 24 + offset), .init(x: end, y: 24 + offset)])
        }
        border(min(edge, fold), max(edge, fold), 0.27, 0.18)
        ctx.strokeLineSegments(between: [.init(x: edge, y: -0.36), .init(x: edge, y: 24.36)])
        border(min(0, fold), max(16, fold), 0, thin)
        for i in 0...8 {
            let x = CGFloat(i * 2)
            ctx.strokeLineSegments(between: [.init(x: x, y: 0), .init(x: x, y: 24)])
        }
        drawRegister(doc.register, left: left, ctx)
        for cell in doc.cells {
            guard let rect = cell.grid else { continue }
            if cell.circled { ctx.strokeEllipse(in: rect.insetBy(dx: 0.14, dy: 0.14)) }
            let size: CGFloat = cell.large ? (cell.circled ? 1.45 : 1.8) : 0.8
            page.fonts.draw(cell.text, in: cell.circled ? rect.insetBy(dx: 0.2, dy: 0.2) : rect,
                            large: cell.large, size: size, context: ctx)
        }
        for title in doc.titles {
            if let rect = title.grid { drawTitle(title, in: rect, ctx) }
        }
    }

    private func drawTitle(_ title: Region, in rect: CGRect, _ ctx: CGContext) {
        let r = rect.width * 0.3
        let top = title.open_edges?.contains("top") == true ? 2 * r : 0
        let bottom = title.open_edges?.contains("bottom") == true ? 2 * r : 0
        ctx.saveGState()
        ctx.clip(to: rect.insetBy(dx: -r * 0.3, dy: -r * 0.3))
        let extended = CGRect(x: rect.minX, y: rect.minY - top,
                              width: rect.width, height: rect.height + top + bottom)
        ctx.addPath(CGPath(roundedRect: extended, cornerWidth: r, cornerHeight: r, transform: nil))
        ctx.strokePath()
        ctx.restoreGState()
    }

    private func drawRegister(_ register: String, left: Bool, _ ctx: CGContext) {
        let x: CGFloat = left ? 0 : 16
        let fold = x + (left ? -0.95 : 0.95)
        let center = (x + fold) / 2
        ctx.strokeLineSegments(between: [.init(x: fold, y: 5.04), .init(x: x, y: 5.04),
                                         .init(x: fold, y: 5.64), .init(x: x, y: 5.95),
                                         .init(x: fold, y: 18.85), .init(x: x, y: 18.85)])
        ctx.addLines(between: [.init(x: x, y: 5.15), .init(x: fold, y: 5.15),
                               .init(x: fold, y: 5.52), .init(x: x, y: 5.83)])
        ctx.fillPath()
        func label(_ value: String, x: CGFloat, y: CGFloat, height: CGFloat) {
            page.fonts.draw(value, in: CGRect(x: x - 0.45, y: y, width: 0.9, height: height),
                            large: false, size: 0.74, context: ctx)
        }
        label("康熙字典", x: fold, y: 0.3, height: 4)
        let parts = register.split(separator: " ").map(String.init)
        guard let leaf = parts.last, parts.count > 1 else { return }
        let groups = parts.dropLast()
        let pitch = min(1, 10.3 / CGFloat(groups.reduce(0) { $0 + $1.count } + groups.count - 1))
        var y: CGFloat = 6.1
        for group in groups {
            let height = pitch * CGFloat(group.count)
            label(group, x: center, y: y, height: height)
            y += height + pitch
        }
        let height = min(2.1, CGFloat(leaf.count) * 0.63)
        label(leaf, x: center, y: 18.6 - height, height: height)
    }
}
