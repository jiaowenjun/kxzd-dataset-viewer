import Foundation

/// 只在主动开启联网补缺的窗口使用。清单、正文、扫描图和字体各按固定提交号缓存。
actor OnlineResources {
    nonisolated let root: URL
    private let manifest: DownloadManifest
    private nonisolated let files: [String: RemoteAsset]
    private static let shared = OnlineFetches()

    init(manifest: DownloadManifest, directory: URL = .cachesDirectory) {
        self.manifest = manifest
        self.root = directory.appending(path: "KangxiDictionary/Online/" + manifest.revision)
        self.files = Dictionary(uniqueKeysWithValues: manifest.files.map { ($0.path, $0) })
    }

    func fetch(_ path: String) async throws -> URL {
        guard let file = files[path] else { throw LibraryError("在线清单未收录该文件。") }
        return try await Self.shared.fetch(file, root: root, base: manifest.base)
    }

    nonisolated func contains(_ collection: LocalCollection) -> Bool {
        collection.folder.standardizedFileURL.path == root.appending(path: "data/" + collection.volume.name).standardizedFileURL.path
    }

    /// 搜索只读取缓存中已经校验的标注，不能触发全书下载。
    nonisolated func annotations(for collection: LocalCollection) throws -> [String: URL] {
        let name = collection.volume.name
        guard DownloadManifest.names.contains(name) else { return [:] }
        let prefix = "data/\(name)/labels/annotations/"
        let names = (try? FileManager.default.contentsOfDirectory(atPath: root.appending(path: prefix).path)) ?? []
        var result = [String: URL]()
        for filename in names {
            try Task.checkCancellation()
            let path = prefix + filename
            guard let asset = files[path], let url = try? LibraryDisk.file(path, in: root),
                  (try? asset.verified(url)) == true else { continue }
            result[filename] = url
        }
        return result
    }

    func pageFiles(_ entry: CollectionManifest.Page, in folder: URL, local: URL) async throws -> (URL?, URL?) {
        let prefix = "data/" + folder.lastPathComponent + "/"
        let label = "labels/annotations/" + entry.page_id + ".json"
        @Sendable func source(_ name: String, original: Bool) async throws -> URL? {
            guard let url = DatasetService.relativeFile(name, in: folder) else { throw LibraryError("页面路径异常。") }
            if folder.path != root.appending(path: prefix).path,
               await DatasetService.withAccess(to: local, { FileManager.default.fileExists(atPath: url.path) }) {
                return url
            }
            let path = prefix + name
            if !original || files[path]?.sha256 == entry.image?.sha256,
               let verified = try? await fetch(path) { return verified }
            try Task.checkCancellation()
            // 保留仍可阅读的另一侧，但不能回退到校验失败的在线副本。
            return nil
        }
        async let annotation = source(label, original: false)
        let image: URL?
        if let scan = entry.image { image = try await source(scan.path, original: true) }
        else { image = nil }
        return try await (image, annotation)
    }

    @concurrent
    static func open(local: LocalDataset?) async throws -> LocalDataset {
        #if DEBUG
        if ReaderSample.active { return ReaderSample.book(online: true) }
        #endif
        let manifest: DownloadManifest
        if let local {
            manifest = try await DatasetService.withAccess(to: local.root) {
                try InstallRecord.read(local.root)?.release(at: local.root) ?? DownloadManifest.bundled()
            }
        } else { manifest = try .bundled() }
        let online = OnlineResources(manifest: manifest)
        let catalog = try await online.fetch(DownloadManifest.catalog)
        let volumes = try DatasetService.loadVolumes(from: catalog)
        let existing = local?.collections ?? []
        var collections: [LocalCollection] = []
        var missing: [String] = []
        var last = 0
        var remoteFolders: [String: URL] = [:]
        try await withThrowingTaskGroup(of: (String, URL?).self) { group in
            let pending = volumes.filter { item in !existing.contains(where: { $0.volume.id == item.id }) }
            for (index, volume) in pending.enumerated() {
                if index >= 3, let (id, url) = try await group.next() { remoteFolders[id] = url }
                group.addTask {
                    do {
                        let path = "data/" + volume.manifest
                        let url = try await online.fetch(path)
                        _ = try await online.fetch("data/\(volume.name)/labels/coverage.json")
                        return (volume.id, url)
                    } catch { try Task.checkCancellation(); return (volume.id, nil) }
                }
            }
            for try await (id, url) in group { remoteFolders[id] = url }
        }
        for volume in volumes {
            try Task.checkCancellation()
            if let here = existing.first(where: { $0.volume.id == volume.id }) {
                guard let start = here.pages.first?.page, start > last else { throw LibraryError("线上与本地页目冲突。") }
                last = here.pages.last!.page
                collections.append(here)
            } else if let url = remoteFolders[volume.id] {
                let book = try DatasetService.loadCollection(volume, at: url, lastPage: &last)
                collections.append(book)
            } else { missing.append(volume.name) }
        }
        guard !collections.isEmpty else { throw LibraryError("没有可读的在线分集。") }
        var result = LocalDataset(root: local?.root ?? online.root, collections: collections, skipped: missing)
        result.online = online
        if let local, await BookFontCache.shared.fonts(at: local.root).complete { return result }
        for asset in manifest.files where asset.group == DownloadManifest.font &&
            (asset.path.contains("kxzd-wyd") || asset.path.hasSuffix("SHA256SUMS") || !manifest.files.contains { $0.path == "fonts/kxzd-wyd-large.ttf" }) {
            try Task.checkCancellation()
            _ = try? await online.fetch(asset.path)
        }
        result.remoteFontRoot = online.root
        return result
    }
}

/// 多窗口按同一缓存路径合并请求，避免同时改写同一 .part。
private actor OnlineFetches {
    var jobs: [URL: Task<URL, Error>] = [:]
    func fetch(_ file: RemoteAsset, root: URL, base: String) async throws -> URL {
        let url = try LibraryDisk.file(file.path, in: root, create: true)
        if let job = jobs[url] { return try await job.value }
        let task = Task {
            _ = try await AssetTransfer(base: base).fetch(file, to: url)
            return url
        }
        jobs[url] = task
        defer { jobs[url] = nil }
        return try await task.value
    }
}
