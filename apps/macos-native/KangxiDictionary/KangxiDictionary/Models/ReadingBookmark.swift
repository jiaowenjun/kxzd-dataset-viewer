import CryptoKit
import Foundation

/// 联网补缺与本地书共用目录。离开本地页时，各窗口分别保留自己的页码与视口。
nonisolated struct OfflineReadingProgress {
    private var last: ReadingBookmark?

    static func bookmarkRoot(for position: ReadingPosition, local: LocalDataset?) -> URL? {
        // 纯在线阅读沿用自己的缓存目录，补出的分集不能覆盖本地目录的书签。
        if let local, local.page(position.page) == nil { return nil }
        return position.dataset.root
    }

    mutating func remember(_ position: ReadingPosition, settings: ScanSettings, local: LocalDataset?) {
        guard let local, case .loaded = position.scan, position.dataset.root == local.root,
              local.page(position.page) != nil else { return }
        last = ReadingBookmark(page: position.page, settings: settings)
    }

    func restore(in dataset: LocalDataset, current: ReadingBookmark) -> ReadingBookmark? {
        if dataset.page(current.page) != nil { return current }
        guard let last, dataset.page(last.page) != nil else { return nil }
        return last
    }
}

/// 每个本地目录单独记忆阅读进度。只存页码和显示参数，不存路径或目录访问权限。
nonisolated struct ReadingBookmark: Codable, Equatable {
    let page: Int
    let settings: ScanSettings

    static func key(for root: URL) -> String {
        let path = root.standardizedFileURL.path
        let digest = SHA256.hash(data: Data(path.utf8))
        return "reading.v1." + Data(digest).base64EncodedString()
    }

    static func decode(_ data: Data) -> Self? {
        guard let value = try? JSONDecoder().decode(Self.self, from: data),
              value.page > 0, value.settings.isValid else { return nil }
        return value
    }

    static func load(for dataset: LocalDataset) -> Self? {
        guard let data = UserDefaults.standard.data(forKey: key(for: dataset.root)),
              let value = decode(data), dataset.page(value.page) != nil else { return nil }
        return value
    }

    func save(for root: URL) {
        guard !ReaderSample.active else { return }
        guard let data = try? JSONEncoder().encode(self) else { return }
        UserDefaults.standard.set(data, forKey: Self.key(for: root))
    }
}
