import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

@MainActor struct ReaderMenuTests {
    @Test func comparisonUsesTheExistingSavedMode() throws {
        let data = Data(#"{"mode":"compareText","fontSize":24,"split":0.65}"#.utf8)
        var prefs = try JSONDecoder().decode(ReaderPreferences.self, from: data)
        #expect(prefs.content == .text && prefs.comparisonEnabled)
        prefs.content = .replica
        #expect(prefs.mode == .compareReplica)
        prefs.comparisonEnabled = false
        #expect(prefs.mode == .replica)
        prefs.content = .text
        prefs.comparisonEnabled = true
        #expect(prefs.mode == .compareText)
        prefs.content = .scan
        #expect(prefs.mode == .scan && !prefs.comparisonEnabled)
        #expect(prefs.split == 0.65 && prefs.fontSize == 24)
    }

    @Test func toolbarChangesContentWithoutLosingComparison() throws {
        var prefs = ReaderPreferences()
        let binding = Binding(get: { prefs }, set: { prefs = $0 })
        func menu() -> NSMenu { NSHostingMenu(rootView: ReaderModeMenu(preferences: binding)) }
        let initial = menu()
        try #require(initial.items.map(\.title) == ["扫描原图", "复刻排版", "纯文本", "", "左右对照"])
        #expect(initial.items[0].state == .on)
        initial.performActionForItem(at: 4)
        #expect(prefs.mode == .compareReplica)
        menu().performActionForItem(at: 2)
        #expect(prefs.mode == .compareText)
        let text = menu()
        #expect(text.items.filter { $0.state == .on }.map(\.title) == ["纯文本", "左右对照"])
        text.performActionForItem(at: 4)
        #expect(prefs.mode == .text)
    }

    @Test func sizeAndSplitControlsAppearOnlyWhenRelevant() throws {
        var prefs = ReaderPreferences(mode: .compareText, fontSize: 24, split: 0.4)
        let binding = Binding(get: { prefs }, set: { prefs = $0 })
        func menu() -> NSMenu { NSHostingMenu(rootView: ReaderModeMenu(preferences: binding)) }
        let text = menu()
        let size = try #require(text.items.last?.submenu)
        try #require(size.items.map(\.title) == ["增大字号", "减小字号", "恢复默认字号"])
        size.performActionForItem(at: 0)
        #expect(prefs.fontSize == 26 && prefs.split == 0.4)
        prefs.content = .replica
        let replica = menu()
        #expect(!replica.items.contains { $0.hasSubmenu })
        let reset = try #require(replica.items.firstIndex { $0.title == "等宽对照" })
        replica.performActionForItem(at: reset)
        #expect(prefs.split == 0.5 && prefs.fontSize == 26)
        #expect(!menu().items.contains { $0.title == "等宽对照" })
    }

    @Test func menuBarShortcutsAlwaysOpenTheExactMode() throws {
        var prefs = ReaderPreferences()
        let binding = Binding(get: { prefs }, set: { prefs = $0 })
        for (index, mode) in ReaderMode.allCases.enumerated() {
            prefs.mode = .compareText
            let menu = NSHostingMenu(rootView: ReaderModeMenu(preferences: binding, inMenuBar: true))
            let item = try #require(menu.items.firstIndex { $0.keyEquivalent == String(index + 2) })
            #expect(menu.items[item].title == mode.title && menu.items[item].keyEquivalentModifierMask.contains(.command))
            menu.performActionForItem(at: item)
            #expect(prefs.mode == mode)
        }
    }

    private func zoomMenu(_ zoom: ScanZoom, ratio: CGFloat, frame: Bool = true,
                          placement: ScanZoomMenu.Placement = .toolbar,
                          choose: @escaping (ScanZoom) -> Void = { _ in }) -> NSMenu {
        let actions = ScanZoomActions(selected: zoom, ratio: ratio, hasFrame: frame, choose: choose)
        return NSHostingMenu(rootView: ScanZoomMenu(actions: actions, placement: placement))
    }

    @Test func toolbarOnlyOffersThreeFitModes() throws {
        var chosen: [ScanZoom] = []
        let menu = zoomMenu(.custom(1.25), ratio: 1.25) { chosen.append($0) }
        try #require(menu.items.map(\.title) == ["适合整页", "适合版框", "实际尺寸"])
        #expect(menu.items.map(\.keyEquivalent) == ["0", "9", "1"])
        #expect(menu.items.allSatisfy { !$0.hasSubmenu && $0.state == .off })
        for index in menu.items.indices { menu.performActionForItem(at: index) }
        #expect(chosen == [.page, .frame, .actual])
    }

    @Test func menuBarGroupsAllPresetsAndResetsAtOneHundredPercent() throws {
        var chosen: ScanZoom?
        let menu = zoomMenu(.custom(1.25), ratio: 1.25, placement: .menuBar) { chosen = $0 }
        try #require(menu.items.map(\.title) == ["放大", "缩小", "", "适合整页", "适合版框", "实际尺寸", "", "常用比例"])
        let presets = try #require(menu.items.last?.submenu)
        try #require(presets.items.map(\.title) == ScanZoom.presets.map(ScanZoom.percentage))
        #expect(presets.items.filter { $0.state == .on }.map(\.title) == ["125%"])
        for (index, ratio) in ScanZoom.presets.enumerated() {
            presets.performActionForItem(at: index)
            #expect(chosen == ScanZoom.atRatio(ratio))
        }
        let fit = zoomMenu(.page, ratio: 1, placement: .menuBar)
        let fitPresets = try #require(fit.items.last?.submenu)
        #expect(fitPresets.items.filter { $0.state == .on }.map(\.title) == ["100%"])
    }

    @Test func menuBarDoesNotOfferZoomWithoutAPaper() {
        let menu = NSHostingMenu(rootView: ScanZoomMenu(actions: nil, placement: .menuBar))
        #expect(!menu.items.contains { $0.hasSubmenu })
        #expect(menu.items.allSatisfy { $0.isSeparatorItem || !$0.isEnabled })
    }

    @Test func fitCheckmarkFollowsModeInsteadOfRoundedPercentage() throws {
        var chosen: ScanZoom?
        let actual = zoomMenu(.actual, ratio: 1.25) { chosen = $0 }
        #expect(actual.items.filter { $0.state == .on }.map(\.title) == ["实际尺寸"])
        let menuBar = zoomMenu(.actual, ratio: 1.25, placement: .menuBar)
        let presets = try #require(menuBar.items.last?.submenu)
        #expect(presets.items.allSatisfy { $0.state == .off })
        actual.performActionForItem(at: 2)
        #expect(chosen == .actual)
        let missing = zoomMenu(.frame, ratio: 1, frame: false)
        #expect(!missing.items[1].isEnabled && missing.items[1].state == .on)
        #expect(missing.items[0].isEnabled && missing.items[0].state == .off)
    }

    @Test func stepZoomStaysInTheMenuBarAndContextMenu() {
        for placement in [ScanZoomMenu.Placement.menuBar, .context] {
            let maximum = zoomMenu(.custom(8), ratio: 8, placement: placement)
            #expect(maximum.items.prefix(6).map(\.keyEquivalent) == ["+", "-", "", "0", "9", "1"])
            #expect(!maximum.items[0].isEnabled && maximum.items[1].isEnabled)
            let minimum = zoomMenu(.custom(0.5), ratio: 0.5, placement: placement)
            #expect(minimum.items[0].isEnabled && !minimum.items[1].isEnabled)
            #expect(minimum.items.contains { $0.hasSubmenu } == (placement == .menuBar))
        }
    }
}
