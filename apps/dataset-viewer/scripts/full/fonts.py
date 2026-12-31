"""Subset scan fonts into CSS unicode-range chunks in order of first use."""
from concurrent.futures import ProcessPoolExecutor
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

source, output = map(Path, sys.argv[1:3])
fonts = output / 'site/fonts'


def ranges(points):
    # Coalesce consecutive codepoints without including any glyph from another chunk.
    previous = start = min(points)
    for code in sorted(points)[1:] + [0]:
        if code != previous + 1:
            yield f'U+{start:X}' + (f'-{previous:X}' if start != previous else '')
            start = code
        previous = code


def make_family(args):
    family, files, label = args
    chars = list(map(ord, (output / f'{label}.txt').read_text()))
    seen = set()
    css = []
    for file in files:
        with TTFont(file) as font:
            cmap = font.getBestCmap()
        eligible = [p for p in chars if p in cmap and p not in seen]
        for offset in range(0, len(eligible), 4000):
            part = eligible[offset:offset + 4000]
            options = subset.Options()
            options.hinting = False
            with TTFont(file, recalcTimestamp=False) as font:
                sub = subset.Subsetter(options=options)
                sub.populate(unicodes=part)
                sub.subset(font)
                font.flavor = 'woff2'
                buf = BytesIO()
                font.save(buf)
            data = buf.getvalue()
            digest = sha256(data).hexdigest()[:12]
            path = fonts / f'{file.stem}-{offset // 4000:02}-{digest}.woff2'
            path.write_bytes(data)
            with TTFont(path) as font:
                if set(part) != set(font.getBestCmap()):
                    raise ValueError(f'Unexpected coverage: {path}')
            seen.update(part)
            css.append(f'@font-face{{font-family:{family};src:url("./fonts/{path.name}") format("woff2");'
                       f'font-display:swap;unicode-range:{",".join(ranges(part))}}}')
            print(path.name, len(part), path.stat().st_size, flush=True)
    missing = set(chars) - seen
    print(family, len(seen), 'missing', len(missing), ''.join(map(chr, sorted(missing)))[:80], flush=True)
    return css


if __name__ == '__main__':
    fonts.mkdir(parents=True, exist_ok=True)
    large, small = [source / 'kxzd-wyd-large.ttf'], [source / 'kxzd-wyd-small.ttf']
    if not (large[0].is_file() and small[0].is_file()):
        large = [source / 'guji-large.ttf']
        small = [source / f'guji-wuyingdian-plane{p}.ttf' for p in '02f']
    families = [('KxzdWydLarge', large, 'large'), ('KxzdWydSmall', small, 'small')]
    with ProcessPoolExecutor(3) as pool:
        rules = [rule for group in pool.map(make_family, families) for rule in group]
    (output / 'site/fonts.css').write_text('\n'.join(rules) + '\n')
