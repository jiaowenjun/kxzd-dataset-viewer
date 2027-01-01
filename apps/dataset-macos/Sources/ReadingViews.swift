import SwiftUI
import AppKit

struct Viewport {
    let source: CGRect
    let scale: CGFloat
    let visible: CGRect
    let offset: CGPoint
    let limit: CGPoint

    init(paper: Paper, bounds: CGRect, camera: Camera) {
        source = camera.whole ? paper.frame : paper.focus
        let area = bounds.insetBy(dx: 12, dy: 12)
        scale = max(0.001, min(area.width / source.width, area.height / source.height)) * camera.zoom
        let width = source.width * scale, height = source.height * scale
        limit = CGPoint(x: max(0, (width - area.width) / 2), y: max(0, (height - area.height) / 2))
        let origin = CGPoint(x: area.midX - width / 2 - camera.pan.x * limit.x,
                             y: area.midY - height / 2 - camera.pan.y * limit.y)
        offset = CGPoint(x: origin.x - source.minX * scale, y: origin.y - source.minY * scale)
        visible = CGRect(origin: origin, size: .init(width: width, height: height)).intersection(area)
    }

    func unproject(_ point: CGPoint) -> CGPoint {
        CGPoint(x: (point.x - offset.x) / scale, y: (point.y - offset.y) / scale)
    }

    func pan(from start: CGPoint, delta: CGPoint) -> CGPoint {
        func clamp(_ value: CGFloat) -> CGFloat { min(1, max(-1, value)) }
        return CGPoint(x: limit.x > 0 ? clamp(start.x + delta.x / limit.x) : start.x,
                       y: limit.y > 0 ? clamp(start.y + delta.y / limit.y) : start.y)
    }
}

struct PageCanvas: NSViewRepresentable {
    @ObservedObject var reader: Reader
    let paper: Paper

    func makeNSView(context: Context) -> PageView {
        let view = PageView(frame: .zero)
        view.setAccessibilityElement(true)
        view.setAccessibilityRole(.image)
        view.setAccessibilityHelp("按 ⌘3 切换至可选择和朗读的纯文本。")
        return view
    }
    func updateNSView(_ view: PageView, context: Context) {
        view.reader = reader
        view.paper = paper
        view.setAccessibilityValue(reader.selected.isEmpty ? "第 \(paper.page.ref.number) 页" : reader.selected)
        view.needsDisplay = true
    }
}

final class PageView: NSView {
    weak var reader: Reader?
    var paper: Paper? {
        didSet {
            if oldValue?.page !== paper?.page {
                anchor = nil
                drag = nil
                setAccessibilityLabel(paper?.scan == true ? "扫描原图" : "复刻排版")
            }
        }
    }
    private var anchor: NSRange?
    private var drag: (start: CGPoint, pan: CGPoint)?
    override var isFlipped: Bool { true }
    override var acceptsFirstResponder: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        guard let ctx = NSGraphicsContext.current?.cgContext, let reader, let paper,
              bounds.width > 24, bounds.height > 24 else { return }
        let view = Viewport(paper: paper, bounds: bounds, camera: reader.camera)
        ctx.saveGState()
        ctx.setShadow(offset: CGSize(width: 0, height: -1), blur: 5,
                      color: CGColor(gray: 0, alpha: 0.19))
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fill(view.visible)
        ctx.restoreGState()
        ctx.saveGState()
        ctx.clip(to: view.visible)
        ctx.translateBy(x: view.offset.x, y: view.offset.y)
        ctx.scaleBy(x: view.scale, y: view.scale)
        paper.draw(ctx, scale: view.scale, selection: reader.selection, layers: reader.layers, marks: reader.marks)
        ctx.restoreGState()
    }

    private var viewport: Viewport? {
        guard let reader, let paper else { return nil }
        return Viewport(paper: paper, bounds: bounds, camera: reader.camera)
    }

    private func hit(_ point: CGPoint) -> ReadingCell? {
        guard let view = viewport, view.visible.contains(point), let paper else { return nil }
        return paper.page.document?.hit(view.unproject(point), scan: paper.scan)
    }

    override func mouseDown(with event: NSEvent) {
        guard let reader else { return }
        window?.makeFirstResponder(self)
        let point = convert(event.locationInWindow, from: nil)
        if !event.modifierFlags.contains(.option), let cell = hit(point) {
            if !event.modifierFlags.contains(.shift) || anchor == nil { anchor = cell.range }
            reader.selection = NSUnionRange(anchor ?? cell.range, cell.range)
        } else {
            drag = (point, reader.camera.pan)
            if !event.modifierFlags.contains(.option) {
                reader.selection = NSRange(location: 0, length: 0)
                anchor = nil
            }
        }
    }

    override func mouseDragged(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        if let drag, let view = viewport {
            reader?.camera.pan = view.pan(from: drag.pan, delta: CGPoint(x: drag.start.x - p.x, y: drag.start.y - p.y))
        } else if let anchor, let cell = hit(p) {
            reader?.selection = NSUnionRange(anchor, cell.range)
        }
    }

    override func mouseUp(with event: NSEvent) { drag = nil }

    override func scrollWheel(with event: NSEvent) {
        guard let reader, let view = viewport else { return }
        let amount: CGFloat = event.hasPreciseScrollingDeltas ? 1 : 24
        if event.modifierFlags.contains(.command) {
            reader.camera.magnify(exp(event.scrollingDeltaY * amount * 0.008))
        } else {
            let delta = CGPoint(x: -event.scrollingDeltaX * amount, y: -event.scrollingDeltaY * amount)
            reader.camera.pan = view.pan(from: reader.camera.pan, delta: delta)
        }
    }

    override func magnify(with event: NSEvent) { reader?.camera.magnify(1 + event.magnification) }

    @objc func copy(_ sender: Any?) { reader?.copySelection() }
    @objc private func findSelection(_ sender: Any?) { reader?.searchSelection() }
    @objc private func reportSelection(_ sender: Any?) { reader?.showCorrection = true }
    @objc private func copyLink(_ sender: Any?) { reader?.copyLink() }
    override func selectAll(_ sender: Any?) { reader?.selectAll() }

    override func menu(for event: NSEvent) -> NSMenu? {
        let menu = NSMenu()
        if let reader, !reader.selected.isEmpty {
            menu.addItem(withTitle: "复制所选文字", action: #selector(copy(_:)), keyEquivalent: "c").target = self
            menu.addItem(withTitle: "在全书中搜索", action: #selector(findSelection(_:)), keyEquivalent: "").target = self
            menu.addItem(withTitle: "提交勘误…", action: #selector(reportSelection(_:)), keyEquivalent: "").target = self
            menu.addItem(.separator())
        }
        menu.addItem(withTitle: "复制阅读链接", action: #selector(copyLink(_:)), keyEquivalent: "").target = self
        menu.addItem(withTitle: "全选本页", action: #selector(selectAll(_:)), keyEquivalent: "a").target = self
        return menu
    }
}

struct TranscriptView: NSViewRepresentable {
    @ObservedObject var reader: Reader
    let page: LoadedPage

    class Coordinator: NSObject, NSTextViewDelegate {
        weak var reader: Reader?
        weak var page: LoadedPage?
        var zoom: CGFloat = 0
        var applying = false
        var marks = [NSRange]()
        func textViewDidChangeSelection(_ notification: Notification) {
            guard !applying, let text = notification.object as? NSTextView, let reader,
                  reader.page === page else { return }
            let range = text.selectedRange()
            if range != reader.selection { reader.selection = range }
        }
    }
    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        let text = scroll.documentView as! NSTextView
        text.isEditable = false
        text.isSelectable = true
        text.allowsUndo = false
        text.textContainerInset = NSSize(width: 20, height: 18)
        text.delegate = context.coordinator
        text.setAccessibilityLabel("OCR 纯文本")
        text.backgroundColor = .textBackgroundColor
        scroll.borderType = .noBorder
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let text = scroll.documentView as? NSTextView, let doc = page.document else { return }
        let coordinator = context.coordinator
        coordinator.applying = true
        defer { coordinator.applying = false }
        coordinator.reader = reader
        let zoom = min(2.5, reader.camera.zoom)
        let changed = coordinator.page !== page
        if changed || coordinator.zoom != zoom || coordinator.marks != reader.marks {
            let size = 21 * zoom
            let style = NSMutableParagraphStyle()
            style.lineSpacing = size * 0.35
            let content = NSMutableAttributedString(string: doc.text, attributes: [
                .font: NSFont.systemFont(ofSize: size), .foregroundColor: NSColor.textColor,
                .paragraphStyle: style
            ])
            for cell in doc.cells {
                var offset = cell.range.location
                for scalar in cell.text.unicodeScalars {
                    let (face, _) = page.fonts.resolve(scalar, large: cell.large)
                    let font = CTFontCreateCopyWithAttributes(face, size * (cell.large ? 1.15 : 1), nil, nil)
                    let length = scalar.utf16.count
                    content.addAttribute(.font, value: font as NSFont, range: NSRange(location: offset, length: length))
                    offset += length
                }
            }
            for range in reader.marks where NSMaxRange(range) <= content.length {
                content.addAttribute(.backgroundColor, value: NSColor.systemYellow.withAlphaComponent(0.3), range: range)
            }
            coordinator.marks = reader.marks
            text.textStorage?.setAttributedString(content)
            coordinator.page = page
            coordinator.zoom = zoom
            if changed { text.scrollToBeginningOfDocument(nil) }
        }
        if reader.selection != text.selectedRange(), NSMaxRange(reader.selection) <= text.string.utf16.count {
            text.setSelectedRange(reader.selection)
            if reader.selection.length > 0 { text.scrollRangeToVisible(reader.selection) }
        }
    }
}
