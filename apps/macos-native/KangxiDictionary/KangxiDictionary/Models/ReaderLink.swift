import Foundation

nonisolated struct ReaderLink: Equatable, Sendable {
    static let site = "https://weimo.ink/kxzd-dataset/"
    let page: Int
    var target: SelectionTarget?
    var correction: String?
    var occurrence: String?

    init(page: Int, selection: ReaderSelection? = nil, text: String? = nil, correction: String? = nil) {
        self.page = page
        if let selection, !selection.caret, let text {
            target = .text(selection, expected: text)
            self.correction = correction
        }
    }

    init?(page: Int, parts: [SearchPart], correction: String?) {
        guard parts.count > 1, let first = parts.first, (1...99999).contains(first.page),
              parts.enumerated().allSatisfy({ i, part in
                  guard part.page == first.page + i, part.page <= 99999,
                        !SearchText.compact(part.match).isEmpty else { return false }
                  if let range = part.range { return range.selection?.range.length == part.match.utf16.count }
                  return correction == nil
              }) else { return nil }
        guard let index = parts.firstIndex(where: { $0.page == page }) else { return nil }
        self.page = page
        self.correction = correction
        target = .search(.crossPage(parts: parts, index: index))
    }

    var url: URL {
        var parts = URLComponents(string: Self.site)!
        var items = [URLQueryItem(name: "page", value: String(page))]
        if case let .search(.crossPage(segments, _)) = target, let encoded = try? JSONEncoder().encode(segments) {
            items.append(.init(name: "selectionParts", value: String(decoding: encoded, as: UTF8.self)))
            if let correction { items.append(.init(name: "correction", value: correction)) }
        } else if case let .text(selection, expected) = target {
            items += [
                .init(name: "selectionStart", value: String(selection.range.location)),
                .init(name: "selectionEnd", value: String(NSMaxRange(selection.range))),
                .init(name: "selectionDirection", value: selection.backward ? "backward" : "forward"),
                .init(name: "selectionText", value: expected)
            ]
            if let correction { items.append(.init(name: "correction", value: correction)) }
        } else if let occurrence { items.append(.init(name: "pua", value: occurrence)) }
        parts.queryItems = items
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return parts.url!
    }

    var returnURL: URL? {
        guard let occurrence else { return nil }
        var parts = URLComponents(string: Self.site)!
        parts.queryItems = [.init(name: "view", value: "pua"), .init(name: "pua", value: occurrence)]
        return parts.url
    }

    fileprivate static func fields(_ url: URL) -> [String: String]? {
        guard url.absoluteString.utf8.count < 131072, var c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              c.user == nil, c.password == nil, c.port == nil,
              (c.scheme == "kxzd" && c.host == "reader" && ["", "/"].contains(c.path)) ||
              (c.scheme == "https" && c.host == "weimo.ink" && ["/kxzd-dataset/", "/kxzd-dataset"].contains(c.path))
        else { return nil }
        c.percentEncodedQuery = c.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%20")
        var fields: [String: String] = [:]
        for item in c.queryItems ?? [] {
            guard fields.updateValue(item.value ?? "", forKey: item.name) == nil else { return nil }
        }
        return fields
    }

    init?(url: URL) {
        guard let fields = Self.fields(url), fields["view"] == nil || fields["view"] == "reader" else { return nil }
        func number(_ key: String) -> Int? {
            guard let raw = fields[key], raw.utf8.allSatisfy({ (48...57).contains($0) }) else { return nil }
            return Int(raw)
        }
        guard let page = number("page"), (1...99999).contains(page) else { return nil }
        if let encoded = fields["selectionParts"] {
            guard fields["pua"] == nil, !fields.keys.contains(where: { $0.hasPrefix("selection") && $0 != "selectionParts" }),
                  let parts = try? JSONDecoder().decode([SearchPart].self, from: Data(encoded.utf8)),
                  let link = Self(page: page, parts: parts, correction: fields["correction"]) else { return nil }
            self = link
            return
        }
        self.page = page
        if fields.keys.contains(where: { $0.hasPrefix("selection") }) {
            guard let a = number("selectionStart"), let b = number("selectionEnd"), b > a,
                  let value = fields["selectionText"], value.utf16.count == b - a,
                  let direction = fields["selectionDirection"], ["forward", "backward", "none"].contains(direction),
                  fields["pua"] == nil else { return nil }
            target = .text(ReaderSelection(range: NSRange(location: a, length: b - a), backward: direction == "backward"),
                           expected: value)
            correction = fields["correction"]
        } else if let id = fields["pua"] {
            guard !id.isEmpty, fields["correction"] == nil else { return nil }
            occurrence = id
            target = .glyph(id)
        } else if fields["correction"] != nil { return nil }
    }
}

/// 与网页的勘误列表共用筛选参数，支持从分享链接恢复列表和具体记录。
nonisolated struct CorrectionDestination {
    let id: String?
    let filter: String
    let query: String
    let byTime: Bool
    let descending: Bool

    init?(url: URL) {
        guard let fields = ReaderLink.fields(url), fields["view"] == "corrections",
              fields["page"] == nil, fields["pua"] == nil,
              !fields.keys.contains(where: { $0.hasPrefix("selection") }) else { return nil }
        id = fields["correction"].flatMap { $0.isEmpty ? nil : $0 }
        let status = fields["status"] ?? ""
        filter = ["unresolved", "resolved", "rejected"].contains(status) ? status : ""
        query = fields["q"] ?? ""
        byTime = fields["sort"] == "time"
        switch fields["order"] {
        case "asc": descending = false
        case "desc": descending = true
        default: descending = byTime
        }
    }

    static func detail(_ id: String) -> URL {
        var parts = URLComponents(string: ReaderLink.site)!
        parts.queryItems = [.init(name: "view", value: "corrections"), .init(name: "correction", value: id)]
        parts.percentEncodedQuery = parts.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return parts.url!
    }
}
