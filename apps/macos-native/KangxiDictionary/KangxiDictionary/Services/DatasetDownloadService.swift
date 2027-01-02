import Foundation

nonisolated struct LibraryInventory: Sendable {
    let root: URL
    let manifest: DownloadManifest
    let record: InstallRecord?
    let present: Set<String>
    let completed: Set<String>
    let free: Int64?
    let minimum: DataVersion?
    let warning: String?

    static func inspect(_ root: URL, discover: Bool = false) async throws -> Self {
        let finish = ReaderMetrics.begin("InspectLibrary")
        defer { finish() }
        return try await DatasetService.withAccess(to: root) {
            try LibraryDisk.validateRoot(root)
            if FileManager.default.fileExists(atPath: root.appending(path: DatasetTransaction.journal).path) {
                let lock = try LibraryDisk.lock(root)
                defer { try? lock.close() }
                try DatasetTransaction.recover(root)
            }
            let record = try InstallRecord.read(root)
            var manifest = try record?.release(at: root) ?? DownloadManifest.bundled()
            let index = try LibraryDisk.file(".index.json", in: root)
            let legacyIndex = record == nil && FileManager.default.fileExists(atPath: index.path)
            if legacyIndex {
                let rows = try JSONDecoder().decode([RemoteAsset].self, from: Data(contentsOf: index))
                guard rows == manifest.files else { throw LibraryError("旧版文件索引与应用内置清单不一致。") }
            }
            let localVersion = try? String(contentsOf: root.appending(path: "VERSION"), encoding: .utf8)
                .trimmingCharacters(in: .whitespacesAndNewlines)
            let minimum = [localVersion.flatMap { DataVersion($0.hasPrefix("v") ? $0 : "v" + $0) },
                           record == nil ? nil : DataVersion(manifest.version)].compactMap { $0 }.max()
            let manager = FileManager.default
            var present = Set(record?.completed ?? [])
            var completed = Set<String>()
            let groups = Dictionary(grouping: manifest.files, by: \.group)
            for name in [DownloadManifest.font] + DownloadManifest.names {
                try Task.checkCancellation()
                let isFont = name == DownloadManifest.font
                let path = isFont ? "fonts" : "data/" + name
                guard manager.fileExists(atPath: root.appending(path: path).path) else { continue }
                present.insert(name)
                if isFont {
                    let assets = groups[name] ?? []
                    let current = assets.filter { $0.path.contains("/kxzd-wyd-") }
                    let legacy = assets.filter { $0.path.contains("/guji-") }
                    let required = current.count == 2 ? current : legacy
                    if !required.isEmpty, try required.allSatisfy({ try $0.verified(LibraryDisk.file($0.path, in: root)) }) {
                        completed.insert(name)
                    }
                } else if try collectionReady(name, at: root) {
                    completed.insert(name)
                }
            }
            var warning: String?
            if discover && record == nil && present.isEmpty && !legacyIndex {
                do {
                    manifest = try await ModelScopeService.latest(comparedTo: manifest, minimum: minimum)
                } catch {
                    try Task.checkCancellation()
                    warning = "无法读取最新发布信息，使用应用内置清单。"
                }
            }
            return Self(root: root, manifest: manifest, record: record, present: present, completed: completed,
                        free: LibraryDisk.free(root), minimum: minimum, warning: warning)
        }
    }

    static func collectionReady(_ name: String, at root: URL) throws -> Bool {
        let dir = "data/\(name)/"
        let decoder = JSONDecoder()
        func available(_ path: String) throws -> Bool {
            let url = try LibraryDisk.file(dir + path, in: root)
            return FileManager.default.fileExists(atPath: url.path)
        }
        guard let catalog = try? decoder.decode(DatasetCatalog.self, from: Data(contentsOf:
                LibraryDisk.file(DownloadManifest.catalog, in: root))),
              let volume = catalog.collections.first(where: { $0.name == name && $0.manifest == name + "/manifest.json" }),
              let manifest = try? decoder.decode(CollectionManifest.self, from: Data(contentsOf:
                LibraryDisk.file(dir + "manifest.json", in: root))),
              manifest.collection_id == volume.id, manifest.collection_name == name, !manifest.pages.isEmpty,
              let coverage = try? decoder.decode(DatasetService.Coverage.self, from: Data(contentsOf:
                LibraryDisk.file(dir + "labels/coverage.json", in: root))) else { return false }
        let missing = Set(coverage.pages.map(\.page))
        var previous = 0
        for entry in manifest.pages {
            try Task.checkCancellation()
            guard entry.page > previous, entry.page_id == String(format: "kwyd-%05lld", Int64(entry.page)) else { return false }
            previous = entry.page
            if entry.image_status == "available" {
                guard let path = entry.image?.path, try available(path) else { return false }
            }
            if !missing.contains(entry.page) {
                guard try available("labels/annotations/\(entry.page_id).json") else { return false }
            }
        }
        return true
    }
}

nonisolated struct DownloadPlan: Sendable {
    let inventory: LibraryInventory
    let manifest: DownloadManifest
    let names: Set<String>
    let update: Bool
    let assets: [RemoteAsset]
    let changes: [RemoteAsset]
    let removals: [String]
    var bytes: Int64 { changes.reduce(0) { $0 + $1.size } }
    var size: Int64 { assets.reduce(0) { $0 + $1.size } }
    var hasChanges: Bool {
        !changes.isEmpty || !removals.isEmpty || inventory.record?.revision != manifest.revision ||
        !names.isSubset(of: inventory.completed)
    }

    static func make(_ inventory: LibraryInventory, adding: Set<String>, target: DownloadManifest? = nil,
                     checked: @Sendable (Int, Int) -> Void = { _,_ in }) throws -> Self {
        let update = target != nil
        let manifest = target ?? inventory.manifest
        if let min = inventory.minimum, let version = DataVersion(manifest.version), version < min {
            throw LibraryError("本地版本更新，已取消覆盖。")
        }
        let names = (update ? inventory.present : adding).subtracting([DownloadManifest.font])
        guard names.isSubset(of: Set(DownloadManifest.names)), !update || !inventory.present.isEmpty else {
            throw LibraryError("请先选择需要下载的分集。")
        }
        let assets = manifest.plan(names)
        let newPaths = Set(assets.map(\.path))
        var removals: [String] = []
        if update, let record = inventory.record, record.revision != manifest.revision {
            for asset in inventory.manifest.plan(names) where !newPaths.contains(asset.path) {
                let url = try LibraryDisk.file(asset.path, in: inventory.root)
                if try asset.verified(url) { removals.append(asset.path) }
            }
        }
        var changes: [RemoteAsset] = []
        for (i, item) in assets.enumerated() {
            try Task.checkCancellation()
            let url = try LibraryDisk.file(item.path, in: inventory.root)
            if try !item.verified(url) { changes.append(item) }
            if i % 32 == 0 || i + 1 == assets.count { checked(i + 1, assets.count) }
        }
        return Self(inventory: inventory, manifest: manifest, names: names, update: update, assets: assets,
                    changes: changes, removals: removals)
    }
}

nonisolated enum TransferEvent: Sendable {
    case checking(Int, Int)
    case start(Int64, Int, Int)
    case progress(AssetProgress)
    case finished(RemoteAsset)
    case message(String)
    case installed(URL)
}

nonisolated struct DatasetDownloadService: Sendable {
    let events: @Sendable (TransferEvent) -> Void
    var session: URLSession = .shared

    func check(_ inventory: LibraryInventory) async throws -> DownloadPlan {
        guard inventory.record == nil || inventory.record?.state == "done" else {
            throw LibraryError("请先继续并完成当前批次。")
        }
        let target = try await ModelScopeService.latest(comparedTo: inventory.manifest, minimum: inventory.minimum,
                                                        session: session)
        return try await DatasetService.withAccess(to: inventory.root) {
            let lock = try LibraryDisk.lock(inventory.root)
            defer { try? lock.close() }
            return try DownloadPlan.make(inventory, adding: [], target: target) { events(.checking($0, $1)) }
        }
    }

    func install(_ inventory: LibraryInventory, adding names: Set<String>, offer: DownloadPlan? = nil) async throws {
        let root = inventory.root
        try await DatasetService.withAccess(to: root) {
            let lock = try LibraryDisk.lock(root)
            defer { try? lock.close() }
            try DatasetTransaction.recover(root)
            let previous = try InstallRecord.read(root)
            guard previous?.revision == inventory.record?.revision,
                  previous?.transaction == inventory.record?.transaction,
                  previous?.state == inventory.record?.state else { throw LibraryError("目录已变化，请重新检查。") }
            let plan = try DownloadPlan.make(inventory, adding: names, target: offer?.manifest) {
                events(.checking($0, $1))
            }
            if let offer, offer.changes != plan.changes || offer.removals != plan.removals {
                throw LibraryError("检查后本地文件发生变化，请重新检查。")
            }
            try await execute(plan)
        }
    }

    private func execute(_ plan: DownloadPlan) async throws {
        let root = plan.inventory.root
        let manifest = plan.manifest
        let tx = DatasetTransaction(root: root, revision: manifest.revision)
        let names = DownloadManifest.names.filter(plan.names.contains)
        let prior = plan.inventory.completed
        var record = InstallRecord(revision: manifest.revision, state: "running", names: names,
                                   completed: prior.sorted(), files: plan.assets.count, total: plan.size,
                                   reused: plan.assets.count - plan.changes.count)
        record.finished = record.reused
        record.bytes = plan.size - plan.bytes
        var needed = plan.bytes
        for item in plan.changes {
            let path = try tx.staged(item.path)
            if try item.verified(path) {
                needed -= item.size
            } else {
                let part = try tx.staged(item.path + ".part")
                let old = try LibraryDisk.file(item.path + ".part", in: root)
                let candidate = !plan.update && !FileManager.default.fileExists(atPath: part.path) ? old : part
                if let size = try? FileManager.default.attributesOfItem(atPath: candidate.path)[.size] as? Int64,
                   size < item.size { needed -= size }
            }
        }
        if let free = LibraryDisk.free(root), free < needed + 16 * 1024 * 1024 {
            throw LibraryError("磁盘剩余空间不足，请释放空间后重试。")
        }
        try LibraryDisk.write(manifest, InstallRecord.manifest(manifest.revision), in: root)
        if !plan.update { try LibraryDisk.write(record, InstallRecord.path, in: root) }
        events(.start(plan.bytes, plan.assets.count, record.reused))
        let groups = Dictionary(grouping: plan.changes, by: \.group)
        var pending: [String] = []
        do {
            let batches = [DownloadManifest.font] + names
            for (index, name) in batches.enumerated() {
                try Task.checkCancellation()
                let files = groups[name] ?? []
                if index == 1, let catalog = groups[""]?.first {
                    events(.message("正在下载总目录"))
                    _ = try await transfer([catalog], manifest: manifest, tx: tx, update: plan.update)
                    pending.append(catalog.path)
                    record.finished += 1
                    record.bytes += catalog.size
                }
                events(.message("正在下载\(name)"))
                let results = try await transfer(files, manifest: manifest, tx: tx, update: plan.update)
                record.finished += results.count
                for result in results {
                    switch result {
                    case .resumed: record.resumed += 1
                    case .restarted: record.restarted += 1
                    case .reused: record.reused += 1
                    case .new: break
                    }
                }
                record.bytes += files.reduce(0) { $0 + $1.size }
                pending += files.map(\.path)
                if name != DownloadManifest.font {
                    events(.message("正在建立\(name)目录和检索索引"))
                    pending += try buildIndex(name, tx: tx, manifest: manifest, staged: Set(pending))
                }
                if !record.completed.contains(name) { record.completed.append(name) }
                let last = index == batches.count - 1
                if !plan.update || last {
                    events(.message("正在切换已校验文件"))
                    record.transaction = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
                    record.state = last ? "done" : "running"
                    if last { record.names = DownloadManifest.names.filter(record.completed.contains) }
                    try tx.commit(replacing: pending, removing: last ? plan.removals : [], record: record)
                    pending.removeAll()
                    events(.installed(root))
                }
            }
        } catch {
            if !plan.update, !FileManager.default.fileExists(atPath: root.appending(path: DatasetTransaction.journal).path) {
                record.state = Task.isCancelled ? "paused" : "failed"
                record.error = Task.isCancelled ? nil : error.localizedDescription
                record.completed = (try? InstallRecord.read(root))?.completed ?? prior.sorted()
                try? LibraryDisk.write(record, InstallRecord.path, in: root)
            }
            throw error
        }
    }

    private func transfer(_ files: [RemoteAsset], manifest: DownloadManifest, tx: DatasetTransaction,
                          update: Bool) async throws -> [AssetTransfer.Result] {
        let worker = AssetTransfer(base: manifest.base, session: session) { events(.progress($0)) }
        return try await withThrowingTaskGroup(of: AssetTransfer.Result.self) { group in
            var results: [AssetTransfer.Result] = []
            for (index, file) in files.enumerated() {
                if index >= 3,
                   let result = try await group.next() { results.append(result) }
                try Task.checkCancellation()
                let target = try tx.staged(file.path, create: true)
                // 兼容 Tauri 普通下载留下的 .part，更新则在同卷暂存区续传。
                if !update {
                    let old = try LibraryDisk.file(file.path + ".part", in: tx.root)
                    let part = try tx.staged(file.path + ".part")
                    if FileManager.default.fileExists(atPath: old.path), !FileManager.default.fileExists(atPath: part.path) {
                        try FileManager.default.moveItem(at: old, to: part)
                    }
                }
                group.addTask {
                    let result = try await worker.fetch(file, to: target)
                    events(.finished(file))
                    return result
                }
            }
            for try await result in group { results.append(result) }
            return results
        }
    }

    /// 只用本次校验的正式文件和暂存文件，避免上一次下载的残片进入索引。
    func buildIndex(_ name: String, tx: DatasetTransaction, manifest: DownloadManifest,
                    staged: Set<String>) throws -> [String] {
        func bytes(_ path: String) throws -> Data {
            try Data(contentsOf: staged.contains(path) ? tx.staged(path) : LibraryDisk.file(path, in: tx.root))
        }
        let decoder = JSONDecoder()
        let prefix = "data/\(name)/"
        let catalog = try decoder.decode(DatasetCatalog.self, from: bytes(DownloadManifest.catalog))
        let book = try decoder.decode(CollectionManifest.self, from: bytes(prefix + "manifest.json"))
        let coverage = try decoder.decode(DatasetService.Coverage.self, from: bytes(prefix + "labels/coverage.json"))
        guard catalog.schema_version == "kxzd-collection-catalog/1.0",
              let volume = catalog.collections.first(where: { $0.name == name && $0.manifest == name + "/manifest.json" }),
              book.collection_name == name, book.collection_id == volume.id, !book.pages.isEmpty,
              book.schema_version == "kxzd-collection-manifest/1.0",
              coverage.schema_version == "kxzd-label-coverage/1.0" else { throw LibraryError("分集格式不兼容。") }
        var last = 0
        _ = try DatasetService.makeCollection(volume, folder: tx.root, entries: book.pages,
                                              omitted: coverage.pages, lastPage: &last)
        let paths = Dictionary(uniqueKeysWithValues: manifest.files.map { ($0.path, $0.sha256) })
        let omitted = Set(coverage.pages.map(\.page))
        var rows: [[Any]] = [], labels: [[Any]] = []
        for page in book.pages {
            try Task.checkCancellation()
            if page.image_status == "available" {
                guard let scan = page.image, paths[prefix + scan.path] == scan.sha256 else {
                    throw LibraryError("第 \(page.page) 页原图与清单不符。")
                }
            }
            let path = prefix + "labels/annotations/" + page.page_id + ".json"
            if paths[path] == nil && omitted.contains(page.page) { continue }
            guard paths[path] != nil else { throw LibraryError("缺少标注：\(path)") }
            let doc = try decoder.decode(SearchSource.Annotation.self, from: bytes(path))
            guard doc.schema_version == "kangxi-page-annotation/2.0", doc.view_id == "original-scan",
                  doc.page_id == page.page_id, doc.source.source_page == page.page else {
                throw LibraryError("标注版本或页码不匹配：\(path)")
            }
            let title = doc.layout_detection?.fish_tail_column?.source_register
            if !SearchText.compact(doc.transcription).isEmpty {
                rows.append([page.page, doc.transcription, title as Any? ?? NSNull()])
            }
            if let title, !title.isEmpty { labels.append([page.page, title]) }
        }
        let files = [".kxzd-reader/\(name).json", ".kxzd-reader/\(name).registers.json"]
        for (path, list) in zip(files, [rows, labels]) {
            try JSONSerialization.data(withJSONObject: list).write(to: tx.staged(path, create: true), options: .atomic)
        }
        return files
    }
}
