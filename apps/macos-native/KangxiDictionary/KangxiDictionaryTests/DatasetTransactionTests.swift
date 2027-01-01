import CryptoKit
import Foundation
import Testing
@testable import KangxiDictionary

struct DatasetTransactionTests {
    private let revision = String(repeating: "c", count: 40)
    private let path = "fonts/kxzd-wyd-small.ttf"

    private func fixture() throws -> URL {
        let root = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        return root
    }

    private func item(_ bytes: Data) -> RemoteAsset {
        RemoteAsset(path, Int64(bytes.count), SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined())
    }

    @Test func existingBytesNeedBothSizeAndDigest() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let url = try LibraryDisk.file(path, in: root, create: true)
        let asset = item(Data("old".utf8))
        try Data("old".utf8).write(to: url)
        #expect(try asset.verified(url))
        try Data("new".utf8).write(to: url)
        #expect(try !asset.verified(url))
        try Data("bad length".utf8).write(to: url)
        #expect(try !asset.verified(url))
    }

    @Test func refusesGitAndUnrelatedFolders() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try LibraryDisk.validateRoot(root)
        try Data().write(to: root.appending(path: "my-file"))
        #expect((try? LibraryDisk.validateRoot(root)) == nil)
        try Data().write(to: root.appending(path: InstallRecord.path))
        try Data().write(to: root.appending(path: ".git"))
        #expect((try? LibraryDisk.validateRoot(root)) == nil)
    }

    @Test func rejectsSymlinkInDestination() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createSymbolicLink(at: root.appending(path: "fonts"), withDestinationURL: root)
        #expect((try? LibraryDisk.file(path, in: root, create: true)) == nil)
    }

    @Test func exclusiveDirectoryLock() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let lock = try LibraryDisk.lock(root)
        #expect((try? LibraryDisk.lock(root)) == nil)
        try lock.close()
        let second = try LibraryDisk.lock(root)
        try second.close()
    }

    @Test func switchesOnlyAfterAllFilesAreReady() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let tx = DatasetTransaction(root: root, revision: revision)
        let url = try LibraryDisk.file(path, in: root, create: true)
        try Data("A".utf8).write(to: url)
        try Data("B".utf8).write(to: tx.staged(path, create: true))
        let record = InstallRecord(revision: revision, transaction: "new", state: "done", names: [], completed: ["字体"])
        try tx.commit(replacing: [path], removing: [], record: record)
        #expect(try Data(contentsOf: url) == Data("B".utf8))
        #expect(try InstallRecord.read(root)?.transaction == "new")
        #expect(!FileManager.default.fileExists(atPath: root.appending(path: DatasetTransaction.journal).path))
    }

    @Test func failedSwitchRestoresReplacedRemovedAndNewFiles() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let tx = DatasetTransaction(root: root, revision: revision)
        let old = InstallRecord(revision: revision, transaction: "old", state: "done", names: [], completed: ["字体"])
        try LibraryDisk.write(old, InstallRecord.path, in: root)
        let added = "fonts/added.ttf", removed = "fonts/old.ttf"
        for file in [path, removed] { try Data("A".utf8).write(to: LibraryDisk.file(file, in: root, create: true)) }
        for file in [path, added] { try Data("B".utf8).write(to: tx.staged(file, create: true)) }
        var next = old
        next.transaction = "new"
        let result: Void? = try? tx.commit(replacing: [path, added], removing: [removed], record: next) { index in
            if index == 2 { throw LibraryError("模拟切换失败") }
        }
        #expect(result == nil)
        for file in [path, removed] { #expect(try Data(contentsOf: root.appending(path: file)) == Data("A".utf8)) }
        #expect(!FileManager.default.fileExists(atPath: root.appending(path: added).path))
        #expect(try Data(contentsOf: tx.staged(path)) == Data("B".utf8))
        #expect(try InstallRecord.read(root)?.transaction == "old")
        try DatasetTransaction.recover(root)
        try tx.commit(replacing: [path, added], removing: [removed], record: next)
        #expect(try InstallRecord.read(root)?.transaction == "new")
    }

    @Test func recoversAfterPowerLossBeforeAndAfterCommit() throws {
        for committed in [true, false] {
            let root = try fixture()
            defer { try? FileManager.default.removeItem(at: root) }
            let tx = DatasetTransaction(root: root, revision: revision)
            let backup = try LibraryDisk.file(tx.stage + "backup/" + path, in: root, create: true)
            try Data("prior".utf8).write(to: backup)
            let final = try LibraryDisk.file(path, in: root, create: true)
            try Data("new".utf8).write(to: final)
            let record = InstallRecord(revision: revision, transaction: committed ? "done" : "old",
                                       state: "done", names: [], completed: ["字体"])
            try LibraryDisk.write(record, InstallRecord.path, in: root)
            let log = DatasetTransaction.Journal(transaction: "done", revision: revision, files: [.init(path, true)])
            try LibraryDisk.write(log, DatasetTransaction.journal, in: root)
            #expect((try? DatasetService.checkReadable(root)) == nil)
            try DatasetTransaction.recover(root)
            #expect(try Data(contentsOf: final) == Data((committed ? "new" : "prior").utf8))
            try DatasetService.checkReadable(root)
        }
    }

    @Test func cannotRecoverOutsideTheDataset() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let log = DatasetTransaction.Journal(transaction: "tx", revision: revision, files: [.init("../data", false)])
        try LibraryDisk.write(log, DatasetTransaction.journal, in: root)
        #expect((try? DatasetTransaction.recover(root)) == nil)
    }

    @Test func higherLocalVersionBlocksInstallation() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let inventory = LibraryInventory(root: root, manifest: try .bundled(), record: nil, present: ["子集"],
                                         completed: [], free: nil, minimum: DataVersion("v99.0.0"), warning: nil)
        #expect((try? DownloadPlan.make(inventory, adding: ["子集"])) == nil)
    }

    @Test func updatesOnlyInstalledCollections() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let inventory = LibraryInventory(root: root, manifest: try .bundled(), record: nil, present: ["子集"],
                                         completed: [], free: nil, minimum: nil, warning: nil)
        let plan = try DownloadPlan.make(inventory, adding: [], target: inventory.manifest)
        #expect(Set(plan.assets.map(\.group)) == Set(["", "字体", "子集"]))
        #expect(plan.changes.count == plan.assets.count)
    }

    private func onlineFixture(_ root: URL) throws -> (OnlineResources, LocalCollection, URL) {
        let filename = "data/子集/labels/annotations/kwyd-00312.json"
        let data = Data(#"{"schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan","page_id":"kwyd-00312","source":{"source_page":312},"transcription":"雲"}"#.utf8)
        let asset = RemoteAsset(filename, Int64(data.count), item(data).sha256)
        let manifest = DownloadManifest(version: "v0.0.8", revision: revision, base: "https://example.invalid", files: [asset])
        let online = OnlineResources(manifest: manifest, directory: root)
        let url = try LibraryDisk.file(filename, in: online.root, create: true)
        try data.write(to: url)
        let volume = Volume(id: "zi", name: "子集", order: 1, manifest: "子集/manifest.json")
        let entries = [312, 313].map { CollectionManifest.Page(page: $0, page_id: CorrectionRecord.identifier($0),
                                                              image_status: "missing", image: nil) }
        return (online, LocalCollection(volume: volume, folder: online.root.appending(path: "data/子集"),
                                        pages: entries, withoutAnnotation: [], blankPages: []), url)
    }

    @Test func onlineSearchOnlyIncludesVerifiedCacheAndSkipsUnvisitedPages() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let (online, collection, url) = try onlineFixture(root)
        let source = try SearchSource(root: root, collection: collection, installation: nil, online: online)
        #expect(source.pages.map(\.page) == [312])
        let rows = try source.load(cache: nil, rebuild: true)
        #expect(rows.first?.text == "雲")
        try Data("broken".utf8).write(to: url)
        let changed = try SearchSource(root: root, collection: collection, installation: nil, online: online)
        #expect(changed.pages.isEmpty)
    }

    @Test func localPagesTakePrecedenceAndOfflineSearchDoesNotUseOnlineCache() throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let (online, remote, url) = try onlineFixture(root)
        let local = LocalCollection(volume: remote.volume, folder: root.appending(path: "data/子集"),
                                    pages: remote.pages, withoutAnnotation: [], blankPages: [])
        let offline = try SearchSource(root: root, collection: local, installation: nil)
        #expect(try offline.load(cache: nil, rebuild: true).isEmpty)
        let supplemented = try SearchSource(root: root, collection: local, installation: nil, online: online)
        #expect(try supplemented.load(cache: nil, rebuild: true).first?.text == "雲")
        let localFile = try LibraryDisk.file("data/子集/labels/annotations/kwyd-00312.json", in: root, create: true)
        try String(contentsOf: url, encoding: .utf8).replacingOccurrences(of: "雲", with: "雨")
            .write(to: localFile, atomically: true, encoding: .utf8)
        let preferred = try SearchSource(root: root, collection: local, installation: nil, online: online)
        #expect(try preferred.load(cache: nil, rebuild: true).first?.text == "雨")
    }

    @Test func resumesWith206OrReplacesWith200() async throws {
        let root = try fixture()
        defer { try? FileManager.default.removeItem(at: root) }
        let destination = root.appending(path: "font")
        let part = destination.appendingPathExtension("part")
        let data = Data("abcdef".utf8)
        for route in ["resume", "replace"] {
            let config = URLSessionConfiguration.ephemeral
            config.protocolClasses = [StubTransfer.self]
            let client = URLSession(configuration: config)
            defer { client.invalidateAndCancel() }
            try Data("abc".utf8).write(to: part)
            let service = AssetTransfer(base: "https://example.invalid/" + route, session: client)
            let result = try await service.fetch(item(data), to: destination)
            #expect(result == (route == "resume" ? .resumed : .restarted))
            #expect(try Data(contentsOf: destination) == data)
            #expect(!FileManager.default.fileExists(atPath: part.path))
            try FileManager.default.removeItem(at: destination)
        }
    }
}

private final class StubTransfer: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        guard let url = request.url else { return }
        let resume = url.path.hasPrefix("/resume/")
        let valid = request.value(forHTTPHeaderField: "Range") == "bytes=3-"
        let response = HTTPURLResponse(url: url, statusCode: valid ? (resume ? 206 : 200) : 400,
            httpVersion: nil, headerFields: resume ? ["Content-Range": "bytes 3-5/6"] : nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data((resume ? "def" : "abcdef").utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
