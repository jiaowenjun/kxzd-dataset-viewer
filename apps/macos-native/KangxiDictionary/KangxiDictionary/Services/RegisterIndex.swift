import Foundation

/// Tauri 和原生下载器都写入 [页码, 鱼尾题名]。旧版目录、部分下载和自建数据仍从标注读取。
nonisolated enum RegisterIndex {
    private struct Row: Decodable {
        let page: Int
        let title: String

        init(from decoder: Decoder) throws {
            var fields = try decoder.unkeyedContainer()
            page = try fields.decode(Int.self)
            title = try fields.decode(String.self)
            guard fields.isAtEnd, page > 0, !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            else { throw LibraryError("目录索引条目无效。") }
        }
    }

    static func decode(_ data: Data, pages: [Int]) -> [(page: Int, text: String)]? {
        guard let rows = try? JSONDecoder().decode([Row].self, from: data) else { return nil }
        let allowed = Set(pages)
        var entries: [(page: Int, text: String)] = []
        var previous = 0
        for row in rows {
            guard row.page > previous else { return nil }
            previous = row.page
            // 下载器同时记录不在阅读范围内的卷首题名。
            if allowed.contains(row.page) {
                guard row.title.hasPrefix("{"), row.title.hasSuffix("}"),
                      !ContentsNode.build(from: [(row.page, row.title)]).isEmpty else { return nil }
                entries.append((row.page, row.title))
            }
        }
        guard entries.map(\.page) == pages else { return nil }
        return entries
    }

    static func load(
        _ pages: [CollectionManifest.Page], collection: LocalCollection, root: URL
    ) throws -> [(page: Int, text: String)]? {
        let name = collection.volume.name
        guard !pages.isEmpty, DownloadManifest.names.contains(name),
              collection.folder.standardizedFileURL.path == root.appending(path: "data/" + name).standardizedFileURL.path,
              let record = try? InstallRecord.read(root), record.state == "done", record.completed.contains(name),
              let index = try? LibraryDisk.file(".kxzd-reader/\(name).registers.json", in: root),
              let date = modified(index) else { return nil }
        let folder = collection.folder
        for path in ["manifest.json", "labels/coverage.json"] {
            guard let time = modified(folder.appending(path: path)), time <= date else { return nil }
        }
        let directory = folder.appending(path: "labels/annotations")
        for page in pages {
            try Task.checkCancellation()
            let file = directory.appending(path: page.page_id + ".json")
            guard let time = modified(file), time <= date else { return nil }
        }
        guard let data = try? Data(contentsOf: index) else { return nil }
        return decode(data, pages: pages.map(\.page))
    }

    private static func modified(_ url: URL) -> Date? {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path),
              attributes[.type] as? FileAttributeType == .typeRegular else { return nil }
        return attributes[.modificationDate] as? Date
    }
}
