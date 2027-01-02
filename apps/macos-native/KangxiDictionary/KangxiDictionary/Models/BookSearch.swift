import Foundation

/// 和桌面端 /\s/u 的空白集合一致。使用码元精确匹配，不折叠异体字、兼容字或私用区字符。
nonisolated enum SearchText {
    static func isSpace(_ unit: UInt16) -> Bool {
        switch unit {
        case 9...13, 32, 0xa0, 0x1680, 0x2000...0x200a, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff: true
        default: false
        }
    }

    static func compact(_ text: String) -> [UInt16] { text.utf16.filter { !isSpace($0) } }

    // KMP 单次扫描。全书计数需检查重叠的起点，页内标色只保留互不重叠的命中。
    static func scan(
        _ body: [UInt16], for term: [UInt16], overlapping: Bool, found: (Int) -> Void
    ) throws {
        guard !term.isEmpty, term.count <= body.count else { return }
        var failure = [Int](repeating: 0, count: term.count)
        var length = 0
        for i in 1..<term.count {
            while length > 0 && term[i] != term[length] { length = failure[length - 1] }
            if term[i] == term[length] { length += 1 }
            failure[i] = length
        }
        length = 0
        for i in body.indices {
            if i.isMultiple(of: 8192) { try Task.checkCancellation() }
            while length > 0 && body[i] != term[length] { length = failure[length - 1] }
            if body[i] == term[length] { length += 1 }
            if length == term.count {
                found(i + 1 - length)
                length = overlapping ? failure[length - 1] : 0
            }
        }
    }
}

/// 搜索结果按页界定位。勘误链接还保存原始 UTF-16 范围，逐页核对。
nonisolated struct SearchPart: Codable, Equatable, Sendable {
    let page: Int
    let match: String
    var offset: Int? // 检索索引中去掉空白后的页内位置
    var range: CorrectionRange? // 勘误记录中保留空白的页内区间
}

nonisolated enum SearchDestination: Equatable, Sendable {
    case single(term: [UInt16], offset: Int)
    case crossPage(parts: [SearchPart], index: Int)

    var parts: [SearchPart] {
        if case let .crossPage(parts, _) = self { return parts }
        return []
    }

    var wholeText: String? {
        guard !parts.isEmpty else { return nil }
        return String(decoding: parts.flatMap { SearchText.compact($0.match) }, as: UTF16.self)
    }

    func onPage(_ page: Int) -> Self? {
        guard let index = parts.firstIndex(where: { $0.page == page }) else { return nil }
        return .crossPage(parts: parts, index: index)
    }

    func selections(in text: String) -> [ReaderSelection] {
        let units = Array(text.utf16)
        let positions = units.indices.filter { !SearchText.isSpace(units[$0]) }
        let body = positions.map { units[$0] }
        switch self {
        case let .crossPage(parts, partIndex):
            guard parts.indices.contains(partIndex) else { return [] }
            let part = parts[partIndex]
            let needle = SearchText.compact(part.match)
            let start = partIndex == 0 ? body.count - needle.count : 0
            guard !needle.isEmpty, start >= 0, needle.count <= body.count,
                  part.offset == nil || part.offset == start,
                  partIndex == parts.count - 1 || start + needle.count == body.count,
                  body[start...].starts(with: needle) else { return [] }
            let a = positions[start], b = positions[start + needle.count - 1] + 1
            let selected = ReaderSelection(range: NSRange(location: a, length: b - a))
            guard selected.valid(in: text) else { return [] }
            if let expected = part.range {
                guard expected.selection?.range == selected.range,
                      (text as NSString).substring(with: selected.range).utf16.elementsEqual(part.match.utf16)
                else { return [] }
            }
            return [selected]
        case let .single(term, offset):
            guard !term.isEmpty, offset >= 0, offset <= body.count - term.count,
                  body[offset...].starts(with: term) else { return [] }
            var ranges: [ReaderSelection] = []
            do {
                try SearchText.scan(body, for: term, overlapping: false) { start in
                    let lower = positions[start]
                    let upper = positions[start + term.count - 1] + 1
                    let selection = ReaderSelection(range: NSRange(location: lower, length: upper - lower))
                    if selection.valid(in: text) { ranges.append(selection) }
                }
            } catch { return [] }
            guard ranges.first?.range.location == positions[offset] else { return [] }
            return ranges
        }
    }
}

nonisolated struct SearchLeaf: Codable, Sendable, Equatable {
    let page: Int
    let text: String
    let register: String?
}

nonisolated struct SearchHit: Identifiable, Sendable {
    struct Part: Sendable, Equatable {
        let page: Int
        let before: String
        let match: String
        let after: String
    }
    let page: Int
    let heading: String
    let parts: [Part]
    let destination: SearchDestination

    var id: Int { page }
    var pageLabel: String {
        if let last = parts.last, last.page != page { return "\(page)–\(last.page)" }
        return String(page)
    }
}

nonisolated struct SearchResults: Sendable {
    static let limit = 100
    var total = 0
    var hits: [SearchHit] = []

    func neighbor(of page: Int, toward direction: PageTurn) -> SearchHit? {
        direction == .next ? hits.first { $0.page > page } : hits.last { $0.page < page }
    }

    func restoredRow(target: Int, picked: Int?) -> Int? {
        hits.firstIndex { $0.page == target } ?? hits.firstIndex { $0.page == picked }
    }

    func moving(_ row: Int?, by step: Int) -> Int? {
        guard !hits.isEmpty else { return nil }
        let current = row ?? (step < 0 ? 0 : -1)
        return (current + step + hits.count) % hits.count
    }
}

/// 按已安装的分集和清单页序构建。保留正文和页界，不常驻全书的字格、字形或像素坐标。
nonisolated struct BookSearchIndex: Sendable {
    private struct Leaf: Sendable {
        let page: Int
        let range: Range<Int>
    }
    private var leaves: [Leaf] = []
    private var body: [UInt16] = []
    private let roots: [ContentsNode]
    let skipped: Int
    var count: Int { leaves.count }

    init(collections: [[SearchLeaf]], skipped: Int = 0) {
        self.skipped = skipped
        roots = collections.flatMap { rows in
            ContentsNode.frontMatter(pages: rows.map(\.page)) +
                ContentsNode.build(from: rows.compactMap { row in row.register.map { (row.page, $0) } })
        }
        var starts = Set<Int>()
        func visit(_ nodes: [ContentsNode]) {
            for node in nodes {
                starts.insert(node.page)
                visit(node.children)
            }
        }
        visit(roots)
        for rows in collections {
            var previous: Int?
            for row in rows {
                let compact = SearchText.compact(row.text)
                guard !compact.isEmpty else { continue }
                if !leaves.isEmpty, previous != row.page - 1 || starts.contains(row.page) {
                    body.append(10)
                }
                let start = body.count
                body.append(contentsOf: compact)
                leaves.append(Leaf(page: row.page, range: start..<body.count))
                previous = row.page
            }
        }
    }

    func search(_ term: [UInt16]) throws -> SearchResults {
        let finish = ReaderMetrics.begin("FullTextSearch")
        defer { finish() }
        var result = SearchResults()
        var i = 0
        var last: Int?
        try SearchText.scan(body, for: term, overlapping: true) { start in
            while leaves[i].range.upperBound <= start { i += 1 }
            guard last != i else { return }
            last = i
            result.total += 1
            if result.hits.count < SearchResults.limit {
                result.hits.append(hit(at: start, leaf: i, length: term.count))
            }
        }
        return result
    }

    private func hit(at start: Int, leaf first: Int, length: Int) -> SearchHit {
        let initial = leaves[first]
        let end = start + length
        var parts: [SearchHit.Part] = []
        // 原版摘要取前 22、后 34 个 UTF-16 码元，裁切不能拆开代理对。
        func boundary(_ position: Int) -> Int {
            if position > 0, position < body.count, (0xdc00...0xdfff).contains(body[position]) {
                return position - 1
            }
            return position
        }
        for leaf in leaves[first...] {
            let range = leaf.range
            guard range.lowerBound < end else { break }
            let left = max(start, range.lowerBound)
            let right = min(end, range.upperBound)
            let from = boundary(max(range.lowerBound, left - 22))
            let to = boundary(min(range.upperBound, right + 34))
            let before = (from > range.lowerBound ? "…" : "") + String(decoding: body[from..<left], as: UTF16.self)
            let after = String(decoding: body[right..<to], as: UTF16.self) + (to < range.upperBound ? "…" : "")
            parts.append(.init(page: leaf.page, before: before,
                               match: String(decoding: body[left..<right], as: UTF16.self), after: after))
        }
        let path = ContentsNode.path(for: initial.page, in: roots)
        let heading = path.count > 2 ? path.suffix(2).map(\.title).joined(separator: " · ") : path.last?.title ?? "卷首"
        let offset = start - initial.range.lowerBound
        let destination: SearchDestination
        if parts.count > 1 {
            var segments = parts.map { SearchPart(page: $0.page, match: $0.match) }
            segments[0].offset = offset
            destination = .crossPage(parts: segments, index: 0)
        } else {
            destination = .single(term: Array(body[start..<end]), offset: offset)
        }
        return SearchHit(page: initial.page, heading: heading, parts: parts, destination: destination)
    }
}
