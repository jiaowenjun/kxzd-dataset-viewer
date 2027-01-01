//
//  ContentView.swift
//  KangxiDictionary
//
//  Created by 焦文均 on 2027/1/1.
//

import Foundation
import SwiftUI
import UniformTypeIdentifiers

struct ContentView: View {
    @State private var dataset: LocalDataset?
    @State private var roots: [ContentsNode] = []
    @State private var selectedID: String?
    @State private var indexing: String?
    @State private var skippedAnnotations = 0
    @State private var query = ""
    @State private var showingPicker = false
    @State private var isLoading = false
    @State private var errorMessage: String?

    private var selectedPath: [ContentsNode] {
        guard let selectedID else { return [] }
        for root in roots {
            if let path = root.path(to: selectedID) { return path }
        }
        return []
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
        .windowToolbarFullScreenVisibility(.onHover)
        .frame(minWidth: 760, minHeight: 500)
        .task(id: dataset?.id) {
            if let dataset { await buildContents(for: dataset) }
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
    }

    private var sidebar: some View {
        VStack(spacing: 0) {
            ContentsSidebar(
                roots: roots, selection: $selectedID, query: query, indexing: indexing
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
            if let indexing {
                HStack {
                    ProgressView().controlSize(.small)
                    Text(indexing).monospacedDigit()
                }
            } else {
                let count = book.collections.reduce(0) { $0 + $1.pages.count }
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
    }

    private var subtitle: String {
        let path = selectedPath
        guard let node = path.last else { return "" }
        let title = path.suffix(2).map(\.title).joined(separator: " · ")
        return "\(title) · 第 \(node.page) 页"
    }

    private var detail: some View {
        readingArea
            .navigationTitle("康熙字典")
            .navigationSubtitle(subtitle)
            .toolbar(removing: selectedID == nil ? nil : .title)
            .toolbar {
                ToolbarSpacer(.flexible, placement: .primaryAction)
                ToolbarItem(placement: .primaryAction) {
                    Button("打开数据集…", systemImage: "folder", action: chooseDataset)
                        .disabled(isLoading)
                        .help("打开本地数据集（⌘O）")
                }
            }
    }

    @ViewBuilder
    private var readingArea: some View {
        if isLoading {
            ProgressView("正在读取分集目录…")
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if dataset == nil {
            ContentUnavailableView {
                Label("打开本地数据集", systemImage: "books.vertical")
            } description: {
                Text("请选择包含 data/catalog.json 的康熙字典数据集根目录。")
            } actions: {
                Button("选择文件夹…", action: chooseDataset)
                    .buttonStyle(.borderedProminent)
            }
        } else if let dataset, let node = selectedPath.last {
            // 同页的集和卷复用原图，换页或重新打开数据集时重置加载状态。
            ScanPageView(dataset: dataset, page: node.page)
                .id("\(dataset.id)-\(node.page)")
        } else {
            ContentUnavailableView("请选择目录项", systemImage: "books.vertical")
        }
    }

    private func chooseDataset() {
        guard !isLoading else { return }
        showingPicker = true
    }

    private func handleFolderSelection(_ result: Result<URL, Error>) {
        switch result {
        case .success(let root):
            Task { await loadDataset(at: root) }
        case .failure(let error):
            errorMessage = error.localizedDescription
        }
    }

    private func loadDataset(at root: URL) async {
        isLoading = true
        defer { isLoading = false }
        do {
            // 先展示清单中的分集，卷和部首由后台任务逐集补上。
            let loaded = try await DatasetService.open(root)
            roots = loaded.collections.compactMap { collection in
                guard let first = collection.pages.first else { return nil }
                return ContentsNode(level: .collection, title: collection.volume.name, page: first.page)
            }
            query = ""
            selectedID = roots.first?.id
            skippedAnnotations = 0
            indexing = "正在整理目录…"
            dataset = loaded
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    private func buildContents(for book: LocalDataset) async {
        var pending = book.collections
        while !pending.isEmpty {
            guard !Task.isCancelled, dataset?.id == book.id else { return }
            // 优先处理用户刚刚选中的分集。
            let current = selectedPath.first?.title
            let index = pending.firstIndex { $0.volume.name == current } ?? 0
            let collection = pending.remove(at: index)
            let total = book.collections.count
            indexing = "正在整理\(collection.volume.name) · \(total - pending.count)/\(total)"
            do {
                let result = try await DatasetService.contents(for: collection, in: book.root)
                guard !Task.isCancelled, dataset?.id == book.id else { return }
                skippedAnnotations += result.skipped
                if !result.nodes.isEmpty,
                   let position = roots.firstIndex(where: { $0.title == collection.volume.name }) {
                    roots.replaceSubrange(position...position, with: result.nodes)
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
    ContentView()
}
