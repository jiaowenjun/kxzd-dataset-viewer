"""Build one stylesheet and up to two WOFF2 files per reading group."""
import gzip
from hashlib import sha256
from io import BytesIO
import json
from multiprocessing import Pool
import os
from pathlib import Path
import sys

from fontTools.merge import Merger
from fontTools.ttLib import TTFont
import uharfbuzz as hb


# These printed forms and the voicing circles are drawn by the renderer.
PRINTED_FORMS = json.loads((Path(__file__).resolve().parents[2] / 'src/renderer/biansi-outlines.json').read_text(encoding='utf8'))


def page_input(entry, raw):
    doc = json.loads(gzip.decompress(raw) if entry['annotation'].endswith('.gz') else raw)
    if doc['page_id'] != f"kwyd-{entry['page']:05d}":
        raise ValueError(f"Annotation mismatch: {entry['annotation']}")
    tail = doc['layout_detection']['fish_tail_column'] or {}
    register = (tail.get('source_register') or '').strip()
    # The right half has the register at its LEFT edge. Some front matter
    # lacks leaf numbers, so the edge also identifies unnumbered halves.
    upper = bool(register) or tail.get('side') == 'left'
    lower = not register and tail.get('side') == 'right'
    chars = ''.join(doc['transcription'].split())
    if not chars and not doc.get("page_content"):
        raise ValueError(f"Empty transcription: {entry['annotation']}")
    drawn = set(PRINTED_FORMS.get(str(entry['page']), {}))
    if doc.get('page_layout', {}).get('rhyme'):
        drawn.update('○⊙●◐◑◒◓')
    chars = ''.join(ch for ch in chars if ch not in drawn)
    chars += ''.join(s['text'].replace('*', '') for s in doc.get('seams', []))
    return {
        'page': entry['page'], 'annotation': entry['annotation'],
        'upper': upper, 'lower': lower,
        'chars': chars + '康熙字典 　' + register.strip('{}'),
        'large': ''.join(g['text'] for g in doc['glyphs'] if g['size_class'] == 'large'),
    }


def reading_groups(pages, size, source_images):
    if size not in (1, 2, 3):
        raise ValueError('PAGE_FONT_GROUP_SIZE must be 1, 2 or 3')
    group = []
    collection = None
    for entry in pages:
        if not entry.get('annotation'):
            continue
        # Full builds flatten annotations, demos keep data/<collection>/... paths.
        path = source_images.get(str(entry['page']), {}).get('path', entry['annotation'])
        parts = path.split('/')
        if len(parts) < 3 or parts[0] != 'data' or not parts[1]:
            raise ValueError(f'Missing collection for {path}')
        # A missing half must not shift all subsequent pairs. Three-page
        # mode deliberately follows the reading list, including across gaps.
        paired = (size == 2 and group and group[0]['upper'] and entry['lower']
                  and entry['page'] == group[0]['page'] + 1)
        if group and (len(group) == size or collection != parts[1] or (size == 2 and not paired)):
            yield group
            group = []
        collection = parts[1]
        group.append(entry)
    if group:
        yield group


def initialize(destination, fonts):
    global output, families
    output = destination
    families = {}
    large, small = [fonts / 'kxzd-wyd-large.ttf'], [fonts / 'kxzd-wyd-small.ttf']
    if not (large[0].is_file() and small[0].is_file()):
        large = [fonts / 'guji-large.ttf']
        small = [fonts / f'guji-wuyingdian-plane{p}.ttf' for p in '02f']
    for family, paths in [('KxzdWydLarge', large), ('KxzdWydSmall', small)]:
        families[family] = []
        for path in paths:
            face = hb.Face(hb.Blob.from_file_path(str(path)))
            families[family].append((hb.subset_preprocess(face), set(face.unicodes)))


def subset(planes, chars):
    remaining = chars.copy()
    parts = []
    for face, coverage in planes:
        points = remaining & coverage
        if not points:
            continue
        remaining -= points
        request = hb.SubsetInput()
        request.flags |= hb.SubsetFlags.NO_HINTING | hb.SubsetFlags.NO_BIDI_CLOSURE
        request.unicode_set.update(points)
        parts.append(BytesIO(hb.subset(face, request).blob.data))
    expected = chars - remaining
    if not expected or expected == {32}:
        return b'', set()
    if len(parts) == 1:
        font = TTFont(parts[0], recalcTimestamp=False)
    else:
        # Only plane 0 has vertical metrics. The viewer lays out horizontal
        # glyphs in individual grid cells, so these tables are not needed.
        merger = Merger()
        merger.options.drop_tables = ['vhea', 'vmtx']
        font = merger.merge(parts)
        # Merger otherwise writes the wall clock, changing URLs between builds.
        font.recalcTimestamp = False
        with TTFont(parts[0], lazy=True) as primary:
            font['head'].created = primary['head'].created
            font['head'].modified = primary['head'].modified
    if set(font.getBestCmap()) != expected:
        raise ValueError('Unexpected subset coverage')
    font.flavor = 'woff2'
    buf = BytesIO()
    font.save(buf)
    return buf.getvalue(), expected


def process(group):
    chars = {ord(c) for entry in group for c in entry['chars']}
    large = {ord(c) for entry in group for c in entry['large']}
    first = group[0]['page']
    files = {}
    found = set()
    digest = sha256()
    for family, planes in families.items():
        data, points = subset(planes, large if family == 'KxzdWydLarge' else chars)
        if data:
            files[family] = data
            # 族名决定 CSS 内容和 WOFF2 路径，改名时也要更新缓存地址。
            digest.update(family.encode())
            digest.update(sha256(data).digest())
            found.update(points)
    if chars - found:
        raise ValueError(f"Group starting at {first}: missing {chars-found}")

    path = output / f'{first//100:03d}'
    path.mkdir(parents=True, exist_ok=True)
    stem = f'kwyd-{first:05d}-g{len(group)}-{digest.hexdigest()[:12]}'
    rules = []
    for family, data in files.items():
        dest = path / f'{stem}-{family}.woff2'
        dest.write_bytes(data)
        rules.append(f'@font-face{{font-family:{family};src:url("{dest.name}") format("woff2");font-display:swap}}')
    (path / (stem + '.css')).write_text('\n'.join(rules) + '\n')
    return f'page-fonts/{path.name}/{stem}.css'


def build(source, destination, fonts, size, read_bytes, workers=3):
    manifest = source / 'manifest.json'
    index = json.loads(manifest.read_text())
    audit = source.parent / 'audit.json'
    images = json.loads(audit.read_text())['sourceImages'] if audit.exists() else {}
    entries = {e['page']: e for e in index['pages'] if e.get('annotation')}
    pages = (page_input(e, read_bytes(e['annotation'])) for e in entries.values())
    groups = list(reading_groups(pages, size, images))
    args = (destination, fonts)
    if len(groups) <= 20:
        initialize(*args)
        paths = list(map(process, groups))
    else:
        paths = []
        with Pool(workers, initialize, args) as pool:
            for i, css in enumerate(pool.imap(process, groups, chunksize=4), 1):
                paths.append(css)
                if i % 250 == 0 or i == len(groups):
                    print(i, 'of', len(groups), 'groups', flush=True)
    for group, css in zip(groups, paths, strict=True):
        for entry in group:
            entries[entry['page']]['fontCss'] = css
    index['smallFontFamily'] = 'KxzdWydSmall'
    manifest.write_text(json.dumps(index, ensure_ascii=False, separators=(',', ':')) + '\n')


if __name__ == '__main__':
    source, destination, fonts = map(Path, sys.argv[1:])
    size = int(os.environ.get('PAGE_FONT_GROUP_SIZE', '2'))
    build(source, destination, fonts, size, lambda name: (source / name).read_bytes())
