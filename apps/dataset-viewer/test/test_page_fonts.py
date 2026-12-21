"""Run from apps/dataset-viewer with the web font build environment."""
from io import BytesIO
import json
import os
from pathlib import Path
import unittest

from fontTools.ttLib import TTFont

from scripts.viewer import page_fonts


class ReadingGroups(unittest.TestCase):
    def test_collection_boundary_gaps_and_tail(self):
        pages = [
            {'page': n, 'annotation': f'annotations/{n}.json.gz', 'upper': n % 2 == 0, 'lower': n % 2 == 1}
            for n in (398, 400, 401, 402, 403, 405, 406)
        ]
        sources = {str(p['page']): {'path': 'data/' + ('子集' if p['page'] < 405 else '丑集') + '/images/scan.jpg'}
                   for p in pages}
        pages.insert(1, {'page': 399})
        for size, expected in [(1, [1] * 7), (2, [1, 2, 2, 1, 1]), (3, [3, 2, 2])]:
            groups = list(page_fonts.reading_groups(pages, size, sources))
            self.assertEqual(list(map(len, groups)), expected)
            self.assertEqual([e['page'] for g in groups for e in g], [398, 400, 401, 402, 403, 405, 406])
        for size in (0, 4):
            with self.assertRaises(ValueError):
                list(page_fonts.reading_groups(pages, size, sources))
        with self.assertRaises(ValueError):
            list(page_fonts.reading_groups(pages, 3, {}))

    def test_pairs_use_the_register_and_edge_instead_of_scan_filenames_or_parity(self):
        def half(n, side, text=None, collection='子集'):
            entry = {'page': n, 'annotation': f'data/{collection}/labels/annotations/kwyd-{n:05}.json'}
            doc = {'page_id': f'kwyd-{n:05}', 'transcription': '康熙', 'glyphs': [],
                   'layout_detection': {'fish_tail_column': {'side': side, 'source_register': text}}}
            return page_fonts.page_input(entry, json.dumps(doc).encode())

        pages = [half(310, 'left', '{子集上 一}'), half(311, 'right'),
                 half(312, 'left', '{子集上 一部 一}'), half(313, 'right'),
                 half(328, 'left'), half(330, 'left'), half(331, 'right'),
                 half(333, 'left'), half(334, 'right'),  # no register in front matter
                 half(335, 'left'), half(336, 'right', '{下一葉 二}'),
                 half(337, 'right', collection='丑集')]
        groups = page_fonts.reading_groups(pages, 2, {})
        self.assertEqual([[e['page'] for e in g] for g in groups],
                         [[310, 311], [312, 313], [328], [330, 331], [333, 334], [335], [336], [337]])
        self.assertEqual(list(page_fonts.reading_groups(pages[:3], 3, {})), [pages[:3]])

    def test_merged_woff2_preserves_glyphs_and_advance(self):
        fonts = Path(os.environ.get('DATASET_DIR', '../../../kxzd-ocr-dataset')) / 'fonts'
        page_fonts.initialize(None, fonts)
        for family, stem in [('GujiPlane0', 'guji'), ('GujiWuyingdianPlane0', 'guji-wuyingdian')]:
            planes = page_fonts.families[family]
            # Include overlapping ASCII and a non-BMP character from each extension.
            chars = {32, ord('康'), ord('字')}
            for (_, points), plane in zip(planes, [0, 2, 15], strict=True):
                chars.add(min(cp for cp in points if cp >> 16 == plane))
            raw, covered = page_fonts.subset(planes, chars)
            self.assertEqual(covered, chars)
            self.assertEqual(raw, page_fonts.subset(planes, chars)[0])
            with TTFont(BytesIO(raw)) as merged:
                cmap = merged.getBestCmap()
                self.assertEqual(set(cmap), chars)
                remaining = chars.copy()
                for plane in '02f':
                    with TTFont(fonts / f'{stem}-plane{plane}.ttf') as original:
                        source = original.getBestCmap()
                        for cp in remaining & source.keys():
                            self.assertEqual(shape(merged, cmap[cp]), shape(original, source[cp]))
                        remaining -= source.keys()
                self.assertFalse(remaining)


def shape(font, name):
    glyf = font['glyf']
    coords, ends, flags = glyf[name].getCoordinates(glyf)
    return font['hmtx'][name][0], coords, ends, [flag & 1 for flag in flags]
