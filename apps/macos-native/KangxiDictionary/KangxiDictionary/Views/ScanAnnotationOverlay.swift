import CoreGraphics
import SwiftUI

extension AnnotationLayer {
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
        }
        return Color(
            red: Double(rgb >> 16) / 255,
            green: Double((rgb >> 8) & 255) / 255,
            blue: Double(rgb & 255) / 255
        )
    }
}

struct ScanAnnotationOverlay: View {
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
                let width: CGFloat = layer == .body ? 2 : 1
                context.stroke(
                    drawing.outline, with: .color(color),
                    style: StrokeStyle(lineWidth: width / transform.a, lineJoin: .round)
                )
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
