import AppKit
import CoreText
import SwiftUI

/// 文本使用系统选区、查找栏和剪贴板。页内滚动独立于原图的像素缩放。
struct TranscriptView: NSViewRepresentable {
    let id: UUID
    let transcript: Transcript
    let runs: [PreparedPage.FontRun]
    let fontSize: CGFloat
    let turn: (PageTurn) -> Void

    final class TextView: NSTextView {
        var pageID: UUID?
        var pointSize: CGFloat = 0
        var turn: ((PageTurn) -> Void)?

        override func keyDown(with event: NSEvent) {
            if let turn, event.modifierFlags.intersection([.command, .option, .control, .shift]).isEmpty {
                switch event.specialKey {
                case .leftArrow, .pageDown: turn(.next); return
                case .rightArrow, .pageUp: turn(.previous); return
                default: break
                }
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
        scroll.documentView = view
        return scroll
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSScrollView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions()
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? TextView else { return }
        view.turn = turn
        let changed = view.pageID != id
        guard changed || view.pointSize != fontSize else { return }
        let selection = view.selectedRanges
        let style = NSMutableParagraphStyle()
        style.lineSpacing = fontSize * 0.35
        style.lineBreakMode = .byCharWrapping
        let text = NSMutableAttributedString(
            string: transcript.text,
            attributes: [.foregroundColor: NSColor.textColor, .paragraphStyle: style,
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
        if changed {
            view.setSelectedRange(NSRange(location: 0, length: 0))
            view.scroll(.zero)
        } else {
            view.selectedRanges = selection
        }
    }
}
