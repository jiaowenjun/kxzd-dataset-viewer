import Foundation
import Testing
@testable import KangxiDictionary

struct DatasetSourceTests {
    @Test func selectedFolderReopensFromReadOnlyBookmark() throws {
        let folder = URL.temporaryDirectory
        let selection = try DatasetSource.selected(folder).resolve()
        #expect(selection.root == folder)
        #expect(selection.currentBookmark == nil)

        let data = try DatasetSource.makeBookmark(for: selection.root)
        let restored = try DatasetSource.saved(data).resolve()
        #expect(restored.root.resolvingSymlinksInPath().path == folder.resolvingSymlinksInPath().path)
        #expect(restored.currentBookmark == data)
    }

    @Test func corruptBookmarkDoesNotResolveToAnotherDirectory() {
        let source = DatasetSource.saved(Data("bad bookmark".utf8))
        #expect(throws: (any Error).self) { try source.resolve() }
    }

    @Test @MainActor func refreshCannotOverwriteAnotherWindowSelection() throws {
        let suite = "DatasetSourceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        #expect(DatasetSource.lastBookmark(in: defaults) == nil)
        let first = Data([1])
        let refreshed = Data([2])
        let other = Data([3])
        DatasetSource.selected(URL(filePath: "/first")).remember(first, in: defaults)
        #expect(DatasetSource.lastBookmark(in: defaults) == first)

        DatasetSource.saved(first).remember(refreshed, in: defaults)
        #expect(DatasetSource.lastBookmark(in: defaults) == refreshed)
        DatasetSource.selected(URL(filePath: "/other")).remember(other, in: defaults)
        DatasetSource.saved(refreshed).remember(Data([4]), in: defaults)
        #expect(DatasetSource.lastBookmark(in: defaults) == other)
    }

    @Test @MainActor func failedRefreshKeepsExistingAccessButNewSelectionReplacesIt() throws {
        let suite = "DatasetSourceTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }

        let first = Data([1])
        DatasetSource.selected(URL(filePath: "/first")).remember(first, in: defaults)
        DatasetSource.saved(first).remember(nil, in: defaults)
        #expect(DatasetSource.lastBookmark(in: defaults) == first)

        DatasetSource.selected(URL(filePath: "/other")).remember(nil, in: defaults)
        #expect(DatasetSource.lastBookmark(in: defaults) == nil)
    }
}
