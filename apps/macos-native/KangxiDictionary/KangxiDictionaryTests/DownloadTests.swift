import CryptoKit
import Foundation
import Testing
@testable import KangxiDictionary

struct DownloadTests {
    private var digest: String { String(repeating: "a", count: 64) }
    private var revision: String { String(repeating: "b", count: 40) }
    private var release: DownloadManifest {
        let paths = [DownloadManifest.catalog, "fonts/SHA256SUMS", "fonts/kxzd-wyd-large.ttf",
                     "fonts/kxzd-wyd-small.ttf"] + DownloadManifest.names.flatMap { name in
            ["manifest.json", "images/metadata.jsonl", "labels/coverage.json"].map { "data/\(name)/" + $0 }
        }
        return DownloadManifest(version: "v0.0.8", revision: revision, base: DownloadManifest.repository + revision,
                                files: paths.map { RemoteAsset($0, 4, digest) })
    }

    @Test func versionsAreNumeric() throws {
        let a = try #require(DataVersion("v0.0.9"))
        let b = try #require(DataVersion("v0.0.10"))
        #expect(a < b)
    }

    @Test func invalidVersionIsNotAnUpgrade() {
        for text in ["", "1.0.0", "v1.00.0", "v2.0", "v2.1.1-beta", "v2.-1.4", "v1.2.3.4"] {
            #expect(DataVersion(text) == nil)
        }
    }

    @Test func releaseCardRequiresMatchingRepositoryAndTag() throws {
        let line = "数据版本 [v0.0.8](https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/v0.0.8)"
        #expect(try ModelScopeService.cardVersion("标题\n  " + line) == "v0.0.8")
        #expect((try? ModelScopeService.cardVersion(line.replacingOccurrences(of: "tree/v0.0.8", with: "tree/main"))) == nil)
    }

    @Test func hashesRequireLowercaseHex() {
        #expect(DownloadManifest.hex(digest, length: 64))
        #expect(!DownloadManifest.hex(digest.uppercased(), length: 64))
        #expect(!DownloadManifest.hex(revision, length: 64))
    }

    @Test func rawDesktopTuplesRoundTripAsInstalledObjects() throws {
        let json = Data("[\"fonts/example.ttf\",8,\"\(digest)\"]".utf8)
        let file = try JSONDecoder().decode(RemoteAsset.self, from: json)
        let saved = try JSONEncoder().encode(file)
        #expect(try JSONDecoder().decode(RemoteAsset.self, from: saved) == file)
        #expect(saved.first == 123)
    }

    @Test func refusesMalformedTuple() {
        let data = Data("[\"file\",4,\"abc\",0]".utf8)
        #expect((try? JSONDecoder().decode(RemoteAsset.self, from: data)) == nil)
    }

    @Test func pathBoundaries() {
        for path in ["/etc/hosts", "data/子集/../x", "fonts//a", "fonts/a.part", "data/子集/\\a",
                     "data/子集/.git/HEAD", "data/子集/./p", "data/冊/manifest.json", "fonts/a:b", "fonts/a\0b"] {
            #expect(!DownloadManifest.allowed(path))
        }
        #expect(DownloadManifest.allowed("data/子集/labels/annotations/kwyd-00312.json"))
    }

    @Test func rejectsUnexpectedOrigin() {
        let source = DownloadManifest(version: "v0.0.8", revision: revision, base: "https://example.invalid", files: release.files)
        #expect((try? source.checked()) == nil)
    }

    @Test func rejectsDuplicateOrMissingPaths() throws {
        let m = try release.checked()
        for bad in [m.files + [m.files[0]], Array(m.files.dropFirst()), Array(m.files.dropLast())] {
            let other = DownloadManifest(version: m.version, revision: revision, base: m.base, files: bad)
            #expect((try? other.checked()) == nil)
        }
    }

    @Test func selectsOneCollectionAndSharedAssets() {
        let selected = release.plan(["子集"])
        #expect(Set(selected.map(\.group)) == Set(["", "字体", "子集"]))
        #expect(selected.filter { $0.path == DownloadManifest.catalog }.count == 1)
    }

    @Test func fontOnlyDoesNotDownloadCatalog() {
        #expect(release.plan([]).allSatisfy { $0.group == "字体" })
        #expect(release.plan([], fonts: false).isEmpty)
    }

    @Test func validatesContentRangeBeforeAppend() {
        #expect(TransferRule.action(status: 206, range: "bytes 8-19/20", offset: 8, size: 20) == .append)
        for header in ["bytes 0-19/20", "bytes 8-20/21", "", "bytes */20"] {
            #expect(TransferRule.action(status: 206, range: header, offset: 8, size: 20) == .reject)
        }
    }

    @Test func fullResponseReplacesPartial() {
        #expect(TransferRule.action(status: 200, range: nil, offset: 8, size: 20) == .restart)
    }

    @Test func retriesOnlyTransientStatuses() {
        for code in [408, 429, 500, 503, 599] {
            #expect(TransferRule.action(status: code, range: nil, offset: 0, size: 10) == .retry)
        }
        for code in [204, 301, 403, 404, 416] {
            #expect(TransferRule.action(status: code, range: nil, offset: 0, size: 10) == .reject)
        }
    }

    @Test func retryAfterAndBackoff() throws {
        #expect(try TransferRule.retryDelay("25", attempt: 1) == 25)
        #expect((try? TransferRule.retryDelay("86401", attempt: 0)) == nil)
        let jitter = try TransferRule.retryDelay(nil, attempt: 4)
        #expect((16...20).contains(jitter))
    }

    @Test func sustainedSlowConnectionIsAllowed() {
        let origin = Date(timeIntervalSince1970: 0)
        var rate = TransferRule.Rate(start: origin)
        for i in 1...10 {
            let stopped = rate.stalled(1500, now: origin.addingTimeInterval(Double(i * 10)))
            #expect(!stopped)
        }
    }

    @Test func stalledConnectionRecoversAfterOneMinute() {
        let origin = Date(timeIntervalSince1970: 0)
        var rate = TransferRule.Rate(start: origin)
        let first = rate.stalled(200000, now: origin.addingTimeInterval(10))
        #expect(!first)
        for i in 2...7 {
            let stopped = rate.stalled(1500, now: origin.addingTimeInterval(Double(i * 10)))
            #expect(stopped == (i == 7))
        }
    }

    @Test func journalAllowsOnlyKnownIndexNames() {
        #expect(DatasetTransaction.allowed(".kxzd-reader/子集.json"))
        #expect(DatasetTransaction.allowed(".kxzd-reader/補遺.registers.json"))
        #expect(!DatasetTransaction.allowed(".kxzd-reader/../bad"))
        #expect(!DatasetTransaction.allowed(".kxzd-modelscope.json"))
    }

    @Test func rustJournalTupleIsCompatible() throws {
        let data = Data(#"["fonts/guji-large.ttf",true]"#.utf8)
        let item = try JSONDecoder().decode(DatasetTransaction.Change.self, from: data)
        #expect(item.existed && item.path == "fonts/guji-large.ttf")
        let next = try JSONDecoder().decode(DatasetTransaction.Change.self, from: JSONEncoder().encode(item))
        #expect(next.path == item.path)
    }

    @Test func damagedLegacyEnvelopeIsRejected() {
        #expect((try? DownloadManifest.legacyData(Data(repeating: 0, count: 50))) == nil)
    }

    @Test func metadataKeepsExistingNamesAndCounters() throws {
        let source = InstallRecord(revision: revision, state: "paused", names: ["子集"], completed: ["字体"],
                                   files: 100, total: 900, finished: 10, bytes: 90, reused: 2, resumed: 1)
        let restored = try JSONDecoder().decode(InstallRecord.self, from: JSONEncoder().encode(source))
        #expect(restored.state == "paused" && restored.resumed == 1 && restored.bytes == 90)
        #expect(restored.names == ["子集"] && restored.completed == ["字体"])
    }

    @Test func bundledManifestHasEveryCollection() throws {
        let bundled = try DownloadManifest.bundled()
        #expect(bundled.files.count > 14000)
        #expect(Set(bundled.files.map(\.group)).count == 15)
    }

    @Test func legacyReleasesResolveOffline() throws {
        for id in ["22bfa801e8803ed52211b29144f1f3a7e43387d9", "65cc36e1dbf1816e6461b45d113baa788dea309f",
                   "65d464d801aa18b6dad066b70574be8d9b7ee1f4"] {
            #expect(try DownloadManifest.bundled(id).revision == id)
        }
    }
}
