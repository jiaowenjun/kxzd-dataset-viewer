"""从 app-icon.png 生成 icons/icon-installer.ico（NSIS 安装器与卸载器专用）。

为什么单独一个 ico（weimo-douban/app 实测踩过的坑）：
  1. tauri-bundler 只在显式配置 bundle > windows > nsis > installerIcon 时才给 makensis
     传 MUI_ICON，不配则安装器本体用的是 NSIS 内置的默认图标；
  2. makensis 解析 PNG 压缩条目的 ico 会显示异常（NSIS 社区已知问题），所以这里的条目
     一律是未压缩的 BMP——与 icons/icon.ico（tauri icon 生成，PNG 条目，供 exe 资源嵌入）
     刻意不同，两个文件不要互相覆盖。

依赖 Pillow（python3 -m pip install pillow）。先按 README 用 rsvg-convert 渲染出
app-icon.png，再运行本脚本；按脚本自身定位，任意工作目录均可。
"""
import struct
import sys
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
SOURCE = APP_DIR / 'app-icon.png'
TARGET = APP_DIR / 'icons' / 'icon-installer.ico'
SIZES = (16, 24, 32, 48, 64, 256)


def dib_entry(rgba):
    """把 RGBA 图打包成单个 BMP（未压缩 DIB）ico 条目。

    布局：BITMAPINFOHEADER（40 字节，biHeight 记两倍高度）+ 自底向上的 BGRA 像素
    + 1bpp AND 掩码（行按 4 字节对齐，alpha==0 处置 1，兼容只看掩码的老消费方）。
    """
    w, h = rgba.size
    pixels = rgba.load()

    colors = bytearray()
    for y in range(h - 1, -1, -1):
        for x in range(w):
            r, g, b, a = pixels[x, y]
            colors += bytes((b, g, r, a))

    row_bytes = (w + 7) // 8
    padding = b'\x00' * (-row_bytes % 4)
    mask = bytearray()
    for y in range(h - 1, -1, -1):
        row = bytearray(row_bytes)
        for x in range(w):
            if pixels[x, y][3] == 0:
                row[x // 8] |= 0x80 >> (x % 8)
        mask += row + padding

    header = struct.pack('<IiiHHIIiiII', 40, w, h * 2, 1, 32, 0, len(colors) + len(mask), 0, 0, 0, 0)
    return bytes(header + colors + mask)


def main():
    try:
        from PIL import Image
    except ImportError:
        sys.exit('缺 Pillow：python3 -m pip install pillow')
    if not SOURCE.is_file():
        sys.exit(f'缺 {SOURCE.name}：先按 README 用 rsvg-convert 渲染 app-icon.svg')

    master = Image.open(SOURCE).convert('RGBA')
    entries = [dib_entry(master.resize((size, size), Image.LANCZOS)) for size in SIZES]

    out = bytearray(struct.pack('<HHH', 0, 1, len(entries)))
    offset = 6 + 16 * len(entries)
    for size, blob in zip(SIZES, entries):
        dim = 0 if size == 256 else size  # 256 以 0 编码
        out += struct.pack('<BBBBHHII', dim, dim, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    out += b''.join(entries)
    TARGET.write_bytes(out)
    print(f'已生成 {TARGET}：{len(out)} 字节，条目 {"/".join(map(str, SIZES))} 全 BMP 编码')


if __name__ == '__main__':
    main()
