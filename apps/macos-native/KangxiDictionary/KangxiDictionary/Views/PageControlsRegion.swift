import AppKit
import SwiftUI

/// 胶囊隐藏后仍保留底部跟踪区域。只观察所属窗口，不拦截书页上的点击。
struct PageControlsRegion: NSViewRepresentable {
    @Binding var fullScreen: Bool
    @Binding var pointerInside: Bool

    func makeNSView(context: Context) -> TrackingView {
        let view = TrackingView()
        view.addTrackingArea(NSTrackingArea(
            rect: .zero, options: [.inVisibleRect, .mouseEnteredAndExited, .activeInKeyWindow],
            owner: view, userInfo: nil
        ))
        return view
    }

    func updateNSView(_ view: TrackingView, context: Context) {
        view.fullScreen = $fullScreen
        view.pointerInside = $pointerInside
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: TrackingView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    final class TrackingView: NSView {
        var fullScreen: Binding<Bool>?
        var pointerInside: Binding<Bool>?
        private var observers: [NotificationCenter.ObservationToken] = []

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observers.removeAll()
            guard let window else { return }
            let center = NotificationCenter.default
            observers = [
                center.addObserver(of: window, for: .didEnterFullScreen) { [weak self] _ in
                    self?.updateWindowState()
                },
                center.addObserver(of: window, for: .didExitFullScreen) { [weak self] _ in
                    self?.updateWindowState()
                }
            ]
            // 在已有的全屏窗口中打开数据集时，不会再收到进入全屏的通知。
            Task { @MainActor [weak self] in self?.updateWindowState() }
        }

        private func updateWindowState() {
            guard let window else { return }
            fullScreen?.wrappedValue = window.styleMask.contains(.fullScreen)
            let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
            pointerInside?.wrappedValue = window.isKeyWindow && bounds.contains(point)
        }

        override func mouseEntered(with event: NSEvent) { pointerInside?.wrappedValue = true }
        override func mouseExited(with event: NSEvent) { pointerInside?.wrappedValue = false }
    }
}
