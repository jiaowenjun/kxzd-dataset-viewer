"""从 app-icon.svg 导出桌面和网页图标。仅更新图稿时需要运行。"""
import math
import subprocess
import sys
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image, ImageDraw, ImageEnhance, ImageFilter

APP = Path(__file__).resolve().parent.parent
ICONS = APP / 'icons'
WEB = APP.parent / 'dataset-viewer' / 'src' / 'assets'
SIZE = 1024
LANCZOS = Image.Resampling.LANCZOS


def fibers(rng, count, length, width):
    """长短、弯曲和明暗各异的纤维，两端淡出。先按两倍分辨率绘制。"""
    layer = Image.new('L', (2 * SIZE, 2 * SIZE), 128)
    draw = ImageDraw.Draw(layer)
    for _ in range(count):
        x, y = rng.uniform(-60, SIZE + 60, 2)
        angle = rng.uniform(0, math.tau)
        dx, dy = math.cos(angle), math.sin(angle)
        span = min(4 * length, rng.lognormal(math.log(length), .68))
        arc, ripple = rng.normal(0, [.095, .025])
        tone = rng.choice([-1, 1]) * rng.uniform(32, 113)
        stroke = max(1, round(rng.uniform(.65, 1.6) * width * 2))
        previous = (2*x, 2*y)
        for i in range(1, 9):
            t = i / 8
            bend = span * (4*arc*t*(1-t) + ripple*math.sin(math.tau*t))
            point = (2*(x + dx*t*span - dy*bend), 2*(y + dy*t*span + dx*bend))
            fade = math.sin((i - .5) * math.pi / 8) ** .6
            draw.line((previous, point), round(128 + tone*fade), stroke)
            previous = point
    return (np.asarray(layer.resize((SIZE, SIZE), LANCZOS), dtype=np.float32) - 128) / 96


def artwork():
    svg = subprocess.check_output(['rsvg-convert', APP / 'app-icon.svg'])
    source = Image.open(BytesIO(svg)).convert('RGB')
    # SVG 只有纸、墨两色。利用红通道保留矢量轮廓的抗锯齿覆盖率。
    paper_color = source.getpixel((0, 0))
    ink_color = tuple(low for low, high in source.getextrema())
    coverage = source.getchannel('R').point(
        lambda r: (paper_color[0] - r) * 255 / (paper_color[0] - ink_color[0]))
    rng = np.random.default_rng(166407196)

    def noise(span, horizontal=None):
        cols, rows = (round(SIZE / s) for s in (horizontal or span, span))
        samples = rng.standard_normal((rows, cols), dtype=np.float32)
        field = np.asarray(Image.fromarray(samples).resize(source.size, Image.Resampling.BICUBIC))
        return (field - field.mean()) / field.std()

    # 同一层纸浆纹理贯穿纸面与墨迹。另叠加稀疏长纤维、短绒、纸色起伏。
    grain, pulp, soft = noise(1), noise(3.5), noise(13)
    fiber = (12*fibers(rng, 23000, 8, 1) + 18*fibers(rng, 7200, 22, 1.2)
             + 12*fibers(rng, 3800, 12, 2.6))
    wash = 2.9*noise(45) + 2.5*noise(100) + 1.6*noise(2.5, 21) + 2.4*soft
    base = wash + fiber + 2.6*grain + 3.3*noise(1.8) + 4.6*pulp + 2.2*noise(7)
    tint = 1.8*noise(36) + 1.6*noise(5)
    paper = np.stack((.90*base, base, 1.04*base + tint), axis=2) + paper_color

    # 墨层有深浅变化，局部露出细小的纸色斑点。
    load = noise(26)
    dry = .57*noise(2.2) + .49*pulp + .63*noise(4.5) + .32*noise(8.5)
    flecks = 19*np.clip(dry - 1.42, 0, 3)**1.45
    tone = 3.6*load + 7*dry + 3.4*grain + 1.6*soft + flecks + .42*fiber + 1.9*grain*dry
    tone = tone.clip(-19, 150)
    ink = np.stack((1.02*tone, .95*tone, .86*tone + 2.1*noise(6)), axis=2) + ink_color

    # 将毛边限制在笔画附近，再沿边缘轻微洇墨。
    mask = np.asarray(coverage.filter(ImageFilter.GaussianBlur(2.4)), dtype=np.float32) / 255
    edge = .086*pulp + .082*noise(7) + .05*noise(2) + .038*grain + .0025*fiber
    mask = np.clip(.5 + 2.2*(mask - .5 - edge.clip(-.31, .31)), 0, 1)
    mask = Image.fromarray(np.uint8(255*mask)).filter(ImageFilter.GaussianBlur(.67))
    fringe = np.asarray(mask.filter(ImageFilter.GaussianBlur(4)), dtype=np.float32) / 255
    alpha = np.asarray(mask, dtype=np.float32) / 255
    alpha = (alpha + .18*fringe*(1-alpha))[:, :, None]
    return Image.fromarray(np.uint8(np.clip(paper*(1-alpha) + ink*alpha + .5, 0, 255)))


def tile(master, size, desktop=False):
    # macOS 大图标沿用 1024 画布上的 824 圆角方块，小尺寸适当放大字面。
    inset = round(size * 100 / SIZE) if desktop and size >= 64 else 0
    if desktop and size == 32:
        inset = 2
    side = size - 2*inset
    if size == 16:
        # 将广字头和聿部的三横分别对准像素行，避免直接缩小时横画粘连。
        hinted = Image.new('RGB', master.size)
        guides = [(0, 0), (100, 1), (245, 3.5), (358, 5.5), (451, 7.5),
                  (552, 9.5), (925, 15), (SIZE, 16)]
        for (a, y), (b, z) in zip(guides, guides[1:]):
            strip = master.crop((0, a, SIZE, b)).resize((SIZE, int((z-y)*64)), LANCZOS)
            hinted.paste(strip, (0, int(y*64)))
        image = hinted.resize((16, 16), LANCZOS, box=(20, 0, 1004, SIZE))
    else:
        crop = 20 if size <= 64 else 0
        image = master.resize((side, side), LANCZOS, box=(crop, crop, SIZE-crop, SIZE-crop))
    if size <= 64:
        image = ImageEnhance.Contrast(image).enhance(1.10 if size == 16 else 1.06)
        image = image.filter(ImageFilter.UnsharpMask(.77, 65 if size == 16 else 40, 2))

    # 用面积覆盖率生成圆角，避免滤波在全透明的角落留下零星像素。
    edge = side * 4
    mask = Image.new('L', (edge, edge))
    radius = 186 / 824 if desktop or size == 16 else .18
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, edge-1, edge-1), round(edge*radius), fill=255)
    image.putalpha(mask.resize((side, side), Image.Resampling.BOX))
    canvas = Image.new('RGBA', (size, size))
    canvas.paste(image, (inset, inset))
    return canvas


def save_ico(path, frames):
    frames[-1].save(path, sizes=[frame.size for frame in frames], append_images=frames[:-1])


def main():
    master = artwork()
    if len(sys.argv) > 1:
        master.save(sys.argv[1])
    desktop = {n: tile(master, n, desktop=True) for n in (16, 32, 64, 128, 256, 512, 1024)}
    for n, name in [(32, '32x32'), (128, '128x128'), (256, '128x128@2x'), (512, 'icon')]:
        desktop[n].save(ICONS / f'{name}.png')
    with TemporaryDirectory() as tmp:
        iconset = Path(tmp) / 'app.iconset'
        iconset.mkdir()
        for n in (16, 32, 128, 256, 512):
            for scale, suffix in [(1, ''), (2, '@2x')]:
                frame = desktop[n*scale]
                if scale == 1 and n in (16, 32):
                    # iconutil 将这两档转为预乘 ARGB。解码时若 RGB 未预乘，圆角会泛白。
                    frame = Image.frombytes('RGBA', frame.size, frame.convert('RGBa').tobytes())
                frame.save(iconset / f'icon_{n}x{n}{suffix}.png')
        subprocess.run(['iconutil', '-c', 'icns', iconset, '-o', ICONS / 'icon.icns'], check=True)

    frames = [tile(master, n) for n in (16, 24, 32, 48, 64)]
    save_ico(ICONS / 'icon.ico', frames + [tile(master, 256)])
    subprocess.run([sys.executable, APP / 'scripts' / 'pack-installer-ico.py'], check=True)
    save_ico(WEB / 'favicon.ico', frames)
    tile(master, 96).save(WEB / 'kang.png')
    master.resize((180, 180), LANCZOS).save(WEB / 'apple-touch-icon.png')


if __name__ == '__main__':
    main()
