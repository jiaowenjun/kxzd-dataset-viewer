import Foundation
import Testing
@testable import KangxiDictionary

struct TauriMigrationTests {
    private let payload = #"{"schema":1,"datasetDir":"/Volumes/旧书 A=1/下载","page":794,"zoom":"frame"}"#

    @Test func restoreReadingScaleWithoutAcceptingInvalidValues() throws {
        var migration = try #require(TauriMigration.decode(Data(payload.utf8)))
        #expect(migration.scanZoom == .frame)
        migration.zoom = "actual"
        #expect(migration.scanZoom == .actual)
        migration.zoom = "1.5"
        #expect(migration.scanZoom == .custom(1.5))
        for zoom in ["1", "NaN", "-1", "9", "unknown"] {
            migration.zoom = zoom
            #expect(migration.scanZoom == .page)
        }
    }

    @Test func resumeWithExistingDirectoryAndPage() throws {
        let incoming = try #require(TauriMigration.decode(Data(payload.utf8)))
        let directory = try #require(incoming.directory)
        #expect(directory.path == "/Volumes/旧书 A=1/下载")
        let volume = Volume(id: "chou", name: "丑集", order: 1, manifest: "丑集/manifest.json")
        let pages = [792, 794].map {
            CollectionManifest.Page(page: $0, page_id: "kwyd-\($0)", image_status: "missing", image: nil)
        }
        let collection = LocalCollection(volume: volume, folder: directory.appending(path: "data/丑集"),
                                         pages: pages, withoutAnnotation: [], blankPages: [])
        let installed = LocalDataset(root: directory, collections: [collection], skipped: [])
        guard case .read(let page) = incoming.destination(in: installed) else {
            Issue.record("应恢复旧书页码"); return
        }
        #expect(ReadingPosition(dataset: installed, restoring: page)?.request?.page == 794)
        let missing = LocalDataset(root: directory, collections: [], skipped: ["丑集"])
        #expect(incoming.destination(in: missing) == .missing(794))
        let other = LocalDataset(root: directory.appending(path: "other"), collections: [collection], skipped: [])
        #expect(incoming.destination(in: other) == .otherDirectory)
        let folder = TauriMigration(schema: 1, datasetDir: directory.path, page: nil)
        #expect(folder.destination(in: installed) == .folderOnly)
        let online = TauriMigration(schema: 1, datasetDir: nil, page: 794)
        #expect(online.destination(in: other) == .read(794))
    }

    @Test func cancelledAccessSurvivesRestartAndStaleWindowCannotClearNewProgress() throws {
        let suite = "TauriMigrationTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = try #require(TauriMigration.startup(payload: payload, defaults: defaults))
        #expect(TauriMigration.startup(payload: nil, defaults: defaults) == first)
        #expect(TauriMigration.startup(payload: "invalid", defaults: defaults) == first)
        let second = try #require(TauriMigration.startup(payload: #"{"schema":1,"page":310}"#, defaults: defaults))
        first.finish(in: defaults)
        #expect(TauriMigration.startup(payload: nil, defaults: defaults) == second)
        second.finish(in: defaults)
        #expect(TauriMigration.startup(payload: nil, defaults: defaults) == nil)
        #expect(DatasetSource.lastBookmark(in: defaults) == nil)
    }

    @Test func readingBookmarkOnlyReopensTheOriginalFolder() async throws {
        let root = URL.temporaryDirectory.resolvingSymlinksInPath()
            .appending(path: "旧书 A=\(UUID().uuidString)", directoryHint: .isDirectory)
        let folder = root.appending(path: "data/丑集")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let catalog = """
        {"schema_version":"kxzd-collection-catalog/1.0","collections":[
          {"id":"chou","name":"丑集","order":2,"manifest":"丑集/manifest.json"}]}
        """
        let manifest = """
        {"schema_version":"kxzd-collection-manifest/1.0","collection_id":"chou","collection_name":"丑集",
         "pages":[{"page":794,"page_id":"kwyd-00794","image_status":"missing"}]}
        """
        try Data(catalog.utf8).write(to: root.appending(path: "data/catalog.json"))
        try Data(manifest.utf8).write(to: folder.appending(path: "manifest.json"))
        let incoming = TauriMigration(schema: 1, datasetDir: root.path, page: 794, zoom: "1.5")
        let opened = try await DatasetService.open(.selected(root), matching: incoming.directory)
        let bookmark = try #require(opened.bookmark)
        let restored = try await DatasetService.open(.saved(bookmark), matching: incoming.directory)
        #expect(incoming.destination(in: restored.dataset) == .read(794))
        #expect(restored.dataset.root.standardizedFileURL.path == root.path)
        for source in [DatasetSource.selected(root), .saved(bookmark)] {
            await #expect(throws: LibraryError.self) {
                _ = try await DatasetService.open(source, matching: root.appending(path: "other"))
            }
        }
        #expect(try FileManager.default.contentsOfDirectory(atPath: root.path) == ["data"])
    }

    @Test @MainActor func sharedDownloadFolderDoesNotReplaceExistingOrOfflineAuthorization() throws {
        let suite = "TauriDownloadTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let manager = DownloadManager()
        #expect(manager.canSetInitialDirectory(in: defaults))
        manager.activity = .choosing
        #expect(!manager.canSetInitialDirectory(in: defaults))
        manager.activity = nil
        let original = Data([1, 2, 3])
        defaults.set(original, forKey: DownloadManager.bookmark)
        #expect(!manager.canSetInitialDirectory(in: defaults))
        #expect(defaults.data(forKey: DownloadManager.bookmark) == original)
    }

    @Test func ignoresInvalidOrEmptyHandoffs() {
        for invalid in ["", "{}", #"{"schema":1,"page":null,"datasetDir":null}"#,
                        #"{"schema":2,"page":310}"#, #"{"schema":1,"page":309}"#,
                        #"{"schema":1,"page":100000}"#, #"{"schema":1,"page":"310"}"#,
                        #"{"schema":1,"datasetDir":"../book"}"#, #"{"schema":1,"datasetDir":"/x/../y"}"#,
                        #"{"schema":1,"datasetDir":"/"}"#, #"{"schema":1,"datasetDir":"/x\u0000y"}"#] {
            #expect(TauriMigration.decode(Data(invalid.utf8)) == nil)
        }
    }
}
