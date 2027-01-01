//
//  ContentView.swift
//  KangxiDictionary
//
//  Created by 焦文均 on 2027/1/1.
//

import AppKit
import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @Environment(\.colorScheme) private var colorScheme
    @Binding var startupBookmark: Data?
    @State private var unavailableBookmark: Data?
    @State private var bookmarkFailed = false
    @State private var reading: ReadingPosition?
    @State private var scanSettings = ScanSettings()
    @State private var selection = SelectionController()
    @State private var search = BookSearchSession()
    @State private var preferences = ReaderPreferences.load()
    @State private var outlines = AnnotationOptions.load()
    @State private var fullScreen: Bool?
    @State private var slowRequest: ReadingPosition.Request?
    @FocusState private var readerFocused: Bool
    @State private var roots: [ContentsNode] = []
    @State private var indexing: String?
    @State private var skippedAnnotations = 0
    @State private var query = ""
    @State private var showingPicker = false
    @State private var isLoading = false
    @State private var errorMessage: String?

    private var dataset: LocalDataset? { reading?.dataset }

    private var awaitingTypesetting: LoadedPage? {
        guard preferences.mode != .scan, case .loaded(let page) = reading?.scan,
              page.prepared == nil, page.document != nil else { return nil }
        return page
    }

    private var selectedPath: [ContentsNode] {
        guard let page = reading?.page else { return [] }
        return ContentsNode.path(for: page, in: roots)
    }

    private var pickerBinding: Binding<Bool>? {
        isLoading ? nil : $showingPicker
    }

    private var showingError: Binding<Bool> {
        Binding(
            get: { errorMessage != nil },
            set: { if !$0 { errorMessage = nil } }
        )
    }

    var body: some View {
        NavigationSplitView {
            sidebar
        } detail: {
            detail
        }
        .searchable(text: $query, placement: .sidebar, prompt: "筛选集、卷或部首")
        .toolbarBackgroundVisibility(.hidden, for: .windowToolbar)
        .windowToolbarFullScreenVisibility(search.presented ? .visible : .onHover)
        .frame(minWidth: 760, minHeight: 500)
        .onChange(of: outlines.enabled) { outlines.save() }
        .onChange(of: preferences) { preferences.save() }
        .focusedSceneValue(\.readerPreferences, reading == nil ? nil : $preferences)
        .focusedSceneValue(\.bookSearch, reading == nil || isLoading ? nil : search)
        .task {
            guard let data = startupBookmark else { return }
            startupBookmark = nil
            guard dataset == nil, !showingPicker else { return }
            await loadDataset(.saved(data))
        }
        .task(id: dataset?.id) {
            if let dataset { await buildContents(for: dataset) }
        }
        .task(id: reading?.request) {
            guard let request = reading?.request, let dataset else { return }
            await loadPage(request, in: dataset)
        }
        .task(id: awaitingTypesetting?.id) {
            guard let current = awaitingTypesetting, let document = current.document, let dataset,
                  let result = try? await PreparedPage.prepare(document, root: dataset.root),
                  !Task.isCancelled else { return }
            reading?.install(result, for: current.id)
        }
        .focusedSceneValue(\.datasetPickerPresented, pickerBinding)
        .fileImporter(
            isPresented: $showingPicker,
            allowedContentTypes: [.folder],
            onCompletion: handleFolderSelection
        )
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
        .alert("无法定位搜索结果", isPresented: $search.invalidLocation) {
            Button("重建索引") { search.open(rebuilding: true) }
            Button("取消", role: .cancel) {}
        } message: {
            Text("本页正文缺失或与索引不一致。请检查数据集，也可以从本地标注重新建立索引。")
        }
    }

    private var sidebar: some View {
        VStack(spacing: 0) {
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
        .navigationSplitViewColumnWidth(min: 190, ideal: 250, max: 360)
    }

    private func sidebarStatus(for book: LocalDataset) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            let location = subtitle
            if !location.isEmpty {
                Text(location)
                    .font(.callout)
                    .foregroundStyle(.primary)
                    .monospacedDigit()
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
                    ProgressView().controlSize(.small)
                    Text(indexing).monospacedDigit()
                }
            } else {
                let count = book.pageNumbers.count
                Text("\(book.collections.count) 个分集 · \(String(count)) 页")
                if !book.skipped.isEmpty {
                    Text("未载入：\(book.skipped.joined(separator: "、"))")
                }
                if skippedAnnotations > 0 {
                    Text("有 \(skippedAnnotations) 页标注无法读取，目录可能不完整。")
                }
            }
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14)
        .padding(.vertical, 9)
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
                    PageControls(position: position, fullScreen: windowFullScreen) { readerFocused = true }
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
                ToolbarSpacer(.flexible, placement: .primaryAction)
                if reading != nil {
                    ToolbarItem(placement: .primaryAction) {
                        ReaderModeButton(preferences: $preferences)
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button("打开数据集…", systemImage: "folder", action: chooseDataset)
                        .disabled(isLoading)
                        .help("打开本地数据集（⌘O）")
                }
            }
            .task(id: search.loadID) {
                if let dataset { await search.prepare(for: dataset) }
            }
            .task(id: search.queryID) {
                await search.run { reading?.target ?? 0 }
            }
            .onChange(of: search.term) { reading?.cancelSearchRequest() }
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
        if isLoading {
            ProgressView("正在读取分集目录…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if dataset == nil {
            ContentUnavailableView {
                if unavailableBookmark != nil {
                    Label("无法打开上次的数据集", systemImage: "folder.badge.questionmark")
                } else {
                    Label("打开本地数据集", systemImage: "books.vertical")
                }
            } description: {
                if unavailableBookmark != nil {
                    Text("请确认磁盘已连接、目录可读后重试，或重新选择数据集文件夹。")
                } else {
                    Text("请选择包含 data/catalog.json 的康熙字典数据集根目录。")
                }
            } actions: {
                if let data = unavailableBookmark {
                    Button("重试") { Task { await loadDataset(.saved(data)) } }
                }
                Button("选择文件夹…", action: chooseDataset)
                    .buttonStyle(.borderedProminent)
            }
        } else if let position = reading {
            ScanPageView(
                page: position.page, scan: position.scan, settings: $scanSettings, outlines: $outlines,
                preferences: $preferences, selection: selection,
                searchNavigation: !search.results.hits.isEmpty,
                turn: { reading?.turn($0) }, fullScreen: fullScreen == true,
                root: position.dataset.root, focusReader: { readerFocused = true },
                retry: { reading?.retry() }
            )
            .contentShape(Rectangle())
            .focusable()
            .focusEffectDisabled()
            .focused($readerFocused)
            .onAppear { readerFocused = true }
            .onKeyPress { event in
                guard readerFocused, !search.presented,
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
                reading?.turn(direction)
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
        if reading?.page != request.page, scanSettings.zoom == .frame {
            // 版框的位置因页而异。手动缩放时则沿用上页的相对滚动位置。
            scanSettings.progress = nil
        }
        outlines.preview = nil
        reading?.finish(request, with: result)
        if case .loaded(let loaded) = result {
            let session = SelectionController(document: loaded.document)
            session.onSearch = { [weak search] text in search?.open(text: text) }
            if let target = request.selectionTarget, !session.locate(target), case .search = target {
                search.invalidLocation = true
            }
            selection = session
            ReadingBookmark(page: request.page, settings: scanSettings).save(for: book.root)
        } else {
            selection = SelectionController()
            if case .search = request.selectionTarget { search.invalidLocation = true }
        }
    }

    private func chooseDataset() {
        guard !isLoading else { return }
        showingPicker = true
    }

    private func handleFolderSelection(_ result: Result<URL, Error>) {
        switch result {
        case .success(let root):
            Task { await loadDataset(.selected(root)) }
        case .failure(let error):
            errorMessage = error.localizedDescription
        }
    }

    private func loadDataset(_ source: DatasetSource) async {
        guard !isLoading else { return }
        isLoading = true
        defer { isLoading = false }
        do {
            // 先展示清单中的分集，卷和部首由后台任务逐集补上。
            let (loaded, folderBookmark) = try await DatasetService.open(source)
            guard !Task.isCancelled else { return }
            source.remember(folderBookmark)
            bookmarkFailed = folderBookmark == nil
            unavailableBookmark = nil
            roots = loaded.collections.compactMap { collection in
                guard let first = collection.pages.first else { return nil }
                return ContentsNode(level: .collection, title: collection.volume.name, page: first.page)
            }
            query = ""
            skippedAnnotations = 0
            indexing = "正在整理目录…"
            let bookmark = ReadingBookmark.load(for: loaded)
            scanSettings = bookmark?.settings ?? ScanSettings()
            selection = SelectionController()
            search = BookSearchSession()
            outlines.preview = nil
            reading = ReadingPosition(dataset: loaded, restoring: bookmark?.page)
        } catch {
            guard !Task.isCancelled else { return }
            switch source {
            case .saved(let data): unavailableBookmark = data
            case .selected: errorMessage = error.localizedDescription
            }
        }
    }

    private func buildContents(for book: LocalDataset) async {
        var pending = book.collections
        while !pending.isEmpty {
            guard !Task.isCancelled, dataset?.id == book.id else { return }
            // 优先处理用户刚刚选中的分集。
            let current = reading.flatMap { book.page($0.target)?.folder }
            let index = pending.firstIndex { $0.folder == current } ?? 0
            let collection = pending.remove(at: index)
            let total = book.collections.count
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
    ContentView(startupBookmark: .constant(nil))
}
