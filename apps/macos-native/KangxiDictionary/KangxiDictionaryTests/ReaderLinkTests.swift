import Foundation
import Testing
@testable import KangxiDictionary

struct ReaderLinkTests {
    private func parsed(_ query: String) -> ReaderLink? {
        URL(string: ReaderLink.site + "?" + query).flatMap(ReaderLink.init(url:))
    }

    @Test func linksOpenWebAndNativeReader() throws {
        let web = try #require(parsed("page=316"))
        let native = try #require(URL(string: "kxzd://reader?page=316"))
        #expect(ReaderLink(url: native) == web)
        #expect(web.url.absoluteString == ReaderLink.site + "?page=316")
    }

    @Test func roundTripPreservesSupplementaryLettersWhitespaceAndDirection() {
        let text = "𠀤 + &\n\n十\u{F0000}"
        let value = ReaderSelection(range: NSRange(location: 7, length: text.utf16.count), backward: true)
        let link = ReaderLink(page: 328, selection: value, text: text, correction: "r-1")
        #expect(ReaderLink(url: link.url) == link)
        #expect(link.url.absoluteString.contains("%2B"))
    }

    @Test func decodesFormSpacesAndLiteralPluses() throws {
        let link = try #require(parsed("page=312&selectionStart=0&selectionEnd=3&selectionDirection=none&selectionText=A+%2B"))
        let expected = ReaderSelection(range: NSRange(location: 0, length: 3))
        #expect(link.target == .text(expected, expected: "A +"))
    }

    @Test func refusesOtherSitesPathsAndCredentials() {
        for url in ["http://weimo.ink/kxzd-dataset/?page=312", "https://weimo.ink.evil.test/kxzd-dataset/?page=312",
                    "https://u@weimo.ink/kxzd-dataset/?page=312", "https://weimo.ink/admin?page=312",
                    "file:///tmp/book?page=312", "kxzd://download?page=312", "kxzd://reader:8888?page=312"] {
            #expect(URL(string: url).flatMap(ReaderLink.init(url:)) == nil)
        }
    }

    @Test func refusesOverflowAndAmbiguousParameters() {
        for query in ["page=0", "page=1.5", "page=-1", "page=99999999999999999999999",
                      "page=312&page=316", "page=312&selectionStart=1", "page=312&correction=a", "page=312&pua="] {
            #expect(parsed(query) == nil)
        }
    }

    @Test func utf16LengthAndDirectionAreChecked() {
        let query = "page=312&selectionStart=0&selectionEnd=1&selectionDirection=forward&selectionText=𠀤"
        #expect(parsed(query) == nil)
        let fixed = query.replacingOccurrences(of: "End=1", with: "End=2")
        #expect(parsed(fixed) != nil)
        #expect(parsed(fixed.replacingOccurrences(of: "forward", with: "left")) == nil)
    }

    @Test func glyphLinkKeepsReturnDestination() throws {
        let link = try #require(parsed("page=348&pua=glyph1"))
        #expect(link.target == .glyph("glyph1"))
        #expect(link.returnURL?.query == "view=pua&pua=glyph1")
        #expect(ReaderLink(url: link.url) == link)
    }

    @Test func caretSharesOnlyThePage() {
        let caret = ReaderSelection(range: NSRange(location: 5, length: 0))
        let link = ReaderLink(page: 316, selection: caret, text: "")
        #expect(link.target == nil)
        #expect(link.url.query == "page=316")
    }

    @Test func correctionDetailAndFilterLinksUseWebsiteDefaults() throws {
        let site = ReaderLink.site + "?view=corrections&status=resolved&sort=time&q=甲+乙"
        let filter = try #require(CorrectionDestination(url: URL(string: site)!))
        #expect(filter.filter == "resolved" && filter.byTime && filter.descending)
        #expect(filter.query == "甲 乙")
        let explicit = try #require(CorrectionDestination(url: URL(string: site + "&order=asc")!))
        #expect(!explicit.descending)
        let url = CorrectionDestination.detail("a+b&c")
        #expect(CorrectionDestination(url: url)?.id == "a+b&c")
        #expect(ReaderLink(url: url) == nil)
    }

    @Test func correctionLinksRejectConflictingDestinationsAndOtherHosts() throws {
        for path in ["kxzd://reader?view=corrections&page=316", "https://other.invalid/?view=corrections",
                     ReaderLink.site + "?view=corrections&correction=1&correction=2"] {
            let url = try #require(URL(string: path))
            #expect(CorrectionDestination(url: url) == nil)
            #expect(ReaderLink(url: url) == nil)
        }
    }

    @Test func updateRequiresNativeFeedAndSigningKey() throws {
        let key = Data(repeating: 42, count: 32).base64EncodedString()
        let good = "https://example.org/native/appcast.xml"
        let channel = try #require(AppUpdateChannel(info: ["SUFeedURL": good, "SUPublicEDKey": key,
                                                            "KXZDSecondaryFeed": "https://mirror.example.org/feed.xml"]))
        #expect(channel.primary.absoluteString == good && channel.mirror?.host == "mirror.example.org")
        #expect(AppUpdateChannel(info: ["SUFeedURL": good]) == nil)
        #expect(AppUpdateChannel(info: ["SUFeedURL": good, "SUPublicEDKey": "test"]) == nil)
    }

    @Test func tauriFeedAndInsecureMirrorsAreRejected() {
        let key = Data(repeating: 33, count: 32).base64EncodedString()
        for url in ["https://example.org/latest.json", "http://example.org/a.xml", "file:///appcast.xml"] {
            #expect(AppUpdateChannel(info: ["SUFeedURL": url, "SUPublicEDKey": key]) == nil)
        }
    }

    @Test func updateNoticeOnlyForExpectedBuild() {
        #expect(!AppUpdateChannel.installed(nil, running: "2"))
        #expect(!AppUpdateChannel.installed("2", running: "1"))
        #expect(AppUpdateChannel.installed("2", running: "2"))
    }
}
