import CoreGraphics
import Foundation

/// 只解码当前页所需的标注字段。损坏的单个区域不影响同页其他区域。
nonisolated enum AnnotationDecoder {
    struct Entry<Value: Decodable>: Decodable {
        let value: Value?
        init(from decoder: Decoder) { value = try? Value(from: decoder) }
    }

    struct Content: Decodable, Sendable {
        let kind, note: String
        let elements: [Entry<Region>]?
    }

    struct Seam: Decodable {
        let id, text, right_column_id, left_column_id: String
        let items: [Entry<Region>]
    }

    struct Document: Decodable {
        struct Source: Decodable { let source_page: Int }
        struct Profile: Decodable {
            struct Dimensions: Decodable {
                let width, height, large_cell_width, large_cell_height: Int
            }
            struct Rhyme: Decodable {
                let chart: PageLayout.Chart
                let body_font: String
            }
            let grid_profile, schema_version: String?
            let grid: Dimensions?
            let rhyme: Rhyme?
        }
        struct Detection: Decodable {
            struct Tail: Decodable { let source_register, side: String? }
            let fish_tail_column: Tail?
        }
        struct Image: Decodable {
            let width, height: Int
            let sha256, coordinate_system, bbox_convention: String
        }

        let schema_version, page_id, view_id: String
        let source: Source
        let image: Image
        let frame_annotation: Entry<Region>?
        let columns, regions, marks, cells: [Entry<Region>]?
        let glyphs: [Entry<Glyph>]?
        let page_layout: Entry<Profile>?
        let page_content: Entry<Content>?
        let seams: [Entry<Seam>]?
        let layout_detection: Entry<Detection>?
        let transcription: Entry<String>?
        let reading_order: Entry<[String]>?
    }

    struct Glyph: Decodable {
        struct Status: Decodable { let cell: String? }
        let id, cell_id, column_id, size_class: String
        let circled: Bool?
        let text: String?
        let ligature: Bool?
        let composition: PageLayout.Composition?
        let geometry_status: Status?
    }

    struct Region: Decodable {
        struct Geometry: Decodable {
            let type: String
            let points: [[CGFloat]]?
            let xyxy: [CGFloat]?
        }

        let id, `class`, column_id, glyph_id: String?
        let empty: Bool?
        let order, index_cp: Int?
        let grid_anchor: [CGFloat]?
        let grid_bbox: Entry<[CGFloat]>?
        let geometry_status, coordinate_space, annotation_source: String?
        let geometry: Geometry?
        let bbox_xyxy: [CGFloat]?
        let target_glyph_ids: [String]?
        let open_edges: Set<ScanAnnotations.OpenEdge>?

        func box(in page: CGRect) -> CGRect? {
            let values = geometry?.type == "bbox" ? geometry?.xyxy : bbox_xyxy
            guard let b = values, b.count == 4, b.allSatisfy(\.isFinite),
                  b[0] >= 0, b[1] >= 0, b[2] <= page.width, b[3] <= page.height,
                  b[0] < b[2], b[1] < b[3] else { return nil }
            return CGRect(x: b[0], y: b[1], width: b[2] - b[0], height: b[3] - b[1])
        }

        func points(in page: CGRect) -> [CGPoint]? {
            guard geometry_status != "unannotated" else { return nil }
            if let geometry, geometry.type == "polygon" {
                guard let vertices = geometry.points, vertices.count >= 3 else { return nil }
                var points: [CGPoint] = []
                points.reserveCapacity(vertices.count)
                for p in vertices {
                    guard p.count == 2, (0...page.width).contains(p[0]),
                          (0...page.height).contains(p[1]) else { return nil }
                    points.append(CGPoint(x: p[0], y: p[1]))
                }
                var area: CGFloat = 0
                var previous = points[points.count - 1]
                for point in points {
                    area += previous.x * point.y - point.x * previous.y
                    previous = point
                }
                return area != 0 ? points : nil
            }
            guard geometry == nil || geometry?.type == "bbox", let box = box(in: page) else { return nil }
            return [
                box.origin, CGPoint(x: box.maxX, y: box.minY),
                CGPoint(x: box.maxX, y: box.maxY), CGPoint(x: box.minX, y: box.maxY)
            ]
        }
    }

    static func decode(
        _ data: Data, page: Int, pageID: String, scan: CollectionManifest.Page.Scan
    ) -> ScanAnnotations? {
        decodePage(data, page: page, pageID: pageID, scan: scan)?.annotations
    }

    static func decodePage(
        _ data: Data, page: Int, pageID: String, scan: CollectionManifest.Page.Scan?
    ) -> PageDocument? {
        guard let doc = try? JSONDecoder().decode(Document.self, from: data),
              doc.schema_version == "kangxi-page-annotation/2.0", doc.view_id == "original-scan",
              doc.page_id == pageID, doc.source.source_page == page,
              doc.image.width > 0, doc.image.height > 0,
              doc.image.coordinate_system == "pixel-top-left", doc.image.bbox_convention == "xyxy-half-open",
              !Task.isCancelled else { return nil }
        if let scan {
            guard doc.image.width == scan.width, doc.image.height == scan.height,
                  doc.image.sha256.lowercased() == scan.sha256.lowercased() else { return nil }
        }

        let bounds = CGRect(x: 0, y: 0, width: doc.image.width, height: doc.image.height)
        var result = ScanAnnotations()
        if let frame = doc.frame_annotation?.value, frame.coordinate_space == "original-image-pixels",
           frame.geometry_status != "unannotated" {
            // ⌘9 沿用经过尺寸检查的包围框，线框则保留人工标注的八个顶点。
            if let box = frame.box(in: bounds), box.width >= bounds.width / 8, box.height >= bounds.height / 8 {
                result.bodyFrame = box
            }
            if let points = frame.points(in: bounds) {
                result.append(points, to: .frame)
                result.humanFrame = frame.annotation_source == "human"
            }
        }
        for entry in doc.columns ?? [] {
            if let column = entry.value, column.class == "body-column", let points = column.points(in: bounds) {
                result.append(points, to: .body)
            }
        }
        for entry in doc.regions ?? [] {
            if let region = entry.value, region.class == "small-text-run", let points = region.points(in: bounds) {
                result.append(points, to: .small)
            }
        }

        // 列缝字和非正文元素有独立像素框，不参与正文读序。
        for seam in doc.seams ?? [] {
            for item in seam.value?.items ?? [] {
                if let points = item.value?.points(in: bounds) { result.append(points, to: .seam) }
            }
        }
        let content = doc.page_content?.value
        for element in content?.elements ?? [] {
            if let points = element.value?.points(in: bounds) { result.append(points, to: .accessory) }
        }

        var circled = Set<String>()
        for entry in doc.marks ?? [] {
            guard let mark = entry.value else { continue }
            if mark.class == "circle" {
                circled.formUnion(mark.target_glyph_ids ?? [])
            } else if mark.class == "book-title-box", let points = mark.points(in: bounds) {
                let edges = mark.open_edges ?? []
                guard edges.isEmpty || points.count == 4 else { continue }
                result.append(points, to: .bookTitle, open: edges)
            }
        }

        // 字格以占用的 cell 为准。空格、墨迹轮廓及圆圈本身都不作为字格。
        var cells: [String: Region] = [:]
        var duplicateIDs = Set<String>()
        for entry in doc.cells ?? [] {
            if let cell = entry.value, let id = cell.id, cells.updateValue(cell, forKey: id) != nil {
                duplicateIDs.insert(id)
            }
        }
        for id in duplicateIDs { cells.removeValue(forKey: id) }
        var polygons: [String: [CGPoint]] = [:]
        var glyphIDs: [String: String] = [:]
        for entry in doc.glyphs ?? [] {
            guard let glyph = entry.value, let cell = cells[glyph.cell_id], cell.empty == false,
                  cell.glyph_id == glyph.id, cell.column_id == glyph.column_id else { continue }
            glyphIDs[glyph.cell_id] = glyph.id
            guard glyph.geometry_status?.cell != "unannotated", let points = cell.points(in: bounds) else { continue }
            polygons[glyph.cell_id] = points
            switch glyph.size_class {
            case "small":
                result.append(points, to: .smallGlyph)
            case "large":
                let hasCircle = glyph.circled == true || circled.contains(glyph.id)
                result.append(points, to: hasCircle ? .circledGlyph : .largeGlyph)
            default: continue
            }
            cells.removeValue(forKey: glyph.cell_id)
        }
        // 空格不画常规线框，只在连续选区内部衬底。
        for (id, cell) in cells where cell.empty == true && cell.glyph_id == nil {
            polygons[id] = cell.points(in: bounds)
        }
        let layout = PageLayout.build(doc, circled: circled)
        let transcript = content == nil ? Transcript.build(doc, layout: layout, circled: circled) : nil
        return PageDocument(
            annotations: result, layout: layout, transcript: transcript, content: content,
            selectionIndex: PageSelectionIndex(
                transcript: transcript, layout: layout, polygons: polygons, glyphIDs: glyphIDs
            )
        )
    }
}
