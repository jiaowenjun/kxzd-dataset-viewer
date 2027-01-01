import CoreFoundation
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO

nonisolated struct LoadedPage: Sendable {
    let id = UUID()
    let image: CGImage?
    let document: PageDocument?
    let imageError: String?
    var prepared: PreparedPage?
    var annotations: ScanAnnotations? { document?.annotations }
    var bodyFrame: CGRect? { annotations?.bodyFrame }
}

extension DatasetService {
    /// 同页的原图和标注并行读取，任一来源可用就允许阅读。
    @concurrent
    static func loadPage(page number: Int, in dataset: LocalDataset, prepareText: Bool = false) async throws -> LoadedPage? {
        let finish = ReaderMetrics.begin("LoadPage")
        defer { finish() }
        try Task.checkCancellation()
        #if DEBUG
        if ReaderSample.active && dataset.root == ReaderSample.root { return ReaderSample.page(number) }
        #endif
        guard let page = dataset.page(number) else { throw ScanError.unknownPage }
        try await withAccess(to: dataset.root) { try checkReadable(dataset.root) }
        let scan: URL?, label: URL?
        if let online = dataset.online {
            (scan, label) = try await online.pageFiles(page.entry, in: page.folder, local: dataset.root)
        } else {
            scan = page.entry.image.flatMap { relativeFile($0.path, in: page.folder) }
            label = page.folder.appending(path: "labels/annotations/\(page.entry.page_id).json")
        }
        async let document = loadDocument(
            at: label, root: dataset.root, page: number, pageID: page.entry.page_id, scan: page.entry.image
        )
        var image: CGImage?
        var failure: Error?
        do {
            if dataset.online != nil, scan == nil, let filename = page.entry.image?.path {
                throw ScanError.unreadable(filename)
            }
            image = try await loadImage(page.entry, at: scan, root: dataset.root)
        } catch {
            failure = error
        }
        let doc = await document
        try Task.checkCancellation()
        if image == nil && doc?.layout == nil && doc?.transcript == nil {
            if let failure {
                if dataset.online == nil,
                   await withAccess(to: dataset.root, { !FileManager.default.isReadableFile(atPath: dataset.root.path) }) {
                    throw LibraryError("数据集目录暂不可用。请接回磁盘后重试，或按 ⌘O 重新授权。")
                }
                throw failure
            }
            return nil
        }
        var result = LoadedPage(image: image, document: doc, imageError: failure?.localizedDescription)
        if prepareText, let doc {
            result.prepared = try await PreparedPage.prepare(doc, root: dataset.fontRoot)
        }
        return result
    }

    private static func loadImage(
        _ entry: CollectionManifest.Page, at url: URL?, root: URL
    ) async throws -> CGImage? {
        guard entry.image_status == "available", let scan = entry.image else { return nil }
        guard let url else { throw ScanError.invalidPath }
        let data: Data = try await withAccess(to: root) {
            do {
                return try Data(contentsOf: url)
            } catch {
                throw ScanError.unreadable(url.lastPathComponent)
            }
        }
        try Task.checkCancellation()
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard digest == scan.sha256.lowercased() else { throw ScanError.mismatch }

        // 在后台完成像素解码，避免首次绘制时阻塞窗口。
        try Task.checkCancellation()
        let options = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateImageAtIndex(source, 0, options) else {
            throw ScanError.invalidImage
        }
        guard image.width == scan.width, image.height == scan.height else { throw ScanError.mismatch }
        try Task.checkCancellation()
        return image
    }

    // 清单已核对页码。标注与原图并行加载，两者就绪后由同一个翻页请求交付。
    private static func loadDocument(
        at url: URL?, root: URL, page: Int, pageID: String, scan: CollectionManifest.Page.Scan?
    ) async -> PageDocument? {
        guard let url, !Task.isCancelled else { return nil }
        let data = await withAccess(to: root) { try? Data(contentsOf: url) }
        guard let data, !Task.isCancelled else { return nil }
        return AnnotationDecoder.decodePage(data, page: page, pageID: pageID, scan: scan)
    }
}

private nonisolated enum ScanError: LocalizedError {
    case unknownPage
    case invalidPath
    case unreadable(String)
    case mismatch
    case invalidImage

    var errorDescription: String? {
        switch self {
        case .unknownPage:
            return "分集清单中没有这个页码。"
        case .invalidPath:
            return "分集清单中的原图路径无效。"
        case .unreadable(let filename):
            return "无法读取「\(filename)」。请检查文件是否存在、磁盘是否已连接。"
        case .mismatch:
            return "扫描图与分集清单不一致，请检查数据集版本或重新下载该图。"
        case .invalidImage:
            return "无法解码扫描图，请检查图片文件是否完整。"
        }
    }
}
