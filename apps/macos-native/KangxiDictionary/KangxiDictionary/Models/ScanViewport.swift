import CoreGraphics
import Foundation
import SwiftUI

/// 百分比以当前窗口适合整页时的比例为基准，档位与桌面阅读器一致。
nonisolated enum ScanZoom: Codable, Equatable {
    case page, frame, actual
    case custom(CGFloat)

    static let steps: [CGFloat] = [
        0.5, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, 8
    ]

    // 「显示 → 常用比例」只列常用档位，逐档缩放沿用完整档位。
    static let presets: [CGFloat] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4, 6, 8]

    static func percentage(_ ratio: CGFloat) -> String {
        "\(Int((ratio * 100).rounded()))%"
    }

    static func atRatio(_ ratio: CGFloat) -> Self {
        ratio == 1 ? .page : .custom(ratio)
    }

    static func step(from ratio: CGFloat, larger: Bool) -> Self? {
        let next = larger
            ? steps.first { $0 > ratio * 1.05 }
            : steps.last { $0 < ratio * 0.95 }
        guard let next else { return nil }
        return atRatio(next)
    }
}

nonisolated struct ScanSettings: Equatable, Codable {
    var zoom: ScanZoom = .page
    // 以各轴可滚动距离的比例记录位置。nil 代表由当前适配方式决定初始落点。
    var progress: CGPoint?

    var isValid: Bool {
        if case .custom(let value) = zoom, !(0.5...8).contains(value) { return false }
        guard let progress else { return true }
        return (0...1).contains(progress.x) && (0...1).contains(progress.y)
    }
}

/// 原图像素和阅读区均以左上角为原点。只改变显示矩形，不重采样或重新载入原图。
nonisolated struct ScanViewport {
    // 阅读模式、线框及其展开按钮、缩放菜单和右侧间距。
    static let toolbarWidth: CGFloat = 224
    let page: CGRect
    let bodyFrame: CGRect?
    let size: CGSize
    let safeArea: EdgeInsets
    let fullScreen: Bool
    var trailingControls: CGFloat = Self.toolbarWidth
    var searchNavigation = false
    private(set) var comparisonShift: (zoom: ScanZoom, x: CGFloat)?
    static let maximumPaperGap: CGFloat = 100

    // 先按各栏实际宽度适配，再向分隔线收拢。窄侧留白不足一半时，余量留给宽侧。
    static func facingPages(
        scan: Self?, replica: Self?, besideText: Bool, settings: ScanSettings
    ) -> (scan: Self?, replica: Self?) {
        guard var scan, replica != nil || besideText else { return (scan, replica) }
        var replica = replica
        let space = maximumPaperGap - ReaderPanes.divider
        let left = max(0, scan.size.width - scan.rect(for: settings).maxX)
        // 纯文本紧贴分隔线，保留自身的内边距和可用行宽。
        let right = replica.map { max(0, $0.rect(for: settings).minX) } ?? space / 2
        guard left + right > space else { return (scan, replica) }
        let leftLimit = max(space / 2, space - right)
        let rightLimit = max(space / 2, space - left)
        scan.comparisonShift = (settings.zoom, max(0, left - leftLimit))
        replica?.comparisonShift = (settings.zoom, -max(0, right - rightLimit))
        return (scan, replica)
    }

    private func shift(for zoom: ScanZoom) -> CGFloat {
        guard let comparisonShift, comparisonShift.zoom == zoom else { return 0 }
        return comparisonShift.x
    }

    private var bounds: CGRect {
        CGRect(x: 0, y: 0, width: size.width, height: size.height + safeArea.top)
    }

    // 全屏适合版框时，工具栏和胶囊均悬浮在原图上，显隐不参与适配和平移。
    private func overlayInsets(for zoom: ScanZoom) -> (top: CGFloat, bottom: CGFloat) {
        if fullScreen && zoom == .frame { return (0, 0) }
        return (safeArea.top, PageControlsLayout.height + PageControlsLayout.bottomInset)
    }

    private func available(for source: CGRect, zoom: ScanZoom) -> CGRect {
        let overlays = overlayInsets(for: zoom)
        let bottom = zoom == .frame ? overlays.bottom : 0
        var safe = safeArea
        safe.top = overlays.top
        let insets = ScanPageView.pageInsets(
            aspectRatio: source.width / source.height,
            size: CGSize(width: size.width, height: size.height - bottom), safeArea: safe,
            trailingControls: trailingControls, searchNavigation: searchNavigation && !fullScreen
        )
        return CGRect(
            x: insets.leading, y: insets.top,
            width: max(1, bounds.width - insets.leading - insets.trailing),
            height: max(1, bounds.height - insets.top - insets.bottom - bottom)
        )
    }

    private func fit(_ source: CGRect, into area: CGRect) -> CGFloat {
        min(area.width / source.width, area.height / source.height)
    }

    private var pageScale: CGFloat { fit(page, into: available(for: page, zoom: .page)) }

    // 标注为内框，额外保留外侧粗线和鱼尾。
    private var frameFit: (source: CGRect, area: CGRect)? {
        guard let bodyFrame else { return nil }
        let source = bodyFrame.insetBy(dx: -bodyFrame.width * 0.06, dy: -bodyFrame.height * 0.03)
            .intersection(page)
        return (source, available(for: source, zoom: .frame))
    }

    func ratio(for zoom: ScanZoom) -> CGFloat {
        switch zoom {
        case .page: return 1
        case .actual: return 1 / pageScale
        case .custom(let factor): return factor
        case .frame:
            guard let frameFit else { return 1 }
            return fit(frameFit.source, into: frameFit.area) / pageScale
        }
    }

    // 标注和原图共用同一个显示矩形，包括工具栏避让、版框居中和页内平移。
    func annotationTransform(in rect: CGRect) -> CGAffineTransform {
        CGAffineTransform(
            a: rect.width / page.width, b: 0, c: 0, d: rect.height / page.height,
            tx: rect.minX, ty: rect.minY
        )
    }

    func rect(for settings: ScanSettings) -> CGRect {
        let scale = pageScale * ratio(for: settings.zoom)
        let paper = CGSize(width: page.width * scale, height: page.height * scale)
        let area = available(for: page, zoom: .page)
        var origin = CGPoint(x: area.midX - paper.width / 2, y: area.midY - paper.height / 2)
        if settings.zoom == .frame, let frameFit {
            origin = CGPoint(
                x: frameFit.area.midX - frameFit.source.midX * scale,
                y: frameFit.area.midY - frameFit.source.midY * scale
            )
        } else if settings.zoom == .actual || scale > pageScale {
            origin = CGPoint(x: bounds.midX - paper.width / 2, y: bounds.midY - paper.height / 2)
        }
        // 渲染、线框、选区与命中测试共用此矩形。计算下一档缩放时不可复用旧档位的偏移。
        origin.x += shift(for: settings.zoom)
        let rect = CGRect(origin: origin, size: paper)
        guard let progress = settings.progress else { return rect }
        let range = scrollRange(for: rect, zoom: settings.zoom)
        return CGRect(
            x: range.maxX - progress.x * range.width, y: range.maxY - progress.y * range.height,
            width: paper.width, height: paper.height
        )
    }

    // 可平移时允许把最上、下方的字移出工具栏和底部胶囊。放得下的轴保持原位。
    private func scrollRange(for paper: CGRect, zoom: ScanZoom) -> CGRect {
        let overlays = overlayInsets(for: zoom)
        let dx = paper.width > bounds.width - 24 + 0.5 ? paper.width - bounds.width + 24 : 0
        let dy = paper.height > bounds.height - 8 + 0.5
            ? paper.height - bounds.height + overlays.top + overlays.bottom + 8 : 0
        return CGRect(
            x: dx > 0 ? 12 - dx : paper.minX,
            y: dy > 0 ? overlays.top + 4 - dy : paper.minY,
            width: dx, height: dy
        )
    }

    private func progress(
        for origin: CGPoint, paper: CGRect, zoom: ScanZoom, retaining previous: CGPoint? = nil
    ) -> CGPoint? {
        let range = scrollRange(for: paper, zoom: zoom)
        guard range.width > 0 || range.height > 0 else { return nil }
        func fraction(_ distance: CGFloat, _ length: CGFloat) -> CGFloat {
            length > 0 ? min(1, max(0, distance / length)) : 0.5
        }
        return CGPoint(
            x: range.width > 0 ? fraction(range.maxX - origin.x, range.width) : previous?.x ?? 0.5,
            y: range.height > 0 ? fraction(range.maxY - origin.y, range.height) : previous?.y ?? 0.5
        )
    }

    func location(
        for drawing: SelectionProjection.Drawing, settings: ScanSettings, centered: Bool
    ) -> SelectionLocation {
        var result = SelectionLocation()
        guard settings.zoom != .page, !drawing.bounds.isNull else { return result }
        let paper = rect(for: settings)
        let transform = annotationTransform(in: paper)
        let range = scrollRange(for: paper, zoom: settings.zoom)
        let overlays = overlayInsets(for: settings.zoom)
        let area = CGRect(
            x: 12, y: overlays.top + 4, width: max(1, bounds.width - 24),
            height: max(1, bounds.height - overlays.top - overlays.bottom - 8)
        )
        let whole = drawing.bounds.applying(transform)
        let target = centered && whole.width <= area.width && whole.height <= area.height
            ? whole : drawing.head.applying(transform)
        if range.width > 0 {
            result.x = .init(origin: paper.minX, limit: range.maxX, length: range.width,
                             start: target.minX, end: target.maxX, minimum: area.minX, maximum: area.maxX)
        }
        if range.height > 0 {
            result.y = .init(origin: paper.minY, limit: range.maxY, length: range.height,
                             start: target.minY, end: target.maxY, minimum: area.minY, maximum: area.maxY)
        }
        return result
    }

    func pan(_ settings: ScanSettings, by delta: CGPoint) -> ScanSettings {
        guard settings.zoom != .page, delta != .zero else { return settings }
        let paper = rect(for: settings)
        let origin = CGPoint(x: paper.minX + delta.x, y: paper.minY + delta.y)
        guard let progress = progress(for: origin, paper: paper, zoom: settings.zoom, retaining: settings.progress)
        else { return settings }
        return ScanSettings(zoom: settings.zoom, progress: progress)
    }

    func changing(_ settings: ScanSettings, to zoom: ScanZoom, anchor: CGPoint? = nil) -> ScanSettings {
        var result = ScanSettings(zoom: zoom)
        guard zoom != .page, zoom != .frame else { return result }
        let point = anchor ?? CGPoint(x: bounds.midX, y: bounds.midY)
        // 工具栏缩放仍以收拢前的栏中心为基准。捏合则以指针下的实际像素为准。
        let sourceX = point.x + (anchor == nil ? shift(for: settings.zoom) : 0)
        let old = rect(for: settings)
        let new = rect(for: result)
        let factor = new.width / old.width
        let origin = CGPoint(
            x: point.x - (sourceX - old.minX) * factor,
            y: point.y - (point.y - old.minY) * factor
        )
        result.progress = progress(for: origin, paper: new, zoom: zoom)
        return result
    }

    func magnify(_ settings: ScanSettings, by factor: CGFloat, at anchor: CGPoint) -> ScanSettings {
        guard factor.isFinite, factor > 0, factor != 1 else { return settings }
        let old = ratio(for: settings.zoom)
        let ratio = min(8, max(0.5, old * factor))
        guard factor > 1 ? ratio > old : ratio < old else { return settings }
        return changing(settings, to: .atRatio(ratio), anchor: anchor)
    }
}
