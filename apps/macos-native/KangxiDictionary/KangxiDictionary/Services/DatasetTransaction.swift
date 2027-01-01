import Darwin
import Foundation

/// 所有写入都以用户专门授予写权限的目录为根。下载记录、暂存区也不能经由符号链接。
nonisolated enum LibraryDisk {
    static func file(_ path: String, in root: URL, create: Bool = false) throws -> URL {
        guard let target = DatasetService.relativeFile(path, in: root) else { throw LibraryError("相对路径无效。") }
        let manager = FileManager.default
        let parts = path.split(separator: "/")
        var current = root
        for (index, component) in parts.enumerated() {
            current.append(path: String(component))
            let parent = index < parts.count - 1
            if let attributes = try? manager.attributesOfItem(atPath: current.path) {
                let kind = attributes[.type] as? FileAttributeType
                guard parent ? kind == .typeDirectory : kind == .typeRegular,
                      parent || (attributes[.referenceCount] as? Int ?? 1) == 1 else {
                    throw LibraryError("请检查文件类型或链接：\(path)")
                }
            } else if parent && create {
                try manager.createDirectory(at: current, withIntermediateDirectories: true)
            } else { break }
        }
        return target
    }

    static func write<T: Encodable>(_ value: T, _ path: String, in root: URL) throws {
        let url = try file(path, in: root, create: true)
        try JSONEncoder().encode(value).write(to: url, options: .atomic)
    }

    static func validateRoot(_ url: URL) throws {
        let manager = FileManager.default
        let values = try url.resourceValues(forKeys: [.isDirectoryKey, .isSymbolicLinkKey])
        guard url.isFileURL, url.path != "/", values.isDirectory == true, values.isSymbolicLink != true,
              manager.isWritableFile(atPath: url.path) else { throw LibraryError("请重新选择可写入的下载文件夹。") }
        let files = try manager.contentsOfDirectory(atPath: url.path)
        guard !files.contains(".git") else { throw LibraryError("Git 仓库仅供阅读。请另选下载目录。") }
        let existing = ["data/catalog.json", "fonts/SHA256SUMS", InstallRecord.path, ".index.json",
                        DatasetTransaction.journal].contains { manager.fileExists(atPath: url.appending(path: $0).path) }
        guard existing || files.allSatisfy({ $0 == ".DS_Store" || $0.hasPrefix(".kxzd") }) else {
            throw LibraryError("请选择空文件夹或已有数据集的根目录。")
        }
    }

    static func lock(_ root: URL) throws -> FileHandle {
        try validateRoot(root)
        let url = try file(".kxzd.lock", in: root)
        let fd = Darwin.open(url.path, O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC, 0o600)
        guard fd >= 0 else { throw LibraryError("下载目录不可写。") }
        let handle = FileHandle(fileDescriptor: fd, closeOnDealloc: true)
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            try? handle.close()
            throw LibraryError("另一个客户端正在使用这个下载目录。")
        }
        return handle
    }

    static func free(_ root: URL) -> Int64? {
        let values = try? FileManager.default.attributesOfFileSystem(forPath: root.path)
        return values?[.systemFreeSize] as? Int64
    }
}

/// 与 Tauri 的 .kxzd-switch.json 共用 [路径, 原来存在] 和事务号。
nonisolated struct DatasetTransaction {
    static let journal = ".kxzd-switch.json"
    let root: URL
    let revision: String
    var stage: String { ".kxzd-update-" + revision + "/" }
    func staged(_ path: String, create: Bool = false) throws -> URL {
        try LibraryDisk.file(stage + "files/" + path, in: root, create: create)
    }

    struct Change: Codable {
        let path: String
        let existed: Bool
        init(_ path: String, _ existed: Bool) { self.path = path; self.existed = existed }
        init(from decoder: Decoder) throws {
            var row = try decoder.unkeyedContainer()
            try self.init(row.decode(String.self), row.decode(Bool.self))
        }
        func encode(to encoder: Encoder) throws {
            var row = encoder.unkeyedContainer()
            try row.encode(path)
            try row.encode(existed)
        }
    }
    struct Journal: Codable {
        let transaction: String?
        let revision: String
        let files: [Change]
    }

    static func allowed(_ path: String) -> Bool {
        DownloadManifest.allowed(path) || DownloadManifest.names.contains {
            path == ".kxzd-reader/\($0).json" || path == ".kxzd-reader/\($0).registers.json"
        }
    }

    // 调用者持有目录锁。写入事务日志后至提交记录之间不响应取消。
    func commit(replacing: [String], removing: [String], record: InstallRecord,
                afterMove: (Int) throws -> Void = { _ in }) throws {
        let manager = FileManager.default
        let paths = replacing + removing
        guard record.revision == revision, record.transaction != nil,
              DownloadManifest.hex(revision, length: 40), Set(paths).count == paths.count,
              !manager.fileExists(atPath: root.appending(path: Self.journal).path),
              !manager.fileExists(atPath: root.appending(path: stage + "backup").path) else {
            throw LibraryError("上次更新尚未恢复或事务不匹配。")
        }
        let changes = try paths.map { name in
            guard Self.allowed(name) else { throw LibraryError("更新路径异常。") }
            let url = try LibraryDisk.file(name, in: root)
            return Change(name, manager.fileExists(atPath: url.path))
        }
        try Task.checkCancellation()
        let log = Journal(transaction: record.transaction, revision: revision, files: changes)
        try LibraryDisk.write(log, Self.journal, in: root)
        do {
            for (i, change) in changes.enumerated() {
                let url = try LibraryDisk.file(change.path, in: root, create: true)
                if change.existed {
                    let old = try LibraryDisk.file(stage + "backup/" + change.path, in: root, create: true)
                    try manager.moveItem(at: url, to: old)
                }
                if i < replacing.count { try manager.moveItem(at: staged(change.path), to: url) }
                try afterMove(i)
            }
            try LibraryDisk.write(record, InstallRecord.path, in: root)
        } catch {
            try Self.recover(root)
            throw error
        }
        try Self.recover(root)
    }

    static func recover(_ root: URL) throws {
        let manager = FileManager.default
        let file = try LibraryDisk.file(journal, in: root)
        guard manager.fileExists(atPath: file.path) else { return }
        let log = try JSONDecoder().decode(Journal.self, from: Data(contentsOf: file))
        guard DownloadManifest.hex(log.revision, length: 40), log.files.allSatisfy({ allowed($0.path) }),
              Set(log.files.map(\.path)).count == log.files.count else { throw LibraryError("更新日志异常，请保留备份。") }
        let tx = Self(root: root, revision: log.revision)
        let record = try InstallRecord.read(root)
        let committed = record?.revision == log.revision && record?.transaction == log.transaction
        for change in log.files.reversed() {
            let backup = try LibraryDisk.file(tx.stage + "backup/" + change.path, in: root)
            let saved = manager.fileExists(atPath: backup.path)
            if committed {
                if saved { try manager.removeItem(at: backup) }
            } else if saved || !change.existed {
                let current = try LibraryDisk.file(change.path, in: root, create: true)
                let staged = try tx.staged(change.path, create: true)
                if manager.fileExists(atPath: current.path), !manager.fileExists(atPath: staged.path) {
                    try manager.moveItem(at: current, to: staged)
                }
                if saved { try manager.moveItem(at: backup, to: current) }
            }
        }
        // 仅删除空的工作目录，不递归删除未知文件。
        for name in ["backup", "files"] {
            let folder = root.appending(path: tx.stage + name)
            for change in log.files {
                var parent = folder.appending(path: change.path).deletingLastPathComponent()
                while parent.path.count > folder.path.count {
                    if rmdir(parent.path) != 0 { break }
                    parent.deleteLastPathComponent()
                }
            }
            _ = rmdir(folder.path)
        }
        _ = rmdir(root.appending(path: tx.stage).path)
        try manager.removeItem(at: file)
    }
}
