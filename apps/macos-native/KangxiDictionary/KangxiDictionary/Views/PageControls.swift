import Foundation
import SwiftUI

extension PageTurn {
    // 古籍从右向左翻阅。保留系统和文本编辑使用的组合键。
    nonisolated init?(key: KeyEquivalent, modifiers: EventModifiers) {
        guard modifiers.intersection([.command, .control, .option, .shift]).isEmpty else { return nil }
        switch key {
        case .leftArrow, .pageDown: self = .next
        case .rightArrow, .pageUp: self = .previous
        default: return nil
        }
    }
}

nonisolated struct PageControlsMode: Equatable {
    let fullScreen: Bool
    let expanded: Bool
    var visible: Bool { !fullScreen || expanded }

    init(
        fullScreen: Bool, pointerInside: Bool = false, focused: Bool = false,
        showingError: Bool = false, voiceOver: Bool = false
    ) {
        self.fullScreen = fullScreen
        expanded = pointerInside || focused || showingError || voiceOver
    }

    func delay(from previous: Self) -> Duration {
        guard fullScreen == previous.fullScreen, previous.expanded, !expanded else { return .zero }
        return fullScreen ? .milliseconds(500) : .milliseconds(300)
    }
}

nonisolated enum PageControlsLayout {
    static let trackingHeight: CGFloat = 72
    static let height: CGFloat = 36
    static let bottomInset: CGFloat = 12
    static let fieldWidth: CGFloat = 52
    static let buttonSize: CGFloat = 32
    static let spacing: CGFloat = 4
    static let horizontalInset: CGFloat = 6
    static let compactWidth = fieldWidth + 2 * horizontalInset
    static let expandedWidth = compactWidth + 2 * (buttonSize + spacing)
}

struct PageControls: View {
    @Binding var position: ReadingPosition
    let focusReader: () -> Void

    private enum Control { case next, page, previous }

    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focus: Control?
    // 等 AppKit 确认窗口模式后再显示，避免在已全屏的窗口打开数据集时闪现紧凑态。
    @State private var fullScreen = true
    @State private var pointerInside = false
    @State private var displayed = PageControlsMode(fullScreen: true)
    @State private var draft: String?
    @State private var inputError: String?

    var body: some View {
        let target = PageControlsMode(
            fullScreen: fullScreen, pointerInside: pointerInside, focused: focus != nil,
            showingError: inputError != nil, voiceOver: voiceOver
        )
        PageControlsRegion(fullScreen: $fullScreen, pointerInside: $pointerInside)
            .frame(maxWidth: .infinity)
            .frame(height: PageControlsLayout.trackingHeight)
            .accessibilityHidden(true)
            .overlay(alignment: .bottom) {
                if displayed.visible {
                    capsule
                        .padding(.bottom, PageControlsLayout.bottomInset)
                        .transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: fullScreen ? 0.16 : 0.18), value: displayed)
            .task(id: target) {
                // 重新进入、获得焦点或切换窗口模式时，取消尚未完成的收缩或隐藏。
                let delay = target.delay(from: displayed)
                if delay > .zero {
                    do {
                        try await Task.sleep(for: delay)
                    } catch { return }
                }
                guard !Task.isCancelled else { return }
                displayed = target
            }
            .alert("无法跳页", isPresented: Binding(
                get: { inputError != nil },
                set: { if !$0 { inputError = nil } }
            )) {
                Button("好", role: .cancel) {}
            } message: {
                Text(inputError ?? "")
            }
    }

    private var capsule: some View {
        HStack(spacing: PageControlsLayout.spacing) {
            if displayed.expanded {
                turnButton(.next, label: "下一页", symbol: "chevron.left")
                    .focused($focus, equals: .next)
                    .help("下一页（← 或 Page Down）")
                    .transition(.opacity)
            }
            // 两侧按钮对称地插入和移除，保留同一个输入框及其编辑焦点。
            TextField("页码", text: Binding(
                get: { draft ?? String(position.page) },
                set: { draft = $0 }
            ))
            .textFieldStyle(.plain)
            .multilineTextAlignment(.center)
            .monospacedDigit()
            .frame(width: PageControlsLayout.fieldWidth)
            .accessibilityLabel("跳至页码")
            .help("输入原书页码，按回车跳转，按 Esc 取消")
            .focused($focus, equals: .page)
            .onSubmit(submit)
            .onExitCommand { endEditing() }
            .onChange(of: focus) {
                if focus != .page { draft = nil }
            }
            if displayed.expanded {
                turnButton(.previous, label: "上一页", symbol: "chevron.right")
                    .focused($focus, equals: .previous)
                    .help("上一页（→ 或 Page Up）")
                    .transition(.opacity)
            }
        }
        .frame(
            width: displayed.expanded ? PageControlsLayout.expandedWidth : PageControlsLayout.compactWidth,
            height: PageControlsLayout.height
        )
        .glassEffect(.regular, in: .capsule)
    }

    private func turnButton(_ direction: PageTurn, label: String, symbol: String) -> some View {
        Button {
            position.turn(direction)
            endEditing()
        } label: {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .frame(width: PageControlsLayout.buttonSize, height: PageControlsLayout.buttonSize)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(Text(label))
        .disabled(position.neighbor(direction) == nil)
    }

    private func submit() {
        do {
            try position.jump(draft ?? String(position.page))
            endEditing()
        } catch {
            inputError = error.localizedDescription
        }
    }

    private func endEditing() {
        draft = nil
        focus = nil
        focusReader()
    }
}
