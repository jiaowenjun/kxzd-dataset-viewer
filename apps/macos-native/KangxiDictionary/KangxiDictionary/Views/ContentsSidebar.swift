import Foundation
import SwiftUI

/// 每个窗口只在创建时读取偏好。跳转到勘误或筛选时临时展开，不更改下次启动的选择。
struct ReaderSidebarState {
    private static let key = "reader.sidebarVisible.v1"
    private let defaults: UserDefaults?
    private var columns: NavigationSplitViewVisibility

    init(defaults: UserDefaults?) {
        self.defaults = defaults
        columns = defaults?.bool(forKey: Self.key) == true ? .all : .detailOnly
    }

    var visibility: NavigationSplitViewVisibility {
        get { columns }
        set {
            guard columns != newValue else { return }
            columns = newValue
            if newValue != .automatic {
                defaults?.set(newValue != .detailOnly, forKey: Self.key)
            }
        }
    }

    mutating func reveal() { columns = .all }
}

struct ContentsSidebar: View {
    let roots: [ContentsNode]
    let path: [ContentsNode]
    let select: (ContentsNode.ID) -> Void
    let query: String
    let indexing: String?

    @State private var expanded: Set<String> = []
    @State private var collapsedMatches: Set<String> = []

    private var filter: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        let matches = roots.compactMap { $0.matching(filter) }
        // 只选中筛选结果中的行。清空筛选时重新定位当前行，不跳回起始页。
        let visibleID = path.last.flatMap { node in
            filter.isEmpty || matches.contains(where: { $0.path(to: node.id) != nil }) ? node.id : nil
        }
        let selection = Binding<String?>(
            get: { visibleID },
            set: { if let id = $0 { select(id) } }
        )
        ScrollViewReader { proxy in
            List(selection: selection) {
                ForEach(matches) { root in
                    ContentsRow(node: root, expansion: expansion, selection: selection)
                }
            }
            // 完整目录和筛选结果各用一张表，避免 AppKit 在恢复目录行时重入列表代理。
            // 同一次筛选中的连续输入沿用同一张表，展开状态由外层持有。
            .id(filter.isEmpty)
            .listStyle(.sidebar)
            .accessibilityLabel("分集目录")
            .onChange(of: path.map(\.id), initial: true) {
                let parents = path.dropLast().map(\.id)
                if filter.isEmpty {
                    expanded.formUnion(parents)
                } else {
                    collapsedMatches.subtract(parents)
                }
            }
            .task(id: visibleID) {
                guard let id = visibleID else { return }
                // 等待 DisclosureGroup 展开后，目标行才可供 List 定位。
                await Task.yield()
                guard !Task.isCancelled else { return }
                proxy.scrollTo(id)
            }
        }
        .overlay {
            if !roots.isEmpty && matches.isEmpty {
                Text(indexing == nil ? "没有匹配的目录项" : "正在检索目录…")
                    .foregroundStyle(.secondary)
            }
        }
        .onChange(of: roots.first?.children.first?.id, initial: true) {
            guard let root = roots.first, let first = root.children.first else { return }
            expanded.insert(root.id)
            expanded.insert(first.id)
        }
        .onChange(of: filter) {
            collapsedMatches.removeAll()
        }
    }

    // 筛选时自动展开匹配路径，清空搜索后恢复原来的展开状态。
    private func expansion(_ id: String) -> Binding<Bool> {
        Binding(
            get: { filter.isEmpty ? expanded.contains(id) : !collapsedMatches.contains(id) },
            set: { open in
                if filter.isEmpty {
                    if open { expanded.insert(id) } else { expanded.remove(id) }
                } else {
                    if open { collapsedMatches.remove(id) } else { collapsedMatches.insert(id) }
                }
            }
        )
    }
}

extension ContentsNode.Level {
    var sidebarWeight: Font.Weight {
        switch self {
        case .collection: .semibold
        case .volume: .medium
        case .radical: .regular
        }
    }
}

private struct ContentsRow: View {
    let node: ContentsNode
    let expansion: (String) -> Binding<Bool>
    let selection: Binding<String?>

    var body: some View {
        if node.children.isEmpty {
            label.tag(node.id)
        } else {
            DisclosureGroup(isExpanded: expansion(node.id)) {
                ForEach(node.children) { child in
                    ContentsRow(node: child, expansion: expansion, selection: selection)
                }
            } label: {
                label
            }
            .tag(node.id)
        }
    }

    private var label: some View {
        HStack {
            Text(node.title)
                .fontWeight(node.level.sidebarWeight)
                .lineLimit(1)
            Spacer(minLength: 4)
            Text(String(node.page))
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(node.spokenTitle))
        // 同一部内翻页后再次点已选行，List 不一定会重新写入相同的选中值。
        .simultaneousGesture(TapGesture().onEnded {
            if selection.wrappedValue == node.id { selection.wrappedValue = node.id }
        })
    }
}
