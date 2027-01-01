import SwiftUI

struct AnnotationControls: ToolbarContent {
    let annotations: ScanAnnotations?
    @Binding var options: AnnotationOptions
    @Binding var presented: Bool

    var body: some ToolbarContent {
        let available = annotations?.layers.isEmpty == false
        let unavailable = annotations == nil ? "标注缺失或与原图不符" : "本页暂无线框标注"
        ToolbarItemGroup(placement: .primaryAction) {
            Toggle(isOn: $options.shown) {
                Label("线框", systemImage: "square.3.layers.3d")
            }
            .toggleStyle(.button)
            .labelStyle(.iconOnly)
            .accessibilityLabel("显示勾选的标注图层")
            .accessibilityHint(available ? "通过线框选项选择图层" : unavailable)
            .disabled(!available)
            .help(available ? (options.shown ? "隐藏全部线框" : "显示勾选的线框") : unavailable)

            Button("线框选项", systemImage: "chevron.down") { presented.toggle() }
                .labelStyle(.iconOnly)
                .disabled(!available)
                .help(available ? "线框选项" : unavailable)
                .popover(isPresented: $presented) {
                    if let annotations {
                        AnnotationPanel(annotations: annotations, options: $options)
                    }
                }
        }
    }
}

private struct AnnotationPanel: View {
    let annotations: ScanAnnotations
    @Binding var options: AnnotationOptions
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(AnnotationLayer.Group.allCases, id: \.self) { group in
                if group != .frame { Divider() }
                let available = annotations.available(in: group)
                // 系统复选框根据各分项自动显示全选、部分选择和未选择。
                Toggle(sources: available.isEmpty ? [.constant(false)] : available.map(binding), isOn: \.self) {
                    Text(group.rawValue)
                        .fontWeight(.medium)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
                .disabled(available.isEmpty)
                .contentShape(Rectangle())
                .onHover { options.hover(available, inside: $0) }

                ForEach(group.layers, id: \.self) { layer in
                    let count = annotations.layers[layer]?.count
                    Toggle(isOn: binding(layer)) {
                        HStack(spacing: 7) {
                            Circle().fill(layer.color)
                                .overlay {
                                    if colorScheme == .dark {
                                        Circle().strokeBorder(.white.opacity(0.28), lineWidth: 1)
                                    }
                                }
                                .frame(width: 8, height: 8)
                            Text(layer.title)
                            Spacer()
                            Text(layer == .frame && annotations.humanFrame
                                 ? "人工标注" : count.map(String.init) ?? "—")
                                .monospacedDigit()
                                .foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityLabel(Text(layer.title))
                    .accessibilityHint(count.map { "本页 \($0) 处" } ?? "本页没有此图层")
                    .disabled(count == nil)
                    .padding(.leading, 20)
                    .contentShape(Rectangle())
                    .onHover { options.hover(count == nil ? [] : [layer], inside: $0) }
                }
            }
        }
        .toggleStyle(.checkbox)
        .frame(width: 212)
        .padding(16)
        .onExitCommand { dismiss() }
        .onDisappear { options.preview = nil }
    }

    private func binding(_ layer: AnnotationLayer) -> Binding<Bool> {
        guard annotations.layers[layer] != nil else { return .constant(false) }
        return Binding(
            get: { options.enabled.contains(layer) },
            set: { options.set(layer, enabled: $0) }
        )
    }
}
