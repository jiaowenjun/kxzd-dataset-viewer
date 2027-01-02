"""纯本地发布规则检查，不需要签名身份、钥匙串或网络。"""
import base64
import json
import plistlib
import struct
import unittest
import xml.etree.ElementTree as XML
from pathlib import Path
from unittest.mock import patch

import release


class NativeReleaseTests(unittest.TestCase):
    def setUp(self):
        info = plistlib.loads((release.PROJECT.parent / "NativeInfo.plist").read_bytes())
        info.update(CFBundleIdentifier=release.IDENTIFIER, LSMinimumSystemVersion="27.2", CFBundleIconName="AppIcon",
                    SUFeedURL="https://example.org/appcast.xml", KXZDSecondaryFeed="",
                    SUPublicEDKey=base64.b64encode(bytes(range(32))).decode())
        self.info = info
        self.entitlements = {"com.apple.security." + k: True for k in
                             ["app-sandbox", "network.client", "files.bookmarks.app-scope", "files.user-selected.read-write"]}
        self.entitlements["com.apple.security.temporary-exception.mach-lookup.global-name"] = [
            release.IDENTIFIER + suffix for suffix in ["-spks", "-spki"]]

    def test_debug_is_not_accepted_as_distribution(self):
        release.check_info(self.info, self.entitlements, True)
        self.entitlements["com.apple.security.get-task-allow"] = True
        release.check_info(self.info, self.entitlements, False)
        with self.assertRaises(ValueError):
            release.check_info(self.info, self.entitlements, True)

    def test_required_entitlements(self):
        for key in self.entitlements:
            with self.subTest(key=key), self.assertRaises(ValueError):
                release.check_info(self.info, {k: v for k, v in self.entitlements.items() if k != key}, True)

    def test_release_settings(self):
        for key, value in [("CFBundleIconName", ""), ("SUFeedURL", "https://test.invalid/latest.json"),
                           ("SUPublicEDKey", ""), ("KXZDSecondaryFeed", "http://test.invalid/appcast.xml"),
                           ("SUVerifyUpdateBeforeExtraction", False), ("CFBundleURLTypes", []),
                           ("LSMinimumSystemVersion", "27.3")]:
            with self.subTest(key=key), self.assertRaises(ValueError):
                release.check_info(dict(self.info, **{key: value}), self.entitlements, True)

    def test_icon_composer_layers(self):
        folder = release.PROJECT.parent / "KangxiDictionary/AppIcon.icon"
        project = (release.PROJECT / "project.xcproj").read_text(encoding="utf-8")
        self.assertRegex(project, r'"ASSETCATALOG_COMPILER_APPICON_NAME"\s*:\s*"AppIcon"')
        icon = json.loads((folder / "icon.json").read_bytes())
        self.assertIn("macOS", icon["supported-platforms"]["squares"])
        # Icon Composer 从前到后排列图层。纸页在字形前方会遮住笔画。
        layers = [layer for group in icon["groups"] for layer in group["layers"]]
        self.assertEqual([layer["image-name"] for layer in layers], ["Kang.svg", "Leaf.svg"])
        for layer in layers:
            with self.subTest(layer=layer["image-name"]):
                self.assertTrue(layer["glass"])
                fills = {item.get("appearance"): item["value"] for item in layer["fill-specializations"]}
                self.assertNotEqual(fills[None], fills["dark"])
                self.assertIn("tinted", fills)
                svg = XML.parse(folder / "Assets" / layer["image-name"]).getroot()
                self.assertEqual(svg.get("viewBox"), "0 0 1024 1024")
                self.assertTrue(svg.find("{http://www.w3.org/2000/svg}path").get("d"))

    def test_existing_icon_slots(self):
        folder = release.PROJECT.parent / "KangxiDictionary/Assets.xcassets/AppIcon.appiconset"
        slots = json.loads((folder / "Contents.json").read_bytes())["images"]
        self.assertEqual(len(slots), 10)
        for slot in slots:
            dimension = int(slot["size"].split("x")[0]) * int(slot["scale"][0])
            data = (folder / slot["filename"]).read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack(">II", data[16:24]), (dimension, dimension))

    def test_internal_disk_refused_before_any_output(self):
        with self.assertRaises(ValueError):
            release.workspace(Path("/"))

    @patch("release.run")
    @patch("release.output")
    def test_nested_code_requires_developer_id_and_timestamp(self, output, run):
        for signature in ["Authority=Apple Development: Sample\nTimestamp=Today", "Authority=Developer ID Application: Sample"]:
            output.return_value = ("flags=0x10000(runtime)\n" + signature).encode()
            with self.assertRaises(ValueError):
                release.check_identity(Path("Installer.xpc"), True)


if __name__ == "__main__":
    unittest.main()
