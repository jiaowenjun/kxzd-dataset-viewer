import Accessibility
import AppKit
import Foundation
import SwiftUI

extension PageTurn {
    // 古籍从右向左翻阅。保留系统和文本编辑使用的组合键。
    nonisolated init?(key: KeyEquivalent, modifiers: EventModifiers, inTranscript: Bool = false) {
        if inTranscript && (key == .leftArrow || key == .rightArrow) { return nil }
        guard modifiers.intersection([.command, .control, .option, .shift]).isEmpty else { return nil }
        switch key {
        case .leftArrow, .pageDown: self = .next
        case .rightArrow, .pageUp: self = .previous
        default: return nil
        }
    }

    // AppKit 特殊键和 SwiftUI KeyEquivalent 使用相同的功能键码。
    init?(specialKey: NSEvent.SpecialKey?, flags: NSEvent.ModifierFlags, inTranscript: Bool) {
        guard flags.intersection([.command, .control, .option, .shift]).isEmpty,
              let specialKey, let scalar = Unicode.Scalar(specialKey.rawValue) else { return nil }
        self.init(key: KeyEquivalent(Character(scalar)), modifiers: [], inTranscript: inTranscript)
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

extension PageInputError {
    // 胶囊旁只放简短原因，辅助朗读沿用完整的错误说明。
    var inlineMessage: String {
        switch self {
        case .invalid: "请输入正整数页码"
        case .blank(let page): "第 \(page) 页是空白页"
        case .unavailable: "此页不可读，请检查页码或分集"
        }
    }
}

/// 草稿、文本选择和提示只属于当前窗口。提交失败时保留原输入，便于直接替换。
struct PageNumberInput {
    var draft: String? {
        didSet { if draft != oldValue { error = nil } }
    }
    var selection: TextSelection?
    private(set) var error: PageInputError?

    func text(for page: Int) -> String { draft ?? String(page) }

    mutating func selectAll(page: Int) {
        let text = text(for: page)
        selection = TextSelection(range: text.startIndex..<text.endIndex)
    }

    mutating func submit(to position: inout ReadingPosition) {
        do {
            try position.jump(text(for: position.page))
            reset()
        } catch {
            self.error = error
            selectAll(page: position.page)
        }
    }

    mutating func reset() { self = Self() }
}

struct PageControls: View {
    @Binding var position: ReadingPosition
    @Binding var fullScreen: Bool
    @Binding var requestingPage: Bool
    let selection: SelectionController
    let focusReader: () -> Void

    private nonisolated enum Control: Hashable, Sendable { case page, turn(PageTurn) }

    @Namespace private var glassNamespace
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.appearsActive) private var active
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var focus: Control?
    @State private var pointerInside = false
    @State private var displayed = PageControlsMode(fullScreen: true)
    @State private var input = PageNumberInput()

    var body: some View {
        let target = PageControlsMode(
            fullScreen: fullScreen, pointerInside: pointerInside, focused: focus != nil || requestingPage,
            showingError: input.error != nil, voiceOver: voiceOver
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
            .overlay(alignment: .bottom) {
                if displayed.visible, let error = input.error {
                    feedback(error)
                        .padding(.bottom, PageControlsLayout.bottomInset + PageControlsLayout.height + PageControlsLayout.spacing)
                        .allowsHitTesting(false)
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
    }

    private func feedback(_ error: PageInputError) -> some View {
        Label(error.inlineMessage, systemImage: "exclamationmark.triangle")
            .font(.callout)
            .multilineTextAlignment(.center)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .glassEffect(.regular, in: .rect(cornerRadius: 12))
            .padding(.horizontal, 12)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("reader.pageError")
            .accessibilityLabel(Text(error.inlineMessage))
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
            get: { input.text(for: position.page) },
            set: { input.draft = $0 }
        ), selection: $input.selection)
        .textFieldStyle(.plain)
        .multilineTextAlignment(.center)
        .monospacedDigit()
        .padding(.horizontal, 6)
        .frame(width: PageControlsLayout.pageWidth, height: PageControlsLayout.height)
        .glassEffect(.regular, in: .capsule)
        .glassEffectID(Control.page, in: glassNamespace)
        .accessibilityIdentifier("reader.page")
        .accessibilityLabel("跳至页码")
        .accessibilityHint(Text(input.error?.localizedDescription ?? "输入原书页码，按回车跳转，按 Esc 取消"))
        .help("输入原书页码，按回车跳转，按 Esc 取消")
        .focused($focus, equals: .page)
        // 在全屏下先挂载输入框，再请求焦点。直接给隐藏的输入框写焦点会丢失请求。
        .task(id: requestingPage) {
            guard requestingPage else { return }
            focus = .page
            input.selectAll(page: position.page)
            requestingPage = false
        }
        .onSubmit(submit)
        .onExitCommand { endEditing() }
        .onChange(of: focus) {
            if focus != .page { input.reset() }
        }
        .onChange(of: position.target) {
            // 目录、菜单和外部链接也可能改变目标页，不让旧草稿盖住新页码。
            input.reset()
        }
    }

    private func turnButton(_ direction: PageTurn, label: String, symbol: String) -> some View {
        Button {
            position.turn(direction, continuing: selection.crossPage)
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
        .accessibilityIdentifier(direction == .next ? "reader.next" : "reader.previous")
        .accessibilityLabel(Text(label))
        .accessibilityValue(position.neighbor(direction).map { "第 \($0) 页" } ?? "已到边界")
        .disabled(position.neighbor(direction) == nil)
    }

    private func submit() {
        input.submit(to: &position)
        if let error = input.error {
            focus = .page
            if active && voiceOver {
                AccessibilityNotification.Announcement(error.localizedDescription).post()
            }
        } else {
            endEditing()
        }
    }

    private func endEditing() {
        input.reset()
        focus = nil
        focusReader()
    }
}
