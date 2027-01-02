import AppKit
import Foundation
import Observation
import SwiftUI
import UniformTypeIdentifiers

/// 阅读操作由打开面板的窗口执行。下载目录和任务由应用共享。
enum DatasetAction: Equatable {
    case chooseFolder
    case openInstalled(URL)
    case online(Bool)
}

extension LibraryInventory {
    // 只比较展示路径。相同路径仍分别使用阅读书签和下载书签。
    static func isCurrentDirectory(_ root: URL, localRoot: URL?) -> Bool {
        root.standardizedFileURL.path == localRoot?.standardizedFileURL.path
    }

    var pendingGroups: [String] {
        ([DownloadManifest.font] + DownloadManifest.names).filter { !completed.contains($0) }
    }

    var downloadedGroups: [String] {
        ([DownloadManifest.font] + DownloadManifest.names).filter(completed.contains)
    }
}

/// 只有这个对象保存写授权，阅读窗口使用单独的只读书签。
@MainActor @Observable
final class DownloadManager {
    static let shared = DownloadManager()
    static let bookmark = "download.directory.v1"
    static let resumeKey = "download.resume.v1"
    struct Change { let id = UUID(); let root: URL }
    var change: Change?
    var inventory: LibraryInventory? {
        didSet {
            revision = UUID()
            sizes = inventory.map { Self.sizes(of: $0.manifest) } ?? [:]
        }
    }
    private(set) var sizes: [String: Int64] = [:]
    var selected = Set<String>()
    var offer: DownloadPlan? {
        didSet { revision = UUID() }
    }
    var notice: String?
    var failure: String?
    var status = ""
    enum Activity {
        case choosing, checking, downloading, updating, stopping

        var stopTitle: String? {
            switch self {
            case .checking: "取消检查"
            case .downloading: "暂停"
            case .updating: "取消更新"
            case .choosing, .stopping: nil
            }
        }
    }
    var activity: Activity?
    var busy: Bool { activity != nil }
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
    private var revision = UUID()

    var done: Int64 { min(total, finished + progress.values.reduce(0) { $0 + $1.bytes }) }
    var paused: Bool { ["paused", "failed", "running"].contains(inventory?.record?.state ?? "") }
    var remaining: Set<String> { Set(DownloadManifest.names).subtracting(inventory?.completed ?? []) }
    var installedRoot: URL? {
        guard let inventory, !inventory.completed.isDisjoint(with: DownloadManifest.names) else { return nil }
        return inventory.root
    }

    var folderButtonTitle: String {
        if inventory != nil { return "更改下载目录…" }
        return failure == nil ? "选择下载目录…" : "重新选择下载目录…"
    }

    // 原先的下载盘即使暂时离线也保留。更换已选目录只能通过数据集管理。
    func canSetInitialDirectory(in defaults: UserDefaults = .standard) -> Bool {
        !busy && inventory == nil && defaults.data(forKey: Self.bookmark) == nil
    }

    // 另一个窗口可能在确认框打开期间切换下载目录、分集或更新方案。
    struct Confirmation: Equatable {
        let revision: UUID
        let names: Set<String>
        let update: Bool
    }

    var confirmation: Confirmation {
        Confirmation(revision: revision, names: selected, update: offer != nil)
    }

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
        activity = .choosing
        total = 0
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
            activity = nil
            if restoring && snapshot.record?.state == "running" && UserDefaults.standard.bool(forKey: Self.resumeKey) {
                resume()
            }
        } catch {
            failure = error.localizedDescription
            activity = nil
        }
    }

    func check() {
        guard !busy, let inventory else { return }
        guard !inventory.present.isEmpty else { notice = "尚未安装数据，请先选择下载内容。"; return }
        offer = nil
        run(inventory, names: [], checking: true)
    }

    func resume() {
        guard let inventory else { return }
        run(inventory, names: Set(inventory.record?.names ?? []), checking: false)
    }

    func download(_ confirmed: Confirmation) {
        guard !busy, let inventory else { return }
        guard confirmed == confirmation else {
            notice = "下载目录或内容已更改，请重新确认。"
            return
        }
        run(inventory, names: confirmed.names, checking: false, applying: offer)
    }

    func stop() {
        guard let activity, activity.stopTitle != nil else { return }
        if activity == .downloading {
            UserDefaults.standard.removeObject(forKey: Self.resumeKey)
            status = "正在保存断点…"
        } else {
            status = "正在取消…"
        }
        self.activity = .stopping
        task?.cancel()
    }

    private func run(_ initial: LibraryInventory, names: Set<String>, checking: Bool, applying: DownloadPlan? = nil) {
        guard !busy else { return }
        failure = nil
        notice = nil
        activity = checking ? .checking : (applying == nil ? .downloading : .updating)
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
                if Task.isCancelled {
                    if checking { notice = "已取消检查。" }
                    else if applying != nil { notice = "已取消更新，保留已下载的文件。" }
                    else { notice = "已暂停。继续时会复用断点和已校验文件。" }
                } else { failure = error.localizedDescription }
            }
            progress = [:]
            activity = nil
            task = nil
        }
    }

    private static func sizes(of manifest: DownloadManifest) -> [String: Int64] {
        manifest.files.reduce(into: [:]) { $0[$1.group, default: 0] += $1.size }
    }

    private func receive(_ event: TransferEvent) {
        // 停止期间仍须通知阅读窗口已经安装成功的分集。
        if activity == .stopping {
            guard case .installed = event else { return }
        }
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
    let manager: DownloadManager
    let localRoot: URL?
    let online: Bool
    let perform: (DatasetAction) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var picking = false
    @State private var pending: DownloadManager.Confirmation?
    @State private var showDownloaded = false

    private func size(_ n: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: n, countStyle: .binary)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text("数据集管理").font(.title2.bold())
                Spacer()
                Button("完成") { dismiss() }
                    .keyboardShortcut(.cancelAction)
                    .accessibilityIdentifier("dataset.done")
            }
            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text("当前窗口").font(.headline)
                    Spacer()
                    DatasetReaderControls(localRoot: localRoot, installedRoot: manager.installedRoot,
                                          online: online, perform: perform)
                        .toggleStyle(.switch)
                }
                if let localRoot {
                    Text("只读 · \(localRoot.path(percentEncoded: false))")
                        .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("dataset.readingPath")
                }
            }
            Divider()
            downloadDirectory
            if manager.busy {
                transfer
            } else if let inventory = manager.inventory {
                if manager.paused {
                    let names = inventory.record?.names ?? []
                    Text("未完成的下载 · " + (names.isEmpty ? DownloadManifest.font : names.joined(separator: "、")))
                } else if let plan = manager.offer {
                    Text("更新至 \(plan.manifest.version) · 下载 \(plan.changes.count) 个文件（\(size(plan.bytes))）· 移除 \(plan.removals.count) 个旧文件")
                } else {
                    groups(inventory)
                }
            }
            if let error = manager.failure { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.primary) }
            if let notice = manager.notice { Text(notice).foregroundStyle(.secondary) }
            if manager.inventory != nil && !manager.busy {
                HStack {
                    DownloadActions(manager: manager) { pending = $0 }
                }
            }
        }
        .frame(width: 550)
        .padding(20)
        .presentationSizing(.fitted)
        .onChange(of: manager.inventory?.root) { showDownloaded = false }
        .fileImporter(isPresented: $picking, allowedContentTypes: [.folder]) { result in
            switch result {
            case .success(let url): Task { await manager.choose(url) }
            case .failure(let error): manager.failure = error.localizedDescription
            }
        }
        .fileDialogDefaultDirectory(manager.canSetInitialDirectory() ? localRoot : manager.inventory?.root)
        .confirmationDialog("校验并替换所选资源中缺失或不同的文件？",
                            isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } }),
                            titleVisibility: .visible, presenting: pending) { confirmation in
            Button(confirmation.update ? "下载更新" : "开始下载") { manager.download(confirmation) }
            Button("取消", role: .cancel) {}
        } message: { _ in
            Text("请先保存自行修改的文件。所选目录中的同名文件可能被替换。")
        }
        .task { await manager.launch() }
    }

    private var downloadDirectory: some View {
        let book = manager.inventory
        let shared = book.map { LibraryInventory.isCurrentDirectory($0.root, localRoot: localRoot) } ?? false
        return VStack(alignment: .leading, spacing: 4) {
            HStack {
                Text(shared ? "下载到当前目录（读写）" : "下载目录（读写）").font(.headline)
                Spacer()
                if !manager.busy {
                    Button(manager.folderButtonTitle) { picking = true }
                        .accessibilityIdentifier("dataset.downloadFolder")
                }
            }
            if let book {
                if !shared {
                    Text(book.root.path(percentEncoded: false))
                        .lineLimit(1).truncationMode(.middle).textSelection(.enabled)
                        .accessibilityIdentifier("dataset.downloadPath")
                }
                Text("\(book.manifest.version) · 可用空间 \(book.free.map(size) ?? "未知")")
                    .foregroundStyle(.secondary)
            } else if !manager.busy && manager.failure == nil {
                Text("选择空文件夹或已有的下载目录。").foregroundStyle(.secondary)
            }
        }
    }

    private func groups(_ inventory: LibraryInventory) -> some View {
        let missing = inventory.pendingGroups
        let ready = inventory.downloadedGroups
        let rows = missing.count + (ready.isEmpty ? 0 : 1) + (showDownloaded ? ready.count : 0)
        return List {
            ForEach(missing, id: \.self) { name in
                let font = name == DownloadManifest.font
                let bytes = size(manager.sizes[name, default: 0])
                let status = inventory.present.contains(name) ? "待校验" : font ? "随分集下载" : "未下载"
                HStack {
                    Toggle(name, isOn: Binding(get: { font || manager.selected.contains(name) }, set: { value in
                        if value { manager.selected.insert(name) } else { manager.selected.remove(name) }
                    }))
                    .toggleStyle(.checkbox)
                    .accessibilityLabel(Text(name + "，" + bytes))
                    .accessibilityHint(Text(status))
                    .disabled(font)
                    Spacer()
                    Text(bytes).monospacedDigit()
                    Text(status).foregroundStyle(.secondary)
                }
            }
            if !ready.isEmpty {
                DisclosureGroup("已下载 \(ready.count) 项", isExpanded: $showDownloaded) {
                    ForEach(ready, id: \.self) { name in
                        LabeledContent(name, value: size(manager.sizes[name, default: 0]))
                    }
                }
            }
        }
        .listStyle(.inset)
        .frame(height: min(260, CGFloat(rows) * 30 + 16))
    }

    private var transfer: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                if manager.total == 0 { ProgressView().controlSize(.small) }
                Text(manager.status).lineLimit(1)
                Spacer()
                if let title = manager.activity?.stopTitle {
                    Button(title) { manager.stop() }
                }
            }
            if manager.total > 0 {
                ProgressView(value: Double(manager.done), total: Double(manager.total))
                    .accessibilityLabel("数据集下载进度")
                    .accessibilityValue("已完成 \(size(manager.done))，共 \(size(manager.total))")
                let seconds = Double(manager.total - manager.done) / max(1, manager.speed)
                Text("\(size(manager.done)) / \(size(manager.total))" +
                     (manager.speed > 0 ? " · \(size(Int64(manager.speed)))/s · 约 \(Int(seconds)) 秒" : ""))
                DisclosureGroup("传输详情") {
                    Text("复用文件 \(manager.reused) / \(manager.count)")
                    ForEach(manager.progress.values.sorted { $0.path < $1.path }, id: \.path) { item in
                        Text("\(item.path)  \(item.status)").lineLimit(1).truncationMode(.middle)
                    }
                }
            }
        }.font(.callout).monospacedDigit()
    }
}

struct DownloadActions: View {
    let manager: DownloadManager
    let confirm: (DownloadManager.Confirmation) -> Void

    var body: some View {
        if let inventory = manager.inventory, !manager.busy {
            if manager.paused {
                Spacer()
                Button("继续下载") { manager.resume() }.buttonStyle(.glassProminent)
            } else if manager.offer != nil {
                Spacer()
                Button("稍后") { manager.offer = nil }
                Button("下载更新…") { confirm(manager.confirmation) }.buttonStyle(.glassProminent)
            } else {
                if !inventory.present.isEmpty {
                    Button("检查数据集更新…") { manager.check() }
                }
                Spacer()
                if !manager.remaining.isEmpty {
                    let all = manager.selected == manager.remaining
                    Button(all ? "清空选择" : "全选剩余分集") { manager.selected = all ? [] : manager.remaining }
                }
                let needsFont = !inventory.completed.contains(DownloadManifest.font)
                if needsFont || !manager.remaining.isEmpty {
                    Button(manager.selected.isEmpty && needsFont ? "下载字体…" : "开始下载…") {
                        confirm(manager.confirmation)
                    }
                    .disabled(manager.selected.isEmpty && !needsFont)
                    .buttonStyle(.glassProminent)
                }
            }
        }
    }
}

struct DatasetReaderControls: View {
    let localRoot: URL?
    let installedRoot: URL?
    let online: Bool
    let perform: (DatasetAction) -> Void

    var body: some View {
        Button("打开数据集…") { perform(.chooseFolder) }
        if let installedRoot, !LibraryInventory.isCurrentDirectory(installedRoot, localRoot: localRoot) {
            Button("打开已下载的数据集") { perform(.openInstalled(installedRoot)) }
        }
        Toggle(localRoot == nil ? "在线阅读" : "联网补缺",
               isOn: Binding(get: { online }, set: { perform(.online($0)) }))
            .accessibilityIdentifier("dataset.online")
            .help("仅影响当前窗口，按需取得缺失的资源。")
    }
}
