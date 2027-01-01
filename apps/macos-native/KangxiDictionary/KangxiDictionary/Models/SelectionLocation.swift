import CoreGraphics

/// 某一轴的可见范围，用 0...1 的滚动进度表示，以便两侧纸面共同求解。
nonisolated struct SelectionLocation {
    struct Axis {
        let current: CGFloat
        let allowed: ClosedRange<CGFloat>
        let center: CGFloat

        init(origin: CGFloat, limit: CGFloat, length: CGFloat,
             start: CGFloat, end: CGFloat, minimum: CGFloat, maximum: CGFloat) {
            func clamp(_ value: CGFloat) -> CGFloat { min(1, max(0, value)) }
            current = clamp((limit - origin) / length)
            let lower = clamp((limit + end - origin - maximum) / length)
            let upper = clamp((limit + start - origin - minimum) / length)
            center = clamp((limit - origin + (start + end - minimum - maximum) / 2) / length)
            allowed = lower <= upper ? lower...upper : center...center
        }

        func position(with other: Axis?, centered: Bool) -> CGFloat {
            var low = allowed.lowerBound, high = allowed.upperBound
            if let other, allowed.overlaps(other.allowed) {
                low = max(low, other.allowed.lowerBound)
                high = min(high, other.allowed.upperBound)
            }
            let preferred = centered ? center : current
            return max(low, min(high, preferred))
        }
    }

    var x: Axis?
    var y: Axis?

    /// 在可行时同时照顾两边。范围无交集时保证正在操作的纸面可见。
    func applying(to settings: ScanSettings, alongside other: Self?, centered: Bool) -> ScanSettings {
        func resolve(_ first: Axis?, _ second: Axis?, _ previous: CGFloat?) -> (CGFloat, Bool) {
            guard let axis = first ?? second else { return (previous ?? 0.5, false) }
            let next = axis.position(with: second, centered: centered)
            return (next, abs(next - axis.current) > 0.000001)
        }
        let horizontal = resolve(x, other?.x, settings.progress?.x)
        let vertical = resolve(y, other?.y, settings.progress?.y)
        guard horizontal.1 || vertical.1 else { return settings }
        return ScanSettings(zoom: settings.zoom, progress: CGPoint(x: horizontal.0, y: vertical.0))
    }
}
