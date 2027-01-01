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

    var body: some Scene {
        WindowGroup {
            ContentView(startupBookmark: $startupBookmark)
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
        Window("下载数据集", id: "downloads") {
            DownloadManagerView()
        }
        .defaultSize(width: 590, height: 630)
        .defaultLaunchBehavior(.suppressed)
    }
}

// 将“文件”菜单的操作交给当前窗口，多个窗口可以各自选择数据集。
extension FocusedValues {
    @Entry var datasetPickerPresented: Binding<Bool>?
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
        }
    }
}

struct ReaderActions {
    let link: URL?
    let openInstalled: (() -> Void)?
    let online: Bool
    let toggleOnline: () -> Void
    let open: () -> Void
    let copy: () -> Void
    let records: () -> Void
    let filter: () -> Void
}

private struct DatasetCommands: Commands {
    @FocusedBinding(\.datasetPickerPresented) private var datasetPickerPresented
    @FocusedValue(\.readerActions) private var reader
    @Environment(\.openWindow) private var openWindow

    var body: some Commands {
        CommandGroup(after: .appInfo) {
            Button("检查应用更新…") { AppUpdateService.shared.check(manual: true) }
        }
        CommandGroup(after: .newItem) {
            Button("打开数据集…") {
                datasetPickerPresented = true
            }
            .keyboardShortcut("o", modifiers: .command)
            .disabled(datasetPickerPresented != false)
            Button("下载数据集…") { openWindow(id: "downloads") }
                .keyboardShortcut("d", modifiers: [.command, .shift])
            Button("打开已下载的数据集") { reader?.openInstalled?() }
                .disabled(reader?.openInstalled == nil)
            Button("检查数据集更新…") {
                openWindow(id: "downloads")
                DownloadManager.shared.check()
            }
            Toggle("联网补缺", isOn: Binding(get: { reader?.online ?? false }, set: { _ in reader?.toggleOnline() }))
                .disabled(reader == nil)
            Divider()
            Button("打开阅读链接…") { reader?.open() }.keyboardShortcut("l").disabled(reader == nil)
            Button("复制阅读链接") { reader?.copy() }
                .keyboardShortcut("l", modifiers: [.command, .shift]).disabled(reader?.link == nil)
            if let url = reader?.link {
                Button("在浏览器中打开当前页") { NSWorkspace.shared.open(url) }
                ShareLink(item: url) { Text("分享阅读链接…") }
            }
            Button("查看勘误记录") { reader?.records() }.disabled(reader == nil)
        }
    }
}
