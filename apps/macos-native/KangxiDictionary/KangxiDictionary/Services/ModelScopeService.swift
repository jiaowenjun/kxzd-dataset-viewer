import CryptoKit
import Foundation
import Darwin

/// 数据版本由发布卡片指定。拿到提交号后，清单的每一页和每个文件均固定到该提交。
nonisolated enum ModelScopeService {
    private struct Response: Decodable {
        let Data: Tree
        struct Tree: Decodable { let Files: [Entry]; let TotalCount: Int }
        struct Entry: Decodable {
            let Path, `Type`, Sha256, Revision: String
            let Size: Int64
        }
    }

    static func cardVersion(_ text: String) throws -> String {
        let prefix = "数据版本 ["
        for line in text.components(separatedBy: .newlines) {
            let row = line.trimmingCharacters(in: .whitespaces)
            guard row.hasPrefix(prefix), let end = row.firstIndex(of: "]") else { continue }
            let version = String(row[..<end].dropFirst(prefix.count))
            if DataVersion(version) != nil,
               row[end...].hasPrefix("](https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/\(version))") {
                return version
            }
        }
        throw LibraryError("未找到受支持的数据发布版本。")
    }

    private static func metadata(_ address: String, limit: Int, session: URLSession) async throws -> Data {
        guard let url = URL(string: address) else { throw URLError(.badURL) }
        let (data, response) = try await session.data(for: URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData,
                                                                    timeoutInterval: 45))
        guard (response as? HTTPURLResponse)?.statusCode == 200, response.url?.scheme == "https",
              data.count <= limit else { throw LibraryError("无法取得有效的 ModelScope 发布信息。") }
        return data
    }

    static func latest(comparedTo current: DownloadManifest, minimum: DataVersion?,
                       session: URLSession = .shared) async throws -> DownloadManifest {
        func tree(_ rev: String, _ page: Int, recursive: Bool) async throws -> Response.Tree {
            let base = "https://www.modelscope.cn/api/v1/datasets/248024/repo/tree"
            let url = "\(base)?Revision=\(rev)&Root=&Recursive=\(recursive)&PageNumber=\(page)&PageSize=3000"
            let data = try await metadata(url, limit: 12 << 20, session: session)
            return try JSONDecoder().decode(Response.self, from: data).Data
        }
        let first = try await tree("master", 1, recursive: false)
        guard let card = first.Files.first(where: { $0.Path == "README.md" && $0.Type == "blob" }),
              DownloadManifest.hex(card.Revision, length: 40) else { throw LibraryError("数据发布卡片不可用。") }
        let base = DownloadManifest.repository + card.Revision
        let body = try await metadata(base + "/README.md", limit: 512 << 10, session: session)
        guard body.count == card.Size, let text = String(data: body, encoding: .utf8),
              SHA256.hash(data: body).map({ String(format: "%02x", $0) }).joined() == card.Sha256 else {
            throw LibraryError("数据发布卡片校验失败。")
        }
        let version = try cardVersion(text)
        if let minimum, let next = DataVersion(version), next < minimum {
            throw LibraryError("本地数据版本较新，已保留本地数据。")
        }
        if card.Revision == current.revision, version == current.version { return current }
        var page = 1, read = 0
        var total: Int?
        var files: [RemoteAsset] = []
        repeat {
            let listing = try await tree(card.Revision, page, recursive: true)
            read += listing.Files.count
            guard !listing.Files.isEmpty, listing.TotalCount <= 100_000, read <= listing.TotalCount,
                  total == nil || listing.TotalCount == total else { throw LibraryError("远程清单分页异常。") }
            total = listing.TotalCount
            for row in listing.Files where row.Type == "blob" && row.Path != "data/README.md" &&
                (row.Path.hasPrefix("data/") || row.Path.hasPrefix("fonts/")) {
                files.append(RemoteAsset(row.Path, row.Size, row.Sha256))
            }
            page += 1
        } while read != total
        let release = try DownloadManifest(version: version, revision: card.Revision, base: base,
                                           files: files.sorted { $0.path < $1.path }).checked()
        let paths = Set(files.map(\.path))
        guard ["fonts/kxzd-wyd-large.ttf", "fonts/kxzd-wyd-small.ttf"].allSatisfy(paths.contains) else {
            throw LibraryError("新版本缺少配套字体。")
        }
        return release
    }
}

nonisolated enum TransferRule {
    enum Action: Equatable { case append, restart, retry, reject }

    static func action(status: Int, range: String?, offset: Int64, size: Int64) -> Action {
        switch status {
        case 200: return .restart
        case 206:
            return range == "bytes \(offset)-\(size - 1)/\(size)" ? .append : .reject
        case 408, 429, 500...599: return .retry
        default: return .reject
        }
    }

    static func retryDelay(_ value: String?, attempt: Int) throws -> TimeInterval {
        let backoff = Double(1 << min(4, max(0, attempt)))
        var after = 0.0
        if let value {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "EEE, dd MMM yyyy HH:mm:ss zzz"
            after = Double(value) ?? formatter.date(from: value)?.timeIntervalSinceNow ?? 0
        }
        guard after.isFinite, after <= 86400 else { throw LibraryError("服务器要求等待超过一天，请稍后重试。") }
        return max(after, backoff * Double.random(in: 1...1.25))
    }

    struct Rate {
        var start = Date()
        var received: Int64 = 0
        var fast = false
        var slow: TimeInterval = 0
        mutating func stalled(_ bytes: Int, now: Date) -> Bool {
            received += Int64(bytes)
            let elapsed = now.timeIntervalSince(start)
            guard elapsed >= 10 else { return false }
            let speed = Double(received) / elapsed
            if speed >= 16 * 1024 { fast = true }
            slow = fast && speed <= 3072 ? slow + elapsed : 0
            received = 0
            start = now
            return slow >= 60
        }
    }
}

nonisolated struct AssetProgress: Sendable {
    let path: String
    let bytes: Int64
    let size: Int64
    var status: String = ""
    var received: Int64 = 0
}

/// 一个文件一次请求对应一个委托，多个请求复用会话。串行回调按顺序写盘。
private nonisolated final class AssetWriter: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    struct Retry: Error { let after: String? }
    let file: RemoteAsset
    let handle: FileHandle
    let progress: @Sendable (AssetProgress) -> Void
    var continuation: CheckedContinuation<Bool, Error>?
    var bytes: Int64
    var rate = TransferRule.Rate()
    var failure: Error?
    var restarted = false
    var last = Date.distantPast
    var pending: Int64 = 0

    init(file: RemoteAsset, handle: FileHandle, offset: Int64, progress: @escaping @Sendable (AssetProgress) -> Void) {
        self.file = file
        self.handle = handle
        self.bytes = offset
        self.progress = progress
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        do {
            guard let http = response as? HTTPURLResponse, response.url?.scheme == "https" else {
                throw LibraryError("文件响应无效。")
            }
            switch TransferRule.action(status: http.statusCode, range: http.value(forHTTPHeaderField: "Content-Range"),
                                       offset: bytes, size: file.size) {
            case .append: break
            case .restart:
                restarted = bytes > 0
                try handle.truncate(atOffset: 0)
                bytes = 0
            case .retry: throw Retry(after: http.value(forHTTPHeaderField: "Retry-After"))
            case .reject: throw LibraryError("服务器响应或续传范围无效（HTTP \(http.statusCode)）。")
            }
            try handle.seek(toOffset: UInt64(bytes))
            rate = .init()
            completionHandler(.allow)
        } catch {
            failure = error
            completionHandler(.cancel)
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard failure == nil else { return }
        do {
            guard bytes + Int64(data.count) <= file.size else { throw LibraryError("文件超过清单大小。") }
            try handle.write(contentsOf: data)
            bytes += Int64(data.count)
            pending += Int64(data.count)
            let now = Date()
            if now.timeIntervalSince(last) > 0.15 || bytes == file.size {
                progress(AssetProgress(path: file.path, bytes: bytes, size: file.size, received: pending))
                last = now
                pending = 0
            }
            if rate.stalled(data.count, now: now) { throw Retry(after: nil) }
        } catch { failure = error; dataTask.cancel() }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        defer { continuation = nil }
        if let failure { continuation?.resume(throwing: failure) }
        else if error != nil || bytes != file.size { continuation?.resume(throwing: Retry(after: nil)) }
        else { continuation?.resume(returning: restarted) }
    }
}

nonisolated struct AssetTransfer: Sendable {
    enum Result { case reused, new, resumed, restarted }
    let base: String
    var session: URLSession = .shared
    var progress: @Sendable (AssetProgress) -> Void = { _ in }

    func fetch(_ file: RemoteAsset, to url: URL, partial: URL? = nil) async throws -> Result {
        if try file.verified(url) { return .reused }
        guard let root = URL(string: base), root.scheme == "https" else { throw URLError(.badURL) }
        let part = partial ?? url.appendingPathExtension("part")
        let manager = FileManager.default
        if !manager.fileExists(atPath: part.path) {
            try Data().write(to: part, options: .withoutOverwriting)
        }
        let attrs = try manager.attributesOfItem(atPath: part.path)
        guard attrs[.type] as? FileAttributeType == .typeRegular, attrs[.referenceCount] as? Int == 1 else {
            throw LibraryError("断点文件异常。")
        }
        var tries = 0, highWater = (attrs[.size] as? Int64) ?? 0
        let started = highWater
        var restarted = false
        while true {
            try Task.checkCancellation()
            let offset = (try manager.attributesOfItem(atPath: part.path)[.size] as? Int64) ?? 0
            if offset >= file.size {
                if try file.verified(part) {
                    try Task.checkCancellation()
                    guard rename(part.path, url.path) == 0 else { throw LibraryError("无法保存已校验的文件。") }
                    return restarted ? .restarted : started > 0 ? .resumed : .new
                }
                try Data().write(to: part, options: .atomic)
                if restarted || started == 0 { throw LibraryError("摘要校验失败：\(file.path)") }
                restarted = true
                continue
            }
            var request = URLRequest(url: root.appending(path: file.path), cachePolicy: .reloadIgnoringLocalCacheData,
                                     timeoutInterval: 30)
            request.setValue("identity", forHTTPHeaderField: "Accept-Encoding")
            if offset > 0 { request.setValue("bytes=\(offset)-", forHTTPHeaderField: "Range") }
            do {
                let handle = try FileHandle(forWritingTo: part)
                defer { try? handle.close() }
                let writer = AssetWriter(file: file, handle: handle, offset: offset, progress: progress)
                let task = session.dataTask(with: request)
                task.delegate = writer
                let reset = try await withTaskCancellationHandler {
                    try await withCheckedThrowingContinuation { (c: CheckedContinuation<Bool, Error>) in
                        writer.continuation = c
                        task.resume()
                    }
                } onCancel: { task.cancel() }
                restarted = restarted || reset
            } catch let retry as AssetWriter.Retry {
                try Task.checkCancellation()
                let size = (try manager.attributesOfItem(atPath: part.path)[.size] as? Int64) ?? 0
                if size >= highWater + 256 * 1024 { highWater = size; tries = 0 }
                guard tries < 5 else { throw LibraryError("多次重试失败，已保留断点：\(file.path)") }
                let delay = try TransferRule.retryDelay(retry.after, attempt: tries)
                tries += 1
                progress(AssetProgress(path: file.path, bytes: size, size: file.size,
                                       status: "等待 \(Int(ceil(delay))) 秒后重试（\(tries)/5）"))
                try await Task.sleep(for: .seconds(delay))
            }
        }
    }
}
