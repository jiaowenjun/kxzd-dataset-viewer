import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct ScanViewportTests {
    private let page = CGRect(x: 0, y: 0, width: 1900, height: 3300)
    private let frame = CGRect(x: 80, y: 690, width: 1530, height: 2230)

    private func viewport(frame: CGRect? = nil, width: CGFloat = 850) -> ScanViewport {
        ScanViewport(
            page: page, bodyFrame: frame, size: CGSize(width: width, height: 658),
            safeArea: EdgeInsets(top: 52, leading: 250, bottom: 0, trailing: 0), fullScreen: false
        )
    }

    @Test func pageFitPreservesOriginalHeightAndCannotDrift() {
        let view = viewport()
        let original = ScanSettings()
        let paper = view.rect(for: original)
        #expect(abs(paper.height - 702) < 0.001)
        #expect(abs(paper.maxX - (850 - ScanViewport.toolbarWidth)) < 0.001)
        #expect(abs(paper.minY - 4) < 0.001)
        #expect(view.pan(original, by: CGPoint(x: 24, y: -105)) == original)
        #expect(view.changing(ScanSettings(zoom: .custom(3)), to: .page) == original)
    }

    @Test func frameFitKeepsBothSidesAboveControls() {
        for x: CGFloat in [80, 260] {
            let body = CGRect(x: x, y: frame.minY, width: frame.width, height: frame.height)
            for width: CGFloat in [400, 510, 850] {
                let view = viewport(frame: body, width: width)
                let paper = view.rect(for: ScanSettings(zoom: .frame))
                let scale = paper.width / page.width
                #expect(paper.minX + body.minX * scale >= 0)
                #expect(paper.minX + body.maxX * scale <= width)
                #expect(paper.minY + body.minY * scale >= 4)
                #expect(paper.minY + body.maxY * scale <= 710 - 48)
                #expect(view.ratio(for: .frame) > 1)
            }
        }
    }

    private func screen(width: CGFloat = 1920, top: CGFloat = 0, fullScreen: Bool) -> ScanViewport {
        ScanViewport(
            page: page, bodyFrame: frame, size: CGSize(width: width, height: 1080 - top),
            safeArea: EdgeInsets(top: top, leading: 0, bottom: 0, trailing: 0), fullScreen: fullScreen
        )
    }

    @Test func fullScreenFrameUsesTheWholeHeightWithEqualMargins() {
        let settings = ScanSettings(zoom: .frame)
        let paper = screen(fullScreen: true).rect(for: settings)
        let scale = paper.height / page.height
        let top = paper.minY + frame.minY * scale
        let bottom = 1080 - (paper.minY + frame.maxY * scale)
        #expect(abs(top - bottom) < 0.001)
        #expect(abs(frame.height * 1.06 * scale - 1072) < 0.001)
    }

    @Test func windowedFrameReservesControlsEvenWithoutTopInset() {
        let settings = ScanSettings(zoom: .frame)
        let paper = screen(fullScreen: false).rect(for: settings)
        let scale = paper.height / page.height
        let top = paper.minY + frame.minY * scale
        let bottom = 1080 - (paper.minY + frame.maxY * scale)
        #expect(abs(bottom - top - 48) < 0.001)
        #expect(abs(frame.height * 1.06 * scale - 1024) < 0.001)
    }

    @Test func fullScreenFrameStaysCenteredWhenWidthLimitsZoomOrToolbarAppears() {
        let settings = ScanSettings(zoom: .frame)
        for width: CGFloat in [510, 800, 1920] {
            let paper = screen(width: width, fullScreen: true).rect(for: settings)
            let withToolbar = screen(width: width, top: 52, fullScreen: true).rect(for: settings)
            #expect(paper == withToolbar)
            #expect(abs(paper.minY + frame.midY * paper.height / page.height - 540) < 0.001)
        }
    }

    @Test func fullScreenReservationOnlyAffectsFrameFit() {
        let window = screen(fullScreen: false)
        let full = screen(fullScreen: true)
        for zoom: ScanZoom in [.page, .actual, .custom(2.5)] {
            let settings = ScanSettings(zoom: zoom, progress: CGPoint(x: 0.25, y: 0.75))
            #expect(window.rect(for: settings) == full.rect(for: settings))
            #expect(window.ratio(for: zoom) == full.ratio(for: zoom))
        }
    }

    @Test func fullScreenFramePanHasNoExtraBottomSpace() {
        let full = screen(fullScreen: true)
        let panned = full.pan(ScanSettings(zoom: .frame), by: CGPoint(x: 0, y: -10000))
        let rect = full.rect(for: panned)
        #expect(abs(rect.maxY - 1076) < 0.001)
        #expect(screen(top: 52, fullScreen: true).rect(for: panned) == rect)
        let reset = full.changing(panned, to: .frame)
        #expect(reset.progress == nil)
        #expect(full.rect(for: reset) == full.rect(for: ScanSettings(zoom: .frame)))
    }

    @Test func missingFrameFallsBackToWholePage() {
        let view = viewport()
        #expect(view.ratio(for: .frame) == 1)
        #expect(view.rect(for: ScanSettings(zoom: .frame)) == view.rect(for: ScanSettings()))
    }

    @Test func actualSizeUsesOnePointPerSourcePixel() {
        for width: CGFloat in [400, 850] {
            let paper = viewport(width: width).rect(for: ScanSettings(zoom: .actual))
            #expect(abs(paper.width - page.width) < 0.001)
            #expect(abs(paper.height - page.height) < 0.001)
        }
    }

    @Test func stepsMatchDesktopAndStopAtLimits() {
        #expect(ScanZoom.step(from: 1, larger: true) == .custom(1.1))
        #expect(ScanZoom.step(from: 1, larger: false) == .custom(0.9))
        #expect(ScanZoom.step(from: 1.1, larger: false) == .page)
        #expect(ScanZoom.step(from: 4.56, larger: false) == .custom(4))
        #expect(ScanZoom.step(from: 8, larger: true) == nil)
        #expect(ScanZoom.step(from: 0.5, larger: false) == nil)
    }

    @Test func toolbarPresetsMatchStepsAndResetAtOneHundredPercent() {
        let view = viewport()
        let start = ScanSettings(zoom: .custom(3), progress: .zero)
        #expect(ScanZoom.presets.first == 0.5)
        #expect(ScanZoom.presets.last == 8)
        for ratio in ScanZoom.presets {
            #expect(ScanZoom.steps.contains(ratio))
            let result = view.changing(start, to: .atRatio(ratio))
            #expect(view.ratio(for: result.zoom) == ratio)
        }
        #expect(view.changing(start, to: .atRatio(1)) == ScanSettings())
    }

    @Test func toolbarPercentageReflectsFitModeAndGestures() {
        let view = viewport(frame: frame)
        #expect(ScanZoom.percentage(view.ratio(for: .page)) == "100%")
        #expect(ScanZoom.percentage(view.ratio(for: .actual)) == "470%")
        #expect(ScanZoom.percentage(viewport().ratio(for: .frame)) == "100%")
        #expect(ScanZoom.percentage(view.ratio(for: .frame)) == "130%")
        let settings = view.magnify(ScanSettings(), by: 1.376, at: .zero)
        #expect(ScanZoom.percentage(view.ratio(for: settings.zoom)) == "138%")
    }

    @Test func magnificationPreservesThePixelUnderThePointer() {
        let view = viewport()
        let point = CGPoint(x: 465, y: 296)
        let start = ScanSettings(zoom: .custom(3))
        let result = view.magnify(start, by: 1.5, at: point)
        let before = view.rect(for: start)
        let after = view.rect(for: result)
        #expect(abs((point.x - before.minX) * 1.5 - (point.x - after.minX)) < 0.001)
        #expect(abs((point.y - before.minY) * 1.5 - (point.y - after.minY)) < 0.001)
        #expect(view.magnify(start, by: 100, at: point).zoom == .custom(8))
        #expect(view.magnify(start, by: 0.01, at: point).zoom == .custom(0.5))
        #expect(view.magnify(start, by: .nan, at: point) == start)
    }

    @Test func panStopsAtEdgesAndKeepsRelativePositionAcrossResizing() {
        let view = viewport()
        let start = ScanSettings(zoom: .custom(4))
        let leading = view.pan(start, by: CGPoint(x: 10000, y: 10000))
        #expect(leading.progress == .zero)
        let top = view.rect(for: leading)
        #expect(abs(top.minX - 12) < 0.001)
        #expect(abs(top.minY - 56) < 0.001)
        let trailing = view.pan(leading, by: CGPoint(x: -10000, y: -10000))
        #expect(trailing.progress == CGPoint(x: 1, y: 1))
        for width: CGFloat in [510, 850] {
            let end = viewport(width: width).rect(for: trailing)
            #expect(abs(end.maxX - (width - 12)) < 0.001)
            #expect(abs(end.maxY - (710 - 52)) < 0.001)
        }
    }

    @Test func frameAnnotationMustMatchTheDisplayedScan() {
        let scan = CollectionManifest.Page.Scan(path: "page.jpg", width: 1900, height: 3300, sha256: "abc")
        func read(_ box: String, id: String = "p312", digest: String = "abc") -> CGRect? {
            let data = Data("""
            {"schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan","source":{"source_page":312},
             "page_id":"\(id)","image":{"path":"page.jpg","width":1900,"height":3300,"sha256":"\(digest)",
             "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
             "frame_annotation":{"coordinate_space":"original-image-pixels","bbox_xyxy":\(box)}}
            """.utf8)
            return AnnotationDecoder.decode(data, page: 312, pageID: "p312", scan: scan)?.bodyFrame
        }
        let valid = "[80,690,1610,2920]"
        #expect(read(valid) == frame)
        #expect(read(valid, id: "p313") == nil)
        #expect(read(valid, digest: "different") == nil)
        for box in ["null", "[]", "[10,20,30]", "[-1,1,1600,3000]", "[10,20,1950,3000]",
                    "[80,690,1,2920]", "[80,690,81,691]"] {
            #expect(read(box) == nil)
        }
    }

    @Test func bookmarkRoundTripAndCorruptData() throws {
        let settings = ScanSettings(zoom: .custom(2.5), progress: CGPoint(x: 0.75, y: 0.2))
        let bookmark = ReadingBookmark(page: 313, settings: settings)
        let data = try JSONEncoder().encode(bookmark)
        #expect(ReadingBookmark.decode(data) == bookmark)
        #expect(ReadingBookmark.decode(Data("bad".utf8)) == nil)
        for invalid in [
            ScanSettings(zoom: .custom(15)), ScanSettings(zoom: .actual, progress: CGPoint(x: -1, y: 0))
        ] {
            let data = try JSONEncoder().encode(ReadingBookmark(page: 312, settings: invalid))
            #expect(ReadingBookmark.decode(data) == nil)
        }
    }

    @Test func savedLocationsAreScopedToDatasetRoot() {
        let first = ReadingBookmark.key(for: URL(fileURLWithPath: "/fixture/one"))
        let same = ReadingBookmark.key(for: URL(fileURLWithPath: "/fixture/one/"))
        let other = ReadingBookmark.key(for: URL(fileURLWithPath: "/fixture/two"))
        #expect(first == same)
        #expect(first != other)
        #expect(!first.contains("/fixture/one"))
    }
}
