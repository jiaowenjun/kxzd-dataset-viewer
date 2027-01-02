import CoreGraphics
import Foundation

nonisolated enum PageTurn: Int {
    case previous = -1
    case next = 1
}

nonisolated enum PageInputError: LocalizedError, Equatable {
    case invalid
    case blank(Int)
    case unavailable(Int)

    var errorDescription: String? {
        switch self {
        case .invalid: "请输入正整数页码。"
        case .blank(let page): "第 \(page) 页是空白页，请输入其他页码。"
        case .unavailable(let page): "当前数据集中没有可读的第 \(page) 页，请检查页码和已安装的分集。"
        }
    }
}

/// 每个窗口持有自己的阅读位置。翻页从最新目标累进，页码与原图一起切换。
nonisolated struct ReadingPosition {
    struct Request: Equatable {
        // 即使连续请求 A → B → A，第一次 A 的结果也不能覆盖最后一次。
        let id = UUID()
        let page: Int
        var selectionTarget: SelectionTarget?
    }

    enum Scan {
        case loading
        case loaded(LoadedPage)
        case unavailable
        case failed(String)
    }

    let dataset: LocalDataset
    private(set) var page: Int
    private(set) var scan: Scan = .loading
    private(set) var request: Request?

    init?(dataset: LocalDataset, restoring savedPage: Int? = nil) {
        guard let first = dataset.pageNumbers.first else { return nil }
        self.dataset = dataset
        page = savedPage.flatMap { dataset.page($0)?.entry.page } ?? first
        request = Request(page: page)
    }

    var target: Int { request?.page ?? page }

    func neighbor(_ direction: PageTurn) -> Int? {
        dataset.neighbor(of: target, toward: direction)
    }

    mutating func turn(_ direction: PageTurn, continuing visible: SearchDestination? = nil) {
        guard let number = neighbor(direction) else { return }
        // 连点时跟随尚未交付的目标，离开命中范围后不再沿用旧页的选区。
        let active: SearchDestination?
        if case .search(let pending) = request?.selectionTarget { active = pending }
        else { active = request == nil ? visible : nil }
        navigate(to: number)
        if let next = active?.onPage(number) { request?.selectionTarget = .search(next) }
    }

    mutating func jump(_ input: String) throws(PageInputError) {
        let text = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.allSatisfy({ $0.isASCII && $0.isNumber }),
              let number = Int(text), number > 0 else { throw .invalid }
        guard dataset.page(number) != nil else {
            if dataset.collections.contains(where: { $0.blankPages.contains(number) }) {
                throw .blank(number)
            }
            throw .unavailable(number)
        }
        navigate(to: number)
    }

    mutating func navigate(to number: Int) {
        guard number != target, dataset.page(number) != nil else { return }
        // 立即回翻到仍在显示的页面时，直接取消未完成的读取。
        if number == page, case .loaded = scan {
            request = nil
        } else {
            request = Request(page: number)
        }
    }

    /// 同页直接复用当前会话。跨页目标与翻页请求共用身份，取消或替换请求时一起失效。
    @discardableResult
    mutating func locate(
        _ target: SelectionTarget, on number: Int, ifVisible apply: (SelectionTarget) -> Bool
    ) -> Bool {
        guard dataset.page(number) != nil else { return false }
        if number == page, case .loaded = scan {
            request = nil
            return apply(target)
        }
        request = Request(page: number, selectionTarget: target)
        return true
    }

    mutating func cancelSearchRequest() {
        guard case .search = request?.selectionTarget else { return }
        request = if case .loaded = scan { nil } else { Request(page: page) }
    }

    mutating func retry() {
        if case .failed = scan { scan = .loading }
        request = Request(page: page)
    }

    mutating func install(_ prepared: PreparedPage, for id: UUID) {
        guard case .loaded(var current) = scan, current.id == id else { return }
        current.prepared = prepared
        scan = .loaded(current)
    }

    mutating func finish(_ completed: Request, with result: Scan) {
        guard request == completed else { return }
        page = completed.page
        scan = result
        request = nil
    }
}
