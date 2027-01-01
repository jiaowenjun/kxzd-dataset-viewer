import Foundation
import Testing
@testable import KangxiDictionary

struct DistributionValidationTests {
    @Test func releaseFeedRejectsMalformedEndpointsAndKeys() {
        let key = Data(repeating: 22, count: 32).base64EncodedString()
        for endpoint in ["https://name:pw@example.org/appcast.xml", "https:///feed.xml", "https://test.org/a b.xml",
                         "https://example.org/native.xml#item", "$(KXZD_SPARKLE_FEED)"] {
            #expect(AppUpdateChannel(info: ["SUFeedURL": endpoint, "SUPublicEDKey": key]) == nil)
        }
        for size in [0, 31, 33] {
            let bad = Data(repeating: 22, count: size).base64EncodedString()
            #expect(AppUpdateChannel(info: ["SUFeedURL": "https://example.org/feed.xml", "SUPublicEDKey": bad]) == nil)
        }
    }

    @Test func insecureMirrorNeverReplacesValidPrimary() throws {
        let channel = try #require(AppUpdateChannel(info: [
            "SUFeedURL": "https://example.org/native.xml",
            "SUPublicEDKey": Data(repeating: 22, count: 32).base64EncodedString(),
            "KXZDSecondaryFeed": "http://mirror.example.org/native.xml"
        ]))
        #expect(channel.primary.host == "example.org" && channel.mirror == nil)
    }

    @Test func hostApplicationIncludesNativeServicesAndDatasetManifest() throws {
        let host = Bundle.main
        let info = try #require(host.infoDictionary)
        #expect(info["SUEnableInstallerLauncherService"] as? Bool == true)
        #expect(info["SUVerifyUpdateBeforeExtraction"] as? Bool == true)
        let types = try #require(info["CFBundleURLTypes"] as? [[String: Any]])
        #expect(types.contains { ($0["CFBundleURLSchemes"] as? [String])?.contains("kxzd") == true })
        #expect(host.url(forResource: "modelscope", withExtension: "json") != nil)
        let release = try DownloadManifest.bundled()
        #expect(DataVersion(release.version) != nil && !release.files.isEmpty)
    }
}
