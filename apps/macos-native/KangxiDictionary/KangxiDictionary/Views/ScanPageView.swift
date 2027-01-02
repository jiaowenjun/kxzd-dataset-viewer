import CoreGraphics
import Foundation
import SwiftUI

struct ScanPageView: View {
    let page: Int
    let location: String
    let scan: ReadingPosition.Scan
    @Binding var settings: ScanSettings
    @Binding var outlines: AnnotationOptions
    @Binding var preferences: ReaderPreferences
    let selection: SelectionController
    let searchNavigation: Bool
    let turn: (PageTurn) -> Void
    let fullScreen: Bool
    let bookmarkRoot: URL?
    let focusReader: () -> Void
    let retry: () -> Void
    @Environment(\.scenePhase) private var phase
    @State private var pending: ReadingBookmark?
    @State private var showingLayers = false
    @GestureState private var translation: CGFloat = 0

    var body: some View {
        ZStack {
            content
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .onChange(of: page) {
            pending = nil
            showingLayers = false
        }
        .onChange(of: preferences.mode) {
            showingLayers = false
            outlines.preview = nil
            focusReader()
        }
        .onChange(of: showingLayers) {
            if !showingLayers { outlines.preview = nil }
        }
        .onChange(of: settings) {
            guard case .loaded = scan, bookmarkRoot != nil else { return }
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
        guard let pending, pending.page == page, let bookmarkRoot else { return }
        pending.save(for: bookmarkRoot)
        self.pending = nil
    }

    @ViewBuilder
    private var content: some View {
        switch scan {
        case .loading:
            ProgressView("正在读取第 \(String(page)) 页…")
        case .loaded(let current):
            GeometryReader { proxy in
                spread(current, in: proxy)
                    .ignoresSafeArea(.container, edges: .top)
            }
        case .unavailable:
            unavailable("本页暂无可读内容", reason: "第 \(String(page)) 页缺少扫描图和可读取的标注。请检查分集和磁盘连接。")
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

    private func spread(_ current: LoadedPage, in proxy: GeometryProxy) -> some View {
        let panes = ReaderPanes(width: proxy.size.width, preferences: preferences, translation: translation)
        // 书衣、印记等没有正文。在单栏复刻模式保留原图，双栏和纯文本模式显示标注说明。
        let showScan = panes.mode == .scan || (!panes.divided && panes.mode == .replica
            && current.document?.content != nil && current.document?.layout == nil && current.image != nil)
        let scanViewport = current.image.flatMap { image -> ScanViewport? in
            guard panes.divided || showScan else { return nil }
            return ScanViewport(
                page: CGRect(x: 0, y: 0, width: image.width, height: image.height),
                bodyFrame: current.bodyFrame,
                size: CGSize(width: panes.divided ? panes.left : panes.right, height: proxy.size.height),
                safeArea: proxy.safeAreaInsets, fullScreen: fullScreen,
                trailingControls: panes.divided ? 0 : ScanViewport.toolbarWidth,
                searchNavigation: searchNavigation
            )
        }
        let replica = panes.mode.includesText || panes.mode == .scan ? nil : current.prepared?.replica
        let replicaViewport = replica.map { value in
            var safe = proxy.safeAreaInsets
            safe.leading += panes.left
            return ScanViewport(
                page: ReplicaPaper.page, bodyFrame: value.paper.focus,
                size: CGSize(width: panes.right, height: proxy.size.height),
                safeArea: safe, fullScreen: fullScreen, searchNavigation: searchNavigation
            )
        }
        let (scanView, replicaView) = ScanViewport.facingPages(
            scan: scanViewport, replica: replicaViewport,
            besideText: panes.mode == .compareText && current.document?.transcript != nil && current.prepared != nil,
            settings: settings
        )
        let primary = scanView?.bodyFrame != nil ? scanView : replicaView ?? scanView
        let actions = primary.map(zoomActions)
        let available = ScanAnnotations.combining(
            scanView == nil ? nil : current.annotations, replica?.annotations
        )

        return HStack(spacing: 0) {
            if panes.divided {
                original(current, viewport: scanView, secondaryCopy: panes.mode.includesText || replica != nil)
                    .frame(width: panes.left)
                Divider().frame(width: ReaderPanes.divider)
            }
            Group {
                if showScan {
                    original(current, viewport: scanView)
                } else if current.document != nil && current.prepared == nil {
                    ProgressView("正在准备排版…")
                } else if panes.mode.includesText, let text = current.document?.transcript,
                          let prepared = current.prepared {
                    TranscriptView(
                        id: current.id, transcript: text, runs: prepared.runs,
                        fontSize: $preferences.fontSize, selection: selection, turn: turn
                    )
                    .modifier(TranscriptPanel())
                    .padding(.top, proxy.safeAreaInsets.top)
                    .padding(.bottom, PageControlsLayout.height + PageControlsLayout.bottomInset)
                } else if let replica, let viewport = replicaView {
                    paper(.replica, viewport, annotations: replica.annotations) { rect in
                        ReplicaRenderer(replica: replica, transform: viewport.annotationTransform(in: rect),
                                        selection: selection.projection)
                            .accessibilityLabel("康熙字典第 \(String(page)) 页复刻排版")
                    }
                } else if let content = current.document?.content {
                    Text(content.note)
                        .multilineTextAlignment(.center)
                        .foregroundStyle(.secondary)
                        .padding()
                } else {
                    unavailable(
                        panes.mode.includesText ? "本页暂无纯文本" : "本页无法复刻排版",
                        reason: current.document == nil ? "标注缺失或与本页不符。" :
                            (panes.mode.includesText ? "未找到正文转写。" : "字格缺失或版式不受支持。")
                    )
                }
            }
            .frame(width: panes.right)
            .frame(maxHeight: .infinity)
            .clipped()
        }
        .frame(maxHeight: .infinity)
        .overlay(alignment: .leading) {
            if panes.divided { divider(panes, width: proxy.size.width) }
        }
        .toolbar {
            if let actions {
                AnnotationControls(annotations: available, options: $outlines, presented: $showingLayers)
                ToolbarItem(placement: .primaryAction) { ScanZoomButton(actions: actions) }
            }
        }
        .focusedSceneValue(\.scanZoomActions, actions)
        .onChange(of: selection.reveal, initial: true) {
            guard let request = selection.reveal else { return }
            reveal(in: scanView, replica: replicaView, request: request)
        }
        .onChange(of: replicaView != nil) {
            if replicaView != nil { reveal(in: scanView, replica: replicaView) }
        }
        .onChange(of: panes.mode) {
            showingLayers = false
            outlines.preview = nil
            reveal(in: scanView, replica: replicaView)
        }
    }

    private func reveal(
        in scan: ScanViewport?, replica: ScanViewport?, request: SelectionController.Reveal? = nil
    ) {
        guard selection.value != nil else { return }
        let centered = request?.centered == true
        let left = scan?.location(for: selection.projection.scan, settings: settings, centered: centered)
        let right = replica?.location(for: selection.projection.replica, settings: settings, centered: centered)
        let startOnRight = request?.source == .replica || left == nil
        guard let primary = startOnRight ? right : left else { return }
        let result = primary.applying(to: settings, alongside: startOnRight ? left : right, centered: centered)
        if result != settings { settings = result }
    }

    @ViewBuilder
    private func original(_ current: LoadedPage, viewport: ScanViewport?, secondaryCopy: Bool = false) -> some View {
        if let image = current.image, let viewport {
            paper(.scan, viewport, annotations: current.annotations, secondaryCopy: secondaryCopy) { rect in
                Image(image, scale: 1, label: Text("康熙字典第 \(String(page)) 页扫描原图"))
                    .resizable()
                    .interpolation(.high)
                    .frame(width: rect.width, height: rect.height)
                    .shadow(color: .black.opacity(0.18), radius: viewport.ratio(for: settings.zoom) <= 1 ? 3 : 0, y: 1)
                    .position(x: rect.midX, y: rect.midY)
            }
        } else {
            unavailable("本页暂无原图", reason: current.imageError ?? "分集清单未收录扫描图。")
        }
    }

    private func unavailable(_ title: String, reason: String) -> some View {
        ContentUnavailableView {
            Label(title, systemImage: "doc.questionmark")
        } description: {
            Text(reason + "可从工具栏切换阅读模式。")
        } actions: {
            Button("重试", action: retry)
        }
    }

    private func zoomActions(_ viewport: ScanViewport) -> ScanZoomActions {
        ScanZoomActions(
            selected: settings.zoom, ratio: viewport.ratio(for: settings.zoom), hasFrame: viewport.bodyFrame != nil
        ) { zoom in
            settings = viewport.changing(settings, to: zoom)
        }
    }

    private func paper<Content: View>(
        _ side: SelectionPaper, _ viewport: ScanViewport, annotations: ScanAnnotations?, secondaryCopy: Bool = false,
        @ViewBuilder render: (CGRect) -> Content
    ) -> some View {
        let rect = viewport.rect(for: settings)
        return render(rect)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .clipped()
            .overlay {
                if let annotations, !outlines.visible.isEmpty {
                    ScanAnnotationOverlay(
                        annotations: annotations, visible: outlines.visible,
                        transform: viewport.annotationTransform(in: rect),
                        excludingFill: side == .replica ? selection.projection.replica.path : nil
                    )
                }
            }
            .overlay {
                if side == .scan, selection.value != nil {
                    ScanSelectionOverlay(drawing: selection.projection.scan, marks: selection.projection.scanMarks,
                                         transform: viewport.annotationTransform(in: rect))
                }
            }
            .overlay {
                ScanInteraction(
                    viewport: viewport, settings: $settings, side: side, selection: selection,
                    turn: turn, focusReader: focusReader
                )
            }
            .accessibilityElement(children: .ignore)
            .accessibilityIdentifier(side == .scan ? "reader.scan" : "reader.replica")
            .accessibilityLabel(Text(location + "，" + (side == .scan ? "扫描原图" : "复刻排版")))
            .accessibilityValue(Text(ReaderAccessibility.paperValue(
                zoom: ScanZoom.percentage(viewport.ratio(for: settings.zoom)),
                text: selection.transcript?.text, secondaryCopy: secondaryCopy
            )))
            .accessibilityAddTraits(.isImage)
            .accessibilityActions {
                if selection.canCopy { Button("复制选文") { selection.copy() } }
                if selection.value != nil { Button("定位选区") { selection.locate() } }
            }
            .contextMenu {
                ReaderContextMenu(selection: selection) {
                    ScanZoomMenu(actions: zoomActions(viewport), placement: .context)
                }
            }
    }

    private func divider(_ panes: ReaderPanes, width: CGFloat) -> some View {
        Color.clear
            .frame(width: 11)
            .contentShape(Rectangle())
            .pointerStyle(.columnResize)
            .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
                .updating($translation) { value, state, _ in state = value.translation.width }
                .onEnded { value in
                    preferences.split = ReaderPanes(
                        width: width, preferences: preferences, translation: value.translation.width
                    ).ratio
                })
            .onTapGesture(count: 2) { preferences.split = 0.5 }
            .focusable()
            .onKeyPress(keys: [.leftArrow, .rightArrow, .return]) { press in
                guard press.modifiers.intersection([.command, .option, .control, .shift]).isEmpty else { return .ignored }
                if press.key == .return { preferences.split = 0.5 }
                else { adjustDivider(press.key == .rightArrow, width: width) }
                return .handled
            }
            .accessibilityElement()
            .accessibilityLabel("对照分隔线")
            .accessibilityHint("左右方向键调整宽度，回车恢复等宽")
            .accessibilityValue("原图占 \(Int(panes.ratio * 100))%")
            .accessibilityAdjustableAction { direction in
                adjustDivider(direction == .increment, width: width)
            }
            .offset(x: panes.left - 5)
    }

    private func adjustDivider(_ increase: Bool, width: CGFloat) {
        preferences.split = ReaderPanes(
            width: width, preferences: preferences, translation: (increase ? 0.05 : -0.05) * width
        ).ratio
    }

    // 让图像阅读区延伸至标题栏。优先用书页两侧的空白容纳控件，空间不足时才避开整行。
    nonisolated static func pageInsets(
        aspectRatio: CGFloat, size: CGSize, safeArea: EdgeInsets,
        trailingControls: CGFloat = ScanViewport.toolbarWidth, searchNavigation: Bool = false
    ) -> EdgeInsets {
        var insets = EdgeInsets(top: 4, leading: 12, bottom: 4, trailing: 12)
        guard safeArea.top > 0 else { return insets }

        let height = size.height + safeArea.top - insets.top - insets.bottom
        let width = size.width - insets.leading - insets.trailing
        // 窄长窗口按宽度适配时，书页上方可能已自然留白。
        if (height - width / aspectRatio) / 2 >= safeArea.top { return insets }
        // 结果导航在工具栏中央，书页横移无法同时避让左右和中央三组控件。
        if searchNavigation {
            insets.top += safeArea.top
            return insets
        }

        // 红绿灯、侧栏开关和全文搜索按钮约占 188 pt，先扣除侧栏已承担的宽度。
        // 禁用线框时也保留原位置，对照时只由右侧纸面避让工具栏右侧控件。
        let leading = max(insets.leading, 188 - safeArea.leading)
        let trailing = max(insets.trailing, trailingControls)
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
