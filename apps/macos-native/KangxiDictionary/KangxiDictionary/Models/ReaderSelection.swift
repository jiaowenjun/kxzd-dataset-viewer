import Foundation

/// 与 NSTextView 共用 UTF-16 半开区间。反选时活动端在区间的左端。
nonisolated struct ReaderSelection: Equatable, Sendable {
    let range: NSRange
    var backward = false
    var caret: Bool { range.length == 0 }
    var head: Int { backward ? range.location : NSMaxRange(range) }

    static func between(_ anchor: NSRange, _ head: NSRange) -> Self {
        Self(range: NSUnionRange(anchor, head), backward: head.location < anchor.location)
    }

    func valid(in text: String) -> Bool {
        let count = text.utf16.count
        guard range.location >= 0, range.length >= 0, range.location <= count,
              range.length <= count - range.location else { return false }
        // Range(_:in:) 对 UTF-16 存储的字符串可能接受代理对中间的偏移。
        let body = text as NSString
        func boundary(_ i: Int) -> Bool {
            i == 0 || i == count || body.rangeOfComposedCharacterSequence(at: i).location == i
        }
        return boundary(range.location) && boundary(NSMaxRange(range))
    }

    // 点选光标跟随前一个完整字符。行首跟随第一个字，空行不投影。
    func projectedRange(in text: String) -> NSRange? {
        guard valid(in: text) else { return nil }
        guard caret else { return range }
        let body = text as NSString
        let i = head == 0 || body.character(at: head - 1) == 10 ? head : head - 1
        guard i < body.length, body.character(at: i) != 10 else { return nil }
        return body.rangeOfComposedCharacterSequence(at: i)
    }
}

extension Transcript {
    nonisolated func selectedText(_ selection: ReaderSelection, continuous: Bool = false) -> String? {
        guard !selection.caret, selection.valid(in: text) else { return nil }
        let raw = (text as NSString).substring(with: selection.range)
        guard continuous, !ranges.isEmpty else { return raw }

        // 只移除排版换行。保留首尾空格、合字片段和真正的词条边界。
        var output = ""
        var offset = selection.range.location
        for line in raw.components(separatedBy: "\n") {
            if !line.isEmpty, !output.isEmpty, entryStarts.contains(offset) { output += "\n" }
            output += line
            offset += line.utf16.count + 1
        }
        return output
    }
}

/// 页内定位目标。来自外部的文本范围须与当前正文再次核对。
nonisolated enum SelectionTarget: Equatable, Sendable {
    case search(SearchDestination)
    case cell(String)
    case glyph(String)
    case text(ReaderSelection, expected: String)
}
