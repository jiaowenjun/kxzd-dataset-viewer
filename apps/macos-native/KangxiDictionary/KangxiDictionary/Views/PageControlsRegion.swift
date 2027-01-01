import AppKit
import SwiftUI

/// 控件隐藏后仍保留底部跟踪区域。只观察所属窗口，不拦截书页上的点击。
struct PageControlsRegion: NSViewRepresentable {
    @Binding var fullScreen: Bool
    @Binding var pointerInside: Bool

    func makeNSView(context: Context) -> TrackingView {
        TrackingView()
    }

    func updateNSView(_ view: TrackingView, context: Context) {
        view.fullScreen = $fullScreen
        view.pointerInside = $pointerInside
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: TrackingView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    // 始终覆盖两个圆形按钮、页码胶囊及其间隙，避免鼠标在三者间移动时触发收缩。
    nonisolated static func trackingRect(in bounds: CGRect, fullScreen: Bool) -> CGRect {
        if fullScreen { return bounds }
        return CGRect(
            x: bounds.midX - PageControlsLayout.expandedWidth / 2,
            y: bounds.minY + PageControlsLayout.bottomInset,
            width: PageControlsLayout.expandedWidth, height: PageControlsLayout.height
        ).intersection(bounds)
    }

    final class TrackingView: NSView {
        var fullScreen: Binding<Bool>?
        var pointerInside: Binding<Bool>?
        private var area: NSTrackingArea?
        private var observers: [NotificationCenter.ObservationToken] = []

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func updateTrackingAreas() {
            super.updateTrackingAreas()
            refreshTrackingArea()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            observers.removeAll()
            guard let window else { return }
            let center = NotificationCenter.default
            observers = [
                center.addObserver(of: window, for: .didEnterFullScreen) { [weak self] _ in
                    self?.refreshTrackingArea()
                },
                center.addObserver(of: window, for: .didExitFullScreen) { [weak self] _ in
                    self?.refreshTrackingArea()
                }
            ]
            // 在已有的全屏窗口中打开数据集时，不会再收到进入全屏的通知。
            refreshTrackingArea()
        }

        private func refreshTrackingArea() {
            guard let window else { return }
            let rect = PageControlsRegion.trackingRect(
                in: bounds, fullScreen: window.styleMask.contains(.fullScreen)
            )
            if area?.rect != rect {
                if let area { removeTrackingArea(area) }
                area = nil
                if !rect.isEmpty {
                    let newArea = NSTrackingArea(
                        rect: rect, options: [.mouseEnteredAndExited, .activeInKeyWindow],
                        owner: self, userInfo: nil
                    )
                    addTrackingArea(newArea)
                    area = newArea
                }
            }
            // 调整窗口或侧栏时，跟踪区域可能移过静止的鼠标。布局结束后再写回 SwiftUI。
            Task { @MainActor [weak self] in
                guard let self, let window = self.window else { return }
                fullScreen?.wrappedValue = window.styleMask.contains(.fullScreen)
                let point = convert(window.mouseLocationOutsideOfEventStream, from: nil)
                pointerInside?.wrappedValue = window.isKeyWindow && area?.rect.contains(point) == true
            }
        }

        override func mouseEntered(with event: NSEvent) {
            if event.trackingArea === area { pointerInside?.wrappedValue = true }
        }

        override func mouseExited(with event: NSEvent) {
            if event.trackingArea === area { pointerInside?.wrappedValue = false }
        }
    }
}
