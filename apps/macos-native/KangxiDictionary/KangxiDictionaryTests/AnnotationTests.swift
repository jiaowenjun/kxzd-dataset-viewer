import CoreGraphics
import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct AnnotationTests {
    private let header = """
    "schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
    "source":{"source_page":316},"page_id":"kwyd-00316",
    "image":{"width":200,"height":400,"sha256":"abc",
             "coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"}
    """

    private func decode(_ fields: String, header: String? = nil) -> ScanAnnotations? {
        let data = Data("{\(header ?? self.header),\(fields)}".utf8)
        let image = CollectionManifest.Page.Scan(path: "p.jpg", width: 200, height: 400, sha256: "ABC")
        return AnnotationDecoder.decode(data, page: 316, pageID: "kwyd-00316", scan: image)
    }

    @Test func rejectsWrongPageViewSchemaAndCoordinates() {
        let fields = #""columns":[{"class":"body-column","bbox_xyxy":[1,2,30,40]}]"#
        #expect(decode(fields)?.layers[.body]?.count == 1)
        for part in ["2.0", "original-scan", "kwyd-00316", ":316", ":400", "abc", "pixel-top-left", "xyxy-half-open"] {
            let invalid = header.replacingOccurrences(of: part, with: part == ":316" ? ":317" : part + "1")
            #expect(decode(fields, header: invalid) == nil)
        }
    }

    @Test func humanFrameUsesVerticesWhileZoomUsesTheBox() throws {
        let result = try #require(decode("""
        "frame_annotation":{"annotation_source":"human","coordinate_space":"original-image-pixels",
        "bbox_xyxy":[10,10,190,390],"geometry":{"type":"polygon",
        "points":[[10,18],[95,14],[190,10],[187,200],[185,385],[100,388],[15,390],[12,200]]}}
        """))
        #expect(result.humanFrame)
        #expect(result.bodyFrame == CGRect(x: 10, y: 10, width: 180, height: 380))
        let shape = try #require(result.layers[.frame])
        #expect(shape.outline.contains(CGPoint(x: 100, y: 100)))
        #expect(!shape.outline.contains(CGPoint(x: 11, y: 11)))
        #expect(result.available(in: .frame) == [.frame])
    }

    @Test func separatesNineLayersAndOmitsFishTailAndEmptyCells() throws {
        let result = try #require(decode("""
        "frame_annotation":{"coordinate_space":"original-image-pixels","geometry":{"type":"bbox","xyxy":[0,0,200,400]}},
        "seams":[{"id":"g","text":"開","left_column_id":"a","right_column_id":"b","items":[{"bbox_xyxy":[5,40,15,50]}]}],
        "page_content":{"kind":"seal_leaf","note":"钤印","elements":[{"bbox_xyxy":[10,350,80,380]}]},
        "columns":[{"class":"body-column","bbox_xyxy":[10,10,60,340]},
                   {"class":"fish-tail-column","bbox_xyxy":[1,10,9,340]}],
        "regions":[{"class":"small-text-run","bbox_xyxy":[30,110,60,340]}],
        "cells":[
          {"id":"a","glyph_id":"A","column_id":"c","empty":false,"bbox_xyxy":[10,10,60,60]},
          {"id":"b","glyph_id":"B","column_id":"c","empty":false,"bbox_xyxy":[10,60,60,110]},
          {"id":"s","glyph_id":"S","column_id":"c","empty":false,"bbox_xyxy":[30,110,60,140]},
          {"id":"e","glyph_id":"E","column_id":"c","empty":true,"bbox_xyxy":[30,140,60,170]}],
        "glyphs":[
          {"id":"B","cell_id":"b","column_id":"c","size_class":"large","circled":true},
          {"id":"A","cell_id":"a","column_id":"c","size_class":"large"},
          {"id":"S","cell_id":"s","column_id":"c","size_class":"small"},
          {"id":"E","cell_id":"e","column_id":"c","size_class":"small"}],
        "marks":[{"class":"circle","target_glyph_ids":["B"],"bbox_xyxy":[20,70,50,100]},
                 {"class":"book-title-box","bbox_xyxy":[30,110,60,140]}]
        """))
        for layer in AnnotationLayer.allCases { #expect(result.layers[layer]?.count == 1) }
        #expect(result.layers[.circledGlyph]?.outline.boundingRect == CGRect(x: 10, y: 60, width: 50, height: 50))
        #expect(!result.humanFrame)
        #expect(result.available(in: .inline) == [.bookTitle, .circledGlyph, .seam, .accessory])
    }

    @Test func circleReferencesAreIndependentOfGlyphFlagsAndInvalidLinksAreSkipped() throws {
        let result = try #require(decode("""
        "marks":[{"class":"circle","target_glyph_ids":["A"]}],
        "cells":[
          {"id":"a","glyph_id":"A","column_id":"c","empty":false,"bbox_xyxy":[1,1,5,5]},
          {"id":"b","glyph_id":"B","column_id":"c","empty":false,"bbox_xyxy":[1,5,5,9]},
          {"id":"d","glyph_id":"D","column_id":"c","empty":false,"bbox_xyxy":[1,9,5,13]}],
        "glyphs":[
          {"id":"A","cell_id":"a","column_id":"c","size_class":"large"},
          {"id":"B","cell_id":"b","column_id":"c","size_class":"large","circled":true},
          {"id":"X","cell_id":"d","column_id":"c","size_class":"large"},
          {"id":"D","cell_id":"d","column_id":"other","size_class":"small"},
          {"id":"D","cell_id":"d","column_id":"c","size_class":"large","geometry_status":{"cell":"unannotated"}}]
        """))
        #expect(result.layers[.circledGlyph]?.count == 2)
        #expect(result.available(in: .glyph).isEmpty)
    }

    @Test func badRegionsDoNotHideTheirValidNeighbors() throws {
        let result = try #require(decode("""
        "regions":[null,{"class":"small-text-run","bbox_xyxy":[0,0,"x",2]},
          {"class":"small-text-run","bbox_xyxy":[0,0,200,401]},
          {"class":"small-text-run","bbox_xyxy":[5,0,5,10]},
          {"class":"small-text-run","geometry_status":"unannotated","bbox_xyxy":[0,0,2,2]},
          {"class":"small-text-run","geometry":{"type":"polygon","points":[[0,0],[2,2],[4,4]]}},
          {"class":"small-text-run","geometry":{"type":"polygon","points":[[0,0],[2,2],[1,4]]}},
          {"class":"small-text-run","bbox_xyxy":[10,20,20,30]}],
        "marks":[{"class":"book-title-box","open_edges":["left"],"bbox_xyxy":[1,2,3,4]}]
        """))
        #expect(result.layers[.small]?.count == 2)
        #expect(result.layers[.bookTitle] == nil)
        #expect(result.bodyFrame == nil)
    }

    @Test func titleOpeningsPreserveFillAndOnlyRoundClosedCorners() throws {
        for (edges, corners) in [("[]", 4), (#"["top"]"#, 2), (#"["bottom"]"#, 2), (#"["top","bottom"]"#, 0)] {
            let result = try #require(decode("""
            "marks":[{"class":"book-title-box","open_edges":\(edges),"bbox_xyxy":[10,10,30,90]}]
            """))
            let drawing = try #require(result.layers[.bookTitle])
            var curves = 0
            drawing.outline.forEach { if case .quadCurve = $0 { curves += 1 } }
            #expect(curves == corners)
            #expect(drawing.titleFill.contains(CGPoint(x: 20, y: 50)))
            let ink = drawing.outline.strokedPath(StrokeStyle(lineWidth: 1))
            #expect(ink.contains(CGPoint(x: 20, y: 10)) == !edges.contains("top"))
            #expect(ink.contains(CGPoint(x: 20, y: 90)) == !edges.contains("bottom"))
            #expect(ink.contains(CGPoint(x: 10, y: 50)))
            #expect(ink.contains(CGPoint(x: 30, y: 50)))
        }
    }

    @Test func layerOrderAndGroupsEachCoverEveryLayerOnce() {
        let grouped = AnnotationLayer.Group.allCases.flatMap(\.layers)
        for list in [grouped, AnnotationLayer.drawOrder] {
            #expect(list.count == AnnotationLayer.allCases.count)
            #expect(Set(list) == Set(AnnotationLayer.allCases))
        }
        #expect(AnnotationLayer.drawOrder.first == .smallGlyph)
        #expect(AnnotationLayer.drawOrder.last == .frame)
    }

    @Test func groupChangesOnlyLayersAvailableOnThisPage() throws {
        let page = try #require(decode(#""marks":[{"class":"book-title-box","bbox_xyxy":[1,2,3,4]}]"#))
        var options = AnnotationOptions()
        #expect(options.enabled == [.largeGlyph, .bookTitle, .circledGlyph])
        #expect(options.visible.isEmpty)
        options.shown = true
        for layer in page.available(in: .inline) { options.set(layer, enabled: false) }
        #expect(options.visible == [.largeGlyph, .circledGlyph])
        options.shown = false
        #expect(options.enabled == [.largeGlyph, .circledGlyph])
    }

    @Test func hoverTemporarilyOverridesBothVisibilityAndChecks() {
        var options = AnnotationOptions()
        options.hover([.smallGlyph], inside: true)
        #expect(options.visible == [.smallGlyph])
        options.hover(AnnotationLayer.Group.frame.layers, inside: true)
        options.hover([.smallGlyph], inside: false)
        #expect(options.visible == [.frame, .body, .small])
        options.hover(AnnotationLayer.Group.frame.layers, inside: false)
        #expect(options.visible.isEmpty)
        options.shown = true
        options.hover([.frame], inside: true)
        options.set(.largeGlyph, enabled: false)
        #expect(options.visible == [.frame])
        options.hover([.frame], inside: false)
        #expect(options.visible == [.bookTitle, .circledGlyph])
    }

    @Test func onlyCheckedLayersSurviveRelaunchIncludingEmptyChoice() throws {
        let suite = "AnnotationTests.\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var current = AnnotationOptions.load(from: defaults)
        let other = current
        current.enabled = [.frame, .small]
        current.shown = true
        current.hover([.body], inside: true)
        current.save(to: defaults)
        let restored = AnnotationOptions.load(from: defaults)
        #expect(restored.enabled == [.frame, .small])
        #expect(!restored.shown && restored.preview == nil)
        #expect(other.enabled == [.largeGlyph, .bookTitle, .circledGlyph])
        current.enabled = []
        current.save(to: defaults)
        #expect(AnnotationOptions.load(from: defaults).enabled.isEmpty)
    }

    @Test func mappedPointsFollowTheDisplayedImageInEveryZoomMode() {
        let page = CGRect(x: 0, y: 0, width: 1900, height: 3300)
        for fullScreen in [false, true] {
            let viewport = ScanViewport(
                page: page, bodyFrame: CGRect(x: 80, y: 690, width: 1530, height: 2230),
                size: CGSize(width: 610, height: 858),
                safeArea: EdgeInsets(top: 52, leading: 250, bottom: 0, trailing: 0), fullScreen: fullScreen
            )
            for zoom in [ScanZoom.page, .frame, .actual, .custom(0.5), .custom(8)] {
                let settings = viewport.pan(ScanSettings(zoom: zoom), by: CGPoint(x: 174, y: -315))
                let paper = viewport.rect(for: settings)
                let transform = viewport.annotationTransform(in: paper)
                #expect(CGPoint.zero.applying(transform) == paper.origin)
                let bottom = CGPoint(x: page.width, y: page.height).applying(transform)
                #expect(abs(bottom.x - paper.maxX) < 0.001 && abs(bottom.y - paper.maxY) < 0.001)
                let middle = CGPoint(x: page.midX, y: page.midY).applying(transform)
                #expect(abs(middle.x - paper.midX) < 0.001 && abs(middle.y - paper.midY) < 0.001)
            }
        }
    }
}
