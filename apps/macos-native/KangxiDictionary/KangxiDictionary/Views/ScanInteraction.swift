import AppKit
import SwiftUI

/// 每个纸面独立跟踪手势，共享页内选区、缩放和滚动进度。
struct ScanInteraction: NSViewRepresentable {
    let viewport: ScanViewport
    @Binding var settings: ScanSettings
    let side: SelectionPaper
    let selection: SelectionController
    let turn: (PageTurn) -> Void
    let focusReader: () -> Void

    func makeNSView(context: Context) -> InputView { InputView() }

    func updateNSView(_ view: InputView, context: Context) {
        if view.interaction?.selection !== selection || view.interaction?.side != side { view.stopTracking() }
        view.interaction = self
    }

    static func dismantleNSView(_ view: InputView, coordinator: ()) {
        view.stopTracking()
        view.interaction = nil
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: InputView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    final class InputView: NSView, NSMenuItemValidation {
        var interaction: ScanInteraction?
        private var gesture: PaperGesture?
        private var previous = CGPoint.zero
        private var moved = false
        private var scrolling: Task<Void, Never>?
        override var isFlipped: Bool { true }
        override var mouseDownCanMoveWindow: Bool { false }
        override var acceptsFirstResponder: Bool { true }

        private func hit(_ point: CGPoint) -> PageSelectionIndex.Cell? {
            guard let interaction else { return nil }
            let view = interaction.viewport
            let transform = view.annotationTransform(in: view.rect(for: interaction.settings))
            return interaction.selection.index.hit(point.applying(transform.inverted()), on: interaction.side)
        }

        override func mouseDown(with event: NSEvent) {
            guard let interaction else { return }
            stopTracking()
            interaction.focusReader()
            window?.makeFirstResponder(self)
            previous = convert(event.locationInWindow, from: nil)
            let session = interaction.selection
            let cell = hit(previous)
            if event.clickCount == 1, event.modifierFlags.intersection([.option, .shift]).isEmpty,
               let cell, let match = session.mark(at: cell) {
                if interaction.side == .scan {
                    // 等到松手再切换，拖动仍平移原图。
                    gesture = .pendingClick(match)
                } else {
                    gesture = .select(anchor: cell.id, initial: match)
                    session.set(match, from: .replica, dragging: true)
                }
                return
            }
            let start = PaperGesture.begin(
                on: interaction.side, hit: cell, clicks: event.clickCount,
                option: event.modifierFlags.contains(.option), shift: event.modifierFlags.contains(.shift),
                anchor: session.anchor
            )
            gesture = start
            if case .select(_, let initial) = start {
                session.set(initial, from: interaction.side, dragging: true)
            }
        }

        override func mouseDragged(with event: NSEvent) {
            guard var current = gesture else { return }
            let point = convert(event.locationInWindow, from: nil)
            let dx = point.x - previous.x, dy = point.y - previous.y
            if !moved {
                guard hypot(dx, dy) >= 3 else { return }
                moved = true
                if case .pendingClick = current {
                    current = .pan
                    gesture = .pan
                }
            }
            previous = point
            if case .select = current {
                extend(to: point)
                updateScrolling()
            } else {
                pan(x: dx, y: dy)
            }
        }

        override func mouseUp(with event: NSEvent) {
            defer { stopTracking() }
            guard let interaction, let gesture else { return }
            if !moved, event.clickCount == 1, event.modifierFlags.intersection([.option, .shift]).isEmpty,
               interaction.selection.crossPage != nil,
               let cell = hit(previous), interaction.selection.mark(at: cell) != nil {
                interaction.selection.popUpMenu(in: self, at: event)
                return
            }
            switch gesture {
            case .pendingClick(let caret):
                interaction.selection.set(caret, from: interaction.side)
            case .select:
                if moved { extend(to: convert(event.locationInWindow, from: nil)) }
                interaction.selection.set(interaction.selection.value, from: interaction.side)
            case .pan: break
            }
        }

        func stopTracking() {
            scrolling?.cancel()
            scrolling = nil
            gesture = nil
            moved = false
        }

        private func extend(to point: CGPoint) {
            guard let interaction, case .select(let id, _) = gesture,
                  let start = interaction.selection.index[id] else { return }
            // 指针离开视口后仍可拖动。经过空格、列缝时保持最后一个有效端点。
            let visible = CGPoint(x: max(1, min(point.x, bounds.maxX - 1)),
                                  y: max(1, min(point.y, bounds.maxY - 1)))
            guard let end = hit(visible) else { return }
            let next = ReaderSelection.between(start.range, end.range)
            interaction.selection.set(next, from: interaction.side, dragging: true)
        }

        private func updateScrolling() {
            guard PaperGesture.edgeDelta(at: previous, in: bounds) != .zero else {
                scrolling?.cancel()
                scrolling = nil
                return
            }
            guard scrolling == nil else { return }
            scrolling = Task { [weak self] in
                while !Task.isCancelled {
                    do { try await Task.sleep(for: .milliseconds(24)) } catch { return }
                    guard let self, self.scrollOneStep() else { return }
                }
            }
        }

        private func scrollOneStep() -> Bool {
            guard window?.isKeyWindow == true, NSEvent.pressedMouseButtons & 1 != 0,
                  case .select = gesture, let interaction else { stopTracking(); return false }
            let delta = PaperGesture.edgeDelta(at: previous, in: bounds)
            let next = interaction.viewport.pan(interaction.settings, by: delta)
            guard next != interaction.settings else { scrolling = nil; return false }
            interaction.settings = next
            extend(to: previous)
            return true
        }

        // 只在纸面成为第一响应者时接管「编辑」命令，不影响页码框或侧栏搜索框。
        @objc func copy(_ sender: Any?) { interaction?.selection.copy() }
        override func selectAll(_ sender: Any?) { interaction?.selection.selectAll() }
        override func centerSelectionInVisibleArea(_ sender: Any?) { interaction?.selection.locate() }
        override func cancelOperation(_ sender: Any?) {
            stopTracking()
            interaction?.selection.clear()
        }

        func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
            switch menuItem.action {
            case #selector(copy(_:)): interaction?.selection.canCopy == true
            case #selector(selectAll(_:)): interaction?.selection.transcript != nil
            case #selector(centerSelectionInVisibleArea(_:)): interaction?.selection.value != nil
            default: true
            }
        }

        override func keyDown(with event: NSEvent) {
            if let interaction, let direction = PageTurn(specialKey: event.specialKey, flags: event.modifierFlags, inTranscript: false) {
                interaction.turn(direction)
                return
            }
            if event.keyCode == 53, event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty {
                cancelOperation(nil)
                return
            }
            super.keyDown(with: event)
        }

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
