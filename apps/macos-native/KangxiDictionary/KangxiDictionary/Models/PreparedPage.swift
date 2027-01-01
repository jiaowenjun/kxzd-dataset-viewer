import CoreText
import Foundation

/// 同页在三种视图之间切换时复用字形与字库，不重新读盘。
nonisolated struct PreparedPage: Sendable {
    struct FontRun: Sendable {
        var range: NSRange
        let face: BookFonts.Face
    }

    let fonts: BookFonts
    let replica: ReplicaPage?
    let runs: [FontRun]

    @concurrent
    static func prepare(_ document: PageDocument, root: URL) async throws -> Self {
        try Task.checkCancellation()
        let fonts = await BookFontCache.shared.fonts(at: root)
        try Task.checkCancellation()
        let result = Self(document: document, fonts: fonts)
        try Task.checkCancellation()
        return result
    }

    init(document: PageDocument, fonts: BookFonts) {
        self.fonts = fonts
        replica = document.layout.map { ReplicaPage(layout: $0, fonts: fonts) }
        var spans: [FontRun] = []
        var offset = 0
        for scalar in (document.transcript?.text ?? "").unicodeScalars {
            let length = scalar.utf16.count
            defer { offset += length }
            guard !scalar.properties.isWhitespace else { continue }
            let face = fonts.resolve(scalar, large: true)
            if let i = spans.indices.last, spans[i].face.font === face.font,
               NSMaxRange(spans[i].range) == offset {
                spans[i].range.length += length
            } else {
                spans.append(FontRun(range: NSRange(location: offset, length: length), face: face))
            }
        }
        runs = spans
    }
}
