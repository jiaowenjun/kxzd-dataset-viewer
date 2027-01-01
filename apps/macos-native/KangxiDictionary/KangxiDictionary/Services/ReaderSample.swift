import Foundation
#if DEBUG
import CoreGraphics
import SwiftUI
#endif

/// UI 测试不打开用户书签、不写阅读进度、不启动下载或检查更新。
nonisolated enum ReaderSample {
    #if DEBUG
    static let active = ProcessInfo.processInfo.environment["KXZD_UI_SAMPLE"] == "1"
    static let scheme: ColorScheme? = active
        ? (ProcessInfo.processInfo.environment["KXZD_UI_DARK"] == "1" ? .dark : .light) : nil
    static let pages = [310, 312, 313, 328, 330, 776, 792, 7731]
    static let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
    private static let registers = [
        310: "子集上", 312: "子集上 一部", 330: "子集上 丨部", 776: "子集下 又部", 792: "丑集上"
    ]

    static func book(online: Bool = false) -> LocalDataset {
        let groups = [("子集", Array(pages.prefix(6))), ("丑集", [792]), ("補遺", [7731])]
        let partial = !online && ProcessInfo.processInfo.environment["KXZD_UI_PARTIAL"] == "1"
        let collections = groups.prefix(partial ? 1 : groups.count).enumerated().map { index, group in
            let (name, numbers) = group
            let volume = Volume(id: name, name: name, order: index, manifest: name + "/manifest.json")
            let entries = numbers.map {
                CollectionManifest.Page(page: $0, page_id: CorrectionRecord.identifier($0),
                                        image_status: "not_available", image: nil)
            }
            return LocalCollection(volume: volume, folder: root.appending(path: name), pages: entries,
                                   withoutAnnotation: [], blankPages: index == 0 ? [329] : [])
        }
        var dataset = LocalDataset(root: root, collections: collections, skipped: groups.dropFirst(collections.count).map(\.0))
        if online {
            // 补缺只更换样书页目。没有可下载的文件，原图与索引仍来自内存。
            let manifest = DownloadManifest(version: "sample", revision: "sample", base: "", files: [])
            dataset.online = OnlineResources(manifest: manifest, directory: root)
        }
        return dataset
    }

    static func contents(for dataset: LocalDataset) -> [ContentsNode] {
        dataset.collections.flatMap { collection in
            let nodes = ContentsNode.build(from: collection.pages.compactMap { entry in
                registers[entry.page].map { (entry.page, $0) }
            })
            guard let first = collection.pages.first else { return [ContentsNode]() }
            return ContentsNode(level: .collection, title: collection.volume.name, page: first.page)
                .fillingContents(with: nodes)
        }
    }

    static func index(for dataset: LocalDataset) -> BookSearchIndex {
        BookSearchIndex(collections: dataset.collections.map { collection in
            collection.pages.map { SearchLeaf(page: $0.page, text: "一二", register: registers[$0.page]) }
        })
    }

    static func page(_ number: Int) -> LoadedPage? {
        guard pages.contains(number),
              let context = CGContext(data: nil, width: 200, height: 300, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
        else { return nil }
        context.setFillColor(red: 0.97, green: 0.93, blue: 0.83, alpha: 1)
        context.fill(CGRect(x: 0, y: 0, width: 200, height: 300))
        context.setFillColor(gray: 0.12, alpha: 1)
        for y in [273, 257, 249] { context.fill(CGRect(x: 161, y: y, width: 18, height: 2)) }
        context.setStrokeColor(gray: 0.12, alpha: 1)
        context.stroke(CGRect(x: 20, y: 44, width: 160, height: 240))
        let json = """
        {"schema_version":"kangxi-page-annotation/2.0","view_id":"original-scan",
         "page_id":"\(CorrectionRecord.identifier(number))","source":{"source_page":\(number)},
         "image":{"width":200,"height":300,"sha256":"sample","coordinate_system":"pixel-top-left","bbox_convention":"xyxy-half-open"},
         "frame_annotation":{"coordinate_space":"original-image-pixels","bbox_xyxy":[20,16,180,256]},
         "page_layout":{"grid_profile":"kangxi-wuyingdian-v1"},
         "columns":[{"id":"C","class":"body-column","order":0,"grid_bbox":[14,0,16,24],"bbox_xyxy":[160,16,180,256]}],
         "cells":[{"id":"A","column_id":"C","empty":false,"glyph_id":"a","grid_bbox":[14,0,16,2],"bbox_xyxy":[160,16,180,36]},
                  {"id":"B","column_id":"C","empty":false,"glyph_id":"b","grid_bbox":[14,2,16,4],"bbox_xyxy":[160,36,180,56]}],
         "glyphs":[{"id":"a","cell_id":"A","column_id":"C","text":"一","size_class":"large"},
                   {"id":"b","cell_id":"B","column_id":"C","text":"二","size_class":"large"}],
         "reading_order":["a","b"],"transcription":"一二"}
        """
        guard let doc = AnnotationDecoder.decodePage(Data(json.utf8), page: number,
                                                     pageID: CorrectionRecord.identifier(number), scan: nil) else { return nil }
        return LoadedPage(image: context.makeImage(), document: doc, imageError: nil,
                          prepared: PreparedPage(document: doc, fonts: BookFonts(large: nil, small: nil)))
    }
    #else
    static let active = false
    #endif

    static let isolated = active || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
}
