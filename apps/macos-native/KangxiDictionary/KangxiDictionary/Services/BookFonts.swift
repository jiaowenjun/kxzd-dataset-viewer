import CoreGraphics
import CoreText
import CryptoKit
import Foundation

/// 只持有本地文件的字体对象。退出沙盒访问范围后仍由 CGDataProvider 持有字节。
// CTFont 是不可变对象，SDK 尚未为它声明 Sendable。只跨任务共享字体，不共享排版上下文。
nonisolated final class BookFonts: @unchecked Sendable {
    let large: CTFont?
    let small: CTFont?
    private let planes: [UInt32: CTFont]
    private static let oldNames: [UInt32: String] = [
        0: "guji-wuyingdian-plane0.ttf", 2: "guji-wuyingdian-plane2.ttf", 15: "guji-wuyingdian-planef.ttf"
    ]
    static let files = ["kxzd-wyd-large.ttf", "kxzd-wyd-small.ttf", "SHA256SUMS", "guji-large.ttf"]
        + oldNames.values.sorted()
    let fallback = CTFontCreateWithName("Songti SC" as CFString, 1, nil)
    var complete: Bool { large != nil && (small != nil || Self.oldNames.keys.allSatisfy { planes[$0] != nil }) }

    init(large: CTFont?, small: CTFont?, planes: [UInt32: CTFont] = [:]) {
        self.large = large
        self.small = small
        self.planes = planes
    }

    struct Face: @unchecked Sendable {
        let font: CTFont
        let glyph: CGGlyph
    }

    func resolve(_ scalar: Unicode.Scalar, large preferLarge: Bool, rhyme: Bool = false) -> Face {
        let units = Array(String(scalar).utf16)
        func match(_ font: CTFont?) -> Face? {
            guard let font else { return nil }
            var ids = [CGGlyph](repeating: 0, count: units.count)
            CTFontGetGlyphsForCharacters(font, units, &ids, units.count)
            guard let glyph = ids.first(where: { $0 != 0 }) else { return nil }
            // CTFontGetGlyphsForCharacters 不执行 GSUB。《等韻》仅这三个字启用原刻字形。
            if rhyme && "㕯餩𢾐".unicodeScalars.contains(scalar) {
                let feature = [kCTFontOpenTypeFeatureTag: "ss01" as CFString,
                               kCTFontOpenTypeFeatureValue: 1 as CFNumber] as CFDictionary
                let descriptor = CTFontDescriptorCreateWithAttributes(
                    [kCTFontFeatureSettingsAttribute: [feature]] as CFDictionary)
                let variant = CTFontCreateCopyWithAttributes(font, 1, nil, descriptor)
                let string = CFAttributedStringCreate(nil, String(scalar) as CFString,
                    [kCTFontAttributeName: variant] as CFDictionary)!
                let line = CTLineCreateWithAttributedString(string)
                if let run = (CTLineGetGlyphRuns(line) as? [CTRun])?.first, CTRunGetGlyphCount(run) == 1 {
                    var id = CGGlyph()
                    CTRunGetGlyphs(run, CFRange(location: 0, length: 1), &id)
                    if id != 0 { return Face(font: variant, glyph: id) }
                }
            }
            return Face(font: font, glyph: glyph)
        }
        let detail = small ?? planes[scalar.value >> 16]
        if let face = match(preferLarge ? large : detail) ?? match(preferLarge ? detail : large) { return face }
        let system = CTFontCreateForString(
            fallback, String(scalar) as CFString, CFRange(location: 0, length: units.count)
        )
        return match(system) ?? Face(font: system, glyph: 0)
    }

    static func read(from folder: URL) -> BookFonts {
        let sums = try? String(contentsOf: folder.appending(path: "SHA256SUMS"), encoding: .utf8)
        var expected: [String: String] = [:]
        for line in sums?.split(whereSeparator: \.isNewline) ?? [] {
            let fields = line.split(whereSeparator: \.isWhitespace)
            if fields.count == 2 { expected[String(fields[1])] = fields[0].lowercased() }
        }
        func face(_ name: String) -> CTFont? {
            guard let data = try? Data(contentsOf: folder.appending(path: name)) else { return nil }
            if let digest = expected[name] {
                let actual = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
                guard actual == digest else { return nil }
            }
            guard let provider = CGDataProvider(data: data as CFData), let font = CGFont(provider) else { return nil }
            return CTFontCreateWithGraphicsFont(font, 1, nil, nil)
        }
        let large = face("kxzd-wyd-large.ttf") ?? face("guji-large.ttf")
        let small = face("kxzd-wyd-small.ttf")
        let planes = small == nil ? oldNames.compactMapValues(face) : [:]
        return BookFonts(large: large, small: small, planes: planes)
    }
}

/// 多窗口共享同一版本的字体。只弱引用其他数据集，避免每换一个目录就常驻两份大字体。
actor BookFontCache {
    static let shared = BookFontCache()
    private struct Source: Hashable {
        let path: String
        let changes: [Date?]
    }
    private struct Entry { weak var fonts: BookFonts? }
    private var cached: [Source: Entry] = [:]

    func fonts(at root: URL) -> BookFonts {
        let granted = root.startAccessingSecurityScopedResource()
        defer { if granted { root.stopAccessingSecurityScopedResource() } }
        let folder = root.appending(path: "fonts")
        let source = Source(path: root.standardizedFileURL.path, changes: BookFonts.files.map { name in
            try? folder.appending(path: name).resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate
        })
        if let fonts = cached[source]?.fonts { return fonts }
        let fonts = BookFonts.read(from: folder)
        cached = cached.filter { $0.value.fonts != nil }
        cached[source] = Entry(fonts: fonts)
        return fonts
    }
}
