"""Generate small per-page web fonts for the same viewer on slow connections."""
import gzip
from io import BytesIO
import json
from pathlib import Path
from multiprocessing import Pool
import sys

from fontTools.ttLib import TTFont
import uharfbuzz as hb


def initialize(source, destination, fonts):
    global site, output, families
    site, output = source, destination
    families = {}
    for family, stem in [('GujiLarge', 'guji-large'), ('Guji', 'guji'), ('GujiWuyingdian', 'guji-wuyingdian')]:
        planes = [''] if family == 'GujiLarge' else ['Plane0', 'Plane2', 'PlaneF']
        for plane in planes:
            name = stem + ('-' + plane.lower() if plane else '') + '.ttf'
            face = hb.Face(hb.Blob.from_file_path(str(fonts / name)))
            families[family + plane] = (hb.subset_preprocess(face), set(face.unicodes))


def process(entry):
    name = entry.get('annotation', f"annotations/kwyd-{entry['page']:05d}.json")
    raw = (site / name).read_bytes()
    doc = json.loads(gzip.decompress(raw) if name.endswith('.gz') else raw)
    register = doc['layout_detection']['fish_tail_column'] or {}
    extra = '康熙字典 　' + (register.get('source_register') or '').strip('{}')
    chars = set(map(ord, ''.join(doc['transcription'].split()) + extra))
    large = set(ord(c) for g in doc['glyphs'] if g['size_class'] == 'large' for c in g['text'])
    path = output / f"{entry['page']//100:03d}"
    path.mkdir(parents=True, exist_ok=True)
    rules = []
    found = set()
    for family, (face, coverage) in families.items():
        points = coverage & (large if family == 'GujiLarge' else chars)
        if not points or points == {32}:
            continue
        request = hb.SubsetInput()
        request.flags |= hb.SubsetFlags.NO_HINTING | hb.SubsetFlags.NO_BIDI_CLOSURE
        request.unicode_set.update(points)
        raw = hb.subset(face, request).blob.data
        font = TTFont(BytesIO(raw), recalcTimestamp=False)
        found.update(font.getBestCmap())
        dest = path / f"{doc['page_id']}-{family}.woff"
        font.flavor = 'woff'
        font.save(dest)
        rules.append(f'@font-face{{font-family:{family};src:url("{dest.name}") format("woff");font-display:swap}}')
    if chars - found:
        raise ValueError(f"{doc['page_id']}: missing {chars-found}")
    (path / (doc['page_id'] + '.css')).write_text('\n'.join(rules) + '\n')


if __name__ == '__main__':
    source, destination, fonts = map(Path, sys.argv[1:])
    pages = json.loads((source / 'manifest.json').read_text())['pages']
    if len(pages) <= 20:
        initialize(source, destination, fonts)
        for page in pages:
            process(page)
        sys.exit()
    with Pool(3, initialize, (source, destination, fonts)) as pool:
        for i, _ in enumerate(pool.imap(process, pages, chunksize=8), 1):
            if i % 250 == 0 or i == len(pages):
                print(i, pages[i-1]['page'], flush=True)
