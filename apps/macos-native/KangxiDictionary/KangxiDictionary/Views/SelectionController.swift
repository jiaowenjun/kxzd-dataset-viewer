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
    private(set) var crossPage: SearchDestination?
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
        if let crossPage {
            var link = ReaderLink(page: page)
            link.target = .search(crossPage)
            return link
        }
        let text = value.flatMap { transcript?.selectedText($0) }
        return ReaderLink(page: page, selection: value, text: text)
    }

    func sharingURL(for page: Int?) -> URL? {
        guard let page, pageNumber == page else { return nil }
        return link(page: page).url
    }

    static func copyLink(_ url: URL) {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(url.absoluteString, forType: .string)
    }

    init(document: PageDocument? = nil) {
        transcript = document?.transcript
        index = document?.selectionIndex ?? PageSelectionIndex()
    }

    var canCopy: Bool { value?.caret == false }
    var canJoin: Bool {
        guard crossPage == nil, let value, let transcript, !index.cells.isEmpty,
              let raw = transcript.selectedText(value), raw.contains("\n"),
              let joined = transcript.selectedText(value, continuous: true) else { return false }
        return !joined.isEmpty && joined != raw
    }

    var searchQuery: String? {
        if let whole = crossPage?.wholeText { return whole }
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
        if value?.range != selection.range || searchMatches != nil { crossPage = nil }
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
        crossPage = nil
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
            if !destination.parts.isEmpty { crossPage = destination }
            return true
        }
        guard let resolved = index.resolve(target, transcript: transcript) else { return false }
        set(resolved, searchMatches: [])
        return true
    }

    func copyText(continuous: Bool = false) -> String? {
        if let whole = crossPage?.wholeText { return whole }
        guard let value else { return nil }
        return transcript?.selectedText(value, continuous: continuous)
    }

    func popUpMenu(in view: NSView, at event: NSEvent) {
        let menu = NSHostingMenu(rootView: SelectionMenu(selection: self, contextual: true))
        menu.popUp(positioning: nil, at: view.convert(event.locationInWindow, from: nil), in: view)
    }

    func copy(continuous: Bool = false) {
        guard let output = copyText(continuous: continuous) else { return }
        let board = NSPasteboard.general
        board.clearContents()
        board.setString(output, forType: .string)
    }
}

/// 单击定位也有高亮，但只有实际选中文字时才切换为选文菜单。
struct ReaderContextMenu<DisplayControls: View>: View {
    let selection: SelectionController
    @ViewBuilder var displayControls: () -> DisplayControls

    var body: some View {
        if selection.canCopy {
            SelectionMenu(selection: selection, contextual: true)
        } else {
            displayControls()
        }
    }
}

struct SelectionMenu: View {
    let selection: SelectionController
    var contextual = false

    var body: some View {
        let canSearch = selection.onSearch != nil && selection.searchQuery != nil
        let canProofread = selection.canProofread
        item("复制", enabled: selection.canCopy) { selection.copy() }
        if !contextual && selection.canJoin {
            Button("复制连续正文") { selection.copy(continuous: true) }
        }
        item("搜索所选文字", enabled: canSearch, action: selection.searchSelection)
        if contextual && canProofread { Divider() }
        item("提交勘误…", enabled: canProofread, action: selection.proofread)
        if !contextual {
            Button("全选") { selection.selectAll() }.disabled(selection.transcript == nil)
            Divider()
            Button("定位选区") { selection.locate() }.disabled(selection.value == nil)
            Button("清除选区") { selection.clear() }.disabled(selection.value == nil)
        }
    }

    // 右键只列可执行的操作，选区管理留在「阅读」，链接统一从「文件 → 分享」获取。
    @ViewBuilder private func item(_ title: LocalizedStringKey, enabled: Bool, action: @escaping () -> Void) -> some View {
        if enabled || !contextual {
            Button(title, action: action).disabled(!enabled)
        }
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
