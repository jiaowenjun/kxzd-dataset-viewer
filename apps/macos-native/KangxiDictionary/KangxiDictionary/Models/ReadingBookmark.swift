import CryptoKit
import Foundation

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
