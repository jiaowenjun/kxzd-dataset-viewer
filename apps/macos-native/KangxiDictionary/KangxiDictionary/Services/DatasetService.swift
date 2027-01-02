import Foundation

nonisolated enum DatasetService {
    // v0.1.0 的空白叶也有正式标注。与首页目录一起加载页类，避免打开书时下载或解析全书。
    private static let kinds: [String: [Int]] = {
        guard let file = Bundle.main.url(forResource: "PageKinds", withExtension: "json"),
              let data = try? Data(contentsOf: file) else { return [:] }
        return (try? JSONDecoder().decode([String: [Int]].self, from: data)) ?? [:]
    }()
    static let nonBody = Set(kinds.values.joined())
    static let blankLeaves = Set(kinds["blank_leaf"] ?? [])

    @concurrent
    static func open(_ source: DatasetSource, matching directory: URL? = nil) async throws -> (dataset: LocalDataset, bookmark: Data?) {
        let finish = ReaderMetrics.begin("OpenDataset")
        defer { finish() }
        let (root, currentBookmark) = try source.resolve()
        // 先核对系统返回的书签或选择结果。来自旧版的路径不能代替授权。
        if let directory, root.standardizedFileURL.path != directory.standardizedFileURL.path {
            throw LibraryError("请选择 Tauri 版使用的原目录。要打开其他数据集，请先选择「跳过恢复」。")
        }
        return try await withAccess(to: root) {
            try checkReadable(root)
            let record = try InstallRecord.read(root)
            let directory = root.appending(path: "data")
            let volumes = try loadVolumes(from: directory.appending(path: "catalog.json"))
            var collections: [LocalCollection] = []
            var skipped: [String] = []
            var lastPage = 0
            for volume in volumes {
                try Task.checkCancellation()
                if let record, !record.completed.contains(volume.name), record.names.contains(volume.name) {
                    skipped.append(volume.name)
                    continue
                }
                guard let url = relativeFile(volume.manifest, in: directory) else {
                    throw CatalogError.badManifest(volume.name)
                }
                guard FileManager.default.fileExists(atPath: url.path) else {
                    skipped.append(volume.name)
                    continue
                }
                let collection = try loadCollection(volume, at: url, lastPage: &lastPage)
                if collection.pages.isEmpty {
                    skipped.append(volume.name)
                } else {
                    collections.append(collection)
                }
            }
            guard !collections.isEmpty else { throw CatalogError.noPages }
            let dataset = LocalDataset(root: root, collections: collections, skipped: skipped)
            // 首次选择或系统标记书签过期时，在本次只读授权结束前创建书签。
            let bookmark = currentBookmark ?? (try? DatasetSource.makeBookmark(for: root))
            return (dataset, bookmark)
        }
    }

    static func checkReadable(_ root: URL) throws {
        if FileManager.default.fileExists(atPath: root.appending(path: DatasetTransaction.journal).path) {
            throw LibraryError("数据集正在切换版本。请稍后重试，或打开「数据集管理」（⇧⌘D）恢复上次更新。")
        }
    }

    static func loadVolumes(from url: URL) throws -> [Volume] {
        let data: Data
        do {
            data = try Data(contentsOf: url)
        } catch {
            throw CatalogError.unreadable
        }

        let catalog: DatasetCatalog
        do {
            catalog = try JSONDecoder().decode(DatasetCatalog.self, from: data)
        } catch {
            throw CatalogError.invalid
        }

        guard catalog.schema_version == "kxzd-collection-catalog/1.0" else {
            throw CatalogError.unsupported(catalog.schema_version)
        }

        let volumes = catalog.collections
        guard !volumes.isEmpty,
              Set(volumes.map(\.id)).count == volumes.count,
              Set(volumes.map(\.name)).count == volumes.count,
              volumes.allSatisfy({ !$0.id.isEmpty && !$0.name.isEmpty && !$0.manifest.isEmpty })
        else {
            throw CatalogError.invalid
        }
        return volumes.sorted { $0.order < $1.order }
    }

    struct Coverage: Decodable {
        struct Entry: Decodable {
            let page: Int
            let status: String
        }
        let schema_version: String
        let pages: [Entry]
    }

    static func loadCollection(
        _ volume: Volume, at url: URL, lastPage: inout Int
    ) throws -> LocalCollection {
        let decoder = JSONDecoder()
        guard let manifest = try? decoder.decode(CollectionManifest.self, from: Data(contentsOf: url)),
              manifest.schema_version == "kxzd-collection-manifest/1.0",
              manifest.collection_id == volume.id, manifest.collection_name == volume.name else {
            throw CatalogError.badManifest(volume.name)
        }
        let folder = url.deletingLastPathComponent()
        let coverageURL = folder.appending(path: "labels/coverage.json")
        var omitted: [Coverage.Entry] = []
        if FileManager.default.fileExists(atPath: coverageURL.path) {
            guard let coverage = try? decoder.decode(Coverage.self, from: Data(contentsOf: coverageURL)),
                  coverage.schema_version == "kxzd-label-coverage/1.0" else {
                throw CatalogError.badCoverage(volume.name)
            }
            omitted = coverage.pages
        }
        return try makeCollection(
            volume, folder: folder, entries: manifest.pages, omitted: omitted, lastPage: &lastPage
        )
    }

    static func makeCollection(
        _ volume: Volume, folder: URL, entries: [CollectionManifest.Page],
        omitted: [Coverage.Entry], lastPage: inout Int
    ) throws -> LocalCollection {
        let missing = Set(omitted.map(\.page))
        var blank = Set(omitted.filter { $0.status == "blank" }.map(\.page))
        var pages: [CollectionManifest.Page] = []
        for entry in entries {
            guard entry.page > lastPage,
                  entry.page_id == String(format: "kwyd-%05lld", Int64(entry.page)) else {
                throw CatalogError.badPage(volume.name, entry.page)
            }
            lastPage = entry.page
            if blankLeaves.contains(entry.page) { blank.insert(entry.page) }
            // 旧版可能有标注而没有原图，仍允许阅读其复刻页。
            if blank.contains(entry.page) || (entry.image == nil && missing.contains(entry.page)) { continue }
            pages.append(entry)
        }
        return LocalCollection(
            volume: volume, folder: folder, pages: pages,
            withoutAnnotation: missing, blankPages: blank
        )
    }

    private struct Annotation: Decodable {
        struct Layout: Decodable {
            struct FishTail: Decodable {
                let source_register: String?
            }
            let fish_tail_column: FishTail?
        }
        let page_id: String
        let layout_detection: Layout?
    }

    private struct Registers: Sendable {
        var entries: [(page: Int, text: String)] = []
        var skipped = 0
    }

    /// 只读当前集。把标注分为最多四批，合并后恢复清单页序。
    @concurrent
    static func contents(
        for collection: LocalCollection, in root: URL
    ) async throws -> (nodes: [ContentsNode], skipped: Int) {
        let finish = ReaderMetrics.begin("BuildContents")
        defer { finish() }
        return try await withAccess(to: root) {
            try checkReadable(root)
            let directory = collection.folder.appending(path: "labels/annotations")
            // 武英殿本的右页没有鱼尾题名。无图页仍可能有标注。
            let pages = collection.pages.filter {
                $0.page >= ContentsNode.firstDictionaryPage && !nonBody.contains($0.page)
                    && !collection.withoutAnnotation.contains($0.page) && $0.image?.path.hasSuffix("_R.jpg") != true
            }
            if let cached = try RegisterIndex.load(pages, collection: collection, root: root) {
                let nodes = ContentsNode.build(from: cached)
                if nodes.first?.title == collection.volume.name { return (nodes, 0) }
            }
            let size = max(1, (pages.count + 3) / 4)
            let result = try await withThrowingTaskGroup(of: Registers.self) { group in
                for start in stride(from: 0, to: pages.count, by: size) {
                    let batch = pages[start..<min(start + size, pages.count)]
                    group.addTask { try readRegisters(batch, in: directory) }
                }
                var combined = Registers()
                for try await batch in group {
                    combined.entries += batch.entries
                    combined.skipped += batch.skipped
                }
                return combined
            }
            let ordered = result.entries.sorted { $0.page < $1.page }
            return (ContentsNode.build(from: ordered), result.skipped)
        }
    }

    private static func readRegisters(
        _ pages: ArraySlice<CollectionManifest.Page>, in directory: URL
    ) throws -> Registers {
        let decoder = JSONDecoder()
        var result = Registers()
        for entry in pages {
            try Task.checkCancellation()
            let url = directory.appending(path: "\(entry.page_id).json")
            guard let annotation = try? decoder.decode(Annotation.self, from: Data(contentsOf: url)),
                  annotation.page_id == entry.page_id else {
                result.skipped += 1
                continue
            }
            if let text = annotation.layout_detection?.fish_tail_column?.source_register {
                result.entries.append((entry.page, text))
            }
        }
        return result
    }

    static func relativeFile(_ path: String, in folder: URL) -> URL? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard !path.isEmpty, !path.contains("\\"), !path.contains("\0"),
              parts.allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else { return nil }
        return folder.appending(path: path, directoryHint: .notDirectory)
    }

    static func withAccess<T: Sendable>(
        to root: URL, _ read: () async throws -> T
    ) async rethrows -> T {
        let granted = root.startAccessingSecurityScopedResource()
        defer {
            if granted { root.stopAccessingSecurityScopedResource() }
        }
        return try await read()
    }
}

private nonisolated enum CatalogError: LocalizedError {
    case unreadable
    case invalid
    case unsupported(String)
    case badManifest(String)
    case badPage(String, Int)
    case badCoverage(String)
    case noPages

    var errorDescription: String? {
        switch self {
        case .unreadable:
            return "无法读取 data/catalog.json。请选择包含 data 文件夹的数据集根目录，并确认磁盘已连接。"
        case .invalid:
            return "data/catalog.json 格式有误、分集信息不完整或分集标识重复。"
        case .unsupported(let version):
            return "暂不支持此目录版本（\(version)）。"
        case .badManifest(let name):
            return "无法读取「\(name)」的 manifest.json，或清单与总目录不一致。"
        case .badPage(let name, let page):
            return "「\(name)」第 \(page) 页的页码顺序或页面标识有误。"
        case .badCoverage(let name):
            return "无法读取「\(name)」的 labels/coverage.json。"
        case .noPages:
            return "没有找到可阅读的分集，请检查各分集的 manifest.json 是否已下载。"
        }
    }
}
