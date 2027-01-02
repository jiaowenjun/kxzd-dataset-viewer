import CryptoKit
import Foundation

/// 各窗口共享最近一次只读索引。串行检查版本、读取和替换，避免两个窗口同时扫描同一分集。
actor BookSearchStore {
    static let shared = BookSearchStore()
    private let cacheDirectory: URL?
    private var previous: (keys: [String], book: BookSearchIndex)?

    init(cacheDirectory: URL? = URL.cachesDirectory.appending(path: "KangxiDictionary/Search")) {
        self.cacheDirectory = cacheDirectory
    }

    func index(for dataset: LocalDataset, rebuild: Bool = false) throws -> BookSearchIndex {
        try Task.checkCancellation()
        let finish = ReaderMetrics.begin("SearchIndex")
        defer { finish() }
        #if DEBUG
        if ReaderSample.active && dataset.root == ReaderSample.root { return ReaderSample.index(for: dataset) }
        #endif
        let granted = dataset.root.startAccessingSecurityScopedResource()
        defer { if granted { dataset.root.stopAccessingSecurityScopedResource() } }
        try DatasetService.checkReadable(dataset.root)
        let marker = dataset.root.appending(path: ".kxzd-modelscope.json")
        let installation = try? JSONDecoder().decode(Installation.self, from: Data(contentsOf: marker))
        let inputs = try dataset.collections.map {
            try SearchSource(root: dataset.root, collection: $0, installation: installation, online: dataset.online)
        }
        let keys = inputs.map(\.signature)
        if !rebuild, let previous, previous.keys == keys { return previous.book }

        var sections: [[SearchLeaf]] = []
        var skipped = 0
        for source in inputs {
            try Task.checkCancellation()
            let url = cacheDirectory?.appending(path: source.key + ".json")
            let rows = try source.load(cache: url, rebuild: rebuild)
            skipped += source.pages.count - rows.count
            sections.append(rows)
        }
        try Task.checkCancellation()
        guard !sections.allSatisfy(\.isEmpty) else {
            previous = nil
            throw SearchError.noText
        }
        let book = BookSearchIndex(collections: sections, skipped: skipped)
        previous = skipped == 0 ? (keys, book) : nil
        return book
    }
}

nonisolated enum SearchError: LocalizedError {
    case noText
    var errorDescription: String? { "未读取到可检索的正文，请确认分集标注和磁盘连接。" }
}

nonisolated struct Installation: Decodable {
    let revision: String
    let names: [String]
    let state: String
    let completed: [String]?
}

/// 缓存键区分根目录与分集。签名同时覆盖页目、源文件和桌面索引，原生缓存只写入沙盒。
nonisolated struct SearchSource {
    private struct Cache: Codable {
        let signature: String
        let rows: [SearchLeaf]
    }

    struct Annotation: Decodable {
        struct Source: Decodable { let source_page: Int }
        struct Layout: Decodable {
            struct Tail: Decodable { let source_register: String? }
            let fish_tail_column: Tail?
        }
        let schema_version, view_id, page_id: String
        let source: Source
        let transcription: String
        let layout_detection: Layout?
    }

    private struct DesktopRow: Decodable {
        let leaf: SearchLeaf
        init(from decoder: Decoder) throws {
            var row = try decoder.unkeyedContainer()
            leaf = SearchLeaf(page: try row.decode(Int.self), text: try row.decode(String.self),
                              register: try row.decodeIfPresent(String.self))
            guard row.isAtEnd else { throw SearchError.noText }
        }
    }

    let key: String
    let signature: String
    let pages: [CollectionManifest.Page]
    let desktop: URL?
    private let sources: [Int: URL]

    static func digest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    init(root: URL, collection: LocalCollection, installation: Installation?, online: OnlineResources? = nil) throws {
        let name = collection.volume.name
        key = Self.digest(root.standardizedFileURL.path + "\0" + collection.volume.id)
        let directory = collection.folder.appending(path: "labels/annotations")
        let remote = online?.contains(collection) == true
        let cached = try online?.annotations(for: collection) ?? [:]
        var included = [CollectionManifest.Page]()
        var locations = [Int: URL]()
        var stamp = "v1|\(key)|\(name)|\(installation?.revision ?? "")|\(installation?.state ?? "")"
        var complete = true
        var newest = Date.distantPast
        func record(_ url: URL) -> Date? {
            guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
                  attrs[.type] as? FileAttributeType == .typeRegular,
                  let date = attrs[.modificationDate] as? Date else {
                stamp += "|-"
                return nil
            }
            stamp += "|\(date.timeIntervalSince1970.bitPattern):\(attrs[.size] ?? 0):\(attrs[.systemFileNumber] ?? 0)"
            return date
        }
        for path in ["manifest.json", "labels/coverage.json"] {
            if let modified = record(collection.folder.appending(path: path)) { newest = max(newest, modified) }
        }
        for page in collection.pages where !collection.withoutAnnotation.contains(page.page)
            && !DatasetService.nonBody.contains(page.page) {
            try Task.checkCancellation()
            let filename = page.page_id + ".json"
            if remote && cached[filename] == nil { continue }
            included.append(page)
            stamp += "|\(page.page)"
            let local = directory.appending(path: filename)
            if !remote, let date = record(local) {
                locations[page.page] = local
                newest = max(newest, date)
            } else {
                complete = false
                if let url = cached[filename] {
                    locations[page.page] = url
                    _ = record(url)
                }
            }
        }
        pages = included
        sources = locations
        let folder = root.appending(path: ".kxzd-reader")
        if complete, let installation, installation.state == "done", !installation.revision.isEmpty,
           (installation.completed ?? installation.names).contains(name), !name.contains("/"), !name.contains("\\"),
           (try? folder.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink) == false,
           let url = DatasetService.relativeFile(name + ".json", in: folder),
           let date = record(url), date >= newest {
            desktop = url
        } else {
            desktop = nil
        }
        signature = Self.digest(stamp)
    }

    static func desktopRows(_ data: Data, pages: [Int]) throws -> [SearchLeaf] {
        let entries = try JSONDecoder().decode([DesktopRow].self, from: data)
        let allowed = Set(pages)
        var rows: [SearchLeaf] = []
        var last = 0
        for entry in entries {
            let row = entry.leaf
            guard row.page > last else { throw SearchError.noText }
            last = row.page
            if allowed.contains(row.page) { rows.append(row) }
        }
        guard valid(rows, pages: pages) else { throw SearchError.noText }
        return rows
    }

    private static func valid(_ rows: [SearchLeaf], pages: [Int]) -> Bool {
        rows.map(\.page) == pages && rows.allSatisfy { !SearchText.compact($0.text).isEmpty }
    }

    func load(cache url: URL?, rebuild: Bool) throws -> [SearchLeaf] {
        let numbers = pages.map(\.page)
        let decoder = JSONDecoder()
        if !rebuild {
            if let url, let bytes = try? Data(contentsOf: url),
               let cached = try? decoder.decode(Cache.self, from: bytes),
               cached.signature == signature, Self.valid(cached.rows, pages: numbers) { return cached.rows }
            if let desktop, let data = try? Data(contentsOf: desktop),
               let rows = try? Self.desktopRows(data, pages: numbers) { return rows }
        }
        // 任意本地数据集都可以从正式单页标注重建，不依赖下载器或原图解码。
        var rows: [SearchLeaf] = []
        for page in pages {
            try Task.checkCancellation()
            guard let file = sources[page.page], let data = try? Data(contentsOf: file),
                  let doc = try? decoder.decode(Annotation.self, from: data),
                  doc.schema_version == "kangxi-page-annotation/2.0", doc.view_id == "original-scan",
                  doc.page_id == page.page_id, doc.source.source_page == page.page,
                  !SearchText.compact(doc.transcription).isEmpty else { continue }
            rows.append(SearchLeaf(page: page.page, text: doc.transcription,
                                   register: doc.layout_detection?.fish_tail_column?.source_register))
        }
        try Task.checkCancellation()
        if rows.count == numbers.count, let url {
            let file = Cache(signature: signature, rows: rows)
            try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? JSONEncoder().encode(file).write(to: url, options: .atomic)
        }
        return rows
    }
}
