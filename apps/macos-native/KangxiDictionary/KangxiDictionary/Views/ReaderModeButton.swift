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
    var shortcuts = false

    var body: some View {
        ForEach(Array(ReaderMode.allCases.enumerated()), id: \.element) { index, mode in
            if mode == .compareReplica { Divider() }
            Toggle(mode.title, isOn: Binding(
                get: { preferences.mode == mode },
                set: { _ in preferences.mode = mode }
            ))
            .keyboardShortcut(shortcuts ? KeyboardShortcut(KeyEquivalent(Character(String(index + 2)))) : nil)
        }
        if preferences.mode.includesText {
            Divider()
            Text("正文字号 · \(Int(preferences.fontSize)) pt")
            TextSizeMenu(fontSize: $preferences.fontSize)
        }
        if preferences.mode.compares {
            Divider()
            Button("等宽对照") { preferences.split = 0.5 }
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
