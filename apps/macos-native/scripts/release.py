#!/usr/bin/env python3
"""macOS 原生版本地验包、归档与分发准备。不提交公证，不上传发布文件。"""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import subprocess
import sys
import tarfile
from urllib.parse import urlsplit
import xml.etree.ElementTree as XML

NATIVE = Path(__file__).resolve().parents[1]
REPO = NATIVE.parents[1]
PROJECT = NATIVE / "KangxiDictionary/KangxiDictionary.xcodeproj"
APP = "KangxiDictionary.app"
IDENTIFIER = "com.jwj.KangxiDictionary"
LOCK = REPO / "dataset.lock.json"
DESKTOP = REPO / "apps/dataset-desktop/src"


def require(valid, reason):
    if not valid:
        raise ValueError(reason)


def run(*args):
    subprocess.run(args, check=True)


def output(*args, diagnostics=False):
    return subprocess.check_output(args, stderr=subprocess.STDOUT if diagnostics else subprocess.PIPE)


def digest(path):
    with path.open("rb") as stream:
        sha = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            sha.update(chunk)
        return sha.hexdigest()


def endpoint(value):
    url = urlsplit(value)
    return (url.scheme == "https" and url.hostname and url.username is None
            and not url.fragment and not re.search(r"\s", value) and url.path.endswith(".xml"))


def validate_channel(feed, public, mirror):
    require(endpoint(feed), "需要原生 HTTPS XML 更新源")
    require(len(base64.b64decode(public, validate=True)) == 32, "需要 Sparkle EdDSA 公钥")
    require(not mirror or endpoint(mirror), "备用源须为 HTTPS XML")


def check_identity(path, release, team=None):
    run("codesign", "--verify", "--strict", "--all-architectures", path)
    report = output("codesign", "-dvv", path, diagnostics=True).decode()
    require("runtime)" in report, f"{path.name} 未启用 Hardened Runtime")
    if release:
        require("Authority=Developer ID Application:" in report and "Timestamp=" in report,
                f"{path.name} 缺少 Developer ID Application 签名或安全时间戳")
        if team:
            require(f"TeamIdentifier={team}\n" in report, "导出应用的签名团队不符")


def check_info(info, entitlements, release, *, adhoc=False):
    require(info["CFBundleIdentifier"] == IDENTIFIER, "Bundle ID 不符")
    require(info["LSMinimumSystemVersion"] == "27.2", "最低部署目标不符")
    require(any("kxzd" in kind.get("CFBundleURLSchemes", []) for kind in info["CFBundleURLTypes"]),
            "缺少 kxzd 阅读链接")
    for key in ["SUEnableInstallerLauncherService", "SUVerifyUpdateBeforeExtraction"]:
        require(info.get(key) is True, "缺少 " + key)
    for key in ["app-sandbox", "network.client", "files.bookmarks.app-scope", "files.user-selected.read-write"]:
        require(entitlements.get("com.apple.security." + key) is True, "缺少权限 " + key)
    services = entitlements.get("com.apple.security.temporary-exception.mach-lookup.global-name", [])
    require({IDENTIFIER + "-spki", IDENTIFIER + "-spks"}.issubset(services), "缺少 Sparkle XPC 权限")
    if release:
        require((info.get("KXZDDistribution") == "adhoc") == adhoc, "分发渠道与校验模式不符")
        # ad-hoc 签名不带 Team ID。默认的库验证会在进入 main 前拒绝 Sparkle。
        require(bool(entitlements.get("com.apple.security.cs.disable-library-validation")) == adhoc,
                "仅 ad-hoc 渠道需要 Sparkle 动态库加载例外")
        require(not entitlements.get("com.apple.security.get-task-allow"), "发布包包含调试权限")
        require(info.get("CFBundleIconFile") or info.get("CFBundleIconName"), "缺少应用图标")
        validate_channel(info.get("SUFeedURL", ""), info.get("SUPublicEDKey", ""), info.get("KXZDSecondaryFeed", ""))


def verify(app, release, team=None, *, adhoc=False):
    require(not (release and adhoc), "不能同时验证 Developer ID 和 ad-hoc 渠道")
    contents = app / "Contents"
    info = plistlib.loads((contents / "Info.plist").read_bytes())
    run("codesign", "--verify", "--deep", "--strict", "--all-architectures", app)
    entitlements = plistlib.loads(output("codesign", "-d", "--entitlements", "-", "--xml", app))
    check_info(info, entitlements, release or adhoc, adhoc=adhoc)
    if adhoc:
        report = output("codesign", "-dvv", app, diagnostics=True).decode()
        require("Signature=adhoc" in report.splitlines(), "需要 ad-hoc 签名")
        migration_version(info)
    sparkle = contents / "Frameworks/Sparkle.framework"
    resources = contents / "Resources"
    version = plistlib.loads((sparkle / "Resources/Info.plist").read_bytes())["CFBundleShortVersionString"]
    pins = json.loads((PROJECT / "project.xcworkspace/xcshareddata/swiftpm/Package.resolved").read_bytes())["pins"]
    require(any(p["identity"] == "sparkle" and p["state"]["version"] == version for p in pins), "Sparkle 版本不符")
    check_identity(app, release, team)
    check_identity(sparkle, release)
    for child in ["Updater.app", "Autoupdate", "XPCServices/Installer.xpc", "XPCServices/Downloader.xpc"]:
        check_identity(sparkle / "Versions/Current" / child, release)
    for file in [DESKTOP / "modelscope.json", *(DESKTOP / "download/legacy").glob("*.json.gz"),
                 PROJECT.parent / "KangxiDictionary/PageKinds.json",
                 REPO / "apps/dataset-viewer/src/renderer/biansi-outlines.json",
                 REPO / "apps/dataset-viewer/src/renderer/column-rules.json"]:
        require(digest(resources / file.name) == digest(file), "内嵌资源与仓库不符 " + file.name)
    manifest = json.loads((resources / "modelscope.json").read_bytes())
    require(manifest["version"] == json.loads(LOCK.read_bytes())["dataset"]["releaseVersion"], "数据版本不符")
    print("Release" if release else "ad-hoc" if adhoc else "本地检查", info["CFBundleShortVersionString"], info["CFBundleVersion"],
          "Sparkle", version, "数据", manifest["version"])
    return info


def workspace(directory):
    work = directory.resolve(strict=True)
    require(work.is_dir() and work.is_relative_to("/Volumes") and work.stat().st_dev != Path("/").stat().st_dev,
            "请使用已挂载的外置工作盘")
    require(not work.is_relative_to(REPO), "工作目录应在仓库以外")
    disk = plistlib.loads(output("diskutil", "info", "-plist", Path(*work.parts[:3])))
    require(disk.get("Internal") is False and disk.get("Writable") is not False, "需要可写的外置工作盘")
    require(shutil.disk_usage(work).free >= 2 * 1024**3, "外置工作盘剩余空间不足 2 GiB")
    tmp = work / "tmp"
    tmp.mkdir(exist_ok=True)
    require(tmp.resolve().is_relative_to(work), "临时目录超出工作盘")
    for key in ["TMPDIR", "TMP", "TEMP"]:
        os.environ[key] = str(tmp)
    return work


def build(args):
    validate_channel(args.feed, args.public_key, args.mirror)
    require(re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,2}", args.version), "请指定数字版本号")
    require(args.build > args.previous_build >= 0, "构建号必须递增")
    require(args.identity.startswith("Developer ID Application: ") and args.identity.endswith(f"({args.team})"),
            "签名身份和团队不匹配")
    identities = output("security", "find-identity", "-v", "-p", "codesigning").decode()
    require(f'"{args.identity}"' in identities, "本机找不到该 Developer ID Application 身份")
    require(not output("git", "-C", REPO, "status", "--porcelain"), "正式打包前需要干净工作区")
    commit = output("git", "-C", REPO, "rev-parse", "HEAD").decode().strip()
    work = workspace(args.work)
    name = f"KangxiDictionary-{args.version}-{args.build}"
    root = work / name
    root.mkdir()  # 绝不覆盖已生成的版本
    archive = root / "KangxiDictionary.xcarchive"
    export = root / "export"
    options = root / "ExportOptions.plist"
    options.write_bytes(plistlib.dumps(dict(method="developer-id", signingStyle="manual",
                                             signingCertificate=args.identity, teamID=args.team)))
    run("xcodebuild", "-project", PROJECT, "-scheme", "KangxiDictionary", "-configuration", "Release",
        "-destination", "generic/platform=macOS", "-derivedDataPath", root / "DerivedData",
        "-clonedSourcePackagesDirPath", root / "Sources", "-packageCachePath", root / "Packages",
        "-onlyUsePackageVersionsFromResolvedFile", "-archivePath", archive,
        f"MARKETING_VERSION={args.version}", f"CURRENT_PROJECT_VERSION={args.build}",
        f"KXZD_SPARKLE_FEED={args.feed}", f"KXZD_SPARKLE_PUBLIC_KEY={args.public_key}",
        f"KXZD_SPARKLE_MIRROR={args.mirror}", f"DEVELOPMENT_TEAM={args.team}",
        "CODE_SIGN_STYLE=Manual", f"CODE_SIGN_IDENTITY={args.identity}", "archive")
    run("xcodebuild", "-exportArchive", "-archivePath", archive, "-exportPath", export,
        "-exportOptionsPlist", options)
    app = export / APP
    info = verify(app, True, args.team)
    require(info.get("CFBundleDisplayName") == "康熙字典", "应用名称不符")
    require(info["CFBundleVersion"] == str(args.build) and info["CFBundleShortVersionString"] == args.version,
            "归档的实际版本不符")
    require(info["SUFeedURL"] == args.feed and info["SUPublicEDKey"] == args.public_key
            and info.get("KXZDSecondaryFeed", "") == args.mirror, "更新配置不符")
    stage = root / "stage"
    stage.mkdir()
    run("ditto", app, stage / APP)
    (stage / "Applications").symlink_to("/Applications")
    updates = root / "updates"
    updates.mkdir()
    dmg = updates / (name + ".dmg")
    run("hdiutil", "create", "-volname", "康熙字典", "-srcfolder", stage, "-format", "UDZO", dmg)
    run("codesign", "--timestamp", "--sign", args.identity, dmg)
    run("codesign", "--verify", "--strict", dmg)
    run("hdiutil", "verify", dmg)
    shutil.copyfile(LOCK, root / LOCK.name)
    (root / "commit.txt").write_text(commit + "\n")
    print("已生成待公证的 DMG，未上传", dmg)


def validate_prefix(value):
    prefix = urlsplit(value)
    require(prefix.scheme == "https" and prefix.hostname and prefix.username is None and not prefix.query
            and not prefix.fragment and value.endswith("/") and not re.search(r"\s", value),
            "下载前缀须是以 / 结尾的 HTTPS 地址")


def finalize(args):
    # 只接受已经公证并装订的成品。此后不再修改 DMG。
    validate_prefix(args.prefix)
    root = workspace(args.work)
    updates = root / "updates"
    images = list(updates.glob("*.dmg"))
    require(len(images) == 1 and not list(updates.glob("*.xml")), "需要独立的单版本目录，不能覆盖已有更新源")
    dmg = images[0]
    require(not dmg.is_symlink() and updates.resolve().is_relative_to(root), "更新包必须在工作目录内")
    require(digest(root / LOCK.name) == digest(LOCK), "版本锁定文件已更改")
    require((root / "commit.txt").read_text().strip() == output("git", "-C", REPO, "rev-parse", "HEAD").decode().strip(),
            "请在打包时的提交上校验")
    run("hdiutil", "verify", dmg)
    run("codesign", "--verify", "--strict", dmg)
    run("xcrun", "stapler", "validate", dmg)
    run("spctl", "--assess", "--type", "open", "--context", "context:primary-signature", "--verbose=4", dmg)
    mount = root / "mounted"
    mount.mkdir(exist_ok=True)
    require(not mount.is_symlink() and not any(mount.iterdir()), "挂载点必须为空")
    run("hdiutil", "attach", "-readonly", "-nobrowse", "-mountpoint", mount, dmg)
    try:
        info = verify(mount / APP, True)
        run("spctl", "--assess", "--type", "execute", "--verbose=4", mount / APP)
    finally:
        run("hdiutil", "detach", mount)
    tools = root / "Sources/artifacts/sparkle/Sparkle/bin"
    require(output(tools / "generate_keys", "-p").decode().strip() == info["SUPublicEDKey"], "钥匙串公钥与应用不符")

    run(tools / "generate_appcast", "--download-url-prefix", args.prefix, "--maximum-deltas", "0", updates)
    feeds = list(updates.glob("*.xml"))
    require(len(feeds) == 1 and feeds[0].name == Path(urlsplit(info["SUFeedURL"]).path).name, "生成的更新源文件名不符")
    item = XML.parse(feeds[0]).find("./channel/item")
    require(item is not None and item.findtext("{*}version") == info["CFBundleVersion"], "更新版本不符")
    enclosure = item.find("enclosure")
    require(enclosure is not None and enclosure.get("url") == args.prefix + dmg.name
            and enclosure.get("length") == str(dmg.stat().st_size), "下载地址或文件大小不符")
    signature = next((v for k, v in enclosure.attrib.items() if k.endswith("}edSignature")), "")
    require(signature, "缺少 Sparkle 更新签名")
    run(tools / "sign_update", "--verify", dmg, signature)
    with (root / "SHA256SUMS").open("x") as sums:
        for file in [dmg, feeds[0], root / LOCK.name, root / "commit.txt"]:
            print(digest(file), " " + str(file.relative_to(root)), file=sums)
    print("分发文件已在本地校验，未发布", root)


def migration_version(info):
    version = info["CFBundleShortVersionString"]
    require(re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", version),
            "迁移包需要三段数字版本号，例如 1.0.0")
    require(re.fullmatch(r"[1-9][0-9]*", info["CFBundleVersion"]), "需要递增的整数构建号")
    require(info.get("KXZDTauriMigration") == 1, "原生版不支持阅读进度迁移")
    return version


def migration_archive(app, archive):
    # 只收录应用本身，保留 Sparkle.framework 的链接和各可执行文件权限。
    with tarfile.open(archive, "x:gz", dereference=False) as bundle:
        bundle.add(app, arcname=APP)


def migration_manifest(version, url, signature):
    # 普通客户端没有此 target，即使误读这份清单也不能自动切换。
    return {"version": version, "platforms": {"darwin-aarch64-native": {
        "url": url, "signature": signature}}}


def key_id(text):
    lines = base64.b64decode(text, validate=True).splitlines()
    require(len(lines) >= 2, "无效的 Tauri 签名或公钥")
    raw = base64.b64decode(lines[1], validate=True)
    require(len(raw) >= 10, "签名或公钥没有密钥 ID")
    return raw[2:10]


def migration(args):
    validate_prefix(args.prefix)
    root = workspace(args.work)
    app = root / "export" / APP
    require(not app.is_symlink() and app.resolve().is_relative_to(root), "需要工作目录中已导出的应用")
    info = verify(app, True)
    version = migration_version(info)
    run("xcrun", "lipo", "-verify_arch", "arm64", app / "Contents/MacOS/KangxiDictionary")
    run("xcrun", "stapler", "validate", app)
    run("spctl", "--assess", "--type", "execute", app)
    require(os.environ.get("TAURI_SIGNING_PRIVATE_KEY_PATH"), "需要旧版 TAURI_SIGNING_PRIVATE_KEY_PATH")
    require(not os.environ.get("TAURI_SIGNING_PRIVATE_KEY"), "请只设置 TAURI_SIGNING_PRIVATE_KEY_PATH")
    output_dir = root / "migration"
    output_dir.mkdir()
    archive = output_dir / f"KangxiDictionary-{version}-{info['CFBundleVersion']}.app.tar.gz"
    migration_archive(app, archive)
    run("pnpm", "--dir", DESKTOP.parent, "exec", "tauri", "signer", "sign", "--app-version", version, archive)
    sig = archive.with_name(archive.name + ".sig")
    signature = sig.read_text().strip()
    # 比对工具所用的 key ID，避免误用其他项目的密钥。真正的验签由客户端完成。
    public = (DESKTOP.parent / "updater.pubkey").read_text().strip()
    require(key_id(signature) == key_id(public), "签名密钥与 Tauri 内置公钥不匹配")
    manifest = output_dir / "native.json"
    with manifest.open("x") as stream:
        json.dump(migration_manifest(version, args.prefix + archive.name, signature), stream, indent=2)
    with (output_dir / "SHA256SUMS").open("x") as sums:
        for file in [archive, sig, manifest]:
            print(digest(file), " " + file.name, file=sums)
    print("已在本地生成迁移包和原生版专用清单，未上传", output_dir)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    check = commands.add_parser("check", help="只读校验已有应用")
    check.add_argument("app", type=Path)
    channel = check.add_mutually_exclusive_group()
    channel.add_argument("--release", action="store_true")
    channel.add_argument("--adhoc", action="store_true")
    archive = commands.add_parser("build", help="Developer ID 归档并生成已签名的 DMG")
    archive.add_argument("--work", type=Path, required=True)
    for name in ["team", "identity", "version", "feed", "public-key"]:
        archive.add_argument("--" + name, required=True)
    archive.add_argument("--mirror", default="")
    for name in ["build", "previous-build"]:
        archive.add_argument("--" + name, type=int, required=True)
    finish = commands.add_parser("finalize", help="验证已公证 DMG 并生成单版本更新源")
    finish.add_argument("--work", type=Path, required=True)
    finish.add_argument("--prefix", required=True)
    migrate = commands.add_parser("migration", help="用已公证的原生应用生成 Tauri 专用迁移包（不上传）")
    migrate.add_argument("--work", type=Path, required=True)
    migrate.add_argument("--prefix", required=True)
    args = cli.parse_args()
    if args.command == "check":
        verify(args.app, args.release, adhoc=args.adhoc)
    elif args.command == "build":
        build(args)
    elif args.command == "migration":
        migration(args)
    else:
        finalize(args)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError, XML.ParseError) as error:
        sys.exit(f"检查未通过：{error}")
