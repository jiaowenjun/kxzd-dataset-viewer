import Foundation
import CryptoKit

enum ReaderPaths {
    static var cache: URL {
        if let path = ProcessInfo.processInfo.environment["KXZD_CACHE_DIR"], path.hasPrefix("/") {
            return URL(fileURLWithPath: path)
        }
        let work = URL(fileURLWithPath: "/Volumes/GujiOCR-Work/kxzd-dataset-viewer/var")
        if FileManager.default.fileExists(atPath: work.path),
           (try? work.resourceValues(forKeys: [.volumeURLKey]).volume?.path) == "/Volumes/GujiOCR-Work" {
            return work.appendingPathComponent("macos-cache")
        }
        return FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ink.weimo.kxzd.reader")
    }
}

struct BookLeaf: Codable {
    let page: Int
    let body: String
    let register: String?
}

struct ContentsNode: Identifiable {
    let title: String
    let page: Int
    var children = [ContentsNode]()
    var id: String { "\(title)-\(page)" }

    static func build(_ leaves: [BookLeaf]) -> [ContentsNode] {
        var roots = [ContentsNode]()
        for leaf in leaves {
            guard let register = leaf.register else { continue }
            let parts = register.trimmingCharacters(in: CharacterSet(charactersIn: "{} "))
                .split(separator: " ").map(String.init)
            guard let volume = parts.first else { continue }
            let extra = ["補遺", "備考"].first { volume.contains($0) }
            guard let group = extra ?? (volume.contains("集") ? String(volume.prefix(2)) : nil) else { continue }
            if roots.last?.title != group {
                roots.append(ContentsNode(title: group, page: leaf.page))
            }
            let i = roots.count - 1
            if roots[i].children.last?.title != volume {
                roots[i].children.append(ContentsNode(title: volume, page: leaf.page))
            }
            if extra == nil, let radical = parts.dropFirst().first(where: { $0.hasSuffix("部") }) {
                let label = radical == "𡯁部" ? "尢部" : radical
                let j = roots[i].children.count - 1
                if roots[i].children[j].children.last?.title != label {
                    roots[i].children[j].children.append(ContentsNode(title: label, page: leaf.page))
                }
            }
        }
        return roots
    }

    static func path(_ nodes: [ContentsNode], at page: Int) -> [ContentsNode] {
        guard let current = nodes.last(where: { $0.page <= page }) else { return [] }
        return [current] + path(current.children, at: page)
    }
}

struct BookMatch: Identifiable {
    struct Fragment: Identifiable {
        let page: Int
        let indices: Range<Int>
        let text: String
        var id: Int { page }
    }
    let before, after: String
    let parts: [Fragment]
    var id: Int { parts[0].page }
    var word: String { parts.map(\.text).joined() }
}

struct MatchList {
    var hits = [BookMatch]()
    var total = 0
}

struct RareCharacter: Identifiable {
    let id: UInt32
    let pages: [Int]
    var string: String { Unicode.Scalar(id).map(String.init) ?? "" }
    var code: String { String(format: "U+%04X", id) }
}

/// 以 Unicode 标量检索，保留兼容汉字和私用区码位。换行只标记不可连读的页界。
struct BookIndex {
    let contents: [ContentsNode]
    let rare: [RareCharacter]
    let skipped: Int
    private let text: [UInt32]
    private let spans: [(page: Int, range: Range<Int>)]

    init(_ leaves: [BookLeaf], skipped: Int = 0) {
        self.skipped = skipped
        contents = ContentsNode.build(leaves)
        var starts = Set<Int>()
        for root in contents {
            for volume in root.children {
                starts.insert(volume.page)
                starts.formUnion(volume.children.map(\.page))
            }
        }
        var points = [UInt32](), pages = [(Int, Range<Int>)]()
        var rarePages = [UInt32: [Int]]()
        points.reserveCapacity(leaves.count * 350)
        for leaf in leaves {
            if let prev = pages.last, prev.0 + 1 != leaf.page || starts.contains(leaf.page) { points.append(10) }
            let start = points.count
            for c in leaf.body.unicodeScalars where !c.properties.isWhitespace {
                points.append(c.value)
                if c.properties.generalCategory == .privateUse {
                    rarePages[c.value, default: []].append(leaf.page)
                }
            }
            pages.append((leaf.page, start..<points.count))
        }
        rare = rarePages.map { RareCharacter(id: $0.key, pages: $0.value) }.sorted { $0.id < $1.id }
        text = points
        spans = pages
    }

    static func compact(_ value: String) -> [UInt32] {
        value.unicodeScalars.lazy.filter { !$0.properties.isWhitespace }.map(\.value)
    }

    func search(_ query: String, limit: Int = 100) throws -> MatchList {
        let needle = Self.compact(query)
        var result = MatchList()
        guard !needle.isEmpty, needle.count <= text.count else { return result }
        // KMP 保留重叠命中。每个起始页只展示第一次，计数覆盖全书。
        var prefix = [Int](repeating: 0, count: needle.count)
        var q = 0
        for i in 1..<needle.count {
            while q > 0 && needle[i] != needle[q] { q = prefix[q - 1] }
            if needle[i] == needle[q] { q += 1 }
            prefix[i] = q
        }
        q = 0
        var row = 0, previous = -1
        for (i, u) in text.enumerated() {
            if i & 16383 == 0 { try Task.checkCancellation() }
            while q > 0 && u != needle[q] { q = prefix[q - 1] }
            if u == needle[q] { q += 1 }
            guard q == needle.count else { continue }
            let start = i + 1 - q
            q = prefix[q - 1]
            while row < spans.count - 1 && spans[row].range.upperBound <= start { row += 1 }
            guard row != previous else { continue }
            previous = row
            result.total += 1
            if result.hits.count < limit {
                result.hits.append(snippet(row: row, match: start..<(i + 1)))
            }
        }
        return result
    }

    private func snippet(row: Int, match: Range<Int>) -> BookMatch {
        func string(_ r: Range<Int>) -> String { String(decoding: text[r], as: UTF32.self) }
        var parts = [BookMatch.Fragment]()
        var end = match.upperBound
        for item in spans[row...] {
            guard item.range.lowerBound < match.upperBound else { break }
            let intersection = item.range.clamped(to: match)
            if intersection.isEmpty { continue }
            let offset = intersection.lowerBound - item.range.lowerBound
            parts.append(.init(page: item.page, indices: offset..<(offset + intersection.count), text: string(intersection)))
            end = min(item.range.upperBound, match.upperBound + 21)
        }
        let start = max(spans[row].range.lowerBound, match.lowerBound - 12)
        return BookMatch(before: string(start..<match.lowerBound), after: string(match.upperBound..<end), parts: parts)
    }
}

extension Document {
    // 去空白后的标量位置 → 当前排版正文的 UTF-16 区间。跨页词在每一页独立定位。
    private var offsets: [(value: UInt32, offset: Int, length: Int)] {
        var result = [(UInt32, Int, Int)](), offset = 0
        for scalar in text.unicodeScalars {
            let n = scalar.utf16.count
            if !scalar.properties.isWhitespace { result.append((scalar.value, offset, n)) }
            offset += n
        }
        return result
    }

    func range(of part: BookMatch.Fragment) -> NSRange? {
        let source = offsets
        guard !part.indices.isEmpty, part.indices.lowerBound >= 0, part.indices.upperBound <= source.count,
              source[part.indices].map(\.value) == BookIndex.compact(part.text) else { return nil }
        let first = source[part.indices.lowerBound], last = source[part.indices.upperBound - 1]
        return NSRange(location: first.offset, length: last.offset + last.length - first.offset)
    }

    func occurrences(of query: String) -> [NSRange] {
        let needle = BookIndex.compact(query)
        guard !needle.isEmpty else { return [] }
        let source = offsets
        var ranges = [NSRange](), i = 0
        while i + needle.count <= source.count {
            if source[i..<(i + needle.count)].lazy.map(\.value).elementsEqual(needle) {
                let first = source[i], end = source[i + needle.count - 1]
                ranges.append(NSRange(location: first.offset, length: end.offset + end.length - first.offset))
                i += needle.count
            } else { i += 1 }
        }
        return ranges
    }
}
