import CoreGraphics

private nonisolated func srgb(_ rgb: Int, alpha: CGFloat = 1) -> CGColor {
    CGColor(srgbRed: CGFloat(rgb >> 16) / 255, green: CGFloat((rgb >> 8) & 255) / 255,
            blue: CGFloat(rgb & 255) / 255, alpha: alpha)
}

/// 桌面端 dataset.css 的 :root.dark、.page-paper、.ocr-sheet 和 .ocr-text。
nonisolated enum DarkReaderPalette {
    static let canvas = srgb(0x050505)
    static let paper = srgb(0x171717) // 86% 阅读区底色与 14% #888 混合。
    static let ink = srgb(0xddd5c3)
    static let paperBorder = srgb(0xf4f4f4, alpha: 0.32)
    static let text = srgb(0xf4f4f4)
    static let opaquePanel = srgb(0x1c1c1c)
    static let glass = srgb(0x232323, alpha: 0.78)
    static let border = srgb(0xffffff, alpha: 0.10)
    // 纯文本方块光标反转正文和叠在阅读区上的玻璃底色（约 #1c1c1c）。
    static let caretInk = srgb(0x0b0b0b)
    static let caretFill = srgb(0xe3e3e3)
    // 聚焦时将 60% 的 #bd881d 与 40% 的半透明白边按预乘透明度混合。
    static let focusedBorder = srgb(0xc18f2b, alpha: 0.64)
}

/// 桌面端的扫描高亮、.ocr-text::selection 和 matrix.css 的 [data-selected] 不随主题改变。
nonisolated enum SelectionPalette {
    static let scanFill = srgb(0xffed27, alpha: 0.45)
    static let scanBorder = srgb(0x713605)
    static let scanLineWidth: CGFloat = 1.8
    static let background = srgb(0xffdf78)
    static let ink = srgb(0x261900)
    static let scanMark = srgb(0xffed27, alpha: 0.45 * 0.45)
    static let darkMark = srgb(0x584621)
    static let mark = srgb(0xffdf78, alpha: 0.45)
}

/// 对应桌面端 selection-crops.css。重点标记只有描边，不遮盖字形。
nonisolated enum CorrectionPalette {
    static let marker = srgb(0xf09696)
    static let lineWidth: CGFloat = 3
    static let contextOpacity: CGFloat = 0.24
}

nonisolated enum SearchPalette {
    static let accent = srgb(0x18695c)
    static let darkAccent = srgb(0x86d9c4)
    static let darkInk = srgb(0x10241d)
}
