import Foundation
import CoreGraphics

nonisolated struct CorrectionLocation: Codable, Sendable, Equatable {
    var volume = ""
    var radical = ""
    var headword = ""
    private var parts: [String] { [volume, radical, headword].filter { !$0.isEmpty } }
    var label: String { parts.joined(separator: " · ") }
    var verticalLabel: String { parts.joined(separator: "·") }
}

nonisolated struct CorrectionRange: Codable, Sendable, Equatable {
    let start: Int
    let end: Int
    let direction: String

    var selection: ReaderSelection? {
        guard start >= 0, end > start, end < 1_000_000,
              ["forward", "backward", "none"].contains(direction) else { return nil }
        return ReaderSelection(range: NSRange(location: start, length: end - start), backward: direction == "backward")
    }
}

nonisolated struct CorrectionSegment: Codable, Sendable {
    let pageId: String
    let page: Int
    let range: CorrectionRange
    let selectedText: String
    let markedCellIds: [String]
    let markedSpans: [[Int]]
    var original: String?
}

/// 单页记录保持原格式。跨页记录的顶层位置指向首页，选文和标记覆盖整条命中。
nonisolated struct CorrectionRecord: Codable, Sendable {
    var id: String?
    let pageId: String
    let page: Int
    let range: CorrectionRange
    var selectedText: String
    var markedCellIds: [String]
    var markedSpans: [[Int]]
    var segments: [CorrectionSegment]?
    var location: CorrectionLocation
    var original: String?
    var status: String?
    var submittedAt: String?
    var resolvedAt: String?

    static func identifier(_ page: Int) -> String { String(format: "kwyd-%05lld", Int64(page)) }

    var pageLabel: String { segments?.last.map { "\(page)–\($0.page)" } ?? String(page) }

    var segment: CorrectionSegment {
        CorrectionSegment(pageId: pageId, page: page, range: range, selectedText: selectedText,
                          markedCellIds: markedCellIds, markedSpans: markedSpans, original: original)
    }

    static func joining(_ pages: [Self]) -> Self? {
        guard var result = pages.first else { return nil }
        if pages.count == 1 { return result }
        result.segments = pages.map(\.segment)
        result.selectedText = pages.map(\.selectedText).joined()
        result.markedCellIds = pages.flatMap(\.markedCellIds)
        var offset = 0
        result.markedSpans = pages.flatMap { page in
            defer { offset += page.selectedText.utf16.count }
            return page.markedSpans.map { $0.map { $0 + offset } }
        }
        return result.link == nil ? nil : result
    }

    var link: ReaderLink? {
        if let segments {
            guard segments.count > 1, let first = segments.first, first.page == page,
                  first.pageId == pageId, first.range == range,
                  segments.map(\.selectedText).joined().utf16.elementsEqual(selectedText.utf16),
                  segments.allSatisfy({ $0.pageId == Self.identifier($0.page) }) else { return nil }
            let parts = segments.map { SearchPart(page: $0.page, match: $0.selectedText, range: $0.range) }
            return ReaderLink(page: page, parts: parts, correction: id)
        }
        guard page > 0, page <= 99999, pageId == Self.identifier(page), let selection = range.selection,
              selection.range.length == selectedText.utf16.count else { return nil }
        return ReaderLink(page: page, selection: selection, text: selectedText, correction: id)
    }

    init?(page: Int, selection: ReaderSelection, document: PageDocument, marked: Set<String>,
          location: CorrectionLocation) {
        guard let transcript = document.transcript, let text = transcript.selectedText(selection),
              !SearchText.compact(text).isEmpty, document.layout != nil else { return nil }
        let cells = document.selectionIndex.selected(selection, in: transcript.text)
        guard cells.contains(where: { !$0.scanBox.isNull && !$0.replicaBox.isNull }) else { return nil }
        let chosen = cells.filter { marked.contains($0.id) }
        let start = selection.range.location
        pageId = Self.identifier(page)
        self.page = page
        self.location = location
        selectedText = text
        range = .init(start: start, end: NSMaxRange(selection.range), direction: selection.backward ? "backward" : "forward")
        markedCellIds = chosen.map(\.id)
        markedSpans = chosen.map {
            let clipped = NSIntersectionRange(selection.range, $0.range)
            return [clipped.location - start, NSMaxRange(clipped) - start]
        }
    }

    var statusName: String {
        switch status {
        case "resolved": "已修"
        case "rejected": "驳回"
        default: "待修"
        }
    }

    static func visible(_ records: [Self], query: String, status: String, byTime: Bool, descending: Bool) -> [Self] {
        let needle = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return records.filter { record in
            guard status.isEmpty || status == record.status else { return false }
            return needle.isEmpty || [record.selectedText, record.original ?? "", record.pageId, record.pageLabel,
                                      record.location.label].joined(separator: " ").localizedCaseInsensitiveContains(needle)
        }.sorted {
            let a = $0.resolvedAt ?? $0.submittedAt ?? ""
            let b = $1.resolvedAt ?? $1.submittedAt ?? ""
            if byTime && a != b { return descending ? a > b : a < b }
            if !byTime && $0.page != $1.page { return descending ? $0.page > $1.page : $0.page < $1.page }
            return ($0.page, $0.range.start, $0.id ?? "") < ($1.page, $1.range.start, $1.id ?? "")
        }
    }
}

nonisolated enum CorrectionHeadword {
    /// nil 表示续文，可向前查找。空字符串表示卷首或目录，应当停止。
    static func local(_ doc: PageDocument, offset: Int) -> String? {
        guard let transcript = doc.transcript, let layout = doc.layout else { return nil }
        let letters = layout.columns.flatMap(\.cells).filter { !$0.text.isEmpty }
        guard letters.contains(where: { !$0.large }) else { return "" }
        let indexed = Dictionary(letters.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let cells = doc.selectionIndex.cells.filter { !$0.empty }
        let starts = transcript.entryStarts.union([0]).filter { $0 <= offset }.sorted(by: >)
        for start in starts {
            var word: String?
            for cell in cells where NSMaxRange(cell.range) > start {
                guard let letter = indexed[cell.id], letter.large else { break }
                if !letter.circled && cell.range.location <= offset { word = letter.text }
            }
            if let word { return word }
        }
        return nil
    }

    @concurrent
    static func find(_ doc: PageDocument, selection: ReaderSelection, book: LocalDataset, page: Int) async -> String {
        if let word = local(doc, offset: selection.range.location) { return word }
        var current = page
        while !Task.isCancelled, let prior = book.neighbor(of: current, toward: .previous),
              let item = book.page(prior) {
            current = prior
            let url = item.folder.appending(path: "labels/annotations/" + item.entry.page_id + ".json")
            let bytes = await DatasetService.withAccess(to: book.root) { try? Data(contentsOf: url) }
            guard let bytes, let previous = AnnotationDecoder.decodePage(bytes, page: prior,
                       pageID: item.entry.page_id, scan: item.entry.image) else { continue }
            if let word = local(previous, offset: Int.max) { return word }
        }
        return ""
    }
}

extension CorrectionRecord {
    // 保留不变的首尾字格。增删文字时只改动差异所覆盖的格，局部合字保留格内未选部分。
    nonisolated func restoredText(in body: String, cells: [PageSelectionIndex.Cell], original: String) -> [String: String] {
        guard let selection = range.selection, selection.valid(in: body),
              (body as NSString).substring(with: selection.range).utf16.elementsEqual(selectedText.utf16),
              cells.allSatisfy({ ReaderSelection(range: $0.range).valid(in: body) }) else { return [:] }
        let now = Array(selectedText), old = Array(original)
        var first = 0, a = now.count, b = old.count
        while first < a && first < b && now[first] == old[first] { first += 1 }
        while a > first && b > first && now[a - 1] == old[b - 1] { a -= 1; b -= 1 }
        if first == a {
            if first > 0 { first -= 1 }
            else if a < now.count { a += 1; b += 1 }
        }
        let offset = range.start + String(now.prefix(first)).utf16.count
        let target = NSRange(location: offset, length: String(now[first..<a]).utf16.count)
        let affected = cells.filter { NSIntersectionRange($0.range, target).length > 0 }
        var rest = old[first..<b]
        let text = body as NSString
        var values: [String: String] = [:]
        for cell in affected {
            let span = NSIntersectionRange(cell.range, target)
            let count = cell.id == affected.last?.id ? rest.count : min(rest.count, text.substring(with: span).count)
            let replacement = String(rest.prefix(count))
            rest = rest.dropFirst(count)
            let inside = NSRange(location: span.location - cell.range.location, length: span.length)
            values[cell.id] = (text.substring(with: cell.range) as NSString).replacingCharacters(in: inside, with: replacement)
        }
        return values
    }
}
