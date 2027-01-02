import Foundation

nonisolated struct ContentsNode: Identifiable, Sendable {
    enum Level: String, Sendable {
        case collection, volume, radical
    }

    let level: Level
    let title: String
    let page: Int
    var children: [ContentsNode] = []

    // 卷首的鱼尾可能只有叶码，或只在篇末印题。按本版篇首建目录，并保留实际可用的入口。
    static let firstDictionaryPage = 310
    static func frontMatter(pages: [Int]) -> [ContentsNode] {
        guard let first = pages.first, first < firstDictionaryPage else { return [] }
        let starts = [(8, "御製序"), (28, "上諭"), (32, "職名"), (38, "凡例"),
                      (54, "總目"), (86, "檢字"), (152, "辨似"), (190, "等韻")]
        let present = Set(pages)
        return starts.compactMap { page, title in
            present.contains(page) ? ContentsNode(level: .collection, title: title, page: page) : nil
        }
    }

    // 集和首卷常常同页。集的 ID 在后台读完卷首标注后也应保持不变。
    var id: String {
        level == .collection ? "collection-\(title)" : "\(level.rawValue)-\(page)"
    }

    func path(to target: ID) -> [ContentsNode]? {
        if id == target { return [self] }
        for child in children {
            if let trail = child.path(to: target) { return [self] + trail }
        }
        return nil
    }

    /// 只在已选中的父节点内继续查找，卷首不沿用上一卷的末部。
    static func path(for page: Int, in roots: [ContentsNode]) -> [ContentsNode] {
        var path: [ContentsNode] = []
        var level = roots
        while let node = level.last(where: { $0.page <= page }) {
            path.append(node)
            level = node.children
        }
        return path
    }

    /// 如果卷首标注缺失，仍以清单首页划分分集，避免把前几页归入上一集。
    func fillingContents(with nodes: [ContentsNode]) -> [ContentsNode] {
        guard nodes.first?.title == title else { return [self] + nodes }
        var result = nodes
        result[0] = ContentsNode(level: level, title: title, page: page, children: result[0].children)
        return result
    }

    func matching(_ query: String) -> ContentsNode? {
        if query.isEmpty || title.localizedStandardContains(query) { return self }
        let matches = children.compactMap { $0.matching(query) }
        guard !matches.isEmpty else { return nil }
        return ContentsNode(level: level, title: title, page: page, children: matches)
    }

    /// 按清单页序合并连续的鱼尾栏题名。卷首页通常只有卷名，没有部首。
    static func build(from registers: [(page: Int, text: String)]) -> [ContentsNode] {
        var roots: [ContentsNode] = []
        for (page, text) in registers {
            let parts = text.split { $0.isWhitespace || $0 == "{" || $0 == "}" }
            guard let first = parts.first else { continue }
            let title = String(first)
            let supplement = ["補遺", "備考"].first { title.contains($0) }
            guard supplement != nil || title.hasSuffix("集上")
                    || title.hasSuffix("集中") || title.hasSuffix("集下") else { continue }
            let collection = supplement ?? String(title.dropLast())

            if roots.last?.title != collection {
                roots.append(ContentsNode(level: .collection, title: collection, page: page))
            }
            let i = roots.count - 1
            if roots[i].children.last?.title != title {
                roots[i].children.append(ContentsNode(level: .volume, title: title, page: page))
            }
            guard supplement == nil,
                  let part = parts.dropFirst().first(where: { $0.hasSuffix("部") }) else { continue }
            // 目录采用总目的部首字形。
            let radical = part == "𡯁部" ? "尢部" : String(part)
            let j = roots[i].children.count - 1
            if roots[i].children[j].children.last?.title != radical {
                roots[i].children[j].children.append(
                    ContentsNode(level: .radical, title: radical, page: page)
                )
            }
        }
        return roots
    }
}
