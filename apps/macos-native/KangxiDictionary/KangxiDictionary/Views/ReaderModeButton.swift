import SwiftUI

extension FocusedValues {
    @Entry var readerPreferences: Binding<ReaderPreferences>?
}

struct ReaderModeButton: View {
    @Binding var preferences: ReaderPreferences

    var body: some View {
        Menu {
            ReaderModeMenu(preferences: $preferences)
        } label: {
            Label("阅读模式", systemImage: preferences.mode.symbol)
        }
        .labelStyle(.iconOnly)
        .accessibilityValue(preferences.mode.title)
        .help("阅读模式 · \(preferences.mode.title)")
    }
}

struct ReaderModeMenu: View {
    @Binding var preferences: ReaderPreferences
    var inMenuBar = false

    var body: some View {
        // 系统菜单和 ⌘2～⌘6 直达五种模式，工具栏切换内容时保留对照状态。
        let modes = inMenuBar ? ReaderMode.allCases : ReaderMode.allCases.filter { !$0.compares }
        let choice = inMenuBar ? $preferences.mode : $preferences.content
        ForEach(Array(modes.enumerated()), id: \.element) { index, mode in
            if mode == .compareReplica { Divider() }
            Toggle(mode.title, isOn: Binding(
                get: { choice.wrappedValue == mode },
                set: { _ in choice.wrappedValue = mode }
            ))
            .keyboardShortcut(inMenuBar ? KeyboardShortcut(KeyEquivalent(Character(String(index + 2)))) : nil)
        }
        if !inMenuBar {
            Divider()
            Toggle("左右对照", isOn: $preferences.comparisonEnabled)
        }
        if preferences.mode.compares && preferences.split != 0.5 {
            Button("等宽对照") { preferences.split = 0.5 }
        }
        if preferences.mode.includesText {
            Menu("字号 · \(Int(preferences.fontSize)) pt") {
                TextSizeMenu(fontSize: $preferences.fontSize)
            }
        }
    }
}

struct TextSizeMenu: View {
    @Binding var fontSize: CGFloat

    var body: some View {
        Button("增大字号") {
            fontSize = min(ReaderPreferences.sizes.upperBound, fontSize + 2)
        }
        .disabled(fontSize >= ReaderPreferences.sizes.upperBound)
        Button("减小字号") {
            fontSize = max(ReaderPreferences.sizes.lowerBound, fontSize - 2)
        }
        .disabled(fontSize <= ReaderPreferences.sizes.lowerBound)
        Button("恢复默认字号") { fontSize = ReaderPreferences().fontSize }
    }
}
