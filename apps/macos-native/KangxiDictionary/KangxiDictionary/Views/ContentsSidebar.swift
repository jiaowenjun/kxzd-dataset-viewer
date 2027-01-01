import Foundation
import SwiftUI

struct ContentsSidebar: View {
    let roots: [ContentsNode]
    @Binding var selection: String?
    let query: String
    let indexing: String?

    @State private var expanded: Set<String> = []
    @State private var collapsedMatches: Set<String> = []

    private var filter: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        let matches = roots.compactMap { $0.matching(filter) }
        List(selection: $selection) {
            ForEach(matches) { root in
                ContentsRow(node: root, expansion: expansion)
            }
        }
        .listStyle(.sidebar)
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

    var body: some View {
        if node.children.isEmpty {
            label.tag(node.id)
        } else {
            DisclosureGroup(isExpanded: expansion(node.id)) {
                ForEach(node.children) { child in
                    ContentsRow(node: child, expansion: expansion)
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
    }
}
