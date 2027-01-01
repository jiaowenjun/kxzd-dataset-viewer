import Foundation

nonisolated struct CorrectionService: Sendable {
    static let endpoint = URL(string: ReaderLink.site + "__app/corrections")!
    var session: URLSession = .shared

    struct Collection: Decodable {
        let schemaVersion: String
        let rangeEncoding: String
        let records: [CorrectionRecord]
    }

    static func decode(_ bytes: Data) throws -> [CorrectionRecord] {
        let list = try JSONDecoder().decode(Collection.self, from: bytes)
        guard list.schemaVersion == "kxzd-correction-record/v7", list.rangeEncoding == "utf-16-half-open",
              list.records.allSatisfy({ $0.id?.isEmpty == false && $0.link != nil }),
              Set(list.records.compactMap(\.id)).count == list.records.count else {
            throw LibraryError("勘误记录版本或位置无效。")
        }
        return list.records
    }

    static func request(_ record: CorrectionRecord? = nil) throws -> URLRequest {
        var request = URLRequest(url: endpoint, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        if let record {
            guard record.id == nil, record.link != nil else { throw LibraryError("无法重复提交已发布的记录。") }
            let body = try JSONEncoder().encode(record)
            guard body.count <= 65536 else { throw LibraryError("选文和标记超过 64 KiB，请缩短选区。") }
            request.httpMethod = "POST"
            request.httpBody = body
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        return request
    }

    private final class NoRedirect: NSObject, URLSessionTaskDelegate, Sendable {
        // Xcode 27.3 编译 async 版本的 Objective-C 桥接方法时会崩溃。回调传 nil 同样拒绝重定向。
        func urlSession(
            _ session: URLSession, task: URLSessionTask,
            willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
            completionHandler: @escaping @Sendable (URLRequest?) -> Void
        ) {
            completionHandler(nil)
        }
    }

    @concurrent
    func records() async throws -> [CorrectionRecord] {
        let (data, response) = try await session.data(for: Self.request(), delegate: NoRedirect())
        guard (response as? HTTPURLResponse)?.statusCode == 200 else { throw LibraryError("无法读取线上勘误。") }
        return try Self.decode(data)
    }

    @concurrent
    func submit(_ record: CorrectionRecord) async throws {
        let request = try Self.request(record)
        let response: URLResponse
        do {
            (_, response) = try await session.data(for: request, delegate: NoRedirect())
        } catch let error as URLError where error.code == .notConnectedToInternet {
            throw LibraryError("网络不可用。已保留此窗口中的选文和标记，联网后可重试。")
        } catch let error as URLError where error.code == .timedOut || error.code == .networkConnectionLost {
            throw LibraryError("暂时无法确认提交结果。请先查看公开记录，避免重复提交。")
        }
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw LibraryError("服务器未确认提交。请先检查公开记录，避免重复提交。")
        }
    }
}
