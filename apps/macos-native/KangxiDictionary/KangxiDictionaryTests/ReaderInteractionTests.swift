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
