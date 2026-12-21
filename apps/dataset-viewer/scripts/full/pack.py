"""Create the v0.0.1 release assets from a verified site tree."""
import hashlib
import json
from pathlib import Path
import sys
from zipfile import ZipFile, ZIP_DEFLATED, ZIP_STORED

base = Path(sys.argv[1])
root = base / 'site'
output = base / 'release'
manifest = json.loads((root / 'manifest.json').read_text())
parts = {'annotations': [], 'web': []}
for entry in manifest['pages']:
    start = entry['page'] // 1000 * 1000
    parts.setdefault(f'images-{start:04}-{start+999:04}', []).append(entry['image'])
    parts['annotations'].append(entry['annotation'])

files = sorted(p.relative_to(root).as_posix() for p in root.rglob('*') if p.is_file())
parts['web'] = [f for f in files if not f.startswith(('annotations/', 'images/'))]
if sorted(f for group in parts.values() for f in group) != files:
    raise ValueError('Unexpected or missing page files')
size = sum((root / name).stat().st_size for name in files)
if size >= 1_000_000_000:
    raise ValueError(f'Pages size limit exceeded: {size}')
output.mkdir(exist_ok=False)
lines = []
for key, group in sorted(parts.items()):
    dest = output / f"kxzd-{manifest['version']}-{key}.zip"
    with ZipFile(dest, 'w') as archive:
        for name in sorted(group, key=Path):
            compress = name.endswith(('.js', '.css', '.json'))
            archive.write(root / name, name, compress_type=ZIP_DEFLATED if compress else ZIP_STORED)
    with ZipFile(dest) as archive:
        if archive.testzip() is not None:
            raise ValueError(f'Invalid ZIP: {dest}')
    lines.append(f'{hashlib.sha256(dest.read_bytes()).hexdigest()}  {dest.name}\n')
(output / 'SHA256SUMS').write_text(''.join(lines))
print(len(files), 'files,', size, 'bytes,', len(parts), 'archives')
