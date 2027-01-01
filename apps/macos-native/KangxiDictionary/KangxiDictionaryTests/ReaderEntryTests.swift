import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

@MainActor struct ReaderEntryTests {
    private let local = URL.temporaryDirectory.appending(path: "local", directoryHint: .isDirectory)
    private let installed = URL.temporaryDirectory.appending(path: "installed", directoryHint: .isDirectory)

    private func inventory(_ root: URL, completed: Set<String>) -> LibraryInventory {
        let manifest = DownloadManifest(version: "v0.0.8", revision: "test", base: "", files: [])
        return LibraryInventory(root: root, manifest: manifest, record: nil,
                                present: completed.union(["子集"]), completed: completed,
                                free: nil, minimum: nil, warning: nil)
    }

    @Test func fileMenuGroupsSharingAndPreservesShortcuts() throws {
        var calls: [String] = []
        let reader = ReaderActions(link: ReaderLink(page: 316).url,
                                   openDataset: { calls.append("folder") }, manage: { calls.append("manage") },
                                   openLink: { calls.append("link") }, records: {}, filter: {})
        let menu = NSHostingMenu(rootView: ReaderFileMenu(reader: reader))
        try #require(menu.items.map(\.title) == ["打开数据集…", "数据集管理…", "", "打开阅读链接…", "分享"])
        for (index, key) in [(0, "o"), (1, "d"), (3, "l")] {
            let item = menu.items[index]
            #expect(item.keyEquivalent == key)
            #expect(item.keyEquivalentModifierMask == (index == 1 ? [.command, .shift] : [.command]))
            menu.performActionForItem(at: index)
        }
        #expect(calls == ["folder", "manage", "link"])
        let share = try #require(menu.items.last?.submenu)
        try #require(share.items.map(\.title) == ["复制阅读链接", "在浏览器中打开", "分享阅读链接…"])
        #expect(share.items[0].keyEquivalent == "l")
        #expect(share.items[0].keyEquivalentModifierMask == [.command, .shift])
    }

    @Test func emptyReaderCanOpenDataOrLinksButCannotShare() {
        let empty = ReaderActions(link: nil, openDataset: {}, manage: {}, openLink: {}, records: {}, filter: {})
        let menu = NSHostingMenu(rootView: ReaderFileMenu(reader: empty))
        #expect(menu.items.filter(\.isEnabled).map(\.title) == ["打开数据集…", "数据集管理…", "打开阅读链接…"])
        #expect(!menu.items.contains { $0.hasSubmenu })
        let inactive = NSHostingMenu(rootView: ReaderFileMenu(reader: nil))
        #expect(inactive.items.allSatisfy { !$0.isEnabled })
    }

    @Test func openingAnInstallationRequiresAtLeastOneCompletedCollection() {
        let manager = DownloadManager()
        #expect(manager.installedRoot == nil)
        manager.inventory = inventory(installed, completed: [DownloadManifest.font])
        #expect(manager.installedRoot == nil)
        manager.inventory = inventory(installed, completed: ["子集"])
        #expect(manager.installedRoot == installed)
        #expect(!manager.remaining.contains("子集") && manager.remaining.contains("丑集"))
    }

    @Test func readerControlsSendActionsOnlyToTheirOwnWindow() throws {
        var first: [DatasetAction] = []
        var second: [DatasetAction] = []
        let empty = NSHostingMenu(rootView: DatasetReaderControls(localRoot: nil, installedRoot: installed,
                                                                   online: false) { first.append($0) })
        let book = NSHostingMenu(rootView: DatasetReaderControls(localRoot: local, installedRoot: installed,
                                                                  online: true) { second.append($0) })
        try #require(empty.items.map(\.title) == ["打开数据集…", "打开已下载的数据集", "在线阅读"])
        try #require(book.items.map(\.title) == ["打开数据集…", "打开已下载的数据集", "联网补缺"])
        #expect(empty.items[2].state == .off && book.items[2].state == .on)
        #expect(first.isEmpty && second.isEmpty)
        empty.performActionForItem(at: 0)
        book.performActionForItem(at: 1)
        empty.performActionForItem(at: 2)
        book.performActionForItem(at: 2)
        #expect(first == [.chooseFolder, .online(true)])
        #expect(second == [.openInstalled(installed), .online(false)])
    }

    @Test func currentOrUnavailableInstallationDoesNotOfferADuplicateOpen() {
        for root in [nil, installed.appending(path: "./", directoryHint: .isDirectory)] {
            let controls = DatasetReaderControls(localRoot: installed, installedRoot: root, online: false) { _ in }
            let menu = NSHostingMenu(rootView: controls)
            #expect(menu.items.map(\.title) == ["打开数据集…", "联网补缺"])
        }
    }

    @Test func aDifferentFolderOrSelectionInvalidatesPendingConfirmation() {
        let manager = DownloadManager()
        manager.inventory = inventory(installed, completed: [])
        let fontOnly = manager.confirmation
        manager.selected = ["子集"]
        #expect(manager.confirmation != fontOnly)
        let original = manager.confirmation
        manager.inventory = inventory(local, completed: [])
        #expect(manager.confirmation != original)
        manager.download(original)
        #expect(!manager.busy && manager.notice != nil)
        #expect(manager.inventory?.root == local)
    }

    @Test func closingRecordsCancelsPendingDetailButPreservesFilters() throws {
        let list = CorrectionList()
        let other = CorrectionList()
        let url = try #require(URL(string: ReaderLink.site + "?view=corrections&correction=abc&status=resolved&q=字&sort=time&order=desc"))
        let destination = try #require(CorrectionDestination(url: url))
        list.show(destination)
        #expect(list.showing && list.pendingID == "abc")
        let revision = list.revision
        list.hide()
        #expect(!list.showing && list.pendingID == nil && list.selected == nil)
        #expect(list.revision != revision)
        list.show()
        #expect(list.showing && list.pendingID == nil)
        #expect(list.filter == "resolved" && list.query == "字" && list.byTime && list.descending)
        #expect(!other.showing && other.query.isEmpty && other.filter.isEmpty)
    }
}
