import SwiftUI

extension FocusedValues {
    @Entry var scanZoomActions: ScanZoomActions?
}

/// 菜单项只操作当前窗口中已显示的书页。
struct ScanZoomActions {
    let selected: ScanZoom
    let ratio: CGFloat
    let hasFrame: Bool
    let choose: (ScanZoom) -> Void

    var mode: String {
        switch selected {
        case .page: "适合整页"
        case .frame: hasFrame ? "适合版框" : "本页无版框，显示整页"
        case .actual: "实际尺寸"
        case .custom: "手动缩放"
        }
    }

    var percentage: String { ScanZoom.percentage(ratio) }
}

struct ScanZoomButton: View {
    let actions: ScanZoomActions

    var body: some View {
        Menu {
            ScanZoomMenu(actions: actions)
            Divider()
            ForEach(ScanZoom.presets, id: \.self) { ratio in
                Button(ScanZoom.percentage(ratio)) {
                    actions.choose(.atRatio(ratio))
                }
            }
        } label: {
            Text(actions.percentage)
                .monospacedDigit()
                .fixedSize()
        }
        .menuIndicator(.visible)
        .accessibilityLabel("缩放比例")
        .accessibilityValue("\(actions.mode)，\(actions.percentage)")
        .help("\(actions.mode) · \(actions.percentage)（以适合整页为 100%）")
    }
}

struct ScanZoomCommands: Commands {
    @FocusedValue(\.scanZoomActions) private var actions
    @FocusedValue(\.readerPreferences) private var preferences

    var body: some Commands {
        CommandGroup(after: .toolbar) {
            Divider()
            Menu("阅读模式") {
                if let preferences {
                    ReaderModeMenu(preferences: preferences, shortcuts: true)
                }
            }
            .disabled(preferences == nil)
            ScanZoomMenu(actions: actions)
        }
    }
}

struct ScanZoomMenu: View {
    let actions: ScanZoomActions?
    var showsStatus = true

    var body: some View {
        let larger = actions.flatMap { ScanZoom.step(from: $0.ratio, larger: true) }
        let smaller = actions.flatMap { ScanZoom.step(from: $0.ratio, larger: false) }
        Button("放大") { if let larger { actions?.choose(larger) } }
            .keyboardShortcut("+")
            .disabled(larger == nil)
        Button("缩小") { if let smaller { actions?.choose(smaller) } }
            .keyboardShortcut("-")
            .disabled(smaller == nil)
        Divider()
        Button("适合整页") { actions?.choose(.page) }
            .keyboardShortcut("0")
            .disabled(actions == nil)
        Button("适合版框") { actions?.choose(.frame) }
            .keyboardShortcut("9")
            .disabled(actions?.hasFrame != true)
        Button("实际尺寸") { actions?.choose(.actual) }
            .keyboardShortcut("1")
            .disabled(actions == nil)
        if showsStatus, let actions {
            Text("\(actions.mode) · \(actions.percentage)")
        }
    }
}
