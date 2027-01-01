import AppKit
import SwiftUI

/// 只接收原图上的事件。沿用 AppKit 的滚动惯性，坐标与原图一样从左上角起算。
struct ScanInteraction: NSViewRepresentable {
    let viewport: ScanViewport
    @Binding var settings: ScanSettings
    let focusReader: () -> Void

    func makeNSView(context: Context) -> InputView { InputView() }

    func updateNSView(_ view: InputView, context: Context) {
        view.interaction = self
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: InputView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    final class InputView: NSView {
        var interaction: ScanInteraction?
        private var previousPoint: CGPoint?
        override var isFlipped: Bool { true }
        override var mouseDownCanMoveWindow: Bool { false }

        override func mouseDown(with event: NSEvent) {
            interaction?.focusReader()
            previousPoint = convert(event.locationInWindow, from: nil)
        }

        override func mouseDragged(with event: NSEvent) {
            guard let previousPoint else { return }
            let point = convert(event.locationInWindow, from: nil)
            pan(x: point.x - previousPoint.x, y: point.y - previousPoint.y)
            self.previousPoint = point
        }

        override func mouseUp(with event: NSEvent) { previousPoint = nil }

        override func scrollWheel(with event: NSEvent) {
            let step: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 24
            if event.modifierFlags.contains(.command) {
                magnify(by: exp(event.scrollingDeltaY * step * 0.008), event: event)
            } else {
                pan(x: event.scrollingDeltaX * step, y: event.scrollingDeltaY * step)
            }
        }

        override func magnify(with event: NSEvent) {
            magnify(by: 1 + event.magnification, event: event)
        }

        private func magnify(by factor: CGFloat, event: NSEvent) {
            guard let interaction else { return }
            let anchor = convert(event.locationInWindow, from: nil)
            interaction.settings = interaction.viewport.magnify(interaction.settings, by: factor, at: anchor)
        }

        private func pan(x: CGFloat, y: CGFloat) {
            guard let interaction else { return }
            interaction.settings = interaction.viewport.pan(interaction.settings, by: CGPoint(x: x, y: y))
        }
    }
}
