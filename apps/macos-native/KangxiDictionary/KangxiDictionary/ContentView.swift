//
//  ContentView.swift
//  KangxiDictionary
//
//  Created by 焦文均 on 2027/1/1.
//

import Accessibility
import AppKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver
    @Environment(\.isFocusEffectEnabled) private var focusEffectsEnabled
    @Environment(\.appearsActive) private var active
    @Binding var startupBookmark: Data?
    @Binding var startupMigration: TauriMigration?
    @State private var migration: TauriMigration?
    @State private var shareDownloadDirectory = false
    @State private var downloadDirectoryFailed = false
    @State private var unavailableBookmark: Data?
    @State private var bookmarkFailed = false
    @State private var reading: ReadingPosition?
    @State private var scanSettings = ScanSettings()
    @State private var selection = SelectionController()
    @State private var search = BookSearchSession()
    @State private var preferences = ReaderSample.active ? ReaderPreferences() : ReaderPreferences.load()
    @State private var outlines = ReaderSample.active ? AnnotationOptions() : AnnotationOptions.load()
    @State private var fullScreen: Bool?
    @State private var slowRequest: ReadingPosition.Request?
    @FocusState private var readerFocused: Bool
    @State private var focusAfterInstall = false
    @State private var requestingPage = false
    @State private var roots: [ContentsNode] = []
    @State private var indexing: String?
    @State private var skippedAnnotations = 0
    @State private var query = ""
    @State private var showingPicker = false
    @State private var managingDataset = false
    @State private var datasetAction: DatasetAction?
    @State private var isLoading = false
    @State private var errorMessage: String?
    @State private var downloads = DownloadManager.shared
    @State private var corrections = CorrectionList()
    @State private var proof: CorrectionRequest?
    @State private var pendingLink: ReaderLink?
    @State private var returnLink: ReaderLink?
    @State private var enteringLink = false
    @State private var linkInput = ""
    @State private var navigationError: String?
    @State private var offline: LocalDataset?
    @State private var offlineProgress = OfflineReadingProgress()
    @State private var refreshing = false
    @State private var refreshAfterProof = false
    @State private var sidebarState = ReaderSidebarState(defaults: ReaderSample.isolated ? nil : .standard)
    @State private var filterPresented = false
    @FocusState private var filterFocused: Bool

    private var dataset: LocalDataset? { reading?.dataset }

    private var awaitingTypesetting: LoadedPage? {
        guard preferences.mode != .scan, case .loaded(let page) = reading?.scan,
              page.prepared == nil, page.document != nil else { return nil }
        return page
    }

    private var displayedPageID: UUID? {
        guard reading?.request == nil, case .loaded(let page) = reading?.scan else { return nil }
        return page.id
    }

    private var selectedPath: [ContentsNode] {
        guard let page = reading?.page else { return [] }
        return ContentsNode.path(for: page, in: roots)
    }

    private var readerAvailable: Bool {
        !isLoading && !showingPicker && !managingDataset && proof == nil && !enteringLink
    }

    private var showingError: Binding<Bool> {
        Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )
    }

    var body: some View {
        readerWindow
            .focusedSceneValue(\.readerActions, readerAvailable ? readerActions : nil)
            .focusedSceneValue(\.readerNavigation, navigation)
            .onChange(of: search.presented) {
                if !search.presented && !filterFocused && !requestingPage && proof == nil { readerFocused = true }
            }
            .onOpenURL(perform: openURL)
            .onChange(of: downloads.change?.id) { reloadInstalled() }
            .onChange(of: corrections.selected?.id) { showDetail() }
            .onChange(of: reading?.page) {
                if let page = reading?.page, case let .search(destination) = returnLink?.target,
                   destination.onPage(page) != nil { return }
                if returnLink?.page != reading?.page { returnLink = nil }
            }
            .sheet(item: $proof, onDismiss: {
                corrections.selected = nil
                readerFocused = true
                if refreshAfterProof {
                    refreshAfterProof = false
                    reloadInstalled()
                }
            }) { request in
                CorrectionDialog(request: request, locate: { link in
                    corrections.hide()
                    follow(link)
                }, submitted: { corrections.revision = UUID() })
            }
            .alert("打开阅读链接", isPresented: $enteringLink) {
                TextField("https://weimo.ink/kxzd-dataset/…", text: $linkInput)
                Button("打开") {
                    guard let url = URL(string: linkInput.trimmingCharacters(in: .whitespacesAndNewlines))
                    else { navigationError = "阅读链接无效。"; return }
                    openURL(url)
                }
                Button("取消", role: .cancel) {}
            }
            .alert("阅读提示", isPresented: Binding(get: { navigationError != nil }, set: { if !$0 { navigationError = nil } })) {
                if pendingLink != nil {
                    if dataset?.online == nil { Button("联网补缺") { toggleOnline() } }
                    Button("选择数据集…") { chooseDataset() }
                }
                Button("关闭", role: .cancel) { pendingLink = nil }
            } message: { Text(navigationError ?? "") }
    }

    private var readerWindow: some View {
        NavigationSplitView(columnVisibility: $sidebarState.visibility) {
            sidebar
        } detail: {
            detail
        }
        .onChange(of: corrections.showing) { filterPresented = false }
        .onChange(of: sidebarState.visibility) {
            if sidebarState.visibility == .detailOnly {
                filterPresented = false
                corrections.hide()
            }
        }
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        .windowToolbarFullScreenVisibility(search.presented ? .visible : .onHover)
        .frame(minWidth: 760, minHeight: 500)
        .onChange(of: outlines.enabled) { if !ReaderSample.active { outlines.save() } }
        .onChange(of: preferences) { if !ReaderSample.active { preferences.save() } }
        .focusedSceneValue(\.readerPreferences, reading == nil ? nil : $preferences)
        .focusedSceneValue(\.bookSearch, reading != nil && readerAvailable ? search : nil)
        .task {
            #if DEBUG
            if ReaderSample.active {
                if reading == nil {
                    let book = ReaderSample.book()
                    offline = book
                    install(book, retain: false)
                }
                return
            }
            #endif
            if let incoming = startupMigration {
                startupMigration = nil
                let previous = startupBookmark
                startupBookmark = nil
                migration = incoming
                if incoming.directory != nil, let previous {
                    await loadDataset(.saved(previous))
                }
                return
            }
            guard let data = startupBookmark else { return }
            startupBookmark = nil
            guard dataset == nil, !showingPicker else { return }
            await loadDataset(.saved(data))
        }
        .task(id: dataset?.id) {
            guard let dataset else { return }
            #if DEBUG
            if ReaderSample.active {
                roots = ReaderSample.contents(for: dataset)
                indexing = nil
                return
            }
            #endif
            await buildContents(for: dataset)
        }
        .task(id: reading?.request) {
            if let request = reading?.request, let dataset {
                await loadPage(request, in: dataset)
            } else if focusAfterInstall {
                // 切换数据源会移除旧纸面。等新页挂载后再把翻页键交还给阅读区。
                focusAfterInstall = false
                if reading != nil, readerAvailable, !filterFocused, !requestingPage, !search.presented {
                    readerFocused = true
                }
            }
        }
        .task(id: awaitingTypesetting?.id) {
            guard let current = awaitingTypesetting, let document = current.document, let dataset,
                  let result = try? await PreparedPage.prepare(document, root: dataset.fontRoot),
                  !Task.isCancelled else { return }
            reading?.install(result, for: current.id)
        }
        .sheet(isPresented: $managingDataset, onDismiss: finishManagement) {
            DownloadManagerView(manager: downloads, localRoot: offline?.root, online: dataset?.online != nil) {
                datasetAction = $0
                managingDataset = false
            }
        }
        .fileImporter(
            isPresented: $showingPicker,
            allowedContentTypes: [.folder],
            onCompletion: handleFolderSelection
        )
        .fileDialogDefaultDirectory(migration?.directory)
        .fileDialogMessage(migration?.directory == nil ? nil : Text(sharingOriginalDirectory
            ? "请选择原目录，用于阅读、下载和更新。已下载的分集会直接使用。"
            : "请选择原目录以只读方式继续阅读。已下载的分集会直接使用。"))
        .alert("无法打开数据集", isPresented: showingError) {
            Button("好", role: .cancel) {}
        } message: {
            Text(errorMessage ?? "")
        }
        .alert("无法记住数据集目录", isPresented: $bookmarkFailed) {
            Button("好", role: .cancel) {}
        } message: {
            Text("本次可以继续阅读。下次启动时可能需要重新选择文件夹。")
        }
        .alert("原目录已只读打开", isPresented: $downloadDirectoryFailed) {
            Button("好", role: .cancel) {}
        } message: {
            Text("未能将原目录设为下载目录。你可以继续阅读，或在「数据集管理」中选择可写入的目录。")
        }
        .alert("无法定位搜索结果", isPresented: $search.invalidLocation) {
            Button("重建索引") { search.open(rebuilding: true) }
            Button("取消", role: .cancel) {}
        } message: {
            Text("本页正文缺失或与索引不一致。请检查数据集，也可以从本地标注重新建立索引。")
        }
    }

    private var sidebarQuery: Binding<String> {
        corrections.showing ? $corrections.query : $query
    }

    private func showFilter() {
        search.presented = false
        sidebarState.reveal()
        filterPresented = true
        filterFocused = true
    }

    private func closeFilter() {
        filterFocused = false
        sidebarQuery.wrappedValue = ""
        filterPresented = false
        readerFocused = true
    }

    private var sidebar: some View {
        // 保留两个列表各自的关键词，来自勘误链接的筛选条件也要可见。
        let filtering = filterPresented || !sidebarQuery.wrappedValue.isEmpty
        let prompt = corrections.showing ? "筛选勘误记录" : "筛选集、卷或部首"
        return VStack(spacing: 0) {
            HStack(spacing: 6) {
                if corrections.showing {
                    Button("返回目录", systemImage: "chevron.backward") {
                        corrections.hide()
                        readerFocused = true
                    }
                    .buttonStyle(.borderless)
                    .labelStyle(.iconOnly)
                    .help("返回目录")
                    .accessibilityIdentifier("sidebar.backToContents")
                }
                Text(corrections.showing ? "勘误记录" : "目录").font(.headline)
                Spacer()
                Button(filtering ? "清除并收起筛选" : prompt,
                       systemImage: filtering ? "xmark.circle.fill" : "line.3.horizontal.decrease.circle",
                       action: filtering ? closeFilter : showFilter)
                    .buttonStyle(.borderless)
                    .labelStyle(.iconOnly)
                    .help(filtering ? "清除并收起筛选（Esc）" : "\(prompt)（⌘F）")
                    .accessibilityIdentifier("sidebar.toggleFilter")
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
            if filtering {
                TextField(prompt, text: sidebarQuery)
                    .textFieldStyle(.roundedBorder)
                    .focused($filterFocused)
                    .onAppear { if filterPresented { filterFocused = true } }
                    .onChange(of: filterFocused) { if filterFocused { filterPresented = true } }
                    .onExitCommand(perform: closeFilter)
                    .accessibilityIdentifier("sidebar.filter")
                    .padding(.horizontal, 12).padding(.bottom, 6)
            }
            if corrections.showing {
                CorrectionSidebar(list: corrections)
            } else {
                ContentsSidebar(
                    roots: roots, path: selectedPath, select: selectContents,
                    query: query, indexing: indexing
                )
                .id(dataset?.id)
                if let dataset {
                    Divider()
                    sidebarStatus(for: dataset)
                }
            }
        }
        .navigationSplitViewColumnWidth(min: 190, ideal: 250, max: 360)
    }

    private func sidebarStatus(for book: LocalDataset) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(subtitle)
                    .lineLimit(1).truncationMode(.middle)
                    .monospacedDigit()
                    .accessibilityIdentifier("sidebar.location")
                if book.online != nil {
                    Label("联网补缺，全文检索限本地与缓存正文", systemImage: "network")
                        .labelStyle(.iconOnly)
                        .help("联网补缺 · 全文检索限本地与缓存正文")
                }
            }
            if let request = reading?.request, request == slowRequest {
                Text("正在读取第 \(String(request.page)) 页…").monospacedDigit()
            }
            if preferences.mode != .scan, case .loaded(let page) = reading?.scan,
               page.prepared?.fonts.complete == false {
                Label("配套字体不完整，已启用备用字体。", systemImage: "exclamationmark.triangle")
            }
            if let indexing {
                HStack {
                    ProgressView().controlSize(.small).accessibilityHidden(true)
                    Text(indexing).monospacedDigit()
                }
            } else if skippedAnnotations > 0 {
                Text("有 \(skippedAnnotations) 页标注无法读取，目录可能不完整。")
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 6)
        .task(id: reading?.request) {
            guard let request = reading?.request else { return }
            // 普通翻页不闪烁提示，外置盘较慢时再显示目标页。
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled, reading?.request == request else { return }
            slowRequest = request
        }
    }

    private var subtitle: String {
        guard let page = reading?.page else { return "" }
        let title = selectedPath.suffix(2).map(\.title)
        return (title + ["第 \(page) 页"]).joined(separator: " · ")
    }

    // 复用胶囊所在窗口的 AppKit 状态。首次确认窗口模式时保留刚恢复的页内位置。
    private var windowFullScreen: Binding<Bool> {
        Binding(
            get: { fullScreen ?? true },
            set: { value in
                guard fullScreen != value else { return }
                if fullScreen != nil, scanSettings.zoom == .frame {
                    scanSettings.progress = nil
                }
                fullScreen = value
            }
        )
    }

    private var detail: some View {
        readingArea
            .background {
                if colorScheme == .dark {
                    Color(cgColor: DarkReaderPalette.canvas)
                        .ignoresSafeArea(.container, edges: .top)
                }
            }
            .overlay(alignment: .bottom) {
                if !isLoading, let position = Binding($reading) {
                    PageControls(position: position, fullScreen: windowFullScreen, requestingPage: $requestingPage, selection: selection) { readerFocused = true }
                        .id(dataset?.id)
                }
            }
            .navigationTitle("康熙字典")
            .navigationSubtitle(subtitle)
            .toolbar(removing: reading == nil ? nil : .title)
            .toolbar {
                if let reading {
                    BookSearchToolbar(search: search, target: reading.target, choose: chooseHit)
                }
                if let origin = returnLink {
                    ToolbarItem(placement: .navigation) {
                        Button(origin.correction == nil ? "返回生僻字详情" : "返回勘误详情", systemImage: "arrow.uturn.backward") {
                            if let id = origin.correction { sidebarState.reveal(); corrections.show(id) }
                            else if let url = origin.returnURL { NSWorkspace.shared.open(url) }
                        }
                    }
                }
                ToolbarSpacer(.flexible, placement: .primaryAction)
                if reading != nil {
                    ToolbarItem(placement: .primaryAction) {
                        ReaderModeButton(preferences: $preferences)
                    }
                }
            }
            .task(id: search.loadID) {
                if let dataset { await search.prepare(for: dataset) }
            }
            .task(id: search.queryID) {
                await search.run { reading?.target ?? 0 }
            }
            .task(id: displayedPageID) {
                // 快速翻页时只播报最后一张已交付的书页，后台窗口不抢读。
                guard voiceOver, active, let id = displayedPageID else { return }
                try? await Task.sleep(for: .milliseconds(320))
                guard !Task.isCancelled, active, id == displayedPageID, !search.presented, proof == nil else { return }
                AccessibilityNotification.Announcement(subtitle + "，" + preferences.mode.title).post()
            }
            .onChange(of: search.term) {
                reading?.cancelSearchRequest()
                if let text = selection.crossPage?.wholeText, SearchText.compact(text) != search.term {
                    selection.clear()
                }
            }
    }

    private func chooseHit(_ hit: SearchHit) {
        guard !search.busy, let position = reading else { return }
        search.choose(hit)
        readerFocused = true
        var next = position
        let accepted = next.locate(.search(hit.destination), on: hit.page) { selection.locate($0) }
        reading = next
        if !accepted { search.invalidLocation = true }
    }

    @ViewBuilder
    private var readingArea: some View {
        if isLoading, dataset == nil {
            ProgressView("正在读取分集目录…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if dataset == nil {
            ContentUnavailableView {
                if migration != nil {
                    Label("从 Tauri 版继续阅读", systemImage: "book.pages")
                } else if unavailableBookmark != nil {
                    Label("无法打开上次的数据集", systemImage: "folder.badge.questionmark")
                } else {
                    Label("康熙字典", systemImage: "books.vertical")
                }
            } description: {
                if let migration {
                    if let page = migration.page { Text("上次读到第 \(page) 页。") }
                    if let path = migration.datasetDir {
                        Text("直接使用原目录中的分集和字体，无需复制或重新下载。")
                        Text(verbatim: path).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        if downloads.canSetInitialDirectory() {
                            Toggle("同时用作下载和更新目录（读写）", isOn: $shareDownloadDirectory)
                                .toggleStyle(.checkbox)
                                .accessibilityIdentifier("tauri.shareDownloadDirectory")
                        }
                    } else {
                        Text("可开启在线阅读，或选择包含这一页的数据集。")
                    }
                } else if unavailableBookmark != nil {
                    Text("请确认磁盘已连接、目录可读后重试，或重新选择数据集文件夹。")
                } else {
                    Text("选择本地数据集，或在「数据集管理」中下载分集、在线阅读。")
                }
            } actions: {
                if let data = unavailableBookmark {
                    Button("重试") { Task { await loadDataset(.saved(data)) } }
                }
                if let migration, migration.datasetDir == nil {
                    Button("在线继续阅读") { toggleOnline() }
                }
                Button(migration?.directory == nil ? "选择文件夹…" : "授权并打开原目录…", action: chooseDataset)
                    .buttonStyle(.borderedProminent)
                Button("数据集管理…") { managingDataset = true }
                if migration != nil {
                    Button("跳过恢复") {
                        finishMigration()
                        if let data = DatasetSource.lastBookmark() { Task { await loadDataset(.saved(data)) } }
                    }
                }
            }
        } else if let position = reading {
            ScanPageView(
                page: position.page, location: subtitle, scan: position.scan, settings: $scanSettings, outlines: $outlines,
                preferences: $preferences, selection: selection,
                searchNavigation: !search.results.hits.isEmpty || returnLink != nil,
                turn: { reading?.turn($0, continuing: selection.crossPage) }, fullScreen: fullScreen == true,
                bookmarkRoot: OfflineReadingProgress.bookmarkRoot(for: position, local: offline),
                focusReader: { readerFocused = true },
                retry: { reading?.retry() }
            )
            // 只隐藏整块阅读区的焦点环，分隔线和重试按钮仍沿用窗口的焦点效果。
            .environment(\.isFocusEffectEnabled, focusEffectsEnabled)
            .contentShape(Rectangle())
            .focusable()
            .focused($readerFocused)
            .focusEffectDisabled()
            .onAppear { readerFocused = true }
            .onKeyPress { event in
                guard readerFocused, !search.presented, !requestingPage, proof == nil,
                      !(NSApp.keyWindow?.firstResponder is NSTextView) else { return .ignored }
                if event.key == .escape, selection.value != nil {
                    selection.clear()
                    return .handled
                }
                if event.modifiers.intersection([.command, .option, .control, .shift]) == .command {
                    if event.key == "a", selection.transcript != nil { selection.selectAll(); return .handled }
                    if event.key == "c", selection.canCopy { selection.copy(); return .handled }
                }
                guard let direction = PageTurn(key: event.key, modifiers: event.modifiers) else {
                    return .ignored
                }
                reading?.turn(direction, continuing: selection.crossPage)
                return .handled
            }
        }
    }

    private func selectContents(_ id: ContentsNode.ID) {
        for root in roots {
            if let node = root.path(to: id)?.last {
                reading?.navigate(to: node.page)
                return
            }
        }
    }

    private func loadPage(_ request: ReadingPosition.Request, in book: LocalDataset) async {
        let result: ReadingPosition.Scan
        do {
            let loaded = try await DatasetService.loadPage(
                page: request.page, in: book, prepareText: preferences.mode != .scan
            )
            result = loaded.map(ReadingPosition.Scan.loaded) ?? .unavailable
        } catch {
            result = .failed(error.localizedDescription)
        }
        guard !Task.isCancelled, dataset?.id == book.id, reading?.request == request else { return }
        if let reading, book.online != nil {
            offlineProgress.remember(reading, settings: scanSettings, local: offline)
        }
        if reading?.page != request.page, scanSettings.zoom == .frame {
            // 版框的位置因页而异。手动缩放时则沿用上页的相对滚动位置。
            scanSettings.progress = nil
        }
        outlines.preview = nil
        reading?.finish(request, with: result)
        if case .loaded(let loaded) = result {
            let session = SelectionController(document: loaded.document)
            session.onSearch = { [weak search] text in search?.open(text: text) }
            session.pageNumber = request.page
            if !ReaderSample.active, loaded.image != nil, let doc = loaded.document, doc.layout != nil {
                session.onProofread = { [weak session] range in
                    let path = ContentsNode.path(for: request.page, in: roots)
                    let place = CorrectionLocation(volume: path.first { $0.level == .volume }?.title ?? doc.layout?.register.volume ?? "",
                                                   radical: path.first { $0.level == .radical }?.title ?? doc.layout?.register.radical ?? "")
                    if let input = CorrectionRecord(page: request.page, selection: range, document: doc,
                                                    marked: [], location: place) {
                        proof = CorrectionRequest(book: book, record: input, loaded: loaded, crossPage: session?.crossPage)
                    }
                }
            }
            if let target = request.selectionTarget, !session.locate(target) {
                if case .search = target { search.invalidLocation = true }
                else { navigationError = "页面内容与链接不一致，未选中任何文字。" }
            }
            selection = session
            if let reading, let root = OfflineReadingProgress.bookmarkRoot(for: reading, local: offline) {
                ReadingBookmark(page: request.page, settings: scanSettings).save(for: root)
            }
            if let migration, migration.matches(book.root), request.page == migration.page {
                finishMigration()
            }
        } else {
            selection = SelectionController()
            if case .search = request.selectionTarget { search.invalidLocation = true }
        }
    }

    private func finishMigration() {
        migration?.finish()
        migration = nil
        shareDownloadDirectory = false
    }

    private var sharingOriginalDirectory: Bool {
        migration?.directory != nil && shareDownloadDirectory && downloads.canSetInitialDirectory()
    }

    private func chooseDataset() {
        guard !isLoading, !managingDataset else { return }
        showingPicker = true
    }

    // 先收起管理面板，再由发起操作的窗口打开只读选择器或切换阅读来源。
    private func finishManagement() {
        let action = datasetAction
        datasetAction = nil
        switch action {
        case .chooseFolder: chooseDataset()
        case .openInstalled(let root): Task { await loadDataset(.selected(root)) }
        case .online(let enabled):
            if enabled != (dataset?.online != nil) { toggleOnline() }
        case nil:
            if reading != nil { readerFocused = true }
        }
    }

    private func handleFolderSelection(_ result: Result<URL, Error>) {
        switch result {
        case .success(let root):
            let share = sharingOriginalDirectory
            Task { await loadDataset(.selected(root), useForDownloads: share) }
        case .failure(let error):
            errorMessage = error.localizedDescription
        }
    }

    private func loadDataset(_ source: DatasetSource, useForDownloads: Bool = false) async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            // 先展示清单中的分集，卷和部首由后台任务逐集补上。
            let (loaded, folderBookmark) = try await DatasetService.open(source, matching: migration?.directory)
            guard !Task.isCancelled else { return }
            source.remember(folderBookmark)
            bookmarkFailed = folderBookmark == nil
            unavailableBookmark = nil
            offline = loaded
            install(loaded, retain: false)
            // 仅在用户勾选并通过系统选择器确认原目录后，另存下载管理器的读写书签。
            if useForDownloads, case .selected(let root) = source, downloads.canSetInitialDirectory() {
                await downloads.choose(root)
                downloadDirectoryFailed = downloads.failure != nil
            }
        } catch {
            guard !Task.isCancelled else { return }
            switch source {
            case .saved(let data):
                // 另一份数据集的旧书签或失效书签不能阻挡原目录的授权入口。
                if migration == nil { unavailableBookmark = data }
            case .selected: errorMessage = error.localizedDescription
            }
        }
    }

    private func install(_ loaded: LocalDataset, retain: Bool, focus: Bool = true) {
        focusAfterInstall = focus
        roots = loaded.collections.compactMap { collection in
            guard let first = collection.pages.first else { return nil }
            return ContentsNode(level: .collection, title: collection.volume.name, page: first.page)
        }
        query = ""
        filterPresented = false
        requestingPage = false
        skippedAnnotations = 0
        indexing = "正在整理目录…"
        let bookmark: ReadingBookmark?
        if retain, let reading {
            offlineProgress.remember(reading, settings: scanSettings, local: offline)
            bookmark = offlineProgress.restore(in: loaded, current: ReadingBookmark(page: reading.page, settings: scanSettings))
        } else {
            offlineProgress = OfflineReadingProgress()
            bookmark = ReaderSample.active ? nil : ReadingBookmark.load(for: loaded)
        }
        scanSettings = bookmark?.settings ?? ScanSettings()
        selection = SelectionController()
        search = BookSearchSession()
        proof = nil
        returnLink = nil
        outlines.preview = nil
        var page = bookmark?.page
        switch migration?.destination(in: loaded) {
        case .read(let requested):
            page = requested
            scanSettings = ScanSettings(zoom: migration?.scanZoom ?? .page)
        case .missing(let requested):
            // 原来可能读的是尚未下载的分集。沿用阅读链接的联网补缺提示。
            if pendingLink == nil { pendingLink = ReaderLink(page: requested) }
        case .folderOnly: finishMigration()
        case .otherDirectory, nil: break
        }
        reading = ReadingPosition(dataset: loaded, restoring: page)
        if let pendingLink { follow(pendingLink) }
    }

    private var navigation: ReaderNavigation? {
        guard let reading, readerAvailable else { return nil }
        func action(_ direction: PageTurn) -> (() -> Void)? {
            guard reading.neighbor(direction) != nil else { return nil }
            return {
                search.presented = false
                self.reading?.turn(direction, continuing: selection.crossPage)
                readerFocused = true
            }
        }
        return ReaderNavigation(jump: {
            requestingPage = true
            search.presented = false
        }, previous: action(.previous), next: action(.next), selection: selection)
    }

    private var readerActions: ReaderActions {
        ReaderActions(link: selection.sharingURL(for: reading?.page),
                      openDataset: chooseDataset, manage: { managingDataset = true },
                      openLink: { linkInput = ""; enteringLink = true },
                      records: { sidebarState.reveal(); corrections.show() }, filter: showFilter)
    }

    private func openURL(_ url: URL) {
        if let destination = CorrectionDestination(url: url) {
            pendingLink = nil
            navigationError = nil
            sidebarState.reveal()
            corrections.show(destination)
            return
        }
        guard let link = ReaderLink(url: url) else { navigationError = "无法识别阅读链接。"; return }
        pendingLink = link
        if isLoading || (dataset == nil && startupBookmark != nil) { return }
        follow(link)
    }

    private func follow(_ link: ReaderLink) {
        if link.page < 310, link.target == nil, let first = reading?.dataset.pageNumbers.first {
            // 桌面版的旧卷首链接指向当前可读的第一页。
            pendingLink = nil
            navigationError = nil
            returnLink = nil
            search.presented = false
            reading?.navigate(to: first)
            readerFocused = true
            return
        }
        guard var position = reading, position.dataset.page(link.page) != nil else {
            pendingLink = link
            navigationError = "当前目录没有可读的第 \(link.page) 页，请检查分集或空白页。"
            return
        }
        navigationError = nil
        pendingLink = nil
        search.presented = false
        returnLink = link.correction != nil || link.occurrence != nil ? link : nil
        if let target = link.target {
            if !position.locate(target, on: link.page, ifVisible: { selection.locate($0) }) {
                navigationError = "页面内容与链接不一致，未更改选区。"
            }
        } else { position.navigate(to: link.page) }
        reading = position
        readerFocused = true
    }

    private func showDetail() {
        guard let record = corrections.selected else { return }
        guard let book = dataset else {
            corrections.selected = nil
            if let link = record.link { follow(link) }
            return
        }
        proof = CorrectionRequest(book: book, record: record, loaded: nil)
    }

    private func toggleOnline() {
        guard !isLoading else { return }
        if dataset?.online != nil {
            if let offline {
                install(offline, retain: true)
            } else {
                reading = nil
                roots = []
                selection = SelectionController()
                search = BookSearchSession()
                returnLink = nil
                requestingPage = false
            }
            return
        }
        isLoading = true
        Task {
            defer { isLoading = false }
            do {
                let combined = try await OnlineResources.open(local: offline)
                install(combined, retain: reading != nil)
            } catch { navigationError = error.localizedDescription }
        }
    }

    private func reloadInstalled() {
        guard !refreshing else { return }
        refreshing = true
        Task {
            defer { refreshing = false }
            while let event = downloads.change {
                if let migration, !migration.matches(event.root) { return }
                guard !isLoading, dataset == nil || dataset?.root.standardizedFileURL.path == event.root.standardizedFileURL.path else { return }
                if proof != nil { refreshAfterProof = true; return }
                let before = dataset?.id
                let online = dataset?.online != nil
                do {
                    let (library, bookmark) = try await DatasetService.open(.selected(event.root))
                    let combined = online ? try await OnlineResources.open(local: library) : library
                    guard !isLoading, dataset?.id == before else { return }
                    if proof != nil { refreshAfterProof = true; return }
                    if dataset == nil {
                        DatasetSource.selected(event.root).remember(bookmark)
                        unavailableBookmark = nil
                        bookmarkFailed = bookmark == nil
                    }
                    offline = library
                    install(combined, retain: dataset != nil, focus: false)
                } catch {
                    // 仅安装字体时还没有书页可读。
                    if dataset != nil && downloads.change?.id == event.id { navigationError = error.localizedDescription }
                }
                if downloads.change?.id == event.id { break }
            }
        }
    }

    private func buildContents(for book: LocalDataset) async {
        // 未安装的分集仅显示集名，不用少量缓存的鱼尾题名推算整集目录。
        var pending = book.collections.filter { book.online?.contains($0) != true }
        let total = pending.count
        while !pending.isEmpty {
            guard !Task.isCancelled, dataset?.id == book.id else { return }
            // 优先处理用户刚刚选中的分集。
            let current = reading.flatMap { book.page($0.target)?.folder }
            let index = pending.firstIndex { $0.folder == current } ?? 0
            let collection = pending.remove(at: index)
            indexing = "正在整理\(collection.volume.name) · \(total - pending.count)/\(total)"
            do {
                let result = try await DatasetService.contents(for: collection, in: book.root)
                guard !Task.isCancelled, dataset?.id == book.id else { return }
                skippedAnnotations += result.skipped
                if !result.nodes.isEmpty,
                   let position = roots.firstIndex(where: { $0.title == collection.volume.name }) {
                    let branches = roots[position].fillingContents(with: result.nodes)
                    roots.replaceSubrange(position...position, with: branches)
                }
            } catch is CancellationError {
                // 切换数据集或关闭窗口时，SwiftUI 会取消旧任务。
                return
            } catch {
                guard dataset?.id == book.id else { return }
                indexing = nil
                errorMessage = error.localizedDescription
                return
            }
        }
        indexing = nil
    }
}

#Preview {
    ContentView(startupBookmark: .constant(nil), startupMigration: .constant(nil))
}
