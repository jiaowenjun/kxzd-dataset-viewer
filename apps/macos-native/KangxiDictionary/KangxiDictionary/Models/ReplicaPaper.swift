import CoreGraphics
import CoreText
import Foundation

/// 采用桌面端的第 312 页纸面基准。原图像素坐标不参与逻辑格定位。
nonisolated struct ReplicaPaper: Sendable {
    static let page = CGRect(x: 0, y: 0, width: 1891, height: 3284)
    let grid: PageLayout.Grid
    let pageNumber: Int
    let inner: CGRect
    let spineLeft: Bool
    let raised: [CGRect]
    private var raisedMarks: CGRect = .null
    // 版心和鱼尾沿用常规字号，正文的格距独立变化。
    var unit: CGFloat { inner.width / 16 }
    var row: CGFloat { inner.height / 24 }
    var ruleY: CGFloat { inner.minY + inner.height * 0.747 + 88 * Self.page.width / 1904 }
    var spine: CGRect {
        CGRect(x: spineLeft ? 0 : inner.maxX, y: inner.minY, width: unit, height: inner.height)
    }
    var focus: CGRect {
        // 版框适配另留 6% 横向安全边距，确保一整格宽的鱼尾也在可见区。
        let body = raised.reduce(inner.union(raisedMarks)) { $0.union($1) }
        return body.insetBy(dx: -unit * 0.05, dy: 0)
    }

    init(layout: PageLayout) {
        let width: CGFloat = 1607.072 - 77.544
        let origin = layout.spineLeft ? width / 16 : Self.page.width - width - width / 16
        let box = CGRect(x: origin, y: 693.914, width: width, height: 2932.585 - 693.914)
        inner = box
        spineLeft = layout.spineLeft
        grid = layout.grid
        pageNumber = layout.page
        var extensions: [CGRect] = []
        for cell in layout.columns.flatMap(\.cells) where cell.raised {
            let rect = Self.project(cell.box, into: box, grid: layout.grid)
            if layout.grid.chart != nil && RhymeMark(rawValue: cell.text) != nil {
                // 图外的清浊符号要纳入「适合版框」，但不在边框上加抬头框。
                raisedMarks = raisedMarks.union(Self.markBox(rect))
            } else {
                extensions.append(rect)
            }
        }
        raised = extensions.sorted { $0.minX < $1.minX }
    }

    private static func markBox(_ rect: CGRect) -> CGRect {
        rect.offsetBy(dx: 0, dy: -37 * Self.page.width / 1904)
    }

    private static func project(_ rect: CGRect, into box: CGRect, grid: PageLayout.Grid) -> CGRect {
        // 第 200 页左四列十六行、右七列十八行，左右各占半版。
        let mixed = grid.chart == .mixed
        func column(_ x: CGFloat) -> CGFloat {
            guard mixed else { return box.minX + x * box.width / grid.width }
            if x <= 8 { return box.minX + x * box.width / 16 }
            return box.midX + (x - 8) * box.width / 28
        }
        let pitch = box.height / (mixed && rect.minX < 8 ? 16 : grid.height)
        return CGRect(x: column(rect.minX), y: box.minY + rect.minY * pitch,
                      width: column(rect.maxX) - column(rect.minX), height: rect.height * pitch)
    }

    func project(_ gridBox: CGRect) -> CGRect { Self.project(gridBox, into: inner, grid: grid) }

    /// 文字、线框、复刻命中和勘误裁片共用实际字格。
    func cellBox(_ cell: PageLayout.Cell) -> CGRect {
        let x = cell.box.minX, y = cell.box.minY
        let box = project(cell.box)
        if grid.chart == .palm && (x == 4 || x == 6) && y < 8 {
            return box.offsetBy(dx: box.width * (x == 6 ? 0.24 : 0.23), dy: -0.24 * box.height)
        }
        if pageNumber == 284 && grid.chart == .table && x == 20 && (11...13).contains(y) {
            let offset = (0.5 + (12 - y) / 3) * box.height
            return box.insetBy(dx: 0, dy: box.height / 6).offsetBy(dx: 0, dy: offset)
        }
        if cell.raised && grid.chart != nil && RhymeMark(rawValue: cell.text) != nil {
            return Self.markBox(box)
        }
        return box
    }

    func seamBox(_ seam: PageLayout.Seam) -> CGRect {
        let center = project(CGRect(origin: seam.center, size: .zero)).origin
        let size = inner.height / grid.height * 0.62
        return CGRect(x: center.x - size / 2, y: center.y - size / 2, width: size, height: size)
    }

    func outlines(for layout: PageLayout) -> ScanAnnotations {
        var result = ScanAnnotations(bodyFrame: focus)
        result.append(inner.vertices, to: .frame)
        for column in layout.columns {
            result.append(project(column.box).vertices, to: .body)
            for run in column.runs { result.append(project(run).vertices, to: .small) }
            for cell in column.cells where !cell.text.isEmpty {
                let layer: AnnotationLayer = cell.large ? (cell.circled ? .circledGlyph : .largeGlyph) : .smallGlyph
                result.append(cellBox(cell).vertices, to: layer)
            }
        }
        for seam in layout.seams {
            result.append(seamBox(seam).vertices, to: .seam)
        }
        for title in layout.titles {
            result.append(project(title.box).vertices, to: .bookTitle, open: title.edges)
        }
        return result
    }
}

private extension CGRect {
    nonisolated var vertices: [CGPoint] {
        [origin, CGPoint(x: maxX, y: minY), CGPoint(x: maxX, y: maxY), CGPoint(x: minX, y: maxY)]
    }
}

/// 勘误裁片用排版网格判断是否跨列，避免原图的倾斜、合字或大小字混排影响判断。
nonisolated struct CorrectionCrop: Sendable {
    let cells: [PageSelectionIndex.Cell]
    let selected: Set<String>
    let crossesColumns: Bool
    let scanBounds: CGRect
    let replicaBounds: CGRect
    let scanUnit: CGFloat
    private(set) var titles = ScanAnnotations.Drawing()
    private(set) var surroundingTitles = ScanAnnotations.Drawing()

    init(cells: [PageSelectionIndex.Cell], layout: PageLayout, scanSize: CGSize) {
        self.cells = cells
        selected = Set(cells.map(\.id))
        let paper = ReplicaPaper(layout: layout)
        let boxes = cells.map(\.replicaBox).filter { !$0.isNull }
        crossesColumns = boxes.first.map { first in
            boxes.dropFirst().contains { $0.minX != first.minX || $0.width != first.width }
        } ?? false
        let padding: CGFloat = crossesColumns ? 0.1 : 0
        scanUnit = scanSize.width / 20
        let margin = padding * scanUnit
        scanBounds = cells.reduce(CGRect.null) { $0.union($1.scanBox) }
            .insetBy(dx: -margin, dy: -margin).integral.intersection(CGRect(origin: .zero, size: scanSize))
        let inset = padding * paper.unit
        replicaBounds = boxes.reduce(CGRect.null) { $0.union($1) }
            .insetBy(dx: -inset, dy: -inset).integral.intersection(ReplicaPaper.page)

        // 只在选区边界拆开书名框，跨过边界的两段都保持开口。
        for title in layout.titles where paper.project(title.box).intersects(replicaBounds) {
            let box = title.box
            func included(_ y: CGFloat) -> Bool {
                let row = paper.project(CGRect(x: box.minX, y: y, width: box.width, height: 1))
                return boxes.contains { $0.contains(CGPoint(x: row.midX, y: row.midY)) }
            }
            var start = box.minY
            while start < box.maxY {
                let active = included(start)
                var end = start + 1
                while end < box.maxY && included(end) == active { end += 1 }
                var edges = title.edges
                if start > box.minY { edges.insert(.top) }
                if end < box.maxY { edges.insert(.bottom) }
                let piece = CGRect(x: box.minX, y: start, width: box.width, height: end - start)
                let points = paper.project(piece).vertices
                if active { titles.append(points, titleEdges: edges) }
                else if crossesColumns { surroundingTitles.append(points, titleEdges: edges) }
                start = end
            }
        }
    }

    func opacity(of id: String?) -> CGFloat {
        guard let id else { return 0 }
        if selected.contains(id) { return 1 }
        return crossesColumns ? CorrectionPalette.contextOpacity : 0
    }
}

/// 预先计算字形、基线和版心位置，缩放时只需变换整个纸面。
nonisolated struct ReplicaPage: Sendable {
    struct Ring: Sendable {
        let cellID: String
        let rect: CGRect
    }

    struct Letter: Sendable {
        let cellID: String?
        let face: BookFonts.Face
        let center: CGPoint
        let width, height: CGFloat
        let origin: CGPoint

        init(cellID: String?, face: BookFonts.Face, center: CGPoint, width: CGFloat, height: CGFloat) {
            self.cellID = cellID
            self.face = face
            self.center = center
            self.width = width
            self.height = height
            var glyph = face.glyph
            var advance = CGSize.zero
            CTFontGetAdvancesForGlyphs(face.font, .horizontal, &glyph, &advance, 1)
            origin = CGPoint(x: -advance.width / 2,
                             y: (CTFontGetDescent(face.font) - CTFontGetAscent(face.font)) / 2)
        }
    }

    let paper: ReplicaPaper
    let annotations: ScanAnnotations
    let letters: [Letter]
    let rings: [Ring]
    let decorations: ReplicaDecorations

    init(layout: PageLayout, fonts: BookFonts, replacements: [String: String] = [:]) {
        let sheet = ReplicaPaper(layout: layout)
        paper = sheet
        annotations = sheet.outlines(for: layout)
        var text: [Letter] = []
        var circles: [Ring] = []
        var art = ReplicaDecorations(paper: sheet, layout: layout)
        func vertical(_ string: String, x: CGFloat, y: CGFloat, size: CGFloat, pitch: CGFloat,
                      large: Bool, cellID: String? = nil) {
            for (index, scalar) in string.unicodeScalars.enumerated() {
                if scalar.properties.isWhitespace { continue }
                let center = CGPoint(x: x, y: y + pitch * (CGFloat(index) + 0.5))
                text.append(Letter(cellID: cellID, face: fonts.resolve(scalar, large: large), center: center,
                                   width: size, height: min(size, pitch * 0.94)))
            }
        }
        for column in layout.columns {
            for cell in column.cells {
                let value = replacements[cell.id] ?? cell.text
                guard !value.isEmpty else { continue }
                let box = sheet.cellBox(cell)
                if layout.grid.extended {
                    art.typeset(cell, text: value, box: box, paper: sheet, fonts: fonts,
                                letters: &text, rings: &circles)
                    continue
                }
                if cell.circled {
                    let diameter = box.width * 0.85
                    let rect = CGRect(x: box.midX - diameter / 2, y: box.midY - diameter / 2,
                                      width: diameter, height: diameter)
                    circles.append(Ring(cellID: cell.id, rect: rect))
                }
                let factor: CGFloat = cell.raised ? 0.74 : cell.circled ? 0.75 : cell.large ? 0.9 : 0.8
                // 多码位合字与抬头共用一个大字格，每个字形纵向压缩。
                let count = max(1, value.unicodeScalars.count)
                vertical(value, x: box.midX, y: box.minY, size: box.width * factor,
                         pitch: box.height / CGFloat(count), large: cell.large, cellID: cell.id)
            }
        }
        for seam in layout.seams {
            let box = sheet.seamBox(seam)
            vertical(seam.text, x: box.midX, y: box.minY, size: box.width, pitch: box.height, large: false)
        }
        decorations = art
        let spine = sheet.spine
        let fold = sheet.spineLeft ? spine.minX : spine.maxX
        let size = sheet.unit * 0.8
        vertical("康熙字典", x: fold, y: spine.minY, size: size, pitch: sheet.row, large: false)
        let register = layout.register
        // 只有书名沿折线裁半。卷名、部首和余画在版心居中，先给叶号留出空间。
        let leafCount = register.leaf.unicodeScalars.count
        let leafPitch = sheet.unit * 0.7 * (leafCount <= 1 ? 1 : leafCount == 2 ? 0.8 : 0.6)
        let leafY = sheet.ruleY - CGFloat(leafCount) * leafPitch
        var y = spine.minY + 6 * sheet.row
        for field in [register.volume, register.radical] where !field.isEmpty {
            vertical(field, x: spine.midX, y: y, size: size, pitch: sheet.row, large: false)
            y += CGFloat(field.unicodeScalars.count + 1) * sheet.row
        }
        let groups = register.strokes.split(separator: " ")
        let count = CGFloat(groups.joined().unicodeScalars.count)
        let room = leafY - y - sheet.unit * 0.35 * CGFloat(max(0, groups.count - 1))
        let pitch = room >= (count + 1) * sheet.row ? sheet.row : max(1, room / (count + 2))
        for group in groups {
            vertical(String(group), x: spine.midX, y: y, size: size, pitch: pitch, large: false)
            y += CGFloat(group.unicodeScalars.count) * pitch + sheet.unit * 0.35
        }
        vertical(register.leaf, x: spine.midX, y: leafY, size: size, pitch: leafPitch, large: false)
        letters = text
        rings = circles
    }
}
