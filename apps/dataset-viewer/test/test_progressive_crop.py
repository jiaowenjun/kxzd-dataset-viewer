"""Run with the web build Python and TMPDIR set to the external work volume."""
from io import BytesIO
from pathlib import Path
import random
import shutil
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from PIL import Image
from scripts.viewer import list_assets


class ProgressiveCrop(unittest.TestCase):
    def test_small_crops_and_unavailable_converter_keep_the_original(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / 'scan.jpg'
            source.write_bytes(b'x' * (list_assets.PROGRESSIVE_THRESHOLD - 1))
            with patch.object(list_assets.subprocess, 'run', side_effect=FileNotFoundError) as run:
                self.assertIsNone(list_assets.progressive_crop(source))
                run.assert_not_called()
                source.write_bytes(b'x' * list_assets.PROGRESSIVE_THRESHOLD)
                self.assertIsNone(list_assets.progressive_crop(source))
                run.assert_called_once()
            self.assertFalse(source.with_suffix('.progressive.jpg').exists())

    @unittest.skipUnless(shutil.which('jpegtran'), 'requires jpegtran')
    def test_preview_decodes_and_final_pixels_match_even_after_reuse(self):
        with TemporaryDirectory() as folder:
            source = Path(folder) / 'scan.jpg'
            target = source.with_suffix('.progressive.jpg')
            pixels = random.Random(42).randbytes(384 * 1800)
            Image.frombytes('L', (384, 1800), pixels).convert('RGB').save(source, quality=88, optimize=True)
            old = source.read_bytes()
            meta = list_assets.progressive_crop(source)
            self.assertIsNotNone(meta)
            self.assertEqual(source.read_bytes(), old)
            data = target.read_bytes()
            self.assertEqual(meta['size'], len(data))
            self.assertLessEqual(len(data), len(old))
            self.assertLessEqual(meta['preview'], list_assets.PREVIEW_BUDGET)
            with Image.open(BytesIO(data[:meta['preview']] + b'\xff\xd9')) as preview, \
                    Image.open(target) as final, Image.open(source) as original:
                self.assertEqual(preview.size, original.size)
                self.assertNotEqual(preview.tobytes(), final.tobytes())
                self.assertEqual(final.tobytes(), original.tobytes())
            with patch.object(list_assets.subprocess, 'run') as run:
                self.assertEqual(list_assets.progressive_crop(source), meta)
                run.assert_not_called()
            target.write_bytes(data[:-10])
            self.assertIsNone(list_assets.progressive_crop(source))
