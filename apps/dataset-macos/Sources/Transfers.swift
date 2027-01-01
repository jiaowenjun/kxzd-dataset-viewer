import SwiftUI

struct TransferStatus: Decodable {
    struct Group: Decodable {
        let name: String
        let bytes: Int64
    }
    struct Active: Decodable {
        let path: String
        let bytes, size: Int64
        let recovery: String?
    }
    struct Offer: Decodable {
        let version, revision: String
        let files: Int
        let bytes: Int64
        let fresh: Bool
    }
    let state, version: String
    let error, newerThan, targetVersion: String?
    let ready, canCheck, localOnly: Bool
    let groups: [Group]
    let active: [Active]
    let completed, names: [String]
    let free: Int64?
    let catalogBytes, bytes, total, speed: Int64
    let finished, files, reused: Int
    let offer: Offer?
    var volumes: [Group] { groups.filter { $0.name != "字体" } }
    var canResume: Bool {
        targetVersion == nil && ["running", "paused", "failed"].contains(state)
    }

    var pending: Offer? {
        guard let offer, !offer.fresh, offer.files > 0 else { return nil }
        return offer
    }
}

struct TransferRequest: Encodable {
    let action: String
    var names: [String]?
    var revision: String?
    init(_ action: String, names: [String]? = nil, revision: String? = nil) {
        self.action = action
        self.names = names
        self.revision = revision
    }
}

// 一个目录一个进程，命令串行执行。等待下载器的响应不会占用 AppKit 主线程。
actor TransferClient {
    struct Reply: Decodable {
        let status: TransferStatus
        let problem: String?
    }
    private let process = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let directory: URL

    init(_ directory: URL) {
        self.directory = directory
    }

    deinit { try? input.fileHandleForWriting.close() }

    func request(_ command: TransferRequest) throws -> Reply {
        if process.executableURL == nil {
            let helper = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/kangxi-transfer")
            process.executableURL = helper
            process.arguments = [directory.path, ReaderPaths.cache.appendingPathComponent("transfer").path]
            process.standardInput = input
            process.standardOutput = output
            _ = fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
            try process.run()
        }
        let failure = ReaderError("下载器已停止。请重新选择目录。")
        guard process.isRunning else { throw failure }
        var line = try JSONEncoder().encode(command)
        line.append(10)
        try input.fileHandleForWriting.write(contentsOf: line)
        var response = Data()
        repeat {
            let bytes = output.fileHandleForReading.availableData
            guard !bytes.isEmpty, response.count < 1_048_576 else { throw failure }
            response.append(bytes)
        } while response.last != 10
        return try JSONDecoder().decode(Reply.self, from: response)
    }
}

@MainActor
final class Transfers: ObservableObject {
    @Published var directory: URL?
    @Published var status: TransferStatus?
    @Published var selected = Set<String>()
    @Published var problem: String?
    @Published var note: String?
    @Published var waiting = false
    @Published var running = false
    private var client: TransferClient?
    private var poll: Task<Void, Never>?

    func choose() {
        guard !running && !waiting else { return }
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.canChooseFiles = false
        panel.prompt = "选取"
        panel.message = "选择空文件夹或已有下载目录。请将下载文件与源码仓库分开存放。"
        panel.directoryURL = directory
        if panel.runModal() == .OK, let url = panel.url { select(url) }
    }

    func select(_ url: URL) {
        guard !running && !waiting else { return }
        poll?.cancel()
        selected = []
        problem = nil
        note = nil
        status = nil
        directory = url
        client = nil
        let root = url.resolvingSymlinksInPath()
        if FileManager.default.fileExists(atPath: root.appendingPathComponent(".git").path) {
            problem = "这里是源码仓库，可从“打开数据集”只读浏览。下载请选择独立文件夹。"
            return
        }
        client = TransferClient(url)
        send(.init("status"))
    }

    func restore() {
        guard directory == nil, let path = UserDefaults.standard.string(forKey: "transferDirectory"),
              FileManager.default.fileExists(atPath: path) else { return }
        select(URL(fileURLWithPath: path))
    }

    func send(_ command: TransferRequest) {
        guard let client, !waiting else { return }
        poll?.cancel()
        let initial = status == nil
        if command.action != "status" || initial {
            waiting = true
            problem = nil
            note = nil
        }
        poll = Task {
            defer { if !Task.isCancelled { waiting = false } }
            do {
                let reply = try await client.request(command)
                guard !Task.isCancelled else { return }
                let value = reply.status
                status = value
                if let error = reply.problem { problem = error }
                if initial {
                    selected = Set(value.names + value.completed).subtracting(["字体"])
                    if selected.isEmpty && value.state == "none" { selected.insert("子集") }
                }
                if command.action == "check", reply.problem == nil, value.pending == nil {
                    if let version = value.newerThan { note = "本地版本高于 \(version)，无需更新。" }
                    else { note = value.offer?.fresh == true ? "已获取最新清单" : "无需更新" }
                }
                if ["start", "resume", "apply"].contains(command.action), reply.problem == nil {
                    UserDefaults.standard.set(directory?.path, forKey: "transferDirectory")
                    running = true
                }
                if value.state != "running" { running = false }
                if running {
                    poll = Task {
                        try? await Task.sleep(nanoseconds: 650_000_000)
                        if !Task.isCancelled { send(.init("status")) }
                    }
                }
            } catch {
                guard !Task.isCancelled else { return }
                running = false
                problem = error.localizedDescription
            }
        }
    }
}

struct DownloadSheet: View {
    @ObservedObject var reader: Reader
    @ObservedObject var transfers: Transfers
    @Environment(\.dismiss) private var dismiss
    @State private var confirmation: TransferRequest?

    private func size(_ value: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: value, countStyle: .file)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text("下载管理").font(.title2.bold())
                Spacer()
                if transfers.waiting { ProgressView().controlSize(.small) }
                Button("选择目录…", action: transfers.choose).disabled(transfers.running || transfers.waiting)
            }
            if let url = transfers.directory {
                Label(url.path, systemImage: "folder").truncationMode(.middle).lineLimit(1)
                    .textSelection(.enabled)
            } else {
                Text("从 ModelScope 下载武英殿本数据。选择空目录可按集下载，选择已有目录可继续下载或检查更新。")
                    .fixedSize(horizontal: false, vertical: true).foregroundStyle(.secondary)
            }
            if let status = transfers.status {
                controls(status)
            }
            if let problem = transfers.problem ?? transfers.status?.error {
                Text(problem).foregroundStyle(.red).lineLimit(4).textSelection(.enabled).help(problem)
            } else if let note = transfers.note {
                Text(note).foregroundStyle(.secondary)
            }
            Divider()
            HStack {
                if transfers.running { Text("关闭窗口后继续下载，退出应用时暂停。").font(.callout).foregroundStyle(.secondary) }
                Spacer()
                Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
                if let url = transfers.directory, transfers.status?.ready == true {
                    Button("打开阅读") {
                        dismiss()
                        reader.open(url, remember: true)
                    }.keyboardShortcut(.defaultAction).disabled(transfers.waiting)
                }
            }
        }
        .frame(width: 516).padding(24)
        .onAppear { transfers.restore() }
        .alert("确认\(confirmation?.action == "apply" ? "更新" : "下载")数据集？",
               isPresented: Binding(get: { confirmation != nil }, set: { if !$0 { confirmation = nil } }),
               presenting: confirmation) { request in
            Button("取消", role: .cancel) {}
            Button("继续") { transfers.send(request) }
        } message: { _ in
            Text("将校验并写入 \(transfers.directory?.path ?? "")。下载器可能替换其中与清单不符的文件。")
        }
    }

    @ViewBuilder
    private func controls(_ s: TransferStatus) -> some View {
        let selected = transfers.selected
        let finished = Set(s.completed)
        let fontOnly = selected.isEmpty && !finished.contains("字体")
        let bytes = s.groups.filter { ($0.name == "字体" || selected.contains($0.name)) && !finished.contains($0.name) }
            .reduce((s.ready || fontOnly) ? 0 : s.catalogBytes) { $0 + $1.bytes }
        HStack {
            Text("数据集 \(s.version)").font(.headline)
            if let free = s.free { Text("可用 \(size(free))").foregroundStyle(.secondary) }
            Spacer()
            Button("检查更新") { transfers.send(.init("check")) }.disabled(!s.canCheck || transfers.running || transfers.waiting)
        }
        if let update = s.pending, !transfers.running {
            HStack {
                Text("更新至 \(update.version)  ·  \(update.files) 个文件  ·  \(size(update.bytes))")
                Spacer()
                Button("下载更新…") { confirmation = .init("apply", revision: update.revision) }.disabled(transfers.waiting)
            }
        }
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), alignment: .leading), count: 3), spacing: 12) {
            ForEach(s.volumes, id: \.name) { group in
                let completed = finished.contains(group.name)
                Toggle(isOn: Binding(get: { completed || transfers.selected.contains(group.name) }, set: {
                    if $0 { transfers.selected.insert(group.name) } else { transfers.selected.remove(group.name) }
                })) {
                    HStack {
                        Text(group.name)
                        Text(completed ? "已安装" : size(group.bytes)).font(.callout).foregroundStyle(.secondary)
                    }
                }.disabled(completed || transfers.running || transfers.waiting)
            }
        }
        if s.files > 0 {
            ProgressView(value: min(Double(s.bytes) / Double(max(s.total, 1)), 1))
            HStack {
                Text("\(s.finished) / \(s.files) 文件  ·  复用 \(s.reused)")
                Spacer()
                Text("\(size(s.bytes)) / \(size(s.total))")
                if transfers.running { Text("\(size(s.speed))/秒") }
            }.font(.callout).monospacedDigit().foregroundStyle(.secondary)
        }
        if transfers.running && !s.active.isEmpty {
            VStack(spacing: 5) {
                ForEach(s.active, id: \.path) { file in
                    HStack {
                        Text(file.path).lineLimit(1).truncationMode(.middle).help(file.path)
                        Spacer()
                        Text(file.recovery ?? "\(size(file.bytes)) / \(size(file.size))")
                    }.font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        HStack {
            if transfers.running {
                Text(s.targetVersion.map { "正在更新至 \($0)" } ?? "正在下载…")
                Spacer()
                Button("暂停") { transfers.send(.init("pause")) }
            } else {
                Button("全选") { transfers.selected = Set(s.volumes.map(\.name)) }
                Button("清除选择") { transfers.selected = finished.subtracting(["字体"]) }
                Spacer()
                if s.canResume {
                    Button("继续下载") { transfers.send(.init("resume")) }
                }
                Button(bytes > 0 ? (fontOnly ? "仅下载字体…" : "下载 \(size(bytes))…") : "校验并修复…") {
                    let names = s.volumes.map(\.name).filter { selected.contains($0) || finished.contains($0) }
                    confirmation = .init("start", names: names)
                }
                .disabled((selected.isEmpty && !fontOnly) || s.newerThan != nil || s.targetVersion != nil || s.state == "missing")
                .help("自动包含阅读所需字体")
            }
        }.disabled(transfers.waiting)
    }
}
