import Foundation

nonisolated enum ReaderMode: String, CaseIterable, Codable {
    case scan, replica, text, compareReplica, compareText

    var title: String {
        switch self {
        case .scan: "扫描原图"
        case .replica: "复刻排版"
        case .text: "纯文本"
        case .compareReplica: "原图与复刻排版"
        case .compareText: "原图与纯文本"
        }
    }

    var compares: Bool { self == .compareReplica || self == .compareText }
    var includesText: Bool { self == .text || self == .compareText }
    var singleColumn: Self { compares ? (includesText ? .text : .replica) : self }
    var comparison: Self { includesText ? .compareText : .compareReplica }

    var symbol: String {
        switch self {
        case .scan: "photo"
        case .replica: "book.pages"
        case .text: "text.alignleft"
        case .compareReplica, .compareText: "rectangle.split.2x1"
        }
    }
}

nonisolated struct ReaderPreferences: Equatable, Codable {
    static let key = "reader.preferences.v1"
    static let sizes: ClosedRange<CGFloat> = 14...40
    static let ratios: ClosedRange<CGFloat> = 0.25...0.75
    var mode: ReaderMode = .scan
    var fontSize: CGFloat = 20
    var split: CGFloat = 0.5

    // 工具栏将五种模式拆成内容和对照开关，仍只持久化原有的 mode。
    var content: ReaderMode {
        get { mode.singleColumn }
        set {
            // 对照时切换右栏内容保留双栏。选择原图始终回到单栏。
            mode = mode.compares && newValue != .scan ? newValue.comparison : newValue
        }
    }

    var comparisonEnabled: Bool {
        get { mode.compares }
        set { mode = newValue ? mode.comparison : mode.singleColumn }
    }

    static func load(from defaults: UserDefaults = .standard) -> Self {
        guard let data = defaults.data(forKey: key),
              let saved = try? JSONDecoder().decode(Self.self, from: data),
              sizes.contains(saved.fontSize), ratios.contains(saved.split) else { return Self() }
        return saved
    }

    func save(to defaults: UserDefaults = .standard) {
        guard let data = try? JSONEncoder().encode(self) else { return }
        defaults.set(data, forKey: Self.key)
    }
}

/// 比例以扣除分隔线后的空间计算。窗口缩窄时临时收起原图，不覆盖用户的模式与比例。
nonisolated struct ReaderPanes {
    static let minimum: CGFloat = 320
    static let divider: CGFloat = 1
    let mode: ReaderMode
    let left: CGFloat
    let right: CGFloat
    var divided: Bool { left > 0 }
    var ratio: CGFloat { divided ? left / (left + right) : 0.5 }

    init(width: CGFloat, preferences: ReaderPreferences, translation: CGFloat = 0) {
        let room = width - Self.divider
        guard preferences.mode.compares, room >= 2 * Self.minimum else {
            mode = preferences.mode.singleColumn
            left = 0
            right = max(0, width)
            return
        }
        mode = preferences.mode
        let minimum = max(Self.minimum, room * ReaderPreferences.ratios.lowerBound)
        let origin = min(room - minimum, max(minimum, room * preferences.split))
        left = min(room - minimum, max(minimum, origin + translation))
        right = room - left
    }
}
