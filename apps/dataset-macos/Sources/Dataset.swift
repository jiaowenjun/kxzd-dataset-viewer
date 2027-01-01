import Foundation
import ImageIO
import CryptoKit

struct ReaderError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private struct Catalog: Decodable {
    struct Volume: Decodable { let name, manifest: String }
    let schema_version: String
    let collections: [Volume]
}

struct ImageInfo: Decodable {
    let path, sha256: String
    let width, height: Int
}

private struct Manifest: Decodable {
    struct Entry: Decodable {
        let page: Int
        let page_id: String
        let image: ImageInfo?
    }
    let schema_version, collection_name: String
    let pages: [Entry]
}

private struct Coverage: Decodable {
    struct Status: Decodable { let page: Int; let status: String }
    let schema_version: String
    let pages: [Status]
}

struct PageRef {
    let number: Int
    let volume: String
    let annotation: URL
    let scan: URL?
    let image: ImageInfo?
    var id: String { String(format: "kwyd-%05d", number) }
}

struct Dataset {
    struct Volume: Identifiable {
        let id: String
        let first, last: Int
    }

    let root: URL
    let pages: [PageRef]
    let volumes: [Volume]
    let fonts: BookFonts
    let skipped: [String]
    var online: OnlineSource? = nil

    private static func read<T: Decodable>(_ type: T.Type, _ url: URL) throws -> T {
        do {
            return try JSONDecoder().decode(T.self, from: Data(contentsOf: url))
        } catch {
            throw ReaderError("无法读取 \(url.lastPathComponent)，请检查数据集目录和文件格式。")
        }
    }

    private static func relative(_ path: String, in directory: URL) throws -> URL {
        guard !path.contains("\\"),
              path.split(separator: "/", omittingEmptySubsequences: false)
                .allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." }) else {
            throw ReaderError("清单路径无效")
        }
        return directory.appendingPathComponent(path)
    }

    static func open(_ root: URL) throws -> Dataset {
        guard !FileManager.default.fileExists(atPath: root.appendingPathComponent(".kxzd-switch.json").path) else {
            throw ReaderError("数据集版本正在切换，请在下载完成后重新读取。")
        }
        struct Installation: Decodable { let completed: [String] }
        let record = root.appendingPathComponent(".kxzd-modelscope.json")
        var available: Set<String>?
        if FileManager.default.fileExists(atPath: record.path) {
            let installation = try read(Installation.self, record)
            guard installation.completed.contains("字体") else { throw ReaderError("数据集字体尚未下载完成。") }
            available = Set(installation.completed)
        }
        let data = root.appendingPathComponent("data")
        let catalog = try read(Catalog.self, data.appendingPathComponent("catalog.json"))
        guard catalog.schema_version == "kxzd-collection-catalog/1.0" else {
            throw ReaderError("总目录格式不受支持，请选择包含 data 和 fonts 的数据集根目录。")
        }
        var pages = [PageRef]()
        var volumes = [Volume]()
        var skipped = [String]()
        for volume in catalog.collections {
            try Task.checkCancellation()
            let url = try relative(volume.manifest, in: data)
            // 允许只安装部分分集。目录存在时必须检查清单和空白页记录。
            guard available?.contains(volume.name) != false, FileManager.default.fileExists(atPath: url.path) else {
                skipped.append(volume.name)
                continue
            }
            let base = url.deletingLastPathComponent()
            let manifest = try read(Manifest.self, url)
            let coverage = try read(Coverage.self, base.appendingPathComponent("labels/coverage.json"))
            guard manifest.schema_version == "kxzd-collection-manifest/1.0",
                  manifest.collection_name == volume.name,
                  coverage.schema_version == "kxzd-label-coverage/1.0" else {
                throw ReaderError("\(volume.name) 的分集清单或覆盖表与目录不符。")
            }
            let blank = Set(coverage.pages.filter { $0.status == "blank" }.map(\.page))
            let start = pages.count
            for entry in manifest.pages where entry.page >= 310 && !blank.contains(entry.page) {
                guard entry.page > (pages.last?.number ?? 0),
                      entry.page_id == String(format: "kwyd-%05d", entry.page) else {
                    throw ReaderError("\(volume.name) 页码或标识无效。")
                }
                let annotation = base.appendingPathComponent("labels/annotations/\(entry.page_id).json")
                let scan = try entry.image.map { try relative($0.path, in: base) }
                pages.append(PageRef(number: entry.page, volume: volume.name,
                                     annotation: annotation, scan: scan, image: entry.image))
            }
            if start < pages.count {
                volumes.append(Volume(id: volume.name, first: pages[start].number,
                                      last: pages[pages.count - 1].number))
            }
        }
        guard !pages.isEmpty else { throw ReaderError("没有找到可阅读的本地分集。") }
        return Dataset(root: root, pages: pages, volumes: volumes,
                       fonts: BookFonts(root: root), skipped: skipped)
    }

    func index(of number: Int) -> Int? {
        pages.firstIndex { $0.number == number }
    }
}

final class LoadedPage {
    let ref: PageRef
    let scan: CGImage?
    let document: Document?
    let scanError: String?
    let annotationError: String?
    let fonts: BookFonts

    init(_ ref: PageRef, fonts: BookFonts) throws {
        self.ref = ref
        self.fonts = fonts
        try Task.checkCancellation()
        do {
            scan = try Self.image(ref)
            scanError = nil
        } catch {
            scan = nil
            scanError = (error as? ReaderError)?.message ?? "无法读取原图，请检查本地文件。"
        }
        try Task.checkCancellation()
        do {
            let data = try Data(contentsOf: ref.annotation)
            let raw = try JSONDecoder().decode(Annotation.self, from: data)
            document = try Document(raw, for: ref)
            annotationError = nil
        } catch {
            document = nil
            annotationError = (error as? ReaderError)?.message ?? "未找到可用的本页标注。"
        }
    }

    private static func image(_ ref: PageRef) throws -> CGImage {
        guard let url = ref.scan, let expected = ref.image else { throw ReaderError("清单未收录本页原图。") }
        let bytes = try Data(contentsOf: url)
        let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
        guard digest == expected.sha256 else { throw ReaderError("扫描图校验失败，请检查数据版本。") }
        guard let source = CGImageSourceCreateWithData(bytes as CFData, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
              properties[kCGImagePropertyPixelWidth] as? Int == expected.width,
              properties[kCGImagePropertyPixelHeight] as? Int == expected.height,
              let image = CGImageSourceCreateImageAtIndex(source, 0,
                  [kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else {
            throw ReaderError("扫描图尺寸或格式不符。")
        }
        return image
    }
}
