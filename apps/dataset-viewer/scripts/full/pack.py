"""Create the v0.0.1 release assets from a verified site tree."""
import hashlib
import json
from pathlib import Path
import re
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
page_fonts = base / 'page-fonts'
font_files = sorted(
    p.relative_to(base).as_posix()
    for p in page_fonts.rglob('*')
    if p.is_file()
) if page_fonts.exists() else []
catalog_fonts = {
    entry['page']: entry['fontCss'].removeprefix('./')
    for catalog in (root / 'catalog').glob('*.json')
    for entry in json.loads(catalog.read_text())
    if entry.get('fontCss')
}
catalog_font_css = set(catalog_fonts.values())
manifest_fonts = {e['page']: e['fontCss'] for e in manifest['pages'] if e.get('fontCss')}
if manifest_fonts and manifest_fonts != catalog_fonts:
    raise ValueError('Font groups in catalog and manifest disagree')
available_font_css = {name for name in font_files if name.endswith('.css')}
if catalog_font_css != available_font_css:
    raise ValueError('Catalog font CSS does not match page-fonts files')
referenced = set()
for css in available_font_css:
    names = re.findall(r'url\("([^"]+)"\)', (base / css).read_text())
    if not names or any(not name.startswith(Path(css).stem + '-') or '/' in name for name in names):
        raise ValueError(f'Invalid font URL in {css}')
    referenced.update((Path(css).parent / name).as_posix() for name in names)
if referenced != set(font_files) - available_font_css:
    raise ValueError('Missing or unreferenced page font files')
if font_files:
    parts['page-fonts'] = font_files
output.mkdir(exist_ok=False)
lines = []
for key, group in sorted(parts.items()):
    dest = output / f"kxzd-{manifest['version']}-{key}.zip"
    with ZipFile(dest, 'w') as archive:
        for name in sorted(group, key=Path):
            compress = name.endswith(('.js', '.css', '.json'))
            source = base / name if name.startswith('page-fonts/') else root / name
            archive.write(source, name, compress_type=ZIP_DEFLATED if compress else ZIP_STORED)
    with ZipFile(dest) as archive:
        if archive.testzip() is not None:
            raise ValueError(f'Invalid ZIP: {dest}')
    lines.append(f'{hashlib.sha256(dest.read_bytes()).hexdigest()}  {dest.name}\n')
(output / 'SHA256SUMS').write_text(''.join(lines))
print(len(files), 'files,', size, 'bytes,', len(parts), 'archives')
