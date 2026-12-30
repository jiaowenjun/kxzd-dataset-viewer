"""Derive lossless crops and independent list faces from the deployed Web snapshot."""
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
        for spec in job['crops']:
            build_crop(root, dest, spec)
        print(view, len(job['crops']), 'selections', flush=True)
