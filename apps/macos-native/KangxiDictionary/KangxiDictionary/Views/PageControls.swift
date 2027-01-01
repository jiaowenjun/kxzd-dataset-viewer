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
    static let pageWidth: CGFloat = 64
    static let buttonSize = height
    static let spacing: CGFloat = 8
    static let expandedWidth = pageWidth + 2 * (buttonSize + spacing)
}

struct PageControls: View {
    @Binding var position: ReadingPosition
    @Binding var fullScreen: Bool
    let focusReader: () -> Void

    private nonisolated enum Control: Hashable, Sendable { case page, turn(PageTurn) }

    @Namespace private var glassNamespace
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focus: Control?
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
                    controls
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

    private var controls: some View {
        // 融合距离与控件间距相同，展开后保留三个独立的玻璃形状。
        GlassEffectContainer(spacing: PageControlsLayout.spacing) {
            HStack(spacing: PageControlsLayout.spacing) {
                if displayed.expanded {
                    turnButton(.next, label: "下一页", symbol: "chevron.left")
                        .help("下一页（← 或 Page Down）")
                }
                pageField
                if displayed.expanded {
                    turnButton(.previous, label: "上一页", symbol: "chevron.right")
                        .help("上一页（→ 或 Page Up）")
                }
            }
        }
        .frame(width: PageControlsLayout.expandedWidth, height: PageControlsLayout.height)
    }

    // 展开和收缩只插入或移除两侧按钮，保留同一个居中的输入框及其编辑焦点。
    private var pageField: some View {
        TextField("页码", text: Binding(
            get: { draft ?? String(position.page) },
            set: { draft = $0 }
        ))
        .textFieldStyle(.plain)
        .multilineTextAlignment(.center)
        .monospacedDigit()
        .padding(.horizontal, 6)
        .frame(width: PageControlsLayout.pageWidth, height: PageControlsLayout.height)
        .glassEffect(.regular, in: .capsule)
        .glassEffectID(Control.page, in: glassNamespace)
        .accessibilityLabel("跳至页码")
        .help("输入原书页码，按回车跳转，按 Esc 取消")
        .focused($focus, equals: .page)
        .onSubmit(submit)
        .onExitCommand { endEditing() }
        .onChange(of: focus) {
            if focus != .page { draft = nil }
        }
    }

    private func turnButton(_ direction: PageTurn, label: String, symbol: String) -> some View {
        Button {
            position.turn(direction)
            endEditing()
        } label: {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .buttonStyle(.glass)
        .buttonBorderShape(.circle)
        .buttonSizing(.flexible)
        .frame(width: PageControlsLayout.buttonSize, height: PageControlsLayout.buttonSize)
        .contentShape(.interaction, Circle())
        .glassEffectID(Control.turn(direction), in: glassNamespace)
        .glassEffectTransition(reduceMotion ? .identity : .matchedGeometry)
        .focused($focus, equals: .turn(direction))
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
