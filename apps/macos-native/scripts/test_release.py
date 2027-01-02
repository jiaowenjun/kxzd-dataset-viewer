"""纯本地发布规则检查，不需要签名身份、钥匙串或网络。"""
import base64
import json
import plistlib
import struct
import tarfile
import tempfile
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

    def test_library_validation_exception_is_exclusive_to_adhoc(self):
        adhoc = dict(self.info, KXZDDistribution="adhoc")
        key = "com.apple.security.cs.disable-library-validation"
        signing = dict(self.entitlements, **{key: True})
        release.check_info(adhoc, signing, True, adhoc=True)
        with self.assertRaises(ValueError):
            release.check_info(adhoc, self.entitlements, True, adhoc=True)
        with self.assertRaises(ValueError):
            release.check_info(self.info, signing, True)
        with self.assertRaises(ValueError):
            release.check_info(adhoc, signing, True)
        folder = release.PROJECT.parent
        regular = plistlib.loads((folder / "KangxiDictionary/KangxiDictionary.entitlements").read_bytes())
        special = plistlib.loads((folder / "AdHoc.entitlements").read_bytes())
        self.assertNotIn(key, regular)
        self.assertEqual(special, {**regular, key: True})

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

    def test_migration_requires_a_compatible_app_and_separate_manifest(self):
        info = dict(self.info, CFBundleShortVersionString="1.0.0", CFBundleVersion="7")
        self.assertEqual(release.migration_version(info), "1.0.0")
        for field, invalid in [("CFBundleShortVersionString", "1.0"), ("CFBundleVersion", "../other"),
                               ("KXZDTauriMigration", 2)]:
            with self.assertRaises(ValueError):
                release.migration_version(dict(info, **{field: invalid}))
        for prefix in ["http://example.org/", "https://user@example.org/", "https://example.org/test"]:
            with self.assertRaises(ValueError):
                release.validate_prefix(prefix)
        url = "https://example.org/native/1.app.tar.gz"
        manifest = release.migration_manifest("1.0.0", url, "test-signature")
        self.assertEqual(manifest, {"version": "1.0.0", "platforms": {
            "darwin-aarch64-native": {"url": url, "signature": "test-signature"}}})
        public = (release.DESKTOP.parent / "updater.pubkey").read_text().strip()
        self.assertEqual(len(release.key_id(public)), 8)

    def test_migration_package_preserves_bundle_permissions_and_links(self):
        with tempfile.TemporaryDirectory() as home:
            app = Path(home) / release.APP
            binary = app / "Contents/MacOS/KangxiDictionary"
            binary.parent.mkdir(parents=True)
            binary.write_bytes(b"sample")
            binary.chmod(0o755)
            (app / "Contents/Current").symlink_to("MacOS")
            archive = Path(home) / "sample.app.tar.gz"
            release.migration_archive(app, archive)
            with tarfile.open(archive) as bundle:
                self.assertEqual({item.name.split("/")[0] for item in bundle}, {release.APP})
                self.assertEqual(bundle.getmember(release.APP + "/Contents/MacOS/KangxiDictionary").mode, 0o755)
                link = bundle.getmember(release.APP + "/Contents/Current")
                self.assertTrue(link.issym())
                self.assertEqual(link.linkname, "MacOS")
            with self.assertRaises(FileExistsError):
                release.migration_archive(app, archive)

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
