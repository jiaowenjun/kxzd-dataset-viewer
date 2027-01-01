import Foundation

/// 对应数据集根目录下的 data/catalog.json。
nonisolated struct DatasetCatalog: Decodable, Sendable {
    let schema_version: String
    let collections: [Volume]
}

nonisolated struct Volume: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let order: Int
    let manifest: String
}

nonisolated struct CollectionManifest: Decodable, Sendable {
    struct Page: Decodable, Sendable {
        struct Scan: Decodable, Sendable {
            let path: String
            let width: Int
            let height: Int
            let sha256: String
        }

        let page: Int
        let page_id: String
        let image_status: String
        let image: Scan?
    }

    let schema_version: String
    let collection_id: String
    let collection_name: String
    let pages: [Page]
}

/// 一个分集包可以包含多个目录分支，例如「補遺」包也收录了「備考」。
nonisolated struct LocalCollection: Sendable {
    let volume: Volume
    let folder: URL
    let pages: [CollectionManifest.Page]
    let withoutAnnotation: Set<Int>
}

nonisolated struct LocalDataset: Identifiable, Sendable {
    let id = UUID()
    let root: URL
    let collections: [LocalCollection]
    let skipped: [String]

    /// 按原书页码找实际分集。目录标题和磁盘上的分集名不一定相同。
    func page(_ number: Int) -> (folder: URL, entry: CollectionManifest.Page)? {
        guard let collection = collections.first(where: { ($0.pages.last?.page ?? 0) >= number }),
              let entry = collection.pages.first(where: { $0.page == number }) else { return nil }
        return (collection.folder, entry)
    }
}
