import AppKit
import Foundation
import Observation
import SwiftUI
import UniformTypeIdentifiers

/// App 级任务独立于下载窗口。只有这个对象保存写授权，阅读窗口使用单独的只读书签。
@MainActor @Observable
final class DownloadManager {
    static let shared = DownloadManager()
    static let bookmark = "download.directory.v1"
    static let resumeKey = "download.resume.v1"
    struct Change { let id = UUID(); let root: URL }
    var change: Change?
    var inventory: LibraryInventory? {
        didSet { sizes = inventory.map { Self.sizes(of: $0.manifest) } ?? [:] }
    }
    private(set) var sizes: [String: Int64] = [:]
    var selected = Set<String>()
    var offer: DownloadPlan?
    var notice: String?
    var failure: String?
    var status = ""
    var busy = false
    var pausable = false
    var checkWhenReady = false
    var progress: [String: AssetProgress] = [:]
    var total: Int64 = 0
    var finished: Int64 = 0
    var reused = 0
    var count = 0
    var speed = 0.0
    @ObservationIgnored private var sample = Date()
    @ObservationIgnored private var received: Int64 = 0
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var launched = false

    var done: Int64 { min(total, finished + progress.values.reduce(0) { $0 + $1.bytes }) }
    var paused: Bool { ["paused", "failed", "running"].contains(inventory?.record?.state ?? "") }
    var remaining: Set<String> { Set(DownloadManifest.names).subtracting(inventory?.completed ?? []) }

    func launch() async {
        guard !launched, !ReaderSample.isolated else { return }
        launched = true
        guard let data = UserDefaults.standard.data(forKey: Self.bookmark) else { return }
        do {
            let root = try DatasetSource.saved(data).resolve().root
            await choose(root, restoring: true)
        } catch { failure = "下载文件夹不可用。接回磁盘后请重新选择。" }
    }

    func choose(_ root: URL, restoring: Bool = false) async {
        guard !busy else { return }
        busy = true
        failure = nil
        notice = nil
        status = "正在识别已有资源…"
        do {
            let (snapshot, data) = try await Task.detached(priority: .utility) {
                try await DatasetService.withAccess(to: root) {
                    let data = try root.bookmarkData(options: [.withSecurityScope],
                                                     includingResourceValuesForKeys: nil, relativeTo: nil)
                    return (try await LibraryInventory.inspect(root, discover: !restoring), data)
                }
            }.value
            let previous = UserDefaults.standard.data(forKey: Self.bookmark)
            UserDefaults.standard.set(data, forKey: Self.bookmark)
            if !restoring && previous != data { UserDefaults.standard.removeObject(forKey: Self.resumeKey) }
            inventory = snapshot
            offer = nil
            selected = []
            notice = snapshot.warning
            busy = false
            if restoring && snapshot.record?.state == "running" && UserDefaults.standard.bool(forKey: Self.resumeKey) {
                resume()
            } else if checkWhenReady { check() }
        } catch {
            failure = error.localizedDescription
            busy = false
        }
    }

    func check() {
        guard !busy else { return }
        guard let inventory else { checkWhenReady = true; return }
        checkWhenReady = false
        guard !inventory.present.isEmpty else { notice = "尚未安装数据，请先选择下载内容。"; return }
        offer = nil
        run(inventory, names: [], checking: true)
    }

    func resume() {
        guard let inventory else { return }
        run(inventory, names: Set(inventory.record?.names ?? []), checking: false)
    }

    func download(update: Bool) {
        guard let inventory, !update || offer != nil else { return }
        run(inventory, names: selected, checking: false, applying: update ? offer : nil)
    }

    func pause() {
        UserDefaults.standard.removeObject(forKey: Self.resumeKey)
        pausable = false
        status = "正在保存断点…"
        task?.cancel()
    }

    private func run(_ initial: LibraryInventory, names: Set<String>, checking: Bool, applying: DownloadPlan? = nil) {
        guard !busy else { return }
        failure = nil
        notice = nil
        busy = true
        pausable = true
        progress = [:]
        total = 0
        finished = 0
        speed = 0
        received = 0
        sample = Date()
        status = checking ? "正在检查数据集更新…" : "正在核对文件…"
        if !checking && applying == nil { UserDefaults.standard.set(true, forKey: Self.resumeKey) }
        let (stream, continuation) = AsyncStream<TransferEvent>.makeStream()
        let worker = DatasetDownloadService { event in continuation.yield(event) }
        let work = Task.detached(priority: .utility) { () throws -> DownloadPlan? in
            defer { continuation.finish() }
            if checking { return try await worker.check(initial) }
            try await worker.install(initial, adding: names, offer: applying)
            return nil
        }
        task = Task {
            let receiver = Task { for await event in stream { receive(event) } }
            let result = await withTaskCancellationHandler { await work.result } onCancel: { work.cancel() }
            await receiver.value
            if !checking {
                UserDefaults.standard.removeObject(forKey: Self.resumeKey)
                let fresh = try? await Task.detached(priority: .utility) {
                    try await LibraryInventory.inspect(initial.root)
                }.value
                if let fresh {
                    inventory = fresh
                }
            }
            switch result {
            case .success(let plan):
                offer = plan?.hasChanges == true ? plan : nil
                if checking {
                    if offer == nil { notice = "已安装的文件均为最新版本。" }
                } else {
                    selected = []
                    notice = "已完成校验并更新本地数据。"
                }
            case .failure(let error):
                if Task.isCancelled { notice = "已暂停。继续时会复用断点和已校验文件。" }
                else { failure = error.localizedDescription }
            }
            progress = [:]
            busy = false
            pausable = false
            task = nil
        }
    }

    private static func sizes(of manifest: DownloadManifest) -> [String: Int64] {
        manifest.files.reduce(into: [:]) { $0[$1.group, default: 0] += $1.size }
    }

    private func receive(_ event: TransferEvent) {
        switch event {
        case let .checking(current, all): status = "正在校验文件 \(current) / \(all)"
        case let .start(bytes, files, existing): total = bytes; count = files; reused = existing
        case let .progress(item):
            progress[item.path] = item
            received += item.received
            let elapsed = -sample.timeIntervalSinceNow
            if elapsed >= 0.5 {
                speed = Double(received) / elapsed
                received = 0
                sample = Date()
            }
        case let .finished(file):
            progress[file.path] = nil
            finished += file.size
        case let .message(message): status = message
        case let .installed(url): change = Change(root: url)
        }
    }
}

struct DownloadManagerView: View {
    @State private var manager = DownloadManager.shared
    @State private var picking = false
    @State private var confirm = false
    @State private var apply = false

    private func size(_ n: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: n, countStyle: .binary)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                VStack(alignment: .leading, spacing: 4) {
                    Text(manager.inventory?.root.path(percentEncoded: false) ?? "选择空文件夹或已有数据集目录")
                        .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                    if let book = manager.inventory {
                        Text("\(book.manifest.version) · 可用空间 \(book.free.map(size) ?? "未知")")
                            .foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Button(manager.inventory == nil ? "选择文件夹…" : "更改…") { picking = true }
                    .disabled(manager.busy)
            }
            if let inventory = manager.inventory {
                groups(inventory)
                if let plan = manager.offer, !manager.busy {
                    Text("更新至 \(plan.manifest.version) · 下载 \(plan.changes.count) 个文件（\(size(plan.bytes))）· 移除 \(plan.removals.count) 个旧文件")
                }
            } else {
                ContentUnavailableView("下载数据集", systemImage: "externaldrive.badge.icloud",
                    description: Text("选择目录后可以分集安装，也可继续使用已有的桌面版数据。Git 仓库仅供阅读。"))
            }
            if manager.busy { transfer }
            if let error = manager.failure { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.primary) }
            if let notice = manager.notice { Text(notice).foregroundStyle(.secondary) }
            actions
        }
        .padding(20)
        .frame(minWidth: 520, idealWidth: 590, minHeight: 480, idealHeight: 620)
        .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
            switch result {
            case .success(let url): Task { await manager.choose(url) }
            case .failure(let error): manager.failure = error.localizedDescription
            }
        }
        .confirmationDialog("校验并替换所选资源中缺失或不同的文件？", isPresented: $confirm, titleVisibility: .visible) {
            Button(apply ? "下载更新" : "开始下载") { manager.download(update: apply) }
            Button("取消", role: .cancel) {}
        } message: {
            Text("请先保存自行修改的文件。所选目录中的同名文件可能被替换。")
        }
        .task { await manager.launch() }
    }

    private func groups(_ inventory: LibraryInventory) -> some View {
        return List([DownloadManifest.font] + DownloadManifest.names, id: \.self) { name in
            let ready = inventory.completed.contains(name)
            let font = name == DownloadManifest.font
            HStack {
                Toggle(name, isOn: Binding(get: { ready || font || manager.selected.contains(name) }, set: { value in
                    if value { manager.selected.insert(name) } else { manager.selected.remove(name) }
                }))
                .labelsHidden()
                .accessibilityLabel(Text(name + "，" + size(manager.sizes[name, default: 0])))
                .accessibilityHint(ready ? "已下载" : inventory.present.contains(name) ? "待校验" : "未下载")
                .disabled(font || ready || manager.paused || manager.busy)
                Text(name)
                Spacer()
                Text(size(manager.sizes[name, default: 0])).monospacedDigit()
                Text(ready ? "已下载" : inventory.present.contains(name) ? "待校验" : "未下载")
                    .foregroundStyle(ready ? Color.accentColor : .secondary).frame(width: 64)
            }
            .padding(.vertical, 2)
        }
        .listStyle(.inset)
    }

    private var transfer: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(manager.status).lineLimit(1)
            if manager.total > 0 {
                ProgressView(value: Double(manager.done), total: Double(manager.total))
                    .accessibilityLabel("数据集下载进度")
                    .accessibilityValue("已完成 \(size(manager.done))，共 \(size(manager.total))")
                let seconds = Double(manager.total - manager.done) / max(1, manager.speed)
                Text("\(size(manager.done)) / \(size(manager.total)) · 复用 \(manager.reused)/\(manager.count) · \(size(Int64(manager.speed)))/s" +
                     (manager.speed > 0 ? " · 约 \(Int(seconds)) 秒" : ""))
                ForEach(manager.progress.values.sorted { $0.path < $1.path }, id: \.path) { item in
                    Text("\(item.path)  \(item.status)").lineLimit(1).truncationMode(.middle)
                }
            } else { ProgressView().controlSize(.small).accessibilityLabel("正在准备下载") }
        }.font(.callout).monospacedDigit()
    }

    private var actions: some View {
        HStack {
            Button("检查数据集更新…") { manager.check() }.disabled(manager.busy || manager.paused)
            Spacer()
            if manager.busy {
                Button("暂停") { manager.pause() }.disabled(!manager.pausable)
            } else if manager.paused {
                Button("继续下载") { manager.resume() }.buttonStyle(.glassProminent)
            } else if manager.offer != nil {
                Button("稍后") { manager.offer = nil }
                Button("下载更新…") { apply = true; confirm = true }.buttonStyle(.glassProminent)
            } else if let inventory = manager.inventory {
                let all = manager.selected == manager.remaining
                Button(all ? "清空选择" : "全选剩余分集") { manager.selected = all ? [] : manager.remaining }
                    .disabled(manager.remaining.isEmpty)
                Button(manager.selected.isEmpty && !inventory.completed.contains(DownloadManifest.font) ? "下载字体…" : "开始下载…") {
                    apply = false
                    confirm = true
                }.disabled(manager.selected.isEmpty && inventory.completed.contains(DownloadManifest.font))
                    .buttonStyle(.glassProminent)
            }
        }.disabled(manager.inventory == nil)
    }
}
