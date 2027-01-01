import Foundation

/// 辅助功能沿用正文读序和 UTF-16 选区。对照时只在右侧朗读一次正文。
nonisolated enum ReaderAccessibility {
    static func paperValue(zoom: String, text: String?, secondaryCopy: Bool) -> String {
        guard !secondaryCopy, let text, !text.isEmpty else { return zoom }
        return zoom + "\n" + text
    }

    static func cell(_ index: Int, range: NSRange, in text: NSString) -> String {
        let position = "第 \(index + 1) 格"
        guard range.location >= 0, range.location <= text.length, range.length > 0,
              range.length <= text.length - range.location else { return position }
        let word = text.substring(with: range).trimmingCharacters(in: .whitespacesAndNewlines)
        return "\(position)，\(word.isEmpty ? "空格" : word)"
    }
}

extension ContentsNode {
    var spokenTitle: String {
        let kind = switch level {
        case .collection: "分集"
        case .volume: "卷"
        case .radical: "部首"
        }
        return "\(kind)，\(title)，起始页 \(page)"
    }
}

extension SearchHit {
    var spokenResult: String {
        let context = parts.map { $0.before + $0.match + $0.after }.joined(separator: "，续页，")
        return "\(heading)，第 \(pageLabel) 页，\(context)"
    }
}
