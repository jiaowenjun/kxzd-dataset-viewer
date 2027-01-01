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
    private var matches: [ReaderSelection] = []
    @ObservationIgnored var onSearch: ((String) -> Void)?
    @ObservationIgnored var onProofread: ((ReaderSelection) -> Void)?
    @ObservationIgnored var pageNumber: Int?
    var canProofread: Bool {
        guard let selection = value, searchQuery != nil, let transcript, onProofread != nil else { return false }
        return index.selected(selection, in: transcript.text).contains { !$0.scanBox.isNull && !$0.replicaBox.isNull }
    }

    func proofread() {
        if canProofread, let value { onProofread?(value) }
    }

    func link(page: Int) -> ReaderLink {
        let text = value.flatMap { transcript?.selectedText($0) }
        return ReaderLink(page: page, selection: value, text: text)
    }

    func copyLink() {
        guard let pageNumber else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(link(page: pageNumber).url.absoluteString, forType: .string)
    }

    init(document: PageDocument? = nil) {
        transcript = document?.transcript
        index = document?.selectionIndex ?? PageSelectionIndex()
    }

    var canCopy: Bool { value?.caret == false }
    var canJoin: Bool { canCopy && !index.cells.isEmpty }
    var searchQuery: String? {
        guard let value, let text = transcript?.selectedText(value),
              !SearchText.compact(text).isEmpty else { return nil }
        return text.replacingOccurrences(of: "\n", with: "")
    }

    func searchSelection() {
        if let searchQuery { onSearch?(searchQuery) }
    }

    func mark(at cell: PageSelectionIndex.Cell) -> ReaderSelection? {
        guard let value, projection.searchHit else { return nil }
        if NSIntersectionRange(value.range, cell.range).length > 0 { return value }
        return matches.first { NSIntersectionRange($0.range, cell.range).length > 0 }
    }

    var anchor: PageSelectionIndex.Cell? {
        guard let transcript else { return nil }
        return index.anchor(for: value, in: transcript.text)
    }

    func set(_ selection: ReaderSelection?, from source: SelectionPaper? = nil, dragging: Bool = false,
             searchMatches: [ReaderSelection]? = nil) {
        guard let selection else { clear(); return }
        guard let transcript, selection.valid(in: transcript.text) else { return }
        if value != selection || searchMatches != nil {
            if let searchMatches {
                matches = searchMatches
            } else if !matches.contains(where: { $0.range == selection.range }) {
                matches = []
            }
            value = selection
            projection = SelectionProjection(selection, index: index, text: transcript.text, matches: matches)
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
        matches = []
        projection = SelectionProjection()
        reveal = nil
    }

    func locate() {
        guard value != nil else { return }
        reveal = Reveal(centered: true, source: nil)
    }

    @discardableResult
    func locate(_ target: SelectionTarget) -> Bool {
        guard let transcript else { return false }
        if case .search(let destination) = target {
            let ranges = destination.selections(in: transcript.text)
            guard let first = ranges.first else { return false }
            set(first, searchMatches: ranges)
            return true
        }
        guard let resolved = index.resolve(target, transcript: transcript) else { return false }
        set(resolved, searchMatches: [])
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
        Button("搜索所选文字", action: selection.searchSelection).disabled(selection.searchQuery == nil)
        Button("提交勘误…", action: selection.proofread).disabled(!selection.canProofread)
        Button("复制阅读链接", action: selection.copyLink)
        Button("全选") { selection.selectAll() }.disabled(selection.transcript == nil)
        Divider()
        Button("定位选区") { selection.locate() }.disabled(selection.value == nil)
        Button("清除选区") { selection.clear() }.disabled(selection.value == nil)
    }
}

struct ScanSelectionOverlay: View {
    @Environment(\.accessibilityDifferentiateWithoutColor) private var differentiate
    @Environment(\.colorSchemeContrast) private var contrast
    let drawing: SelectionProjection.Drawing
    let marks: Path
    let transform: CGAffineTransform

    var body: some View {
        Canvas { context, size in
            guard transform.a > 0 else { return }
            context.clip(to: Path(CGRect(origin: .zero, size: size)))
            context.concatenate(transform)
            context.fill(marks, with: .color(Color(cgColor: SelectionPalette.scanMark)))
            if differentiate || contrast == .increased {
                context.stroke(marks, with: .color(Color(cgColor: SelectionPalette.scanBorder)),
                               style: StrokeStyle(lineWidth: 1.5 / transform.a, dash: [3 / transform.a, 2 / transform.a]))
            }
            context.fill(drawing.path, with: .color(Color(cgColor: SelectionPalette.scanFill)))
            context.stroke(
                drawing.path, with: .color(Color(cgColor: SelectionPalette.scanBorder)),
                style: StrokeStyle(lineWidth: (contrast == .increased ? 3 : SelectionPalette.scanLineWidth) / transform.a, lineJoin: .round)
            )
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}
