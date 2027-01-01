import AppKit
import SwiftUI

enum ReadingMode: String, CaseIterable, Identifiable {
    case scan = "原图", layout = "排版", text = "纯文本"
    var id: Self { self }
}

struct Camera: Equatable {
    var whole = false
    var zoom: CGFloat = 1
    var pan: CGPoint = .zero

    mutating func magnify(_ factor: CGFloat) {
        zoom = min(6, max(1, zoom * factor))
        if zoom == 1 { pan = .zero }
    }
}

// 串行解码，翻页时旧页一直保留到目标页的原图和标注一起就绪。
private actor DiskReader {
    func open(_ url: URL) throws -> Dataset {
        try Task.checkCancellation()
        return try Dataset.open(url)
    }

    func online(_ local: Dataset?, fonts: Bool) async throws -> Dataset {
        let source = try OnlineSource(local: local)
        if fonts { try await source.fetchFonts() }
        return try source.catalog()
    }

    func load(_ page: PageRef, in book: Dataset) async throws -> LoadedPage {
        let ref = try await book.online?.resolve(page) ?? page
        try Task.checkCancellation()
        return try LoadedPage(ref, fonts: book.fonts)
    }
}

@MainActor
final class Reader: ObservableObject {
    @Published private(set) var book: Dataset?
    @Published private(set) var page: LoadedPage?
    @Published private(set) var target: Int?
    @Published private(set) var opening = false
    @Published var issue: String?
    @Published var selection = NSRange(location: 0, length: 0)
    @Published var mode: ReadingMode = .layout {
        didSet { if started { defaults.set(mode.rawValue, forKey: "readingMode") } }
    }
    @Published var camera = Camera() {
        didSet {
            if started, oldValue.whole != camera.whole { defaults.set(camera.whole, forKey: "wholePage") }
        }
    }
    @Published var layers = Set<Layer>() {
        didSet { if started { defaults.set(layers.map(\.rawValue).sorted(), forKey: "layers") } }
    }

    @Published var sidebar: NavigationSplitViewVisibility = .all
    @Published var section: SidebarSection = .chapters
    @Published var index: BookIndex?
    @Published var indexProblem: String?
    @Published var indexProgress: Double?
    @Published var searching = false
    @Published var query = "" { didSet { searchChanged() } }
    @Published var results = MatchList()
    @Published var activeHit: Int?
    @Published var marks: [NSRange] = []
    @Published var focusRequest = 0
    @Published var correctionRefresh = 0
    @Published var showCorrection = false
    @Published var showDownloads = false
    var queryTask: Task<Void, Never>?
    var indexTask: Task<Void, Never>?
    var indexToken = UUID()

    private let disk = DiskReader()
    private var work: Task<Void, Never>?
    private var started = false
    private var persistent = false
    private let defaults = UserDefaults.standard

    var busy: Bool { opening || target != nil }
    var selected: String { page?.document?.selectedText(selection) ?? "" }
    var currentIndex: Int? {
        guard let n = target ?? page?.ref.number else { return nil }
        return book?.index(of: n)
    }

    func start() {
        let env = ProcessInfo.processInfo.environment
        guard !started, book == nil, env["XCTestConfigurationFilePath"] == nil else { return }
        mode = ReadingMode(rawValue: defaults.string(forKey: "readingMode") ?? "") ?? .layout
        camera = Camera(whole: defaults.bool(forKey: "wholePage"))
        layers = Set((defaults.stringArray(forKey: "layers") ?? []).compactMap(Layer.init(rawValue:)))
        started = true
        if let dir = env["KXZD_DATASET_DIR"] {
            open(URL(fileURLWithPath: dir), remember: false)
        } else if let path = defaults.string(forKey: "dataset") {
            open(URL(fileURLWithPath: path), remember: true)
        } else if let path = env["KXZD_SAMPLE_DATASET"],
                  FileManager.default.fileExists(atPath: path + "/data/catalog.json") {
            open(URL(fileURLWithPath: path).standardizedFileURL, remember: false)
        }
    }

    func choose() {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.allowsMultipleSelection = false
        panel.message = "选择包含 data 和 fonts 的康熙字典数据集根目录"
        panel.prompt = "打开数据集"
        panel.directoryURL = book?.root
        if panel.runModal() == .OK, let root = panel.url { open(root, remember: true) }
    }

    func open(_ root: URL, remember: Bool, requested: Int? = nil, online: Bool = false) {
        work?.cancel()
        target = nil
        issue = nil
        opening = true
        let saved = remember && defaults.string(forKey: "dataset") == root.path
            ? defaults.integer(forKey: "page") : 0
        work = Task {
            defer { if !Task.isCancelled { opening = false } }
            do {
                let local = try await disk.open(root)
                let dataset = online ? try await disk.online(local, fonts: false) : local
                let index = dataset.index(of: requested ?? saved) ?? dataset.index(of: 312) ?? 0
                let loaded = try await disk.load(dataset.pages[index], in: dataset)
                try Task.checkCancellation()
                persistent = remember
                if remember { defaults.set(root.path, forKey: "dataset") }
                let changed = book?.root != dataset.root || (book?.online != nil) != online
                book = dataset
                if changed {
                    query = ""
                    section = .chapters
                }
                display(loaded)
                if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] == nil {
                    buildIndex(dataset)
                }
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }

    func openOnline(fonts: Bool = false) {
        let local = book?.online == nil ? book : book?.online?.local
        let requested = page?.ref.number ?? 312
        work?.cancel()
        target = nil
        issue = nil
        opening = true
        work = Task {
            defer { if !Task.isCancelled { opening = false } }
            do {
                let dataset = try await disk.online(local, fonts: fonts)
                let ref = dataset.pages[dataset.index(of: requested) ?? 0]
                let loaded = try await disk.load(ref, in: dataset)
                try Task.checkCancellation()
                book = dataset
                display(loaded)
                buildIndex(dataset)
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }

    func closeOnline() {
        guard let source = book?.online else { return }
        if let local = source.local {
            open(local.root, remember: persistent, requested: page?.ref.number)
        } else {
            work?.cancel()
            indexTask?.cancel()
            indexToken = UUID()
            indexProgress = nil
            queryTask?.cancel()
            target = nil
            opening = false
            book = nil
            page = nil
            index = nil
            query = ""
            selection = NSRange(location: 0, length: 0)
        }
    }

    private func display(_ loaded: LoadedPage, destination: ReaderDestination? = nil) {
        selection = NSRange(location: 0, length: 0)
        camera.pan = .zero
        page = loaded
        locate(destination, on: loaded)
        if persistent, book?.online == nil { defaults.set(loaded.ref.number, forKey: "page") }
    }

    func reload() {
        if let local = book?.online?.local {
            open(local.root, remember: persistent, requested: page?.ref.number, online: true)
        } else if book?.online != nil { openOnline() }
        else if let root = book?.root { open(root, remember: persistent, requested: page?.ref.number) }
        else { started = false; start() }
    }

    func canTurn(_ step: Int) -> Bool {
        guard !opening, let i = currentIndex, let book else { return false }
        return book.pages.indices.contains(i + step)
    }

    func turn(_ step: Int) {
        guard canTurn(step), let i = currentIndex, let book else { return }
        let number = book.pages[i + step].number
        let nextPiece = results.hits.first { $0.id == activeHit }?.parts.first { $0.page == number }
        go(number, destination: nextPiece.map(ReaderDestination.match))
    }

    func go(_ number: Int, destination: ReaderDestination? = nil) {
        guard let book, !opening else { return }
        guard let i = book.index(of: number) else {
            issue = "第 \(number) 页未收录、为空白页或不在本地阅读范围。"
            return
        }
        work?.cancel()
        target = number
        issue = nil
        work = Task {
            defer { if !Task.isCancelled { target = nil } }
            do {
                let loaded = try await disk.load(book.pages[i], in: book)
                try Task.checkCancellation()
                display(loaded, destination: destination)
                if book.online != nil, let index, index.skipped > 0 { buildIndex(book) }
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }

    func selectAll() {
        selection = NSRange(location: 0, length: page?.document?.text.utf16.count ?? 0)
    }

    func copySelection() {
        let string = page?.document?.copyText(selection) ?? ""
        guard !string.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(string, forType: .string)
    }
}
