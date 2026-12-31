"""Derive lossless crops and independent list faces from the deployed Web snapshot."""
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import sys

from fontTools import subset
from fontTools.merge import Merger
from fontTools.ttLib import TTFont
from PIL import Image


def publish(path, data):
    # A previous release may still share hard links with the staging directory.
    temp = path.with_name(f'.{path.name}.{os.getpid()}')
    try:
        temp.write_bytes(data)
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def font_sources(site):
    css = (site / 'fonts.css').read_text()
    pattern = r'font-family:(Guji\w+);src:url\("\./(fonts/[\w-]+\.woff2)"\)[^}]*?unicode-range:([^;}]+)'
    for family, path, ranges in re.findall(pattern, css):
        points = set()
        for part in ranges.split(','):
            codes = [int(v, 16) for v in part.removeprefix('U+').split('-')]
            points.update(range(codes[0], codes[-1] + 1))
        yield 'large' if family == 'GujiLarge' else 'small', site / path, points


def list_face(sources, kind, chars):
    wanted = {ord(ch) for ch in chars if not ch.isspace()}
    remaining = wanted.copy()
    parts = []
    for size, path, codes in sources:
        points = remaining & codes
        if size != kind or not points:
            continue
        with TTFont(path, recalcTimestamp=False) as font:
            cutter = subset.Subsetter()
            cutter.populate(unicodes=points)
            cutter.subset(font)
            font.flavor = None
            part = BytesIO()
            font.save(part)
            parts.append(part)
        remaining -= points
    if not parts:
        return b'', set()
    if len(parts) > 1:
        merger = Merger()
        merger.options.drop_tables = ['vhea', 'vmtx']
        font = merger.merge(parts)
        font.recalcTimestamp = False
        with TTFont(parts[0], lazy=True) as primary:
            font['head'].modified = primary['head'].modified
    else:
        font = TTFont(parts[0], recalcTimestamp=False)
    covered = wanted - remaining
    if set(font.getBestCmap()) != covered:
        raise ValueError('Unexpected list font coverage')
    font.flavor = 'woff2'
    output = BytesIO()
    font.save(output)
    return output.getvalue(), covered


def build_fonts(dest, sources, view, job):
    # css 中的内容摘要随分片源码和实际用字变化。仅审核状态变化时无需重新解压全书字体。
    names = [path.name for _, path, _ in sources]
    key = json.dumps([names, sorted(set(job['large'])), sorted(set(job['small']))]).encode()
    stamp = f'/* v1 {sha256(key).hexdigest()} */'
    css = dest / f'{view}.css'
    if css.exists():
        old = css.read_text()
        if old.startswith(stamp) and all((dest / name).is_file() for name in re.findall(r'url\("([\w.-]+)"\)', old)):
            return
    rules = [stamp]
    covered = set()
    for kind in ('large', 'small'):
        data, codes = list_face(sources, kind, job[kind])
        covered.update(codes)
        if not data:
            continue
        path = dest / f'{view}-{kind}-{sha256(data).hexdigest()[:16]}.woff2'
        if not path.exists():
            publish(path, data)
        ranges = ','.join(f'U+{c:X}' for c in sorted(codes))
        rules.append(f'@font-face{{font-family:GujiList{kind.title()};src:url("{path.name}") format("woff2");'
                     f'font-display:swap;unicode-range:{ranges}}}')
        print(path.name, len(codes), 'glyphs', len(data), 'bytes', flush=True)
        if view == 'pua' and any(ord(c) not in codes for c in job[kind] if not c.isspace()):
            raise ValueError('Incomplete PUA list font')
    missing = {ord(c) for c in job['large'] + job['small'] if not c.isspace()} - covered
    if missing:
        print('Uncovered list characters', len(missing), file=sys.stderr)
    if view == 'pua' and missing:
        raise ValueError('Missing PUA fonts')
    publish(css, ('\n'.join(rules) + '\n').encode())


def compact_sources(css):
    # 分组和列表字体都已做过子集化，直接读取 cmap 可保留同码位的大小字区别。
    pattern = r'font-family:(Guji\w+);src:url\("([\w-]+\.woff2)"\)'
    for family, name in re.findall(pattern, css.read_text()):
        path = css.parent / name
        with TTFont(path, lazy=True) as font:
            yield 'large' if family in ('GujiLarge', 'GujiListLarge') else 'small', path, set(font.getBestCmap())


def build_details(site, dest, view, job):
    # 逐页字形优先。勘误的旧字可能已从新版逐页字体中移除，补用该列表同字号的字形。
    extra = list(compact_sources(dest / 'corrections.css')) if view == 'corrections' else []
    groups = {}
    for spec in job['details']:
        path = dest / spec['file']
        css = spec['fontCss']
        if not re.fullmatch(r'page-fonts/\d{3}/kwyd-\d{5}-g\d+-[a-f0-9]+\.css', css):
            raise ValueError('Unexpected group CSS path')
        key = json.dumps([spec, [p.name for _, p, _ in extra]], sort_keys=True).encode()
        stamp = sha256(b'detail-v1' + key).hexdigest()
        if path.exists() and json.loads(path.read_bytes()).get('stamp') == stamp:
            continue
        if css not in groups:
            groups[css] = list(compact_sources(site / css))
        sources = groups[css] + extra
        # 标题用字在本页只有小字时，不借用列表中别处的大字。
        page_large = set().union(*(points for kind, _, points in groups[css] if kind == 'large'))
        page_small = set().union(*(points for kind, _, points in groups[css] if kind == 'small'))
        small_only = page_small - page_large
        large_text = ''.join(c for c in spec['large'] if ord(c) not in small_only)
        large, codes = list_face(sources, 'large', large_text)
        # 卷名和部首等位置文字和大字字格一样，优先使用本组大字，再由小字补足。
        small_text = spec['small'] + ''.join(c for c in spec['large'] if ord(c) not in codes)
        small, covered = list_face(sources, 'small', small_text)
        missing = {ord(c) for c in small_text if not c.isspace()} - covered
        if missing or not (large or small):
            if view == 'corrections':
                # 新勘误可能有尚未收录的旧字，不应阻止其他记录和扫描裁片的更新。
                path.unlink(missing_ok=True)
                print('Use page fonts for', path.name, sorted(missing), file=sys.stderr)
                continue
            raise ValueError(f"Missing glyphs {path.name}: {sorted(missing)}")
        # 两种字号共用一次 HTTP 请求，客户端核对分组版本后再挂载字体。
        bundle = {'stamp': stamp, 'fontCss': css}
        for kind, data in [('large', large), ('small', small)]:
            if data:
                bundle[kind] = b64encode(data).decode('ascii')
        publish(path, json.dumps(bundle, separators=(',', ':')).encode())
    print(view, len(job['details']), 'detail fonts', flush=True)


def build_crop(site, dest, spec):
    path = dest / spec['file']
    if path.is_file():
        return
    raw = (site / spec['source']).read_bytes()
    if sha256(raw).hexdigest() != spec['sha256']:
        raise ValueError('Scan digest mismatch ' + spec['source'])
    x, y, w, h = (spec[key] for key in ('x', 'y', 'width', 'height'))
    with Image.open(BytesIO(raw)) as image:
        if not (0 <= x < x + w <= image.width and 0 <= y < y + h <= image.height):
            raise ValueError('Invalid crop bounds')
        pixels = image.crop((x, y, x + w, y + h)).convert('RGB')
    buf = BytesIO()
    pixels.save(buf, 'WEBP', lossless=True, method=2)
    with Image.open(BytesIO(buf.getvalue())) as check:
        if check.size != pixels.size or check.convert('RGB').tobytes() != pixels.tobytes():
            raise ValueError('Lossy crop')
    publish(path, buf.getvalue())


if __name__ == '__main__':
    root = Path(sys.argv[1])
    dest = root / 'list-assets'
    dest.mkdir(exist_ok=True)
    sources = list(font_sources(root))
    if not sources:
        raise ValueError('Missing Web font sources')
    for view, job in json.load(sys.stdin).items():
        build_fonts(dest, sources, view, job)
        build_details(root, dest, view, job)
        for spec in job['crops']:
            build_crop(root, dest, spec)
        print(view, len(job['crops']), 'selections', flush=True)
