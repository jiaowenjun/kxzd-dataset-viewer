import Foundation
import SwiftUI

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

    // 只有用户选中目录时才跳到起始页。筛选、折叠导致的取消选中不改变阅读位置。
    private var selection: Binding<String?> {
        Binding(
            get: { path.last?.id },
            set: { if let id = $0 { select(id) } }
        )
    }

    var body: some View {
        let matches = roots.compactMap { $0.matching(filter) }
        ScrollViewReader { proxy in
            List(selection: selection) {
                ForEach(matches) { root in
                    ContentsRow(node: root, expansion: expansion, selection: selection)
                }
            }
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
            .task(id: path.last?.id) {
                guard let id = path.last?.id,
                      filter.isEmpty || matches.contains(where: { $0.path(to: id) != nil }) else { return }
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

    private var icon: String {
        switch node.level {
        case .collection: "books.vertical"
        case .volume: "book.closed"
        case .radical: "bookmark"
        }
    }

    private var label: some View {
        HStack {
            Label(node.title, systemImage: icon).lineLimit(1)
            Spacer(minLength: 4)
            Text(String(node.page))
                .font(.caption)
                .monospacedDigit()
                .foregroundStyle(.secondary)
                .accessibilityLabel("第 \(String(node.page)) 页")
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
