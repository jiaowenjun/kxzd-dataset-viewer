import AppKit
import Foundation
import Observation
import SwiftUI

/// 每个窗口在交付新页时更换会话。延迟到达的文本回调只会写入旧页。
@Observable
final class SelectionController {
    struct Reveal: Equatable {
        let id = UUID()
        let centered: Bool
        let source: SelectionPaper?
    }

    let transcript: Transcript?
    let index: PageSelectionIndex
    private(set) var value: ReaderSelection?
    private(set) var projection = SelectionProjection()
    private(set) var reveal: Reveal?

    init(document: PageDocument? = nil) {
        transcript = document?.transcript
        index = document?.selectionIndex ?? PageSelectionIndex()
    }

    var canCopy: Bool { value?.caret == false }
    var canJoin: Bool { canCopy && !index.cells.isEmpty }
    var anchor: PageSelectionIndex.Cell? {
        guard let transcript else { return nil }
        return index.anchor(for: value, in: transcript.text)
    }

    func set(_ selection: ReaderSelection?, from source: SelectionPaper? = nil, dragging: Bool = false) {
        guard let selection else { clear(); return }
        guard let transcript, selection.valid(in: transcript.text) else { return }
        if value != selection {
            value = selection
            projection = SelectionProjection(selection, index: index, text: transcript.text)
        }
        // 拖选过程中只更新高亮，边缘滚动交给鼠标所在的视图。
        if !dragging { reveal = Reveal(centered: false, source: source) }
    }

    func selectAll() {
        guard let transcript else { return }
        set(ReaderSelection(range: NSRange(location: 0, length: transcript.text.utf16.count)))
    }

    func clear() {
        guard value != nil else { return }
        value = nil
        projection = SelectionProjection()
        reveal = nil
    }

    func locate() {
        guard value != nil else { return }
        reveal = Reveal(centered: true, source: nil)
    }

    @discardableResult
    func locate(_ target: SelectionTarget) -> Bool {
        guard let transcript, let resolved = index.resolve(target, transcript: transcript) else { return false }
        set(resolved)
        return true
    }

    func copy(continuous: Bool = false) {
        guard let value, let output = transcript?.selectedText(value, continuous: continuous) else { return }
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(output, forType: .string)
    }
}

struct SelectionMenu: View {
    let selection: SelectionController

    var body: some View {
        Button("复制") { selection.copy() }.disabled(!selection.canCopy)
        Button("复制连续正文") { selection.copy(continuous: true) }.disabled(!selection.canJoin)
        Button("全选") { selection.selectAll() }.disabled(selection.transcript == nil)
        Divider()
        Button("定位选区") { selection.locate() }.disabled(selection.value == nil)
        Button("清除选区") { selection.clear() }.disabled(selection.value == nil)
    }
}

struct ScanSelectionOverlay: View {
    let drawing: SelectionProjection.Drawing
    let transform: CGAffineTransform

    var body: some View {
        Canvas { context, size in
            guard transform.a > 0 else { return }
            context.clip(to: Path(CGRect(origin: .zero, size: size)))
            context.concatenate(transform)
            context.fill(drawing.path, with: .color(Color(cgColor: SelectionPalette.scanFill)))
            context.stroke(
                drawing.path, with: .color(Color(cgColor: SelectionPalette.scanBorder)),
                style: StrokeStyle(lineWidth: SelectionPalette.scanLineWidth / transform.a, lineJoin: .round)
            )
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
