import CoreGraphics
import Foundation

/// 只解码当前页所需的标注字段。损坏的单个区域不影响同页其他区域。
nonisolated enum AnnotationDecoder {
    private struct Entry<Value: Decodable>: Decodable {
        let value: Value?
        init(from decoder: Decoder) { value = try? Value(from: decoder) }
    }

    private struct Document: Decodable {
        struct Source: Decodable { let source_page: Int }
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
    }

    private struct Glyph: Decodable {
        struct Status: Decodable { let cell: String? }
        let id, cell_id, column_id, size_class: String
        let circled: Bool?
        let geometry_status: Status?
    }

    private struct Region: Decodable {
        struct Geometry: Decodable {
            let type: String
            let points: [[CGFloat]]?
            let xyxy: [CGFloat]?
        }

        let id, `class`, column_id, glyph_id: String?
        let empty: Bool?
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
        guard let doc = try? JSONDecoder().decode(Document.self, from: data),
              doc.schema_version == "kangxi-page-annotation/2.0", doc.view_id == "original-scan",
              doc.page_id == pageID, doc.source.source_page == page,
              doc.image.width == scan.width, doc.image.height == scan.height,
              doc.image.sha256.lowercased() == scan.sha256.lowercased(),
              doc.image.coordinate_system == "pixel-top-left", doc.image.bbox_convention == "xyxy-half-open",
              !Task.isCancelled else { return nil }

        let bounds = CGRect(x: 0, y: 0, width: scan.width, height: scan.height)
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
        for entry in doc.cells ?? [] {
            if let cell = entry.value, let id = cell.id, cell.empty == false { cells[id] = cell }
        }
        for entry in doc.glyphs ?? [] {
            guard let glyph = entry.value, let cell = cells[glyph.cell_id],
                  cell.glyph_id == glyph.id, cell.column_id == glyph.column_id,
                  glyph.geometry_status?.cell != "unannotated", let points = cell.points(in: bounds) else { continue }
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
        return result
    }
}
