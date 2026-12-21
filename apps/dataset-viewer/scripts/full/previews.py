"""Prepare verified scan previews while retaining the original pixel coordinate system."""
import hashlib
import io
import json
from multiprocessing import Pool
from pathlib import Path
import sys

from PIL import Image

dataset = Path(sys.argv[1])
source = dataset
output = Path(sys.argv[2])
site = output if '--demo' in sys.argv else output / 'site'


def preview(entry):
    page = entry['page']
    raw = (source / entry['image']).read_bytes()
    if hashlib.sha256(raw).hexdigest() != entry['sha256']:
        raise ValueError(f'原图摘要不符 {page}')
    path = f'images/{page // 100:03}/kwyd-{page:05}.webp'
    dest = site / path
    dest.parent.mkdir(exist_ok=True, parents=True)
    with Image.open(io.BytesIO(raw)) as img:
        w, h = img.size
        if (w, h) != (entry['width'], entry['height']):
            raise ValueError(f'原图尺寸不符 {page}')
        width = min(w, 830)
        height = round(h * width / w)
        img.draft('RGB', (width, height))
        scaled = img.resize((width, height), Image.Resampling.BICUBIC)
        scaled.save(dest, format='WEBP', quality=41, method=3)
    data = dest.read_bytes()
    return dict(page=page, image=path, width=w, height=h, sha256=entry['sha256'],
                preview=dict(width=width, height=height, sha256=hashlib.sha256(data).hexdigest()))


if __name__ == '__main__':
    if '--demo' in sys.argv:
        entries = json.loads((site / 'manifest.json').read_text())['pages']
        (site / 'previews.json').write_text(json.dumps({'pages': list(map(preview, entries))}) + '\n')
        sys.exit()
    entries = json.loads((dataset / 'manifest.json').read_text())['pages']
    selected = json.loads((output / 'audit.json').read_text())['pages']
    by_page = {e['page']: e for e in entries}
    pages = [by_page[n] for n in selected]
    print(len(pages), 'scans', flush=True)
    with Pool(5) as pool, (output / 'previews.jsonl').open('w') as out:
        for i, result in enumerate(pool.imap(preview, pages), 1):
            print(json.dumps(result), file=out, flush=True)
            if i % 250 == 0:
                print(i, result['page'], flush=True)
