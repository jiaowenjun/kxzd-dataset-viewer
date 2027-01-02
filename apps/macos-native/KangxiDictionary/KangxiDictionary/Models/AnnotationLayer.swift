import Foundation

nonisolated enum AnnotationLayer: String, CaseIterable, Sendable {
    case frame, body, small, largeGlyph, smallGlyph, bookTitle, circledGlyph, seam, accessory

    var title: String {
        switch self {
        case .frame: "内框线"
        case .body: "大字行"
        case .small: "小字行"
        case .largeGlyph: "大字"
        case .smallGlyph: "小字"
        case .bookTitle: "书名框"
        case .circledGlyph: "带圈大字"
        case .seam: "列缝字"
        case .accessory: "非正文元素"
        }
    }

    // 小字格位于最底层，书名和版框始终在字格之上。
    static let drawOrder: [Self] = [.smallGlyph, .body, .small, .largeGlyph, .circledGlyph, .seam, .accessory, .bookTitle, .frame]

    enum Group: String, CaseIterable {
        case frame = "版框"
        case glyph = "字格"
        case inline = "行内格式"

        var layers: [AnnotationLayer] {
            switch self {
            case .frame: [.frame, .body, .small]
            case .glyph: [.largeGlyph, .smallGlyph]
            case .inline: [.bookTitle, .circledGlyph, .seam, .accessory]
            }
        }
    }
}

/// 勾选项作为新窗口的初始偏好。显隐和临时预览只属于当前窗口。
nonisolated struct AnnotationOptions {
    var enabled: Set<AnnotationLayer> = [.largeGlyph, .bookTitle, .circledGlyph]
    var shown = false
    var preview: Set<AnnotationLayer>?

    var visible: Set<AnnotationLayer> {
        preview ?? (shown ? enabled : [])
    }

    mutating func set(_ layer: AnnotationLayer, enabled value: Bool) {
        if value { enabled.insert(layer) } else { enabled.remove(layer) }
    }

    mutating func hover(_ layers: [AnnotationLayer], inside: Bool) {
        let selection = Set(layers)
        if inside {
            preview = selection.isEmpty ? nil : selection
        } else if preview == selection {
            // 跨行移动时旧行的退出事件可能晚于新行的进入事件。
            preview = nil
        }
    }

    private static let key = "annotation.layers.v1"

    static func load(from defaults: UserDefaults = .standard) -> Self {
        guard let names = defaults.stringArray(forKey: key) else { return Self() }
        let layers = names.compactMap(AnnotationLayer.init(rawValue:))
        guard names.isEmpty || !layers.isEmpty else { return Self() }
        return Self(enabled: Set(layers))
    }

    func save(to defaults: UserDefaults = .standard) {
        defaults.set(enabled.map(\.rawValue).sorted(), forKey: Self.key)
    }
}
