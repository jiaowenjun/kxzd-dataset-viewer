import CoreGraphics
import SwiftUI

extension AnnotationLayer {
    // 不依赖色相时，各图层使用不同的线型。
    nonisolated var dashPattern: [CGFloat] {
        switch self {
        case .frame: []
        case .body: [8, 3]
        case .small: [3, 2]
        case .largeGlyph: [6, 2, 1, 2]
        case .smallGlyph: [1, 2]
        case .circledGlyph: [4, 2, 1, 2, 1, 2]
        case .bookTitle: [10, 3, 3, 3]
        case .seam: [3, 2, 1, 2]
        case .accessory: [8, 2, 2, 2]
        }
    }

    // 与桌面阅读器 layer-highlight.css 共用配色。
    nonisolated var color: Color {
        let rgb: Int = switch self {
        case .frame: 0xe44238
        case .body: 0x216cea
        case .small: 0x008b63
        case .largeGlyph: 0x7940c7
        case .smallGlyph: 0x087d9e
        case .circledGlyph: 0xbd428e
        case .bookTitle: 0xce2354
        case .seam: 0xa65500
        case .accessory: 0x387954
        }
        return Color(
            red: Double(rgb >> 16) / 255,
            green: Double((rgb >> 8) & 255) / 255,
            blue: Double(rgb & 255) / 255
        )
    }
}

struct ScanAnnotationOverlay: View {
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiate
    @Environment(\.colorSchemeContrast) private var contrast
    let annotations: ScanAnnotations
    let visible: Set<AnnotationLayer>
    let transform: CGAffineTransform
    let excludingFill: Path?

    var body: some View {
        // 画布只占阅读区。变换路径的坐标系，避免在 800% 时创建整张放大图大小的画布。
        Canvas { context, size in
            context.clip(to: Path(CGRect(origin: .zero, size: size)))
            context.concatenate(transform)
            // 复刻字格的选区盖住标注底色，轮廓线仍完整显示。
            var fills = context
            if let excludingFill, !excludingFill.isEmpty {
                fills.clip(to: excludingFill, options: .inverse)
            }
            for layer in AnnotationLayer.drawOrder where visible.contains(layer) {
                guard let drawing = annotations.layers[layer] else { continue }
                let color = layer.color
                if layer != .frame {
                    let fill = layer == .bookTitle ? drawing.titleFill : drawing.outline
                    fills.fill(fill, with: .color(color.opacity(layer == .body ? 0.12 : 0.18)))
                }
                // 抵消坐标缩放，屏幕上的描边始终为 1 或 2 pt。
                let width: CGFloat = (layer == .body ? 2 : 1) + (contrast == .increased ? 1 : 0)
                let pattern = differentiate ? layer.dashPattern.map { $0 / transform.a } : []
                context.stroke(
                    drawing.outline, with: .color(color),
                    style: StrokeStyle(lineWidth: width / transform.a, lineJoin: .round, dash: pattern)
                )
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
