import AppKit
import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct ReadingPositionTests {
    // 只用内存中的清单和覆盖表，经过与打开数据集相同的页序检查和过滤。
    private func book(includeChou: Bool = true) throws -> LocalDataset {
        let root = URL(fileURLWithPath: "/fixture", isDirectory: true)
        var lastPage = 0
        var collections: [LocalCollection] = []
        func add(_ name: String, _ numbers: [Int], omitted: [DatasetService.Coverage.Entry] = []) throws {
            let volume = Volume(
                id: name, name: name, order: collections.count + 1, manifest: "\(name)/manifest.json"
            )
            let entries = numbers.map {
                CollectionManifest.Page(
                    page: $0, page_id: String(format: "kwyd-%05d", $0),
                    image_status: $0 == 311 ? "available" : "not_available",
                    image: $0 == 311 ? .init(path: "images/311.jpg", width: 10, height: 20, sha256: "abc") : nil
                )
            }
            let collection = try DatasetService.makeCollection(
                volume, folder: root.appending(path: "data/\(name)"), entries: entries,
                omitted: omitted, lastPage: &lastPage
            )
            collections.append(collection)
        }
        try add("子集", [309, 310, 311, 312, 313, 328, 329, 330, 383, 398, 776], omitted: [
            .init(page: 311, status: "unannotated"), .init(page: 329, status: "blank")
        ])
        if includeChou { try add("丑集", [792, 793]) }
        try add("補遺", [7390, 7521, 7536, 7731])
        return LocalDataset(root: root, collections: collections, skipped: includeChou ? [] : ["丑集"])
    }

    private var roots: [ContentsNode] {
        ContentsNode.build(from: [
            (310, "{子集上 一}"), (312, "{子集上 一部 一}"), (330, "{子集上 丨部 一}"),
            (374, "{子集上 亠部 一}"), (398, "{子集中 一}"), (776, "{子集下 又部 百九}"), (792, "{丑集上 一}"),
            (7390, "{補遺總目 一}"), (7536, "{備考總目 一}")
        ])
    }

    @Test func firstAndLastPagesStopWithoutWrapping() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        #expect(position.page == 310)
        #expect(position.neighbor(.previous) == nil)
        #expect(position.neighbor(.next) == 311)
        position.turn(.previous)
        #expect(position.target == 310)
        try position.jump("7731")
        #expect(position.neighbor(.next) == nil)
        position.turn(.next)
        #expect(position.target == 7731)
        #expect(position.neighbor(.previous) == 7536)
    }

    @Test func pageChangesWithinRadicalAndWhenContentsArrive() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        position.navigate(to: 312)
        position.turn(.next)
        let request = try #require(position.request)
        position.finish(request, with: .unavailable)
        let placeholder = ContentsNode(level: .collection, title: "子集", page: 310)
        #expect(ContentsNode.path(for: position.page, in: [placeholder]).last?.title == "子集")
        let path = ContentsNode.path(for: position.page, in: roots)
        #expect(path.map(\.title) == ["子集", "子集上", "一部"])
        #expect(path.last?.page == 312)
        #expect(position.page == 313)
        let radical = try #require(path.last)
        position.navigate(to: radical.page)
        #expect(position.target == 312)
    }

    @Test func skipsOnlyConfirmedBlanksInBothDirections() throws {
        let dataset = try book()
        #expect(dataset.page(309) == nil)
        #expect(dataset.page(311) != nil)
        #expect(dataset.page(329) == nil)
        #expect(dataset.neighbor(of: 328, toward: .next) == 330)
        #expect(dataset.neighbor(of: 330, toward: .previous) == 328)
        #expect(ContentsNode.path(for: 330, in: roots).last?.title == "丨部")
        #expect(dataset.neighbor(of: 383, toward: .next) == 398)
        #expect(dataset.neighbor(of: 398, toward: .previous) == 383)
        #expect(ContentsNode.path(for: 398, in: roots).map(\.title) == ["子集", "子集中"])
    }

    @Test func crossesInstalledCollectionsAndSupplementBranches() throws {
        let dataset = try book()
        #expect(dataset.neighbor(of: 776, toward: .next) == 792)
        #expect(dataset.neighbor(of: 792, toward: .previous) == 776)
        #expect(ContentsNode.path(for: 792, in: roots).map(\.title) == ["丑集", "丑集上"])
        let partial = try book(includeChou: false)
        #expect(partial.neighbor(of: 776, toward: .next) == 7390)
        #expect(partial.neighbor(of: 7390, toward: .previous) == 776)
        #expect(partial.neighbor(of: 7521, toward: .next) == 7536)
        #expect(ContentsNode.path(for: 7536, in: roots).map(\.title) == ["備考", "備考總目"])
        #expect(partial.page(7536)?.folder.lastPathComponent == "補遺")
    }

    @Test func missingFirstRegisterKeepsCollectionBoundary() {
        let zi = ContentsNode(level: .collection, title: "子集", page: 310)
        let chou = ContentsNode(level: .collection, title: "丑集", page: 792)
        let nodes = ContentsNode.build(from: [(794, "{丑集上 口部 一}")])
        let filled = [zi] + chou.fillingContents(with: nodes)
        #expect(ContentsNode.path(for: 792, in: filled).map(\.title) == ["丑集"])
        #expect(ContentsNode.path(for: 794, in: filled).last?.title == "口部")
    }

    @Test func validatesOriginalPageNumbersWithoutMovingOnError() throws {
        let dataset = try book(includeChou: false)
        var position = try #require(ReadingPosition(dataset: dataset))
        try position.jump(" 0313\n")
        let request = try #require(position.request)
        position.finish(request, with: .unavailable)
        for text in ["", " ", "-1", "+312", "0", "31.2", "312页", String(repeating: "9", count: 80)] {
            #expect(throws: PageInputError.invalid) { try position.jump(text) }
        }
        #expect(throws: PageInputError.blank(329)) { try position.jump("329") }
        #expect(throws: PageInputError.blank(309)) { try position.jump("309") }
        for number in [792, 7732] {
            #expect(throws: PageInputError.unavailable(number)) { try position.jump(String(number)) }
        }
        #expect(position.page == 313)
        #expect(position.request == nil)
    }

    @Test @MainActor func invalidPageDraftStaysSelectedWithoutChangingThePage() throws {
        let dataset = try book(includeChou: false)
        var position = try #require(ReadingPosition(dataset: dataset, restoring: 328))
        let request = try #require(position.request)
        position.finish(request, with: .unavailable)
        var input = PageNumberInput()
        let cases: [(String, PageInputError)] = [
            ("", .invalid), ("0", .invalid), ("三百页", .invalid), (String(repeating: "9", count: 80), .invalid),
            (" 0329 ", .blank(329)), ("792", .unavailable(792)), ("7732", .unavailable(7732))
        ]
        for (draft, error) in cases {
            input.draft = draft
            #expect(input.error == nil)
            input.submit(to: &position)
            #expect(input.error == error)
            #expect(input.text(for: position.page) == draft)
            #expect(input.selection?.indices == .selection(draft.startIndex..<draft.endIndex))
            #expect(position.page == 328 && position.request == nil)
        }
    }

    @Test @MainActor func correctingBlankPageClearsFeedbackAndUsesNormalJump() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset, restoring: 328))
        var input = PageNumberInput()
        input.draft = "329"
        input.submit(to: &position)
        #expect(input.error?.inlineMessage == "第 329 页是空白页")
        #expect(position.target == 328 && position.neighbor(.next) == 330)
        input.draft = "330"
        #expect(input.error == nil && position.target == 328)
        input.submit(to: &position)
        #expect(input.draft == nil && input.selection == nil && input.error == nil)
        let request = try #require(position.request)
        #expect(request.page == 330 && input.text(for: position.page) == "328")
        position.finish(request, with: .unavailable)
        #expect(input.text(for: position.page) == "330")
    }

    @Test @MainActor func invalidJumpPreservesPendingTurnAndCancelRestoresDisplayedNumber() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset, restoring: 776))
        position.turn(.next)
        let pending = try #require(position.request)
        var input = PageNumberInput()
        input.draft = "0"
        input.submit(to: &position)
        #expect(input.error?.inlineMessage == "请输入正整数页码")
        #expect(position.request == pending && pending.page == 792)
        position.finish(pending, with: .unavailable)
        #expect(input.text(for: position.page) == "0")
        input.reset()
        #expect(input.text(for: position.page) == "792")
        #expect(input.selection == nil && input.error == nil)
    }

    @Test @MainActor func repeatedSubmissionReselectsDraftAndStaysInOneWindow() throws {
        let dataset = try book(includeChou: false)
        var position = try #require(ReadingPosition(dataset: dataset))
        var first = PageNumberInput()
        var second = PageNumberInput()
        first.draft = "792"
        second.draft = "312"
        first.submit(to: &position)
        #expect(first.error?.inlineMessage == "此页不可读，请检查页码或分集")
        #expect(first.error?.localizedDescription.contains("792") == true)
        let all = first.selection
        first.selection = nil
        first.submit(to: &position)
        #expect(all != nil && first.selection == all)
        #expect(second.error == nil && second.selection == nil && second.draft == "312")
        second.reset()
        #expect(first.error == .unavailable(792) && first.draft == "792")
    }

    @Test @MainActor func inlineErrorKeepsControlsVisibleUntilEditingEnds() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        for fullScreen in [false, true] {
            var input = PageNumberInput()
            input.draft = "329"
            input.submit(to: &position)
            let warning = PageControlsMode(fullScreen: fullScreen, showingError: input.error != nil)
            #expect(warning.expanded && warning.visible)
            input.reset()
            let idle = PageControlsMode(fullScreen: fullScreen, showingError: input.error != nil)
            #expect(!idle.expanded && idle.visible == !fullScreen)
            #expect(idle.delay(from: warning) == .milliseconds(fullScreen ? 500 : 300))
        }
    }

    @Test func rapidTurnsDiscardStaleResultsEvenForTheSamePage() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        position.turn(.next)
        let first = try #require(position.request)
        position.turn(.next)
        let second = try #require(position.request)
        #expect(second.page == 312)
        position.turn(.previous)
        let last = try #require(position.request)
        #expect(first.page == last.page)
        #expect(first != last)
        position.finish(first, with: .failed("迟到的错误"))
        #expect(position.page == 310)
        #expect(position.request == last)
        position.finish(last, with: .unavailable)
        position.finish(second, with: .unavailable)
        #expect(position.page == 311)
        #expect(position.request == nil)
    }

    @Test func immediatelyTurningBackReusesVisibleScan() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        let context = CGContext(
            data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )
        let image = try #require(context?.makeImage())
        let first = try #require(position.request)
        var annotations = ScanAnnotations()
        annotations.append([.zero, CGPoint(x: 1, y: 0), CGPoint(x: 1, y: 1)], to: .largeGlyph)
        let doc = PageDocument(annotations: annotations, layout: nil, transcript: nil)
        position.finish(first, with: .loaded(LoadedPage(image: image, document: doc, imageError: nil)))
        position.turn(.next)
        let pending = try #require(position.request)
        position.turn(.previous)
        position.finish(pending, with: .loaded(LoadedPage(image: image, document: nil, imageError: nil)))
        #expect(position.request == nil)
        #expect(position.page == 310)
        guard case .loaded(let displayed) = position.scan else {
            Issue.record("回翻时丢失了已显示的原图")
            return
        }
        #expect(displayed.image === image)
        #expect(displayed.annotations?.layers[.largeGlyph]?.count == 1)
    }

    @Test func locationFollowsTheAcceptedRequestAndReusesTheVisiblePage() throws {
        var position = try #require(ReadingPosition(dataset: book()))
        let start = try #require(position.request)
        position.finish(start, with: .loaded(LoadedPage(image: nil, document: nil, imageError: nil)))
        let target = SelectionTarget.glyph("g")
        let accepted = position.locate(target, on: 312, ifVisible: { _ in false })
        let pending = try #require(position.request)
        #expect(accepted && pending.selectionTarget == target && pending.page == 312)
        let restored = position.locate(.cell("c"), on: 310, ifVisible: { $0 == .cell("c") })
        #expect(restored && position.request == nil)
        position.finish(pending, with: .failed("迟到的结果"))
        #expect(position.page == 310)
        let blank = position.locate(target, on: 329, ifVisible: { _ in true })
        #expect(!blank && position.request == nil)
        position.turn(.next)
        #expect(position.request?.page == 311 && position.request?.selectionTarget == nil)
    }

    @Test func searchNavigationUsesPendingPageAndCancelsOnlySearchRequests() throws {
        var position = try #require(ReadingPosition(dataset: book()))
        let initial = try #require(position.request)
        position.finish(initial, with: .loaded(LoadedPage(image: nil, document: nil, imageError: nil)))
        let rows = [312, 313, 328].map { SearchLeaf(page: $0, text: "韻", register: nil) }
        let results = try BookSearchIndex(collections: [rows]).search(SearchText.compact("韻"))
        let first = try #require(results.neighbor(of: position.target, toward: .next))
        position.locate(.search(first.destination), on: first.page, ifVisible: { _ in false })
        let stale = try #require(position.request)
        let next = try #require(results.neighbor(of: position.target, toward: .next))
        position.locate(.search(next.destination), on: next.page, ifVisible: { _ in false })
        position.finish(stale, with: .failed("已被替换"))
        #expect(position.target == 313 && position.page == 310)
        position.cancelSearchRequest()
        #expect(position.request == nil && position.target == 310)
        position.navigate(to: 328)
        position.cancelSearchRequest()
        #expect(position.target == 328)
    }

    @Test func latePreparedTextCannotReplaceANewerSnapshotOfTheSamePage() throws {
        var position = try #require(ReadingPosition(dataset: book()))
        let first = try #require(position.request)
        let doc = PageDocument(annotations: ScanAnnotations(), layout: nil,
                               transcript: Transcript(text: "一", ranges: [:]))
        let old = LoadedPage(image: nil, document: doc, imageError: "缺图")
        position.finish(first, with: .loaded(old))
        position.retry()
        let second = try #require(position.request)
        let current = LoadedPage(image: nil, document: doc, imageError: "缺图")
        position.finish(second, with: .loaded(current))
        let result = PreparedPage(document: doc, fonts: BookFonts(large: nil, small: nil))
        position.install(result, for: old.id)
        guard case .loaded(let pending) = position.scan else {
            Issue.record("缺少原图时丢失了转写")
            return
        }
        #expect(pending.id == current.id && pending.prepared == nil)
        position.install(result, for: current.id)
        guard case .loaded(let ready) = position.scan else {
            Issue.record("未收到当前页的排版结果")
            return
        }
        #expect(ready.prepared != nil && ready.image == nil)
        #expect(ready.document?.transcript?.text == "一")
    }

    @Test func missingScanAndRetryDoNotBlockNavigation() async throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        let image = try await DatasetService.loadPage(page: 310, in: dataset)
        #expect(image == nil)
        let failed = try #require(position.request)
        position.finish(failed, with: .failed("读盘失败"))
        position.retry()
        let retry = try #require(position.request)
        #expect(retry.page == 310)
        #expect(retry != failed)
        position.finish(retry, with: .unavailable)
        position.turn(.next)
        #expect(position.target == 311)
    }

    @Test func windowsHaveIndependentPositionsAndRequests() throws {
        let dataset = try book()
        var first = try #require(ReadingPosition(dataset: dataset))
        var second = try #require(ReadingPosition(dataset: dataset))
        try first.jump("7536")
        let otherRequest = try #require(first.request)
        second.finish(otherRequest, with: .unavailable)
        #expect(second.page == 310)
        second.turn(.next)
        #expect(second.target == 311)
        #expect(first.target == 7536)
    }

    @Test func turningOffSupplementationRestoresTheLastLocalPageAndZoom() throws {
        let local = try book(includeChou: false)
        let combined = try book()
        var position = try #require(ReadingPosition(dataset: combined, restoring: 776))
        let page = LoadedPage(image: nil, document: nil, imageError: nil)
        let first = try #require(position.request)
        position.finish(first, with: .loaded(page))
        let saved = ScanSettings(zoom: .custom(1.5), progress: CGPoint(x: 0.4, y: 0.6))
        var progress = OfflineReadingProgress()
        position.turn(.next)
        #expect(position.page == 776 && position.target == 792)
        #expect(OfflineReadingProgress.bookmarkRoot(for: position, local: local) == local.root)
        progress.remember(position, settings: saved, local: local)
        let next = try #require(position.request)
        position.finish(next, with: .loaded(page))
        let remote = ReadingBookmark(page: position.page, settings: ScanSettings(zoom: .custom(3)))
        progress.remember(position, settings: remote.settings, local: local)
        #expect(OfflineReadingProgress.bookmarkRoot(for: position, local: local) == nil)
        #expect(OfflineReadingProgress.bookmarkRoot(for: position, local: nil) == combined.root)
        #expect(progress.restore(in: local, current: remote) == ReadingBookmark(page: 776, settings: saved))
        #expect(progress.restore(in: combined, current: remote) == remote)
    }

    @Test func offlineFallbackIsPerWindowAndIgnoresFailedLoads() throws {
        let local = try book(includeChou: false)
        let remote = ReadingBookmark(page: 792, settings: ScanSettings())
        var other = OfflineReadingProgress()
        for number in [312, 776] {
            var current = try #require(ReadingPosition(dataset: local, restoring: number))
            let request = try #require(current.request)
            let page = LoadedPage(image: nil, document: nil, imageError: nil)
            current.finish(request, with: .loaded(page))
            var window = OfflineReadingProgress()
            window.remember(current, settings: ScanSettings(zoom: .frame), local: local)
            current.turn(.previous)
            let failed = try #require(current.request)
            current.finish(failed, with: .failed("磁盘离线"))
            window.remember(current, settings: ScanSettings(), local: local)
            #expect(window.restore(in: local, current: remote)?.page == number)
            if number == 312 { other = window }
            else { #expect(other.restore(in: local, current: remote)?.page == 312) }
        }
        #expect(OfflineReadingProgress().restore(in: local, current: remote) == nil)
    }

    @Test func restoreStartsAtExactReadablePageOrFirstAvailablePage() throws {
        let dataset = try book(includeChou: false)
        let restored = try #require(ReadingPosition(dataset: dataset, restoring: 313))
        #expect(restored.page == 313)
        #expect(restored.request?.page == 313)
        for invalid in [309, 329, 792, 9999] {
            let fallback = try #require(ReadingPosition(dataset: dataset, restoring: invalid))
            #expect(fallback.page == 310)
            #expect(fallback.request?.page == 310)
        }
    }

    @Test func keyboardDirectionsMatchDesktopReader() {
        #expect(PageTurn(key: .leftArrow, modifiers: []) == .next)
        #expect(PageTurn(key: .pageDown, modifiers: []) == .next)
        #expect(PageTurn(key: .rightArrow, modifiers: []) == .previous)
        #expect(PageTurn(key: .pageUp, modifiers: []) == .previous)
        #expect(PageTurn(key: .leftArrow, modifiers: .command) == nil)
        #expect(PageTurn(key: .rightArrow, modifiers: .shift) == nil)
        #expect(PageTurn(key: .upArrow, modifiers: []) == nil)
    }

    @Test func floatingControlsNeverReserveBottomSpaceForWholePage() {
        let safe = EdgeInsets(top: 52, leading: 250, bottom: 0, trailing: 0)
        // 横移后可以避开阅读模式、线框和缩放按钮时，保留全部高度。
        let shifted = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 770, height: 758), safeArea: safe
        )
        #expect(shifted.top == 4 && shifted.bottom == 4)
        #expect(shifted.leading < shifted.trailing && shifted.trailing >= ScanViewport.toolbarWidth)
        #expect(abs(770 - shifted.leading - shifted.trailing - 802 * 0.6) < 0.001)
        let narrow = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 610, height: 888), safeArea: safe
        )
        #expect(narrow.top == 56 && narrow.bottom == 4)
        #expect(narrow.leading == narrow.trailing)
        let fullScreen = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 1920, height: 1080), safeArea: EdgeInsets()
        )
        #expect(1080 - fullScreen.top - fullScreen.bottom == 1072)
    }

    @Test func windowedControlsKeepPageNumberAfterPointerLeaves() {
        let compact = PageControlsMode(fullScreen: false)
        let hovered = PageControlsMode(fullScreen: false, pointerInside: true)
        #expect(compact.visible && !compact.expanded)
        #expect(hovered.visible && hovered.expanded)
        #expect(hovered.delay(from: compact) == .zero)
        #expect(compact.delay(from: hovered) == .milliseconds(300))
        #expect(compact.delay(from: compact) == .zero)
    }

    @Test func fullScreenControlsRevealDirectlyAndHideAfterHalfASecond() {
        let hidden = PageControlsMode(fullScreen: true)
        let hovered = PageControlsMode(fullScreen: true, pointerInside: true)
        #expect(!hidden.visible)
        #expect(hovered.visible && hovered.expanded)
        #expect(hovered.delay(from: hidden) == .zero)
        #expect(hidden.delay(from: hovered) == .milliseconds(500))
        #expect(hidden.delay(from: hidden) == .zero)
    }

    @Test func switchingFullScreenDoesNotInheritPendingDelay() {
        let windowed = PageControlsMode(fullScreen: false, pointerInside: true)
        let fullScreen = PageControlsMode(fullScreen: true, pointerInside: true)
        #expect(PageControlsMode(fullScreen: true).delay(from: windowed) == .zero)
        #expect(PageControlsMode(fullScreen: false).delay(from: fullScreen) == .zero)
    }

    @Test func controlsRemainAccessibleAwayFromBottom() {
        for fullScreen in [false, true] {
            let hovered = PageControlsMode(fullScreen: fullScreen, pointerInside: true)
            for mode in [
                PageControlsMode(fullScreen: fullScreen, focused: true),
                PageControlsMode(fullScreen: fullScreen, showingError: true),
                PageControlsMode(fullScreen: fullScreen, voiceOver: true)
            ] {
                #expect(mode == hovered)
                #expect(mode.delay(from: hovered) == .zero)
            }
        }
    }

    @Test func independentButtonsKeepPageCenteredAndPreserveBottomClearance() {
        let diameter = PageControlsLayout.buttonSize
        let gap = PageControlsLayout.spacing
        let field = PageControlsLayout.pageWidth
        #expect(diameter == 36)
        #expect(diameter == PageControlsLayout.height)
        #expect(field == 64)
        #expect(gap == 8)
        #expect(diameter + gap + field / 2 == PageControlsLayout.expandedWidth / 2)
        #expect(PageControlsLayout.height + PageControlsLayout.bottomInset == 48)
    }

    @Test func windowedTrackingCoversBothArrowsAndStaysCentered() {
        for width: CGFloat in [510, 850, 1100] {
            let bounds = CGRect(x: 0, y: 0, width: width, height: PageControlsLayout.trackingHeight)
            let region = PageControlsRegion.trackingRect(in: bounds, fullScreen: false)
            #expect(region == CGRect(x: bounds.midX - 76, y: 12, width: 152, height: 36))
            for offset: CGFloat in [-75, -58, 0, 58, 75] {
                #expect(region.contains(CGPoint(x: bounds.midX + offset, y: 30)))
            }
            #expect(!region.contains(CGPoint(x: bounds.midX - 77, y: 30)))
            #expect(!region.contains(CGPoint(x: bounds.midX + 77, y: 30)))
            #expect(!region.contains(CGPoint(x: bounds.midX, y: 55)))
        }
    }

    @Test func pointerCrossingEitherGlassGapKeepsButtonsExpanded() {
        let bounds = CGRect(x: 0, y: 0, width: 850, height: PageControlsLayout.trackingHeight)
        let region = PageControlsRegion.trackingRect(in: bounds, fullScreen: false)
        // 从页码中心经过 8 pt 间隙到两个圆形按钮的中心，途中不应启动收缩计时。
        for offset: CGFloat in [0, -32, -36, -40, -58, 32, 36, 40, 58] {
            let point = CGPoint(x: bounds.midX + offset, y: region.midY)
            let mode = PageControlsMode(fullScreen: false, pointerInside: region.contains(point))
            #expect(mode.expanded)
        }
    }

    @Test func eachButtonTracksThePendingPageAtBothEnds() throws {
        let dataset = try book()
        var position = try #require(ReadingPosition(dataset: dataset))
        for (edge, inward, outward) in [(310, PageTurn.next, PageTurn.previous), (7731, .previous, .next)] {
            try position.jump(String(edge))
            #expect(position.neighbor(outward) == nil)
            #expect(position.neighbor(inward) != nil)
            position.turn(inward)
            #expect(position.neighbor(outward) == edge)
            position.turn(outward)
            #expect(position.target == edge)
            #expect(position.neighbor(outward) == nil)
            #expect(position.neighbor(inward) != nil)
        }
    }

    @Test func fullScreenTrackingStillCoversEntireBottomStrip() {
        let bounds = CGRect(x: 0, y: 0, width: 1920, height: PageControlsLayout.trackingHeight)
        let region = PageControlsRegion.trackingRect(in: bounds, fullScreen: true)
        #expect(region == CGRect(x: 0, y: 0, width: 1920, height: 72))
        #expect(region.contains(CGPoint(x: 1, y: 1)))
        #expect(region.contains(CGPoint(x: 1919, y: 71)))
    }

    @Test @MainActor func trackingRegionPassesClicksThroughToReader() {
        let view = PageControlsRegion.TrackingView(frame: NSRect(x: 0, y: 0, width: 850, height: 72))
        for offset: CGFloat in [-58, -36, 0, 36, 58] {
            #expect(view.hitTest(NSPoint(x: 425 + offset, y: 30)) == nil)
        }
        #expect(view.hitTest(NSPoint(x: 30, y: 50)) == nil)
    }
}
