import CoreFoundation
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO

nonisolated struct LoadedScan {
    let image: CGImage
    let bodyFrame: CGRect?
}

extension DatasetService {
    /// 只解码选中页。没有登记原图时返回 nil，读盘和校验失败则保留具体原因。
    @concurrent
    static func loadScan(page number: Int, in dataset: LocalDataset) async throws -> LoadedScan? {
        try Task.checkCancellation()
        guard let page = dataset.page(number) else { throw ScanError.unknownPage }
        guard page.entry.image_status == "available", let scan = page.entry.image else { return nil }
        guard let url = relativeFile(scan.path, in: page.folder) else { throw ScanError.invalidPath }

        let data: Data = try await withAccess(to: dataset.root) {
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
        let frame: CGRect? = await withAccess(to: dataset.root) {
            let url = page.folder.appending(path: "labels/annotations/\(page.entry.page_id).json")
            guard let data = try? Data(contentsOf: url) else { return nil }
            return bodyFrame(in: data, pageID: page.entry.page_id, scan: scan)
        }
        return LoadedScan(image: image, bodyFrame: frame)
    }

    // 标注是可选数据。只使用与本次已校验原图匹配的像素坐标，失败时仍可查看整页。
    nonisolated static func bodyFrame(
        in data: Data, pageID: String, scan: CollectionManifest.Page.Scan
    ) -> CGRect? {
        struct Annotation: Decodable {
            struct Frame: Decodable {
                let coordinate_space: String
                let bbox_xyxy: [CGFloat]
            }
            let page_id: String
            let image: CollectionManifest.Page.Scan
            let frame_annotation: Frame
        }
        guard let label = try? JSONDecoder().decode(Annotation.self, from: data),
              label.page_id == pageID, label.image.width == scan.width, label.image.height == scan.height,
              label.image.sha256.lowercased() == scan.sha256.lowercased(),
              label.frame_annotation.coordinate_space == "original-image-pixels" else { return nil }
        let box = label.frame_annotation.bbox_xyxy
        guard box.count == 4, box[0] >= 0, box[1] >= 0,
              box[2] <= CGFloat(scan.width), box[3] <= CGFloat(scan.height),
              box[2] - box[0] >= CGFloat(scan.width) / 8,
              box[3] - box[1] >= CGFloat(scan.height) / 8 else { return nil }
        return CGRect(x: box[0], y: box[1], width: box[2] - box[0], height: box[3] - box[1])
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
