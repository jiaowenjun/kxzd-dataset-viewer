import AppKit
import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

@MainActor struct ReaderSidebarTests {
    @Test func textRowsKeepHierarchyAndStartPagesWhenFiltered() throws {
        let radical = ContentsNode(level: .radical, title: "一部", page: 312)
        let volume = ContentsNode(level: .volume, title: "子集上", page: 310, children: [radical])
        let collection = ContentsNode(level: .collection, title: "子集", page: 310, children: [volume])
        let filtered = try #require(collection.matching("一部"))
        let path = ContentsNode.path(for: 316, in: [filtered])
        #expect(path.map(\.id) == [collection.id, volume.id, radical.id])
        #expect(path.map { $0.level.sidebarWeight } == [.semibold, .medium, .regular])
        #expect(path.map(\.spokenTitle) == ["分集，子集，起始页 310", "卷，子集上，起始页 310", "部首，一部，起始页 312"])
    }

    @Test func newWindowsInheritTheLastManualChoiceButStayIndependent() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var first = ReaderSidebarState(defaults: defaults)
        #expect(first.visibility == .detailOnly)
        first.visibility = .all
        var second = ReaderSidebarState(defaults: defaults)
        #expect(second.visibility == .all)
        second.visibility = .detailOnly
        #expect(first.visibility == .all)
        #expect(ReaderSidebarState(defaults: defaults).visibility == .detailOnly)
    }

    @Test func showingFiltersOrCorrectionsDoesNotChangeStartupPreference() throws {
        let suite = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var sidebar = ReaderSidebarState(defaults: defaults)
        sidebar.reveal()
        #expect(sidebar.visibility == .all)
        // 系统回写当前状态也不应将临时展开当作手动切换。
        sidebar.visibility = .all
        #expect(ReaderSidebarState(defaults: defaults).visibility == .detailOnly)
    }

    @Test func isolatedWindowsNeverShareVisibility() {
        var sidebar = ReaderSidebarState(defaults: nil)
        sidebar.visibility = .all
        #expect(sidebar.visibility == .all)
        #expect(ReaderSidebarState(defaults: nil).visibility == .detailOnly)
    }
}

@MainActor struct KeyboardNavigationTests {
    @Test func bothRespondersUseTheSameMapping() {
        let cases: [(NSEvent.SpecialKey, KeyEquivalent, PageTurn)] = [
            (.leftArrow, .leftArrow, .next), (.rightArrow, .rightArrow, .previous),
            (.pageDown, .pageDown, .next), (.pageUp, .pageUp, .previous)
        ]
        for (key, equivalent, expected) in cases {
            #expect(PageTurn(specialKey: key, flags: [.function, .numericPad], inTranscript: false) == expected)
            #expect(PageTurn(key: equivalent, modifiers: []) == expected)
            for modifier: NSEvent.ModifierFlags in [.command, .option, .control, .shift] {
                #expect(PageTurn(specialKey: key, flags: modifier, inTranscript: false) == nil)
            }
        }
    }

    @Test func textKeepsCursorAndExpansion() {
        #expect(PageTurn(specialKey: .leftArrow, flags: [], inTranscript: true) == nil)
        #expect(PageTurn(specialKey: .rightArrow, flags: .shift, inTranscript: true) == nil)
        #expect(PageTurn(specialKey: nil, flags: [], inTranscript: false) == nil)
        #expect(PageTurn(specialKey: .pageDown, flags: [], inTranscript: true) == .next)
        #expect(PageTurn(specialKey: .pageUp, flags: [], inTranscript: true) == .previous)
    }

    @Test func keyboardOrVoiceOverCanRevealControlsWithoutHover() {
        for fullScreen in [false, true] {
            let keyboard = PageControlsMode(fullScreen: fullScreen, focused: true)
            let spoken = PageControlsMode(fullScreen: fullScreen, voiceOver: true)
            #expect(keyboard.visible && keyboard.expanded && spoken == keyboard)
            #expect(keyboard.delay(from: .init(fullScreen: fullScreen)) == .zero)
        }
    }

    @Test func emptySearchLetsTabMoveToOtherControls() {
        let field = BookSearchField.Field()
        field.search = BookSearchSession()
        let editor = NSTextView()
        let tab = field.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertTab(_:)))
        let back = field.control(field, textView: editor, doCommandBy: #selector(NSResponder.insertBacktab(_:)))
        #expect(!tab && !back)
    }
}

struct ReaderAccessibilityTests {
    @Test func correctionReadsEntireGlyphAndPosition() {
        let source: NSString = "𠀤十五 "
        #expect(ReaderAccessibility.cell(0, range: NSRange(location: 0, length: 2), in: source) == "第 1 格，𠀤")
        #expect(ReaderAccessibility.cell(1, range: NSRange(location: 2, length: 2), in: source) == "第 2 格，十五")
        #expect(ReaderAccessibility.cell(2, range: NSRange(location: 4, length: 1), in: source) == "第 3 格，空格")
        #expect(ReaderAccessibility.cell(3, range: NSRange(location: NSNotFound, length: 1), in: source) == "第 4 格")
    }

    @Test func pairedPapersReadBodyOnce() {
        let text = "甲\n乙"
        #expect(ReaderAccessibility.paperValue(zoom: "125%", text: text, secondaryCopy: true) == "125%")
        #expect(ReaderAccessibility.paperValue(zoom: "125%", text: text, secondaryCopy: false) == "125%\n甲\n乙")
        #expect(ReaderAccessibility.paperValue(zoom: "90%", text: nil, secondaryCopy: false) == "90%")
    }

    @Test func headingGivesLevelAndStartingPage() {
        let title = ContentsNode(level: .radical, title: "人部", page: 400).spokenTitle
        #expect(title.contains("部首") && title.contains("人部") && title.contains("400"))
    }

    @Test func acrossPagesSpeaksBothParts() throws {
        let book = BookSearchIndex(collections: [[SearchLeaf(page: 312, text: "甲乙", register: nil),
                                                  SearchLeaf(page: 313, text: "丙丁", register: nil)]])
        let hit = try #require(try book.search(SearchText.compact("乙丙")).hits.first)
        #expect(hit.spokenResult.contains("312–313") && hit.spokenResult.contains("乙，续页，丙"))
    }
}

struct ReaderAppearanceTests {
    @Test func eachLayerHasDistinctMonochromePattern() {
        let patterns = AnnotationLayer.allCases.map(\.dashPattern)
        #expect(Set(patterns).count == 7)
        #expect(patterns.flatMap { $0 }.allSatisfy { $0 > 0 && $0.isFinite })
    }

    @Test func selectedAndSecondaryTextRemainLegible() throws {
        func luminance(_ color: CGColor) throws -> CGFloat {
            let components = try #require(color.components)
            try #require(components.count == 4)
            let rgb = components.prefix(3).map { $0 <= 0.04045 ? $0 / 12.92 : pow(($0 + 0.055) / 1.055, 2.4) }
            return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722
        }
        for (ink, fill) in [(SelectionPalette.ink, SelectionPalette.background),
                            (DarkReaderPalette.ink, SelectionPalette.darkMark),
                            (DarkReaderPalette.text, DarkReaderPalette.opaquePanel),
                            (SearchPalette.darkInk, SearchPalette.darkAccent)] {
            let a = try luminance(ink)
            let b = try luminance(fill)
            #expect((max(a, b) + 0.05) / (min(a, b) + 0.05) >= 4.5)
            #expect(fill.alpha == 1)
        }
    }
}

struct LargeDatasetPerformanceTests {
    @Test func fullScaleRepeatedSearchCapsResultsAndRespectsBoundaries() throws {
        let count = 6774
        let text = "首" + String(repeating: "康熙字典", count: 85) + "唐韻末"
        let rows = (0..<count).map { SearchLeaf(page: 310 + $0, text: text, register: nil) }
        let book = BookSearchIndex(collections: [Array(rows.prefix(400)), Array(rows.dropFirst(400))])
        #expect(book.count == count)
        let result = try book.search(SearchText.compact("末首"))
        #expect(result.total == count - 2)
        #expect(result.hits.count == SearchResults.limit)
        #expect(result.hits.first?.pageLabel == "310–311")
        let repeated = try book.search(SearchText.compact("唐韻"))
        #expect(repeated.total == count && repeated.hits.last?.page == 409)
    }

    @Test func fastRepeatedTurnsCannotInstallOldRequest() throws {
        let pages = (310..<7084).map {
            CollectionManifest.Page(page: $0, page_id: CorrectionRecord.identifier($0), image_status: "missing", image: nil)
        }
        let volume = Volume(id: "test", name: "样书", order: 0, manifest: "sample")
        let root = URL.temporaryDirectory
        let sample = LocalCollection(volume: volume, folder: root, pages: pages, withoutAnnotation: [], blankPages: [])
        var position = try #require(ReadingPosition(dataset: LocalDataset(root: root, collections: [sample], skipped: [])))
        let original = try #require(position.request)
        for _ in 1..<pages.count { position.turn(.next) }
        #expect(position.target == 7083 && position.neighbor(.next) == nil)
        for _ in 1..<pages.count { position.turn(.previous) }
        let final = try #require(position.request)
        position.finish(original, with: .failed("过期"))
        #expect(position.target == 310 && position.neighbor(.previous) == nil)
        #expect(position.request == final && original != final)
    }
}
