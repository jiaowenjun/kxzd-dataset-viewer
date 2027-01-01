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
            ScanZoomMenu(actions: actions, placement: .toolbar)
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
                    ReaderModeMenu(preferences: preferences, inMenuBar: true)
                }
            }
            .disabled(preferences == nil)
            ScanZoomMenu(actions: actions, placement: .menuBar)
        }
    }
}

struct ScanZoomMenu: View {
    enum Placement { case toolbar, menuBar, context }

    let actions: ScanZoomActions?
    let placement: Placement

    var body: some View {
        if placement != .toolbar {
            let larger = actions.flatMap { ScanZoom.step(from: $0.ratio, larger: true) }
            let smaller = actions.flatMap { ScanZoom.step(from: $0.ratio, larger: false) }
            Button("放大") { if let larger { actions?.choose(larger) } }
                .keyboardShortcut("+")
                .disabled(larger == nil)
            Button("缩小") { if let smaller { actions?.choose(smaller) } }
                .keyboardShortcut("-")
                .disabled(smaller == nil)
            Divider()
        }
        Toggle("适合整页", isOn: selected(.page))
            .keyboardShortcut("0")
            .disabled(actions == nil)
        Toggle("适合版框", isOn: selected(.frame))
            .keyboardShortcut("9")
            .disabled(actions?.hasFrame != true)
        Toggle("实际尺寸", isOn: selected(.actual))
            .keyboardShortcut("1")
            .disabled(actions == nil)
        if placement == .toolbar {
            Divider()
            Menu("常用比例") {
                ForEach(ScanZoom.presets, id: \.self) { ratio in
                    Toggle(ScanZoom.percentage(ratio), isOn: selected(.atRatio(ratio)))
                }
            }
            .disabled(actions == nil)
        } else if placement == .menuBar, let actions {
            Text("\(actions.mode) · \(actions.percentage)")
        }
    }

    // 按模式勾选，避免把实际尺寸或版框的显示百分比误认成手动档位。
    // 再次选择同一项仍执行适配，便于平移后复位。
    private func selected(_ zoom: ScanZoom) -> Binding<Bool> {
        Binding(get: { actions?.selected == zoom }, set: { _ in actions?.choose(zoom) })
    }
}
