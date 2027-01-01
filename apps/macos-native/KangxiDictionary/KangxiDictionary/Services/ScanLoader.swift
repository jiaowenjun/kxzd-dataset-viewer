import CoreFoundation
import CoreGraphics
import CryptoKit
import Foundation
import ImageIO

extension DatasetService {
    /// 只解码选中页。没有登记原图时返回 nil，读盘和校验失败则保留具体原因。
    @concurrent
    static func loadScan(page number: Int, in dataset: LocalDataset) async throws -> CGImage? {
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
        return image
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
