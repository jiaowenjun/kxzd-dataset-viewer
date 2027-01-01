import AppKit
import CoreText

/// 仅在本进程按文件使用字体，避免多个数据版本向系统注册相同的字体名称。
struct BookFonts {
    private let largeFace, smallFace: CTFont?
    var complete: Bool { largeFace != nil && smallFace != nil }

    init(root: URL) {
        func read(_ size: String) -> CTFont? {
            let url = root.appendingPathComponent("fonts/kxzd-wyd-\(size).ttf")
            guard let provider = CGDataProvider(url: url as CFURL),
                  let font = CGFont(provider) else { return nil }
            return CTFontCreateWithGraphicsFont(font, 1, nil, nil)
        }
        largeFace = read("large")
        smallFace = read("small")
    }

    func resolve(_ scalar: Unicode.Scalar, large: Bool) -> (CTFont, CGGlyph) {
        let units = Array(String(scalar).utf16)
        func glyph(in font: CTFont?) -> (CTFont, CGGlyph)? {
            guard let font else { return nil }
            var ids = [CGGlyph](repeating: 0, count: units.count)
            _ = CTFontGetGlyphsForCharacters(font, units, &ids, units.count)
            guard let id = ids.first(where: { $0 != 0 }) else { return nil }
            return (font, id)
        }
        if let match = glyph(in: large ? largeFace : smallFace) ??
            glyph(in: large ? smallFace : largeFace) { return match }
        let fallback = CTFontCreateWithName("Songti SC" as CFString, 1, nil)
        let font = CTFontCreateForString(fallback, String(scalar) as CFString,
                                        CFRange(location: 0, length: units.count))
        return glyph(in: font) ?? (font, 0)
    }

    // 坐标系向下，Core Text 的基线向上。合字在一个字格内纵向压缩排列。
    func draw(_ value: String, in rect: CGRect, large: Bool, size: CGFloat, context: CGContext) {
        let pitch = rect.height / CGFloat(max(1, value.unicodeScalars.count))
        for (i, scalar) in value.unicodeScalars.enumerated() {
            let (font, id) = resolve(scalar, large: large)
            let cy = rect.minY + (CGFloat(i) + 0.5) * pitch
            context.saveGState()
            context.translateBy(x: rect.midX, y: cy)
            context.scaleBy(x: size, y: -min(size, pitch * 0.94))
            context.textMatrix = .identity
            var position = CGPoint(x: -0.5, y: (CTFontGetDescent(font) - CTFontGetAscent(font)) / 2)
            var glyph = id
            CTFontDrawGlyphs(font, &glyph, &position, 1, context)
            context.restoreGState()
        }
    }
}
