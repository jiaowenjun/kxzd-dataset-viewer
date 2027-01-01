import AppKit
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

@MainActor struct ReaderEntryTests {
    private let local = URL.temporaryDirectory.appending(path: "local", directoryHint: .isDirectory)
    private let installed = URL.temporaryDirectory.appending(path: "installed", directoryHint: .isDirectory)

    private func inventory(_ root: URL, completed: Set<String>, pending: Set<String> = [],
                           record: InstallRecord? = nil) -> LibraryInventory {
        let manifest = DownloadManifest(version: "v0.0.8", revision: "test", base: "", files: [])
        return LibraryInventory(root: root, manifest: manifest, record: record,
                                present: completed.union(pending), completed: completed,
                                free: nil, minimum: nil, warning: nil)
    }

    private func downloadMenu(_ manager: DownloadManager,
                              confirm: @escaping (DownloadManager.Confirmation) -> Void = { _ in }) -> NSMenu {
        NSHostingMenu(rootView: DownloadActions(manager: manager, confirm: confirm))
    }

    // NSHostingMenu 会把面板中用于左右对齐的 Spacer 映射为空项。
    private func titles(_ menu: NSMenu) -> [String] {
        menu.items.map(\.title).filter { !$0.isEmpty }
    }

    @Test func sharedDirectoryUsesOnePathWithoutConfusingDifferentFolders() {
        let same = installed.appending(path: "data/..", directoryHint: .isDirectory)
        #expect(LibraryInventory.isCurrentDirectory(installed, localRoot: same))
        #expect(!LibraryInventory.isCurrentDirectory(installed, localRoot: nil))
        #expect(!LibraryInventory.isCurrentDirectory(installed, localRoot: local))
        #expect(!LibraryInventory.isCurrentDirectory(installed, localRoot: installed.appending(path: "data")))
    }

    @Test func pendingGroupsIncludeUnverifiedFilesAndKeepBookOrder() {
        let book = inventory(installed, completed: ["丑集", "字体", "補遺"], pending: ["子集"])
        #expect(book.downloadedGroups == ["字体", "丑集", "補遺"])
        #expect(book.pendingGroups.first == "子集")
        #expect(book.pendingGroups == DownloadManifest.names.filter { !book.completed.contains($0) })
        #expect(Set(book.pendingGroups).isDisjoint(with: book.downloadedGroups))
        #expect(book.pendingGroups.count + book.downloadedGroups.count == DownloadManifest.names.count + 1)
    }

    @Test func missingWriteAuthorizationOffersReselectionWithoutChangingTheReadingFolder() {
        let manager = DownloadManager()
        #expect(manager.folderButtonTitle == "选择下载目录…")
        manager.failure = "下载文件夹不可用。"
        #expect(manager.folderButtonTitle == "重新选择下载目录…")
        #expect(manager.installedRoot == nil && downloadMenu(manager).items.isEmpty)
        manager.inventory = inventory(installed, completed: ["子集"])
        #expect(manager.folderButtonTitle == "更改下载目录…")
        #expect(manager.installedRoot == installed)
    }

    @Test func emptyFolderOffersFontOrBatchWithoutCheckingForUpdates() throws {
        let manager = DownloadManager()
        #expect(downloadMenu(manager).items.isEmpty)
        manager.inventory = inventory(installed, completed: [])
        var confirmation: DownloadManager.Confirmation?
        let menu = downloadMenu(manager) { confirmation = $0 }
        try #require(titles(menu) == ["全选剩余分集", "下载字体…"])
        menu.performActionForItem(at: menu.indexOfItem(withTitle: "下载字体…"))
        #expect(confirmation?.names == [] && confirmation?.update == false)
        menu.performActionForItem(at: menu.indexOfItem(withTitle: "全选剩余分集"))
        #expect(manager.selected == Set(DownloadManifest.names))
        let all = downloadMenu(manager) { confirmation = $0 }
        try #require(titles(all) == ["清空选择", "开始下载…"])
        all.performActionForItem(at: all.indexOfItem(withTitle: "开始下载…"))
        #expect(confirmation?.names == Set(DownloadManifest.names))
        all.performActionForItem(at: all.indexOfItem(withTitle: "清空选择"))
        #expect(manager.selected.isEmpty && !manager.busy)
    }

    @Test func fullInstallationOnlyNeedsAnUpdateCheckButMissingFontCanStillBeAdded() throws {
        let manager = DownloadManager()
        let names = Set(DownloadManifest.names)
        manager.inventory = inventory(installed, completed: names)
        #expect(manager.inventory?.pendingGroups == ["字体"])
        #expect(titles(downloadMenu(manager)) == ["检查数据集更新…", "下载字体…"])
        manager.inventory = inventory(installed, completed: names.union(["字体"]))
        #expect(manager.inventory?.pendingGroups.isEmpty == true)
        #expect(titles(downloadMenu(manager)) == ["检查数据集更新…"])
        manager.inventory = inventory(installed, completed: ["字体", "子集"])
        let partial = downloadMenu(manager)
        try #require(titles(partial) == ["检查数据集更新…", "全选剩余分集", "开始下载…"])
        #expect(partial.item(withTitle: "开始下载…")?.isEnabled == false)
        partial.performActionForItem(at: partial.indexOfItem(withTitle: "全选剩余分集"))
        #expect(manager.selected == names.subtracting(["子集"]))
        #expect(downloadMenu(manager).items.last?.isEnabled == true)
    }

    @Test func interruptedBatchOnlyOffersResume() {
        let manager = DownloadManager()
        for state in ["paused", "failed", "running"] {
            let record = InstallRecord(revision: "test", state: state, names: ["子集"], completed: ["字体"])
            manager.inventory = inventory(installed, completed: ["字体"], record: record)
            #expect(titles(downloadMenu(manager)) == ["继续下载"])
        }
    }

    @Test func updateReplacesSelectionUntilDeferredAndStillRequiresConfirmation() throws {
        let manager = DownloadManager()
        let book = inventory(installed, completed: ["字体", "子集"])
        manager.inventory = book
        manager.selected = ["丑集"]
        manager.offer = DownloadPlan(inventory: book, manifest: book.manifest, names: ["子集"], update: true,
                                     assets: [], changes: [], removals: ["old"])
        var pending: DownloadManager.Confirmation?
        let actions = downloadMenu(manager) { pending = $0 }
        try #require(titles(actions) == ["稍后", "下载更新…"])
        actions.performActionForItem(at: actions.indexOfItem(withTitle: "下载更新…"))
        #expect(pending == manager.confirmation && pending?.update == true && !manager.busy)
        actions.performActionForItem(at: actions.indexOfItem(withTitle: "稍后"))
        #expect(manager.offer == nil && manager.selected == ["丑集"])
        #expect(manager.confirmation != pending)
        #expect(downloadMenu(manager).items.last?.title == "开始下载…")
    }

    @Test func activeTaskHidesUnrelatedActionsAndDistinguishesPauseFromCancellation() {
        let manager = DownloadManager()
        manager.inventory = inventory(installed, completed: ["子集"])
        let cases: [(DownloadManager.Activity, String?)] = [
            (.choosing, nil), (.downloading, "暂停"), (.checking, "取消检查"),
            (.updating, "取消更新"), (.stopping, nil)
        ]
        for (activity, label) in cases {
            manager.activity = activity
            #expect(manager.busy && activity.stopTitle == label)
            #expect(downloadMenu(manager).items.isEmpty)
        }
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
