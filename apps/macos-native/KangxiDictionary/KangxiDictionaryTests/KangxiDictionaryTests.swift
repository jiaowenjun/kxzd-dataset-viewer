//
//  KangxiDictionaryTests.swift
//  KangxiDictionaryTests
//
//  Created by 焦文均 on 2027/1/1.
//

import Foundation
import SwiftUI
import Testing
@testable import KangxiDictionary

struct KangxiDictionaryTests {
    @Test func volumeAndRadicalStartPages() throws {
        let roots = ContentsNode.build(from: [
            (310, "{子集上 一}"),
            (312, "{子集上 一部 一}"),
            (314, "{子集上 一部 二}"),
            (330, "{子集上 丨部 一畫 二畫 十}"),
            (398, "{子集中 一}"),
            (400, "{子集中 人部 一}"),
        ])
        let root = try #require(roots.first)
        let first = try #require(root.children.first)
        #expect(root.title == "子集")
        #expect(root.page == 310)
        #expect(root.id != first.id)
        #expect(root.children.map(\.page) == [310, 398])
        #expect(first.children.map(\.title) == ["一部", "丨部"])
        #expect(first.children.map(\.page) == [312, 330])
        let match = try #require(root.matching("人部"))
        #expect(match.children.map(\.title) == ["子集中"])
        let target = try #require(match.children.first?.children.first)
        let path = try #require(root.path(to: target.id))
        #expect(path.map(\.title) == ["子集", "子集中", "人部"])
    }

    @Test func supplementsUseSeparateRoots() {
        let roots = ContentsNode.build(from: [
            (7390, "{補遺總目 一}"),
            (7414, "{子集補遺 一}"),
            (7536, "{備考總目 一}"),
            (7564, "{子集備考 一}"),
        ])
        #expect(roots.map(\.title) == ["補遺", "備考"])
        #expect(roots.map(\.page) == [7390, 7536])
        #expect(roots.last?.children.last?.title == "子集備考")
    }

    @Test func radicalVariantsShareOneEntry() throws {
        let roots = ContentsNode.build(from: [
            (1408, "{寅集上 𡯁部 一}"),
            (1410, "{寅集上 尢部 二}"),
        ])
        let volume = try #require(roots.first?.children.first)
        #expect(volume.children.map(\.title) == ["尢部"])
    }

    @Test func scanLookupUsesManifestPages() throws {
        let root = URL(fileURLWithPath: "/fixture", isDirectory: true)
        let volume = Volume(id: "buyi", name: "補遺", order: 13, manifest: "補遺/manifest.json")
        let pages = try JSONDecoder().decode([CollectionManifest.Page].self, from: Data("""
        [
          {"page":7390,"page_id":"kwyd-07390","image_status":"not_available","image":null},
          {"page":7536,"page_id":"kwyd-07536","image_status":"available",
           "image":{"path":"images/13_0077_L.jpg","width":1899,"height":3261,"sha256":"sample"}}
        ]
        """.utf8))
        let collection = LocalCollection(
            volume: volume, folder: root.appending(path: "data/補遺"), pages: pages,
            withoutAnnotation: [], blankPages: []
        )
        let dataset = LocalDataset(root: root, collections: [collection], skipped: [])
        let page = try #require(dataset.page(7536))
        let scan = try #require(page.entry.image)
        let url = try #require(DatasetService.relativeFile(scan.path, in: page.folder))
        #expect(url.path.hasSuffix("/data/補遺/images/13_0077_L.jpg"))
        #expect(dataset.page(7390)?.entry.image?.path == nil)
        #expect(dataset.page(7535)?.entry.page == nil)
    }

    @Test func invalidScanPathsAreRejected() {
        let folder = URL(fileURLWithPath: "/fixture/data/子集", isDirectory: true)
        for path in ["", "/other.jpg", "../other.jpg", "images/../other.jpg", "images\\page.jpg"] {
            #expect(DatasetService.relativeFile(path, in: folder) == nil)
        }
    }

    @Test func scanUsesFullWindowHeightWhenControlsFit() {
        let insets = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 960, height: 658),
            safeArea: EdgeInsets(top: 52, leading: 250, bottom: 0, trailing: 0)
        )
        #expect(insets.top == 4 && insets.bottom == 4)
        #expect(insets.leading == insets.trailing)

        let fullScreen = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 760, height: 960), safeArea: EdgeInsets()
        )
        #expect(fullScreen == EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12))
    }

    @Test func scanClearsWindowControlsWithCollapsedSidebar() {
        let insets = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 1000, height: 908),
            safeArea: EdgeInsets(top: 52, leading: 0, bottom: 0, trailing: 0)
        )
        #expect(insets.leading >= 188 && insets.trailing >= ScanViewport.toolbarWidth)
        #expect(insets.top == 4 && insets.bottom == 4)
    }

    @Test func searchNavigationClearsTheTopOfThePageExceptInFullScreenFrameFit() {
        let page = CGRect(x: 0, y: 0, width: 600, height: 1000)
        let frame = page.insetBy(dx: 50, dy: 100)
        var viewport = ScanViewport(
            page: page, bodyFrame: frame, size: CGSize(width: 1100, height: 748),
            safeArea: EdgeInsets(top: 52, leading: 250, bottom: 0, trailing: 0),
            fullScreen: false, searchNavigation: true
        )
        #expect(viewport.rect(for: ScanSettings()).minY >= 56)
        viewport.searchNavigation = false
        #expect(abs(viewport.rect(for: ScanSettings()).minY - 4) < 0.001)
        var full = ScanViewport(page: page, bodyFrame: frame, size: viewport.size,
                                safeArea: viewport.safeArea, fullScreen: true)
        let settings = ScanSettings(zoom: .frame)
        let before = full.rect(for: settings)
        full.searchNavigation = true
        #expect(full.rect(for: settings) == before)
    }

    @Test func narrowerToolbarLetsMorePagesUseFullHeight() {
        // 收起侧栏时，旧工具栏右侧的 264 pt 会迫使书页移到整行按钮下方。
        let size = CGSize(width: 990, height: 908)
        let safe = EdgeInsets(top: 52, leading: 0, bottom: 0, trailing: 0)
        let old = ScanPageView.pageInsets(aspectRatio: 0.6, size: size, safeArea: safe, trailingControls: 264)
        let current = ScanPageView.pageInsets(aspectRatio: 0.6, size: size, safeArea: safe)
        #expect(old.top == 56 && current.top == 4)
        #expect(current.leading >= 188 && current.trailing >= 224)
        #expect(abs(size.width - current.leading - current.trailing - 952 * 0.6) < 0.001)
    }

    @Test func narrowScanAvoidsModeLayerAndZoomControls() {
        let safeArea = EdgeInsets(top: 52, leading: 250, bottom: 0, trailing: 0)
        let beside = ScanPageView.pageInsets(
            aspectRatio: 0.6, size: CGSize(width: 850, height: 888), safeArea: safeArea
        )
        #expect(beside.top == 4 && beside.trailing >= ScanViewport.toolbarWidth)
        for width: CGFloat in [510, 610, 720] {
            let below = ScanPageView.pageInsets(
                aspectRatio: 0.6, size: CGSize(width: width, height: 858), safeArea: safeArea
            )
            #expect(below.top == safeArea.top + 4 && below.bottom == 4)
        }
        for width: CGFloat in [780, 860] {
            let collapsed = ScanPageView.pageInsets(
                aspectRatio: 0.6, size: CGSize(width: width, height: 908),
                safeArea: EdgeInsets(top: 52, leading: 0, bottom: 0, trailing: 0)
            )
            #expect(collapsed.top == 56 && collapsed.bottom == 4)
        }
    }
}
