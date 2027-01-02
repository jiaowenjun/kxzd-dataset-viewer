import Foundation

/// 目录仅供系统选择器定位。路径本身不授予沙盒访问权限。
nonisolated struct TauriMigration: Codable, Equatable {
    static let key = "reader.pendingTauriMigration.v1"
    let schema: Int
    let datasetDir: String?
    let page: Int?
    var zoom: String?

    var scanZoom: ScanZoom {
        switch zoom {
        case "frame": return .frame
        case "actual": return .actual
        default:
            guard let zoom, let ratio = Double(zoom), (0.5...8).contains(ratio) else { return .page }
            return .atRatio(CGFloat(ratio))
        }
    }

    var directory: URL? { datasetDir.map { URL(fileURLWithPath: $0, isDirectory: true) } }

    static func decode(_ data: Data) -> Self? {
        guard data.count <= 16_384,
              let value = try? JSONDecoder().decode(Self.self, from: data),
              value.schema == 1, value.datasetDir != nil || value.page != nil else { return nil }
        if let path = value.datasetDir {
            guard path.hasPrefix("/"), !path.contains("\0"), path != "/",
                  !path.split(separator: "/").contains("..") else { return nil }
        }
        if let page = value.page, !(310...99999).contains(page) { return nil }
        return value
    }

    /// 先保存，再显示授权入口。取消选择、外置盘离线或退出后都可继续。
    static func startup(payload: String? = ProcessInfo.processInfo.environment["KXZD_TAURI_MIGRATION"],
                        defaults: UserDefaults = .standard) -> Self? {
        if let payload, let incoming = decode(Data(payload.utf8)),
           let data = try? JSONEncoder().encode(incoming) {
            defaults.set(data, forKey: key)
            return incoming
        }
        return defaults.data(forKey: key).flatMap(decode)
    }

    func matches(_ root: URL) -> Bool {
        guard let directory else { return true }
        return root.standardizedFileURL.path == directory.standardizedFileURL.path
    }

    enum Destination: Equatable {
        case otherDirectory, folderOnly, read(Int), missing(Int)
    }

    func destination(in dataset: LocalDataset) -> Destination {
        guard matches(dataset.root) else { return .otherDirectory }
        guard let page else { return .folderOnly }
        return dataset.page(page) == nil ? .missing(page) : .read(page)
    }

    func finish(in defaults: UserDefaults = .standard) {
        guard defaults.data(forKey: Self.key).flatMap(Self.decode) == self else { return }
        defaults.removeObject(forKey: Self.key)
    }
}
