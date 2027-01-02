//
//  KangxiDictionaryApp.swift
//  KangxiDictionary
//
//  Created by 焦文均 on 2027/1/1.
//

import AppKit
import SwiftUI

@main
struct KangxiDictionaryApp: App {
    // 启动时只恢复一次。⌘N 创建的窗口仍可独立选择另一份数据集。
    @State private var startupBookmark = ReaderSample.isolated ? nil : DatasetSource.lastBookmark()
    @State private var startupMigration = ReaderSample.isolated ? nil : TauriMigration.startup()

    var body: some Scene {
        WindowGroup {
            ContentView(startupBookmark: $startupBookmark, startupMigration: $startupMigration)
                #if DEBUG
                .preferredColorScheme(ReaderSample.scheme)
                #endif
                .task {
                    guard !ReaderSample.isolated else { return }
                    AppUpdateService.shared.launch()
                    await DownloadManager.shared.launch()
                }
        }
        .commands {
            SidebarCommands()
            DatasetCommands()
            BookSearchCommands()
            NavigationCommands()
            ScanZoomCommands()
        }
    }
}

// 将“文件”菜单的操作交给当前窗口，多个窗口可以各自选择数据集。
extension FocusedValues {
    @Entry var readerActions: ReaderActions?
    @Entry var readerNavigation: ReaderNavigation?
}

struct ReaderNavigation {
    let jump: () -> Void
    let previous: (() -> Void)?
    let next: (() -> Void)?
    let selection: SelectionController
}

private struct NavigationCommands: Commands {
    @FocusedValue(\.readerNavigation) private var navigation
    @FocusedValue(\.readerActions) private var reader

    var body: some Commands {
        CommandMenu("阅读") {
            Button("跳至页码…") { navigation?.jump() }
                .keyboardShortcut("g", modifiers: [.command, .option])
                .disabled(navigation == nil)
            Button("上一页") { navigation?.previous?() }.disabled(navigation?.previous == nil)
            Button("下一页") { navigation?.next?() }.disabled(navigation?.next == nil)
            Divider()
            Menu("本页选区") {
                if let selection = navigation?.selection { SelectionMenu(selection: selection) }
            }.disabled(navigation?.selection.transcript == nil)
            Button("查看勘误记录") { reader?.records() }.disabled(reader == nil)
        }
    }
}

struct ReaderActions {
    let link: URL?
    let openDataset: () -> Void
    let manage: () -> Void
    let openLink: () -> Void
    let records: () -> Void
    let filter: () -> Void
}

private struct DatasetCommands: Commands {
    @FocusedValue(\.readerActions) private var reader

    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("检查应用更新…") { AppUpdateService.shared.check(manual: true) }
        }
        CommandGroup(after: .newItem) {
            ReaderFileMenu(reader: reader)
        }
    }
}

struct ReaderFileMenu: View {
    let reader: ReaderActions?

    var body: some View {
        Group {
            Button("打开数据集…") { reader?.openDataset() }
                .keyboardShortcut("o")
            Button("数据集管理…") { reader?.manage() }
                .keyboardShortcut("d", modifiers: [.command, .shift])
            Divider()
            Button("打开阅读链接…") { reader?.openLink() }.keyboardShortcut("l")
            if let url = reader?.link {
                Menu("分享") {
                    Button("复制阅读链接") { SelectionController.copyLink(url) }
                        .keyboardShortcut("l", modifiers: [.command, .shift])
                    Button("在浏览器中打开") { NSWorkspace.shared.open(url) }
                    ShareLink(item: url) { Text("分享阅读链接…") }
                }
            }
        }
        .disabled(reader == nil)
    }
}
