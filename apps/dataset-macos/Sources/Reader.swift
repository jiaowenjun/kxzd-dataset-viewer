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

    func load(_ page: PageRef, fonts: BookFonts) throws -> LoadedPage {
        try LoadedPage(page, fonts: fonts)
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
    @Published var mode: ReadingMode = .layout
    @Published var camera = Camera()
    @Published var layers = Set<Layer>()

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

    func open(_ root: URL, remember: Bool, requested: Int? = nil) {
        work?.cancel()
        target = nil
        issue = nil
        opening = true
        let saved = remember && defaults.string(forKey: "dataset") == root.path
            ? defaults.integer(forKey: "page") : 0
        work = Task {
            defer { if !Task.isCancelled { opening = false } }
            do {
                let dataset = try await disk.open(root)
                let index = dataset.index(of: requested ?? saved) ?? dataset.index(of: 312) ?? 0
                let loaded = try await disk.load(dataset.pages[index], fonts: dataset.fonts)
                try Task.checkCancellation()
                persistent = remember
                if remember { defaults.set(root.path, forKey: "dataset") }
                book = dataset
                display(loaded)
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }

    private func display(_ loaded: LoadedPage) {
        selection = NSRange(location: 0, length: 0)
        camera.pan = .zero
        page = loaded
        if persistent { defaults.set(loaded.ref.number, forKey: "page") }
    }

    func reload() {
        if let root = book?.root { open(root, remember: persistent, requested: page?.ref.number) }
        else { started = false; start() }
    }

    func canTurn(_ step: Int) -> Bool {
        guard !opening, let i = currentIndex, let book else { return false }
        return book.pages.indices.contains(i + step)
    }

    func turn(_ step: Int) {
        guard canTurn(step), let i = currentIndex, let book else { return }
        go(book.pages[i + step].number)
    }

    func go(_ number: Int) {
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
                let loaded = try await disk.load(book.pages[i], fonts: book.fonts)
                try Task.checkCancellation()
                display(loaded)
            } catch {
                if !Task.isCancelled { issue = error.localizedDescription }
            }
        }
    }

    func selectAll() {
        selection = NSRange(location: 0, length: page?.document?.text.utf16.count ?? 0)
    }

    func copySelection() {
        let string = selected
        guard !string.isEmpty else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(string, forType: .string)
    }
}
