import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

@MainActor struct ReaderInteractionTests {
    private func key(_ special: NSEvent.SpecialKey, code: UInt16) throws -> NSEvent {
        let character = try #require(Unicode.Scalar(special.rawValue))
        return try #require(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [.function, .numericPad], timestamp: 0,
            windowNumber: 0, context: nil, characters: String(character),
            charactersIgnoringModifiers: String(character), isARepeat: false, keyCode: code
        ))
    }

    @Test func paperKeysReachOnlyTheReceivingWindow() throws {
        let viewport = ScanViewport(page: CGRect(x: 0, y: 0, width: 200, height: 300), bodyFrame: nil,
                                    size: CGSize(width: 900, height: 680), safeArea: EdgeInsets(), fullScreen: false)
        func input(_ side: SelectionPaper, turn: @escaping (PageTurn) -> Void) -> ScanInteraction.InputView {
            let view = ScanInteraction.InputView()
            view.interaction = ScanInteraction(viewport: viewport, settings: .constant(ScanSettings()), side: side,
                                               selection: SelectionController(), turn: turn, focusReader: {})
            return view
        }
        var first: [PageTurn] = []
        var second: [PageTurn] = []
        let scan = input(.scan) { first.append($0) }
        let replica = input(.replica) { second.append($0) }
        scan.keyDown(with: try key(.leftArrow, code: 123))
        replica.keyDown(with: try key(.pageUp, code: 116))
        replica.keyDown(with: try key(.pageDown, code: 121))
        scan.keyDown(with: try key(.rightArrow, code: 124))
        #expect(first == [.next, .previous])
        #expect(second == [.previous, .next])
    }

    @Test func transcriptArrowsMoveTheCaretWhilePageKeysTurn() throws {
        let text = TranscriptView.TextView(frame: NSRect(x: 0, y: 0, width: 300, height: 200))
        text.string = "康熙字典"
        text.isEditable = false
        text.isSelectable = true
        text.setSelectedRange(NSRange(location: 2, length: 0))
        var turns: [PageTurn] = []
        text.turn = { turns.append($0) }
        text.keyDown(with: try key(.leftArrow, code: 123))
        #expect(text.selectedRange().location == 1)
        text.keyDown(with: try key(.rightArrow, code: 124))
        #expect(text.selectedRange().location == 2 && turns.isEmpty)
        text.keyDown(with: try key(.pageDown, code: 121))
        text.keyDown(with: try key(.pageUp, code: 116))
        #expect(turns == [.next, .previous])
    }

    @Test func searchLeavesNavigationAndEscapeToMarkedText() {
        final class ComposingEditor: NSTextView {
            override func hasMarkedText() -> Bool { true }
        }
        let field = BookSearchField.Field()
        let search = BookSearchSession()
        search.presented = true
        field.search = search
        let editor = ComposingEditor()
        for command in [#selector(NSResponder.moveDown(_:)), #selector(NSResponder.moveUp(_:)),
                        #selector(NSResponder.insertNewline(_:)), #selector(NSResponder.cancelOperation(_:))] {
            #expect(!field.control(field, textView: editor, doCommandBy: command))
        }
        #expect(search.presented)
        #expect(field.control(field, textView: NSTextView(), doCommandBy: #selector(NSResponder.cancelOperation(_:))))
        #expect(!search.presented)
    }

    #if DEBUG
    @Test func searchSelectionSurvivesSwitchingPapersAndOpeningItsLinkInAnotherWindow() throws {
        let book = ReaderSample.book()
        let results = try ReaderSample.index(for: book).search(SearchText.compact("二一"))
        let hit = try #require(results.hits.first)
        #expect(hit.spokenResult.contains("子集上 · 一部，第 312–313 页"))
        let doc = try #require(ReaderSample.page(hit.page)?.document)
        let first = SelectionController(document: doc)
        first.pageNumber = hit.page
        let search = BookSearchSession()
        first.onSearch = { search.open(text: $0) }
        try #require(first.locate(.search(hit.destination)))
        #expect(!first.projection.scan.bounds.isNull && !first.projection.replica.bounds.isNull)
        let text = TranscriptView.TextView(frame: CGRect(x: 0, y: 0, width: 300, height: 200))
        text.string = try #require(first.transcript?.text)
        text.synchronize(first, refreshed: true)
        #expect(text.selectedRange() == NSRange(location: 1, length: 1))

        let query = try #require(first.searchQuery)
        let url = try #require(first.sharingURL(for: hit.page))
        let target = try #require(ReaderLink(url: url)?.target)
        let second = SelectionController(document: doc)
        try #require(second.locate(target))
        #expect(second.value == first.value && second.searchQuery == query)
        let menu = NSHostingMenu(rootView: ReaderContextMenu(selection: first) { Text("无选文") })
        try #require(menu.items.map(\.title) == ["复制", "搜索所选文字"])
        menu.performActionForItem(at: 1)
        #expect(search.presented && search.query == query)
        first.clear()
        text.synchronize(first, refreshed: false)
        #expect(text.selectedRange().length == 0 && second.searchQuery == query)
    }

    @Test func correctingJumpSupersedesSearchWithoutChangingAnotherWindow() throws {
        let book = ReaderSample.book()
        let roots = ReaderSample.contents(for: book)
        var first = try #require(ReadingPosition(dataset: book, restoring: 328))
        let start = try #require(first.request)
        first.finish(start, with: .loaded(try #require(ReaderSample.page(328))))
        let second = first
        let results = try ReaderSample.index(for: book).search(SearchText.compact("一"))
        let hit = try #require(results.neighbor(of: first.page, toward: .next))
        first.locate(.search(hit.destination), on: hit.page, ifVisible: { _ in false })
        let pending = try #require(first.request)
        #expect(pending.page == 330 && pending.selectionTarget != nil)
        var input = PageNumberInput()
        input.draft = "329"
        input.submit(to: &first)
        #expect(input.error == .blank(329) && first.request == pending)
        input.draft = "776"
        input.submit(to: &first)
        let jump = try #require(first.request)
        #expect(input.error == nil && jump.selectionTarget == nil)
        first.finish(pending, with: .unavailable)
        #expect(first.page == 328 && first.target == 776)
        first.finish(jump, with: .loaded(try #require(ReaderSample.page(776))))
        #expect(ContentsNode.path(for: first.page, in: roots).last?.title == "又部")
        #expect(ContentsNode.path(for: second.page, in: roots).last?.title == "一部")
        #expect(first.neighbor(.next) == 792 && second.neighbor(.next) == 330)
    }
    #endif

    @Test func presetResetRestoresFacingPagesAfterZoomAndPan() throws {
        let size = CGSize(width: 1200, height: 768)
        let scan = ScanViewport(page: CGRect(x: 0, y: 0, width: 1800, height: 3000), bodyFrame: nil,
                                size: size, safeArea: EdgeInsets(), fullScreen: true, trailingControls: 0)
        let replica = ScanViewport(page: ReplicaPaper.page, bodyFrame: nil, size: size,
                                   safeArea: EdgeInsets(), fullScreen: true)
        var settings = ScanSettings()
        func pairedScan() throws -> ScanViewport {
            try #require(ScanViewport.facingPages(scan: scan, replica: replica, besideText: false,
                                                  settings: settings).scan)
        }
        func choose(_ title: String) throws {
            let view = try pairedScan()
            let actions = ScanZoomActions(selected: settings.zoom, ratio: view.ratio(for: settings.zoom),
                                          hasFrame: false) { settings = view.changing(settings, to: $0) }
            let menu = NSHostingMenu(rootView: ScanZoomMenu(actions: actions, placement: .menuBar))
            let presets = try #require(menu.item(withTitle: "常用比例")?.submenu)
            let index = try #require(presets.items.firstIndex { $0.title == title })
            presets.performActionForItem(at: index)
        }
        let original = try pairedScan().rect(for: settings)
        #expect(original.maxX > scan.rect(for: settings).maxX)
        try choose("400%")
        settings = try pairedScan().pan(settings, by: CGPoint(x: 60, y: -90))
        #expect(settings.zoom == .custom(4) && settings.progress != nil)
        let saved = try JSONEncoder().encode(ReadingBookmark(page: 312, settings: settings))
        let panned = try pairedScan().rect(for: settings)
        try choose("100%")
        #expect(settings == ScanSettings())
        #expect(try pairedScan().rect(for: settings) == original)
        settings = try #require(ReadingBookmark.decode(saved)?.settings)
        #expect(try pairedScan().rect(for: settings) == panned)
    }

    @Test func fullScreenFitRemainsStableAcrossToolbarSidebarAndComparisonChanges() {
        let frame = CGRect(x: 20, y: 16, width: 160, height: 240)
        let page = CGRect(x: 0, y: 0, width: 200, height: 300)
        let prefs = ReaderPreferences(mode: .compareReplica, split: 0.6)
        for width: CGFloat in [760, 1100, 1440] {
            for sidebar: CGFloat in [0, 250, 360] {
                let panes = ReaderPanes(width: width - sidebar, preferences: prefs)
                for paperWidth in [width - sidebar, panes.right] {
                    func fitted(top: CGFloat, full: Bool, navigating: Bool) -> CGRect {
                        let viewport = ScanViewport(
                            page: page, bodyFrame: frame, size: CGSize(width: paperWidth, height: 900 - top),
                            safeArea: EdgeInsets(top: top, leading: sidebar, bottom: 0, trailing: 0),
                            fullScreen: full, searchNavigation: navigating
                        )
                        let rect = viewport.rect(for: ScanSettings(zoom: .frame))
                        return frame.applying(viewport.annotationTransform(in: rect))
                    }
                    let full = fitted(top: 0, full: true, navigating: false)
                    #expect(abs(full.midY - 450) < 0.001)
                    #expect(full.minX >= 0 && full.maxX <= paperWidth)
                    #expect(full == fitted(top: 52, full: true, navigating: true))
                    let normal = fitted(top: 52, full: false, navigating: true)
                    #expect(normal.minY >= 52 && normal.maxY <= 900 - PageControlsLayout.bottomInset - PageControlsLayout.height)
                    #expect(normal.height <= full.height)
                }
            }
        }
    }
}
