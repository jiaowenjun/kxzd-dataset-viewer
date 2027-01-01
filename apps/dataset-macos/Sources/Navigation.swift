import SwiftUI

enum SidebarSection: String, CaseIterable {
    case chapters = "目录", rare = "生僻字", corrections = "勘误"
}

enum ReaderDestination {
    case match(BookMatch.Fragment)
    case selection(NSRange, String)
    case rare(String, Int)
}

extension Reader {
    func visibility(of layer: Layer) -> Binding<Bool> {
        Binding(get: { self.layers.contains(layer) }, set: {
            if $0 { self.layers.insert(layer) } else { self.layers.remove(layer) }
        })
    }

    var trail: [ContentsNode] {
        ContentsNode.path(index?.contents ?? [], at: page?.ref.number ?? 0)
    }

    var placeName: String {
        let parts = trail.dropFirst().map(\.title)
        return parts.isEmpty ? (page?.ref.volume ?? "康熙字典") : parts.joined(separator: " · ")
    }

    func buildIndex(_ dataset: Dataset, refresh: Bool = false) {
        indexTask?.cancel()
        queryTask?.cancel()
        index = nil
        indexProblem = nil
        indexProgress = 0
        results = MatchList()
        let token = UUID()
        indexToken = token
        indexTask = Task.detached(priority: .utility) { [weak self] in
            do {
                let index = try await IndexStore.load(dataset, refresh: refresh) { [weak self] count, total in
                    await self?.reportIndex(token, fraction: Double(count) / Double(total))
                }
                try Task.checkCancellation()
                await self?.installIndex(index, token: token)
            } catch {
                if !Task.isCancelled { await self?.reportIndex(token, problem: error.localizedDescription) }
            }
        }
    }

    private func reportIndex(_ token: UUID, fraction: Double? = nil, problem: String? = nil) {
        guard indexToken == token else { return }
        indexProgress = fraction
        indexProblem = problem
    }

    private func installIndex(_ value: BookIndex, token: UUID) {
        guard token == indexToken else { return }
        index = value
        indexProgress = nil
        searchChanged()
    }

    func showSearch(_ value: String? = nil) {
        sidebar = .all
        section = .chapters
        if let value { query = value }
        focusRequest += 1
    }

    func searchSelection() {
        if !selected.isEmpty { showSearch(selected) }
    }

    func searchChanged() {
        queryTask?.cancel()
        results = MatchList()
        activeHit = nil
        marks = []
        searching = false
        let term = query
        guard let index, !BookIndex.compact(term).isEmpty else { return }
        searching = true
        marks = page?.document?.occurrences(of: term) ?? []
        queryTask = Task.detached(priority: .userInitiated) { [weak self] in
            do {
                try await Task.sleep(nanoseconds: 110_000_000)
                let matches = try index.search(term)
                try Task.checkCancellation()
                await self?.installResults(matches, for: term)
            } catch { /* 新查询已替代旧查询。 */ }
        }
    }

    private func installResults(_ matches: MatchList, for term: String) {
        guard term.utf16.elementsEqual(query.utf16), !Task.isCancelled else { return }
        results = matches
        searching = false
    }

    func jump(_ hit: BookMatch, part: BookMatch.Fragment? = nil) {
        activeHit = hit.id
        let piece = part ?? hit.parts[0]
        go(piece.page, destination: .match(piece))
    }

    func nextHit(_ direction: Int) {
        let hits = results.hits
        guard !hits.isEmpty else { return }
        let current = hits.firstIndex { $0.id == activeHit }
        let start = current ?? (direction > 0 ? -1 : 0)
        jump(hits[(start + direction + hits.count) % hits.count])
    }

    func locate(_ destination: ReaderDestination?, on loaded: LoadedPage) {
        marks = loaded.document?.occurrences(of: query) ?? []
        guard let doc = loaded.document else { return }
        var selectedRange: NSRange?
        switch destination {
        case let .match(fragment):
            selectedRange = doc.range(of: fragment)
        case .selection(let range, let value):
            if range.location >= 0, range.length > 0, range.length <= doc.text.utf16.count,
               range.location <= doc.text.utf16.count - range.length,
               (doc.text as NSString).substring(with: range).utf16.elementsEqual(value.utf16) {
                selectedRange = range
            }
        case .rare(let value, let occurrence):
            let list = doc.occurrences(of: value)
            if list.indices.contains(occurrence) { selectedRange = list[occurrence] }
        case nil: return
        }
        if let selectedRange {
            selection = selectedRange
            if camera.zoom > 1 { camera.magnify(1 / camera.zoom) }
        } else {
            issue = "第 \(loaded.ref.number) 页的文字已变化，无法准确定位。可重新建立索引或核对数据版本。"
        }
    }

    var pageLink: URL? {
        guard let page, var url = URLComponents(string: "https://weimo.ink/kxzd-dataset/") else { return nil }
        var params = [URLQueryItem(name: "page", value: String(page.ref.number))]
        if let text = page.document?.text, selection.length > 0, NSMaxRange(selection) <= text.utf16.count {
            let piece = (text as NSString).substring(with: selection)
            params.append(contentsOf: [
                .init(name: "selectionStart", value: String(selection.location)),
                .init(name: "selectionEnd", value: String(NSMaxRange(selection))),
                .init(name: "selectionDirection", value: "none"),
                .init(name: "selectionText", value: piece)
            ])
        }
        url.queryItems = params
        return url.url
    }

    func copyLink() {
        guard let value = pageLink?.absoluteString else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(value, forType: .string)
    }
}
