import Foundation
import CryptoKit

/// 联网会话与本地数据分开。只请求应用内固定版本所列的相对路径。
final class OnlineSource {
    struct File: Decodable {
        let path: String
        let bytes: Int
        let digest: String
        init(from decoder: Decoder) throws {
            var row = try decoder.unkeyedContainer()
            path = try row.decode(String.self)
            bytes = try row.decode(Int.self)
            digest = try row.decode(String.self)
        }

        func matches(_ data: Data) -> Bool {
            data.count == bytes && SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined() == digest
        }
    }
    private struct Release: Decodable {
        let revision, base: String
        let files: [File]
    }
    private struct Header: Decodable { let image: ImageInfo }

    private let base: URL
    private let files: [String: File]
    private let root: URL
    private static let session = URLSession(configuration: .ephemeral)
    let local: Dataset?

    init(local: Dataset?, cache: URL = ReaderPaths.cache) throws {
        guard let url = Bundle.main.url(forResource: "modelscope", withExtension: "json") else {
            throw ReaderError("应用缺少在线数据清单。")
        }
        let release = try JSONDecoder().decode(Release.self, from: Data(contentsOf: url))
        guard release.revision.count == 40, release.revision.allSatisfy(\.isHexDigit),
              release.base == "https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr/resolve/\(release.revision)",
              let base = URL(string: release.base) else { throw ReaderError("在线数据版本无效。") }
        self.base = base
        self.local = local
        files = Dictionary(uniqueKeysWithValues: release.files.map { ($0.path, $0) })
        root = cache.appendingPathComponent("online/\(release.revision)")
    }

    func catalog() throws -> Dataset {
        var refs = [Int: PageRef]()
        for path in files.keys where path.contains("/labels/annotations/kwyd-") {
            let pieces = path.split(separator: "/")
            guard pieces.count == 5, let number = Int(pieces[4].dropFirst(5).prefix(5)), number >= 310 else { continue }
            refs[number] = PageRef(number: number, volume: String(pieces[1]), annotation: root.appendingPathComponent(path),
                                   scan: nil, image: nil)
        }
        if let local {
            for page in local.pages { refs[page.number] = page }
        }
        let pages = refs.values.sorted { $0.number < $1.number }
        guard !pages.isEmpty else { throw ReaderError("清单未收录在线书页。") }
        var volumes = [Dataset.Volume]()
        for (name, group) in Dictionary(grouping: pages, by: \.volume) {
            if let first = group.first, let last = group.last {
                volumes.append(.init(id: name, first: first.number, last: last.number))
            }
        }
        let fonts: BookFonts
        if let local, local.fonts.complete { fonts = local.fonts }
        else { fonts = BookFonts(root: root) }
        return Dataset(root: local?.root ?? root, pages: pages, volumes: volumes.sorted { $0.first < $1.first },
                       fonts: fonts, skipped: [], online: self)
    }

    func retrieve(_ path: String) async throws -> URL {
        guard let file = files[path] else { throw ReaderError("该文件未列入在线清单。") }
        let url = root.appendingPathComponent(path)
        if let data = try? Data(contentsOf: url), file.matches(data) { return url }
        let request = URLRequest(url: base.appendingPathComponent(path), timeoutInterval: 30)
        let (data, response) = try await Self.session.data(for: request)
        guard let http = response as? HTTPURLResponse, http.url?.scheme == "https", http.statusCode == 200,
              file.matches(data) else { throw ReaderError("未能获取并验证 \(url.lastPathComponent)，请稍后重试。") }
        try Task.checkCancellation()
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
        return url
    }

    func resolve(_ ref: PageRef) async throws -> PageRef {
        let prefix = "data/\(ref.volume)/"
        let path = prefix + "labels/annotations/\(ref.id).json"
        let fromLocal = ref.annotation != root.appendingPathComponent(path)
        let readLocal = fromLocal && FileManager.default.fileExists(atPath: ref.annotation.path)
        let hasScan = fromLocal && ref.scan.map { FileManager.default.fileExists(atPath: $0.path) } == true
        if readLocal && hasScan { return ref }
        var annotation = ref.annotation
        if !readLocal {
            do { annotation = try await retrieve(path) }
            catch { if !hasScan { throw error } }
        }
        let image: ImageInfo
        if let expected = ref.image {
            image = expected
        } else {
            image = try JSONDecoder().decode(Header.self, from: Data(contentsOf: annotation)).image
        }
        let scanPath = prefix + image.path
        var scan = ref.scan
        // 数据版本不同或扫描图未收录时，仍可查看本页标注。
        if !hasScan, files[scanPath]?.digest == image.sha256 {
            scan = try? await retrieve(scanPath)
        }
        try Task.checkCancellation()
        return PageRef(number: ref.number, volume: ref.volume, annotation: annotation,
                       scan: scan, image: image)
    }

    func fetchFonts() async throws {
        async let large = retrieve("fonts/kxzd-wyd-large.ttf")
        async let small = retrieve("fonts/kxzd-wyd-small.ttf")
        _ = try await (large, small)
    }
}
