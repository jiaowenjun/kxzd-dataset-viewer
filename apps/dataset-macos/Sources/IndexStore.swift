import Foundation
import CryptoKit

/// 索引只写应用缓存。每集以实际标注的文件身份、长度、修改时间判定能否复用。
enum IndexStore {
    private struct Extract: Decodable {
        let page_id, schema_version, transcription: String
        let layout_detection: Annotation.Layout?
    }
    private struct Snapshot: Codable {
        let fingerprint: String
        let leaves: [BookLeaf]
    }
    private struct LegacyRow: Decodable {
        let leaf: BookLeaf
        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            let number = try fields.decode(Int.self)
            let text = try fields.decode(String.self)
            let label = fields.isAtEnd ? nil : try fields.decodeIfPresent(String.self)
            leaf = BookLeaf(page: number, body: text, register: label)
        }
    }

    // 在线构建可选用与 Web 端同一次导出的目录和正文，未打包时仅索引本地和缓存页。
    private struct Packed: Decodable {
        struct Search: Decodable { let leaves: [LegacyRow] }
        struct Tree: Decodable { let toc: [Node] }
        struct Node: Decodable { let page: Int; let title: String; let children: [Node]? }
        let search: Search
        let contents: Tree

        var rows: [Int: BookLeaf] {
            var starts = [Int: String]()
            for root in contents.toc {
                for volume in root.children ?? [] {
                    starts[volume.page] = volume.title
                    for part in volume.children ?? [] {
                        starts[part.page] = volume.title + " " + part.title
                    }
                }
            }
            var result = [Int: BookLeaf]()
            var register: String?
            for item in search.leaves {
                let leaf = item.leaf
                register = starts[leaf.page] ?? register
                result[leaf.page] = BookLeaf(page: leaf.page, body: leaf.body, register: register)
            }
            return result
        }
    }

    static func load(_ book: Dataset, cache: URL = ReaderPaths.cache, refresh: Bool = false,
                     progress: @escaping @Sendable (Int, Int) async -> Void) async throws -> BookIndex {
        let root = book.root.resolvingSymlinksInPath()
        let key = SHA256.hash(data: Data(root.path.utf8)).map { String(format: "%02x", $0) }.joined()
        let directory = cache.appendingPathComponent("index-v1/\(key)")
        try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let grouped = Dictionary(grouping: book.pages, by: \.volume)
        var leaves = [BookLeaf](), processed = 0
        let decoder = JSONDecoder()
        var onlineRows = [Int: BookLeaf]()
        if book.online != nil, let url = Bundle.main.url(forResource: "online-index", withExtension: "json"),
           let data = try? Data(contentsOf: url), let packed = try? decoder.decode(Packed.self, from: data) {
            onlineRows = packed.rows
        }
        let installed = Set(book.online?.local?.pages.map(\.number) ?? [])
        for volume in book.volumes {
            try Task.checkCancellation()
            guard let rows = grouped[volume.id] else { continue }
            if book.online != nil, !onlineRows.isEmpty, !rows.contains(where: { installed.contains($0.number) }) {
                leaves += rows.compactMap { onlineRows[$0.number] }
                processed += rows.count
                await progress(processed, book.pages.count)
                continue
            }
            let url = directory.appendingPathComponent("\(volume.first).json")
            var fingerprint = "", latest = Date.distantPast
            // 保留纳秒时间和 inode，用一次 stat 获取每个文件的全部元数据。
            for ref in rows {
                var info = stat()
                if stat(ref.annotation.path, &info) == 0 {
                    let t = info.st_mtimespec
                    let date = Date(timeIntervalSince1970: Double(t.tv_sec) + Double(t.tv_nsec) / 1e9)
                    latest = max(latest, date)
                    fingerprint += "\(ref.number):\(info.st_ino):\(info.st_size):\(t.tv_sec):\(t.tv_nsec);"
                } else {
                    fingerprint += "\(ref.number):-;"
                }
            }
            let signature = SHA256.hash(data: Data(fingerprint.utf8)).description
            let expected = rows.map(\.number)
            var subset: [BookLeaf]?
            if !refresh, let data = try? Data(contentsOf: url),
               let saved = try? decoder.decode(Snapshot.self, from: data),
               saved.fingerprint == signature, saved.leaves.map(\.page) == expected {
                subset = saved.leaves
            }
            // Tauri 安装器写出的逐集索引也可用，不要求用户重新下载。
            if subset == nil, !refresh, !volume.id.contains("/"), !volume.id.contains("\\") {
                let existing = root.appendingPathComponent(".kxzd-reader/\(volume.id).json")
                if let date = try? existing.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate,
                   date >= latest, let bytes = try? Data(contentsOf: existing),
                   let rows = try? decoder.decode([LegacyRow].self, from: bytes) {
                    let selected = rows.map(\.leaf).filter { $0.page >= 310 }
                    if selected.map(\.page) == expected { subset = selected }
                }
            }
            if let subset {
                leaves += subset
                processed += rows.count
            } else {
                var batch = [BookLeaf]()
                for ref in rows {
                    try Task.checkCancellation()
                    let leaf: BookLeaf? = autoreleasepool {
                        guard let data = try? Data(contentsOf: ref.annotation),
                              let info = try? decoder.decode(Extract.self, from: data),
                              info.schema_version == "kangxi-page-annotation/2.0", info.page_id == ref.id else { return nil }
                        return BookLeaf(page: ref.number, body: info.transcription,
                                        register: info.layout_detection?.fish_tail_column?.source_register)
                    }
                    if let leaf = leaf ?? onlineRows[ref.number] { batch.append(leaf) }
                    processed += 1
                    if processed % 100 == 0 { await progress(processed, book.pages.count) }
                }
                if book.online == nil, batch.count == rows.count, let data = try? JSONEncoder().encode(Snapshot(fingerprint: signature, leaves: batch)) {
                    try? data.write(to: url, options: .atomic)
                }
                leaves += batch
            }
            await progress(processed, book.pages.count)
        }
        try Task.checkCancellation()
        guard !leaves.isEmpty else { throw ReaderError("未发现可索引的页面，请检查标注文件。") }
        return BookIndex(leaves, skipped: book.pages.count - leaves.count)
    }
}
