import CryptoKit
import Foundation

nonisolated struct LibraryError: LocalizedError, Sendable {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

nonisolated struct DataVersion: Comparable, Sendable {
    let parts: [UInt32]

    init?(_ text: String) {
        guard text.first == "v" else { return nil }
        let values = text.dropFirst().split(separator: ".", omittingEmptySubsequences: false)
        let numbers = values.compactMap { UInt32($0) }
        guard numbers.count == 3, numbers.map(String.init).joined(separator: ".") == text.dropFirst() else { return nil }
        parts = numbers
    }

    static func < (lhs: Self, rhs: Self) -> Bool { lhs.parts.lexicographicallyPrecedes(rhs.parts) }
}

/// 桌面版的内嵌清单用三元组，安装后的清单写成具名对象。
nonisolated struct RemoteAsset: Codable, Sendable, Hashable {
    let path: String
    let size: Int64
    let sha256: String

    init(_ path: String, _ size: Int64, _ digest: String) {
        self.path = path
        self.size = size
        sha256 = digest
    }

    enum CodingKeys: CodingKey { case path, size, sha256 }

    init(from decoder: Decoder) throws {
        if var row = try? decoder.unkeyedContainer() {
            try self.init(row.decode(String.self), row.decode(Int64.self), row.decode(String.self))
            guard row.isAtEnd else { throw LibraryError("清单文件条目无效。") }
        } else {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            try self.init(c.decode(String.self, forKey: .path), c.decode(Int64.self, forKey: .size),
                          c.decode(String.self, forKey: .sha256))
        }
    }

    var group: String {
        if path == DownloadManifest.catalog { return "" }
        if path.hasPrefix("fonts/") { return DownloadManifest.font }
        return String(path.split(separator: "/").dropFirst().first ?? "")
    }

    func verified(_ url: URL) throws -> Bool {
        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              attrs[.type] as? FileAttributeType == .typeRegular, attrs[.size] as? Int64 == size else { return false }
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hash = SHA256()
        while let data = try handle.read(upToCount: 1024 * 1024), !data.isEmpty {
            try Task.checkCancellation()
            hash.update(data: data)
        }
        return hash.finalize().map { String(format: "%02x", $0) }.joined() == sha256
    }
}

nonisolated struct DownloadManifest: Codable, Sendable {
    static let font = "字体"
    static let names = ["子集", "丑集", "寅集", "卯集", "辰集", "巳集", "午集", "未集",
                        "申集", "酉集", "戌集", "亥集", "補遺"]
    static let catalog = "data/catalog.json"
    static let repository = "https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr/resolve/"
    let version: String
    let revision: String
    let base: String
    let files: [RemoteAsset]

    static func hex(_ text: String, length: Int) -> Bool {
        text.utf8.count == length && text.utf8.allSatisfy { (48...57).contains($0) || (97...102).contains($0) }
    }

    static func allowed(_ path: String) -> Bool {
        let parts = path.components(separatedBy: "/")
        guard parts.allSatisfy({ !$0.isEmpty && !$0.hasPrefix(".") && !$0.contains("\\") && !$0.contains(":")
            && $0.rangeOfCharacter(from: .controlCharacters) == nil && !$0.hasSuffix(".part") }) else { return false }
        return path == catalog || (parts.count == 2 && parts[0] == "fonts") ||
            (parts.count >= 3 && parts[0] == "data" && names.contains(parts[1]))
    }

    func checked() throws -> Self {
        guard DataVersion(version) != nil, Self.hex(revision, length: 40),
              base == Self.repository + revision, (1...100_000).contains(files.count) else {
            throw LibraryError("无法识别 ModelScope 清单版本或来源。")
        }
        var seen = Set<String>()
        for file in files {
            guard Self.allowed(file.path), seen.insert(file.path.lowercased()).inserted,
                  (0...4_294_967_296).contains(file.size), Self.hex(file.sha256, length: 64) else {
                throw LibraryError("文件路径、大小或摘要无效，已停止处理。")
            }
        }
        guard seen.contains(Self.catalog), seen.contains("fonts/sha256sums"),
              Self.names.allSatisfy({ name in
                  ["manifest.json", "labels/coverage.json", "images/metadata.jsonl"].allSatisfy {
                      seen.contains("data/\(name)/\($0)")
                  }
              }) else { throw LibraryError("分集或配套资源不完整。") }
        return self
    }

    func plan(_ names: Set<String>, fonts: Bool = true) -> [RemoteAsset] {
        files.filter { file in
            switch file.group {
            case Self.font: fonts
            case "": !names.isEmpty
            default: names.contains(file.group)
            }
        }
    }

    static func bundled(_ revision: String? = nil) throws -> Self {
        let main = try readBundle("modelscope", type: "json")
        if let revision, revision != main.revision {
            guard hex(revision, length: 40) else { throw LibraryError("安装版本异常。") }
            let legacy = try readBundle(revision, type: "json.gz")
            guard legacy.revision == revision else { throw LibraryError("旧版清单不匹配。") }
            return legacy
        }
        return main
    }

    private static func readBundle(_ name: String, type: String) throws -> Self {
        guard let url = Bundle.main.url(forResource: name, withExtension: type) else {
            throw LibraryError("找不到对应的本地版本清单。请保留原数据并检查应用版本。")
        }
        var bytes = try Data(contentsOf: url)
        if type == "json.gz" { bytes = try legacyData(bytes) }
        return try JSONDecoder().decode(Self.self, from: bytes).checked()
    }

    // 仅解包随应用签名的三份固定 gzip 资源，均无可选头字段。
    static func legacyData(_ bytes: Data) throws -> Data {
        guard bytes.count > 18, bytes.starts(with: [31, 139, 8, 0]) else { throw LibraryError("旧版清单已损坏。") }
        return try (Data(bytes.dropFirst(10).dropLast(8)) as NSData).decompressed(using: .zlib) as Data
    }
}

nonisolated struct InstallRecord: Codable, Sendable {
    var revision: String
    var transaction: String?
    var state: String
    var names: [String]
    var completed: [String]
    var error: String?
    var files = 0
    var total: Int64 = 0
    var finished = 0
    var bytes: Int64 = 0
    var reused = 0
    var resumed = 0
    var restarted = 0

    static let path = ".kxzd-modelscope.json"
    static func manifest(_ revision: String) -> String { ".kxzd-manifest-\(revision).json" }

    static func read(_ root: URL) throws -> Self? {
        let url = try LibraryDisk.file(path, in: root)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let record = try JSONDecoder().decode(Self.self, from: Data(contentsOf: url))
        guard DownloadManifest.hex(record.revision, length: 40),
              record.names.allSatisfy(DownloadManifest.names.contains),
              record.completed.allSatisfy({ $0 == DownloadManifest.font || DownloadManifest.names.contains($0) }) else {
            throw LibraryError("下载记录无法识别，已保留原文件。")
        }
        return record
    }

    func release(at root: URL) throws -> DownloadManifest {
        let url = try LibraryDisk.file(Self.manifest(revision), in: root)
        guard FileManager.default.fileExists(atPath: url.path) else { return try .bundled(revision) }
        let value = try JSONDecoder().decode(DownloadManifest.self, from: Data(contentsOf: url)).checked()
        guard value.revision == revision else { throw LibraryError("当前清单与下载版本不一致。") }
        return value
    }
}
