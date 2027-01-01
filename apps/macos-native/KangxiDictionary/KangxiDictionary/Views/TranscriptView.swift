import AppKit
import CoreText
import SwiftUI

/// 只给滚动视图衬底，切换外观或键盘焦点时不改变正文的可用宽高。
struct TranscriptPanel: ViewModifier {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @FocusState private var focused: Bool

    func body(content: Content) -> some View {
        content
            .focused($focused)
            .background {
                if colorScheme == .dark {
                    let border = focused ? DarkReaderPalette.focusedBorder : DarkReaderPalette.border
                    let strong = contrast == .increased
                    RoundedRectangle(cornerRadius: 18)
                        .fill(Color(cgColor: reduceTransparency || strong ? DarkReaderPalette.opaquePanel : DarkReaderPalette.glass))
                        .strokeBorder(strong ? (focused ? Color.accentColor : .secondary) : Color(cgColor: border),
                                      lineWidth: strong ? 2 : 1)
                }
            }
    }
}

/// 文本使用系统选区、查找栏和剪贴板。页内滚动独立于原图的像素缩放。
struct TranscriptView: NSViewRepresentable {
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiate
    @Environment(\.colorSchemeContrast) private var contrast
    let id: UUID
    let transcript: Transcript
    let runs: [PreparedPage.FontRun]
    let fontSize: CGFloat
    let selection: SelectionController
    let turn: (PageTurn) -> Void

    final class TextView: NSTextView, NSTextViewDelegate {
        // 动态色由当前窗口解析。切换外观不重写正文、重建选区或触发滚动定位。
        static let bodyInk = adaptive(.textColor, dark: DarkReaderPalette.text)
        private static let caretInk = adaptive(.textBackgroundColor, dark: DarkReaderPalette.caretInk)
        private static let caretFill = adaptive(.textColor, dark: DarkReaderPalette.caretFill)

        private static func adaptive(_ light: NSColor, dark: CGColor) -> NSColor {
            let ink = NSColor(cgColor: dark)!
            return NSColor(name: nil) { appearance in
                appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? ink : light
            }
        }

        var pageID: UUID?
        var dark = false
        var underlineMatches = false
        var pointSize: CGFloat = 0
        var turn: ((PageTurn) -> Void)?
        var session: SelectionController?
        var applying = false
        private var tracking: SelectionController?
        private var dragStart = 0
        private var lastReveal: UUID?
        private var highlight: ReaderSelection?
        private var marks: [NSRange] = []
        private var pendingMark: NSRange?

        // 插入点可能在所点字的右半边。核对实际字面，避免点到行末空白也选中。
        private func markedRange(at point: CGPoint) -> NSRange? {
            guard let session, session.projection.searchHit, let current = session.value,
                  let window else { return nil }
            let offset = characterIndexForInsertion(at: convert(point, from: nil))
            let screen = window.convertPoint(toScreen: point)
            let text = string as NSString
            for position in [offset, offset - 1] where position >= 0 && position < text.length {
                let candidate = NSLocationInRange(position, current.range)
                    ? current.range : marks.first { NSLocationInRange(position, $0) }
                guard let range = candidate else { continue }
                let character = text.rangeOfComposedCharacterSequence(at: position)
                if firstRect(forCharacterRange: character, actualRange: nil).contains(screen) { return range }
            }
            return nil
        }

        override func mouseDown(with event: NSEvent) {
            guard let session else { super.mouseDown(with: event); return }
            tracking = session
            pendingMark = event.clickCount == 1 && event.modifierFlags.intersection([.shift, .option]).isEmpty
                ? markedRange(at: event.locationInWindow) : nil
            if event.modifierFlags.contains(.shift), let old = session.value {
                dragStart = old.backward ? NSMaxRange(old.range) : old.range.location
            } else {
                dragStart = characterIndexForInsertion(at: convert(event.locationInWindow, from: nil))
            }
            // AppKit 在 stillSelecting 时可能不发通知。在系统拖选循环中只读采样，
            // 保留原生自动滚动、双击粒度和 Shift 扩选，松手再核对最终范围。
            let timer = Timer(timeInterval: 1.0 / 40, target: self, selector: #selector(sampleDrag),
                              userInfo: nil, repeats: true)
            RunLoop.main.add(timer, forMode: .eventTracking)
            super.mouseDown(with: event)
            timer.invalidate()
            if let pendingMark, self.session === session, selectedRange().length == 0 {
                setSelectedRange(pendingMark)
            }
            pendingMark = nil
            if self.session === session { publish(dragging: false) }
            tracking = nil
        }

        @objc private func sampleDrag() {
            guard session === tracking else { return }
            publish(dragging: true)
        }

        func textViewDidChangeSelection(_ notification: Notification) {
            guard window?.firstResponder === self else { return }
            publish(dragging: tracking != nil)
        }

        private func publish(dragging: Bool) {
            guard !applying, let session, tracking == nil || tracking === session else { return }
            let range = selectedRange()
            guard range.location != NSNotFound else { return }
            if pendingMark != nil {
                if range.length == 0 || range == session.value?.range { return }
                pendingMark = nil
            }
            let backward: Bool
            if tracking != nil {
                backward = range.length > 0 && NSMaxRange(range) <= dragStart
            } else if let previous = session.value, range.length > 0 {
                if previous.range == range { backward = previous.backward }
                else if previous.range.location == range.location { backward = false }
                else if NSMaxRange(previous.range) == NSMaxRange(range) { backward = true }
                else { backward = selectionAffinity == .upstream }
            } else {
                backward = range.length > 0 && selectionAffinity == .upstream
            }
            let next = ReaderSelection(range: range, backward: backward)
            if dragging && session.value == next { return }
            session.set(next, dragging: dragging)
            updateHighlight(next, others: session.projection.textMarks)
        }

        // AppKit 会把失焦选区的系统背景改成灰色。用 TextKit 的临时绘制属性着色，
        // 使原图联动、拖选和窗口切换时颜色一致，不修改转写或粘贴板内容。
        private func updateHighlight(_ current: ReaderSelection?, others: [NSRange], refreshed: Bool = false, restyle: Bool = false) {
            guard refreshed || restyle || current != highlight || marks != others else { return }
            let ink = NSColor(cgColor: SelectionPalette.ink)!
            let yellow = NSColor(cgColor: SelectionPalette.background)!
            guard let layout = textLayoutManager, let content = layout.textContentManager else {
                selectedTextAttributes = [.foregroundColor: ink, .backgroundColor: yellow]
                return
            }
            if refreshed { selectedTextAttributes = [.foregroundColor: ink] }
            func textRange(_ selection: ReaderSelection?) -> NSTextRange? {
                guard let span = selection?.projectedRange(in: string),
                      let start = content.location(content.documentRange.location, offsetBy: span.location),
                      let end = content.location(start, offsetBy: span.length) else { return nil }
                return NSTextRange(location: start, end: end)
            }
            if !refreshed, let previous = textRange(highlight) {
                layout.removeRenderingAttribute(.backgroundColor, for: previous)
                layout.removeRenderingAttribute(.foregroundColor, for: previous)
            }
            if !refreshed {
                for span in marks {
                    if let range = textRange(ReaderSelection(range: span)) {
                        layout.removeRenderingAttribute(.backgroundColor, for: range)
                        layout.removeRenderingAttribute(.underlineStyle, for: range)
                    }
                }
            }
            marks = others
            let tint = NSColor(cgColor: dark ? SelectionPalette.darkMark : SelectionPalette.mark)!
            for span in others {
                if let range = textRange(ReaderSelection(range: span)) {
                    layout.addRenderingAttribute(.backgroundColor, value: tint, for: range)
                    if underlineMatches {
                        layout.addRenderingAttribute(.underlineStyle, value: NSUnderlineStyle.single.rawValue, for: range)
                    }
                }
            }
            highlight = current
            guard let current, let range = textRange(current) else { return }
            layout.addRenderingAttribute(.foregroundColor, value: current.caret ? Self.caretInk : ink, for: range)
            layout.addRenderingAttribute(.backgroundColor, value: current.caret ? Self.caretFill : yellow, for: range)
        }

        func synchronize(_ controller: SelectionController, refreshed: Bool, restyle: Bool = false) {
            let current = controller.value
            let request = controller.reveal
            guard tracking == nil || tracking !== controller else { return }
            let range = current?.range ?? NSRange(location: 0, length: 0)
            let affinity: NSSelectionAffinity = current?.backward == true ? .upstream : .downstream
            let moved = selectedRange() != range
            if moved || (range.length > 0 && selectionAffinity != affinity) {
                setSelectedRange(range, affinity: affinity, stillSelecting: false)
            }
            updateHighlight(current, others: controller.projection.textMarks, refreshed: refreshed, restyle: restyle)
            let newRequest = lastReveal != request?.id
            lastReveal = request?.id
            guard let current, refreshed || newRequest else { return }
            if newRequest && request?.centered == true {
                super.centerSelectionInVisibleArea(nil)
            } else if refreshed || moved || request?.source != nil || controller.projection.searchHit {
                let head = current.backward || controller.projection.searchHit
                    ? range.location : max(range.location, NSMaxRange(range) - 1)
                let target = head < (string as NSString).length
                    ? (string as NSString).rangeOfComposedCharacterSequence(at: head) : range
                scrollRangeToVisible(current.caret ? current.projectedRange(in: string) ?? target : target)
            }
        }

        override func copy(_ sender: Any?) {
            guard let session, session.canCopy, selectedRange() == session.value?.range else {
                super.copy(sender)
                return
            }
            session.copy()
        }

        override func menu(for event: NSEvent) -> NSMenu? {
            // AppKit 可能在打开菜单前自动按词选取。对搜索命中优先保留完整的匹配范围。
            if let session, let range = markedRange(at: event.locationInWindow), range != selectedRange() {
                session.set(ReaderSelection(range: range))
                synchronize(session, refreshed: false)
            }
            let menu = super.menu(for: event) ?? NSMenu()
            guard let session else { return menu }
            func add(_ title: String, _ action: Selector, enabled: Bool) {
                guard !menu.items.contains(where: { $0.action == action }) else { return }
                let item = menu.addItem(withTitle: title, action: action, keyEquivalent: "")
                item.target = self
                item.isEnabled = enabled
            }
            if !menu.items.isEmpty { menu.addItem(.separator()) }
            add("复制", #selector(copy(_:)), enabled: session.canCopy)
            add("复制连续正文", #selector(copyContinuous(_:)), enabled: session.canJoin)
            add("搜索所选文字", #selector(searchSelection(_:)), enabled: session.searchQuery != nil)
            add("提交勘误…", #selector(proofread(_:)), enabled: session.canProofread)
            add("复制阅读链接", #selector(copyLink(_:)), enabled: session.pageNumber != nil)
            add("全选", #selector(selectAll(_:)), enabled: true)
            add("定位选区", #selector(locateSelection(_:)), enabled: session.value != nil)
            add("清除选区", #selector(clearSelection(_:)), enabled: session.value != nil)
            return menu
        }

        override func validateMenuItem(_ menuItem: NSMenuItem) -> Bool {
            switch menuItem.action {
            case #selector(copyContinuous(_:)): session?.canJoin == true
            case #selector(searchSelection(_:)): session?.searchQuery != nil
            case #selector(proofread(_:)): session?.canProofread == true
            case #selector(copyLink(_:)): session?.pageNumber != nil
            case #selector(locateSelection(_:)), #selector(clearSelection(_:)): session?.value != nil
            default: super.validateMenuItem(menuItem)
            }
        }

        @objc private func copyContinuous(_ sender: Any?) { session?.copy(continuous: true) }
        @objc private func searchSelection(_ sender: Any?) { session?.searchSelection() }
        @objc private func proofread(_ sender: Any?) { session?.proofread() }
        @objc private func copyLink(_ sender: Any?) { session?.copyLink() }
        @objc private func locateSelection(_ sender: Any?) { session?.locate() }
        @objc private func clearSelection(_ sender: Any?) { session?.clear() }

        override func keyDown(with event: NSEvent) {
            guard !hasMarkedText() else { super.keyDown(with: event); return }
            if let turn, let direction = PageTurn(specialKey: event.specialKey, flags: event.modifierFlags, inTranscript: true) {
                turn(direction)
                return
            }
            if event.keyCode == 53, event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty,
               session?.value != nil {
                session?.clear()
                return
            }
            super.keyDown(with: event)
        }
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true
        scroll.autohidesScrollers = true
        scroll.drawsBackground = false
        let view = TextView(frame: scroll.contentView.bounds)
        view.delegate = view
        view.drawsBackground = false
        view.isEditable = false
        view.isSelectable = true
        view.usesFindBar = true
        view.isVerticallyResizable = true
        view.isHorizontallyResizable = false
        view.minSize = .zero
        view.maxSize = CGSize(width: CGFloat.greatestFiniteMagnitude, height: CGFloat.greatestFiniteMagnitude)
        view.autoresizingMask = .width
        view.textContainer?.containerSize = CGSize(width: scroll.contentSize.width,
                                                  height: CGFloat.greatestFiniteMagnitude)
        view.textContainer?.widthTracksTextView = true
        view.textContainerInset = CGSize(width: 20, height: 18)
        view.setAccessibilityLabel("本页纯文本")
        view.setAccessibilityIdentifier("reader.text")
        scroll.documentView = view
        return scroll
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? TextView else { return }
        view.turn = turn
        view.session = selection
        view.applying = true
        defer { view.applying = false }
        let changed = view.pageID != id
        let underline = differentiate || contrast == .increased
        let restyle = view.dark != (scheme == .dark) || view.underlineMatches != underline
        view.dark = scheme == .dark
        view.underlineMatches = underline
        guard changed || view.pointSize != fontSize else {
            view.synchronize(selection, refreshed: false, restyle: restyle)
            return
        }
        let style = NSMutableParagraphStyle()
        style.lineSpacing = fontSize * 0.35
        style.lineBreakMode = .byCharWrapping
        let text = NSMutableAttributedString(
            string: transcript.text,
            attributes: [.foregroundColor: TextView.bodyInk, .paragraphStyle: style,
                         .font: NSFont.systemFont(ofSize: fontSize)]
        )
        var fonts: [ObjectIdentifier: NSFont] = [:]
        for run in runs {
            let key = ObjectIdentifier(run.face.font)
            let font = fonts[key] ?? (CTFontCreateCopyWithAttributes(run.face.font, fontSize, nil, nil) as NSFont)
            fonts[key] = font
            text.addAttribute(.font, value: font, range: run.range)
        }
        view.textStorage?.setAttributedString(text)
        view.pageID = id
        view.pointSize = fontSize
        if changed { view.scroll(.zero) }
        view.synchronize(selection, refreshed: true)
    }
}
