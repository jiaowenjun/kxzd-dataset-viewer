//
//  KangxiDictionaryApp.swift
//  KangxiDictionary
//
//  Created by 焦文均 on 2027/1/1.
//

import SwiftUI

@main
struct KangxiDictionaryApp: App {
    // 启动时只恢复一次。⌘N 创建的窗口仍可独立选择另一份数据集。
    @State private var startupBookmark = DatasetSource.lastBookmark()

    var body: some Scene {
        WindowGroup {
            ContentView(startupBookmark: $startupBookmark)
        }
        .commands {
            DatasetCommands()
            BookSearchCommands()
            ScanZoomCommands()
        }
    }
}

// 将“文件”菜单的操作交给当前窗口，多个窗口可以各自选择数据集。
extension FocusedValues {
    @Entry var datasetPickerPresented: Binding<Bool>?
}

private struct DatasetCommands: Commands {
    @FocusedBinding(\.datasetPickerPresented) private var datasetPickerPresented

    var body: some Commands {
        CommandGroup(after: .newItem) {
            Button("打开数据集…") {
                datasetPickerPresented = true
            }
            .keyboardShortcut("o", modifiers: .command)
            .disabled(datasetPickerPresented != false)
        }
    }
}
