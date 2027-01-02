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

/// 筛选期间可以跨卷翻页。返回完整目录时只展开最终位置，不展开途经的分支。
struct ContentsExpansion {
    var expanded: Set<String> = []
    var collapsedMatches: Set<String> = []
    private var lastFullPath: [String] = []

    mutating func reveal(_ path: [String], filtering: Bool) {
        if filtering {
            collapsedMatches.subtract(path.dropLast())
        } else if lastFullPath != path {
            lastFullPath = path
            expanded.formUnion(path.dropLast())
        }
    }
}

struct ContentsSidebar: View {
    let roots: [ContentsNode]
    let path: [ContentsNode]
    let select: (ContentsNode.ID) -> Void
    let query: String
    let indexing: String?

    @State private var branches = ContentsExpansion()
    @State private var scrolledPath: [String] = []

    private var filter: String {
        query.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var body: some View {
        let matches = roots.compactMap { $0.matching(filter) }
        let ids = path.map(\.id)
        let firstBranch = roots.first { !$0.children.isEmpty }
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
            .listStyle(.sidebar)
            .accessibilityLabel("分集目录")
            .task(id: visibleID) {
                guard visibleID != nil else {
                    scrolledPath = []
                    return
                }
                // 先等筛选后的 List 完成布局。仅让出执行权可能在同一帧内连续滚动，
                // 此时屏幕外的 DisclosureGroup 尚未创建子行，最后一条定位会丢失。
                for id in ids where id == visibleID || !scrolledPath.contains(id) {
                    do { try await Task.sleep(for: .milliseconds(35)) }
                    catch { return }
                    proxy.scrollTo(id)
                }
                scrolledPath = ids
            }
            .onChange(of: ids, initial: true) {
                branches.reveal(ids, filtering: !filter.isEmpty)
            }
        }
        // 筛选表和完整目录不能复用旧表的滚动代理，即使选中的叶节点相同。
        .id(filter.isEmpty)
        .overlay {
            if !roots.isEmpty && matches.isEmpty {
                Text(indexing == nil ? "没有匹配的目录项" : "正在检索目录…")
                    .foregroundStyle(.secondary)
            }
        }
        .onChange(of: firstBranch?.children.first?.id, initial: true) {
            guard let root = firstBranch, let first = root.children.first else { return }
            branches.expanded.insert(root.id)
            branches.expanded.insert(first.id)
        }
        .onChange(of: filter) { before, after in
            branches.collapsedMatches.removeAll()
            if before.isEmpty != after.isEmpty { scrolledPath = [] }
            if after.isEmpty { branches.reveal(ids, filtering: false) }
        }
    }

    // 筛选时自动展开匹配路径，清空搜索后恢复原来的展开状态。
    private func expansion(_ id: String) -> Binding<Bool> {
        Binding(
            get: { filter.isEmpty ? branches.expanded.contains(id) : !branches.collapsedMatches.contains(id) },
            set: { open in
                if filter.isEmpty {
                    if open { branches.expanded.insert(id) } else { branches.expanded.remove(id) }
                } else {
                    if open { branches.collapsedMatches.remove(id) } else { branches.collapsedMatches.insert(id) }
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
        .accessibilityIdentifier("sidebar.\(node.id)")
        .accessibilityLabel(Text(node.spokenTitle))
        // 同一部内翻页后再次点已选行，List 不一定会重新写入相同的选中值。
        .simultaneousGesture(TapGesture().onEnded {
            if selection.wrappedValue == node.id { selection.wrappedValue = node.id }
        })
    }
}
