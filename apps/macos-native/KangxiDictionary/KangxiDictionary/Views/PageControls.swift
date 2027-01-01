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

nonisolated enum PageControlsMode: Equatable {
    case windowed, revealed, idle

    init(fullScreen: Bool, pointerInside: Bool, focused: Bool, showingError: Bool, voiceOver: Bool) {
        if !fullScreen {
            self = .windowed
        } else if pointerInside || focused || showingError || voiceOver {
            self = .revealed
        } else {
            self = .idle
        }
    }
}

struct PageControls: View {
    @Binding var position: ReadingPosition
    let focusReader: () -> Void

    private enum Control { case next, page, previous }

    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focus: Control?
    @State private var fullScreen = false
    @State private var pointerInside = false
    @State private var delayingHide = false
    @State private var draft: String?
    @State private var inputError: String?

    var body: some View {
        let mode = PageControlsMode(
            fullScreen: fullScreen, pointerInside: pointerInside, focused: focus != nil,
            showingError: inputError != nil, voiceOver: voiceOver
        )
        let visible = mode != .idle || delayingHide
        PageControlsRegion(fullScreen: $fullScreen, pointerInside: $pointerInside)
            .frame(maxWidth: .infinity)
            .frame(height: 72)
            .accessibilityHidden(true)
            .overlay(alignment: .bottom) {
                if visible {
                    capsule
                        .padding(.bottom, 12)
                        .transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .easeInOut(duration: 0.16), value: visible)
            .task(id: mode) {
                // 只在全屏唤出后延迟收起。重新进入、开始编辑或退出全屏会取消计时。
                if mode == .idle && delayingHide {
                    do {
                        try await Task.sleep(for: .milliseconds(500))
                    } catch { return }
                }
                guard !Task.isCancelled else { return }
                delayingHide = mode == .revealed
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
        HStack(spacing: 4) {
            turnButton(.next, label: "下一页", symbol: "chevron.left")
                .focused($focus, equals: .next)
                .help("下一页（← 或 Page Down）")
            TextField("页码", text: Binding(
                get: { draft ?? String(position.page) },
                set: { draft = $0 }
            ))
            .textFieldStyle(.plain)
            .multilineTextAlignment(.center)
            .monospacedDigit()
            .frame(width: 52)
            .accessibilityLabel("跳至页码")
            .help("输入原书页码，按回车跳转，按 Esc 取消")
            .focused($focus, equals: .page)
            .onSubmit(submit)
            .onExitCommand { endEditing() }
            .onChange(of: focus) {
                if focus != .page { draft = nil }
            }
            turnButton(.previous, label: "上一页", symbol: "chevron.right")
                .focused($focus, equals: .previous)
                .help("上一页（→ 或 Page Up）")
        }
        .padding(.horizontal, 6)
        .frame(height: 36)
        .glassEffect(.regular, in: .capsule)
    }

    private func turnButton(_ direction: PageTurn, label: String, symbol: String) -> some View {
        Button {
            position.turn(direction)
            endEditing()
        } label: {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .frame(width: 32, height: 32)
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
