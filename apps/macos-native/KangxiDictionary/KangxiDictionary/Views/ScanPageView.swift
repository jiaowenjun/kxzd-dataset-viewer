import CoreGraphics
import Foundation
import SwiftUI

struct ScanPageView: View {
    let page: Int
    let scan: ReadingPosition.Scan
    @Binding var settings: ScanSettings
    @Binding var outlines: AnnotationOptions
    let fullScreen: Bool
    let root: URL
    let focusReader: () -> Void
    let retry: () -> Void
    @Environment(\.scenePhase) private var phase
    @State private var pending: ReadingBookmark?
    @State private var showingLayers = false

    var body: some View {
        ZStack {
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: page) {
            pending = nil
            showingLayers = false
        }
        .onChange(of: showingLayers) {
            if !showingLayers { outlines.preview = nil }
        }
        .onChange(of: settings) {
            guard case .loaded = scan else { return }
            pending = ReadingBookmark(page: page, settings: settings)
        }
        .task(id: pending) {
            // 连续手势结束后只保存最后的位置，避免每一帧都写偏好设置。
            guard pending != nil else { return }
            try? await Task.sleep(for: .milliseconds(250))
            if !Task.isCancelled { savePending() }
        }
        .onChange(of: phase) {
            if phase != .active {
                showingLayers = false
                savePending()
            }
        }
        .onDisappear(perform: savePending)
    }

    private func savePending() {
        guard let pending, pending.page == page else { return }
        pending.save(for: root)
        self.pending = nil
    }

    @ViewBuilder
    private var content: some View {
        switch scan {
        case .loading:
            ProgressView("正在读取第 \(String(page)) 页…")
        case .loaded(let scan):
            GeometryReader { proxy in
                let viewport = ScanViewport(
                    page: CGRect(x: 0, y: 0, width: scan.image.width, height: scan.image.height),
                    bodyFrame: scan.bodyFrame,
                    size: proxy.size, safeArea: proxy.safeAreaInsets, fullScreen: fullScreen
                )
                let rect = viewport.rect(for: settings)
                let actions = ScanZoomActions(
                    selected: settings.zoom, ratio: viewport.ratio(for: settings.zoom),
                    hasFrame: scan.bodyFrame != nil
                ) { zoom in
                    settings = viewport.changing(settings, to: zoom)
                }
                Image(scan.image, scale: 1, label: Text("康熙字典第 \(String(page)) 页扫描原图"))
                    .resizable()
                    .interpolation(.high)
                    .frame(width: rect.width, height: rect.height)
                    .shadow(color: .black.opacity(0.18), radius: actions.ratio <= 1 ? 3 : 0, y: 1)
                    .position(x: rect.midX, y: rect.midY)
                    .clipped()
                    .overlay {
                        if let annotations = scan.annotations, !outlines.visible.isEmpty {
                            ScanAnnotationOverlay(
                                annotations: annotations, visible: outlines.visible,
                                transform: viewport.annotationTransform(in: rect)
                            )
                        }
                    }
                    .overlay {
                        ScanInteraction(viewport: viewport, settings: $settings, focusReader: focusReader)
                    }
                    .contextMenu { ScanZoomMenu(actions: actions) }
                    .toolbar {
                        AnnotationControls(
                            annotations: scan.annotations, options: $outlines, presented: $showingLayers
                        )
                        ToolbarItem(placement: .primaryAction) {
                            ScanZoomButton(actions: actions)
                        }
                    }
                    .focusedSceneValue(\.scanZoomActions, actions)
                    .ignoresSafeArea(.container, edges: .top)
            }
        case .unavailable:
            ContentUnavailableView(
                "本页暂无原图",
                systemImage: "photo",
                description: Text("分集清单未收录第 \(String(page)) 页的扫描图。")
            )
        case .failed(let reason):
            ContentUnavailableView {
                Label("无法显示第 \(String(page)) 页", systemImage: "exclamationmark.triangle")
            } description: {
                Text(reason)
            } actions: {
                Button("重试", action: retry)
            }
        }
    }

    // 只让原图延伸至标题栏。优先用书页两侧的空白容纳控件，空间不足时才避开整行。
    nonisolated static func pageInsets(
        aspectRatio: CGFloat, size: CGSize, safeArea: EdgeInsets
    ) -> EdgeInsets {
        var insets = EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12)
        guard safeArea.top > 0 else { return insets }

        let height = size.height + safeArea.top - insets.top - insets.bottom
        let width = size.width - insets.leading - insets.trailing
        // 窄长窗口按宽度适配时，书页上方可能已自然留白。
        if (height - width / aspectRatio) / 2 >= safeArea.top { return insets }

        // 左侧红绿灯和侧栏开关占约 144 pt，展开的侧栏已承担这部分宽度。
        // 右侧包含线框、展开箭头、百分比菜单和文件夹。禁用线框时也保留原位置。
        let leading = max(insets.leading, 144 - safeArea.leading)
        let trailing = max(212, safeArea.top)
        // 比较两种放法的可用高度，避免窗口略窄时原图突然缩小一整行。
        let heightBetweenButtons = (size.width - leading - trailing) / aspectRatio
        if heightBetweenButtons >= height - safeArea.top {
            // 尽量居中，只在触及按钮时横移。
            let space = max(size.width - height * aspectRatio, leading + trailing)
            insets.leading = min(max(space / 2, leading), space - trailing)
            insets.trailing = space - insets.leading
        } else {
            insets.top += safeArea.top
        }
        return insets
    }
}
