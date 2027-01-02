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
    let blankPages: Set<Int>

    var contentsRoots: [ContentsNode] {
        let numbers = pages.map(\.page)
        var roots = ContentsNode.frontMatter(pages: numbers)
        if let start = numbers.first(where: { $0 >= ContentsNode.firstDictionaryPage }) {
            roots.append(ContentsNode(level: .collection, title: volume.name, page: start))
        }
        return roots
    }
}

nonisolated struct LocalDataset: Identifiable, Sendable {
    let id = UUID()
    let root: URL
    let collections: [LocalCollection]
    let skipped: [String]
    var online: OnlineResources?
    var remoteFontRoot: URL?
    var fontRoot: URL { remoteFontRoot ?? root }

    // 清单已按书序校验、去除空白页。下标同时用于翻页和定位实际分集。
    let pageNumbers: [Int]
    private typealias PageLocation = (index: Int, collection: Int, entry: Int)
    private let locations: [Int: PageLocation]

    init(root: URL, collections: [LocalCollection], skipped: [String]) {
        self.root = root
        self.collections = collections
        self.skipped = skipped
        var numbers: [Int] = []
        var locations: [Int: PageLocation] = [:]
        for (i, collection) in collections.enumerated() {
            for (j, entry) in collection.pages.enumerated() {
                locations[entry.page] = (numbers.count, i, j)
                numbers.append(entry.page)
            }
        }
        pageNumbers = numbers
        self.locations = locations
    }

    func neighbor(of number: Int, toward direction: PageTurn) -> Int? {
        guard let location = locations[number] else { return nil }
        let index = location.index + direction.rawValue
        return pageNumbers.indices.contains(index) ? pageNumbers[index] : nil
    }

    /// 按原书页码找实际分集。目录标题和磁盘上的分集名不一定相同。
    func page(_ number: Int) -> (folder: URL, entry: CollectionManifest.Page)? {
        guard let location = locations[number] else { return nil }
        let collection = collections[location.collection]
        return (collection.folder, collection.pages[location.entry])
    }
}
