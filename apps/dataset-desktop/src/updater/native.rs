//! 仅从用户主动选择的 macOS 菜单进入。普通更新仍使用原平台和原清单。
//! 独立安装原生版，通过系统打开并交接阅读位置。任何阶段都不移动或删除 Tauri 版。
use super::{dialog_ask, dialog_error, dialog_info, updater_builder, UpdateState};
use crate::download::Downloader;
use anyhow::{ensure, Context, Result};
use flate2::read::GzDecoder;
use std::{
    ffi::CString,
    fs, io,
    os::unix::{ffi::OsStrExt, fs::PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
    sync::Arc,
    time::Duration,
};
use tauri::{AppHandle, Manager, WebviewWindow};

const ENDPOINTS: [&str; 2] = [
    "https://gitee.com/jiaowenjun/kxzd-dataset-viewer/raw/native-migration/native.json",
    "https://raw.githubusercontent.com/jiaowenjun/kxzd-dataset-viewer/native-migration/native.json",
];
const TARGET: &str = "darwin-aarch64-native";
const APP: &str = "KangxiDictionary.app";

pub struct Source {
    pub downloader: Arc<Downloader>,
    pub origin: String,
}

fn compatible(version: &str) -> bool {
    let mut parts = version.trim().split('.');
    let Some(major) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    let Some(minor) = parts.next().and_then(|s| s.parse::<u32>().ok()) else {
        return false;
    };
    (major, minor) >= (27, 2)
        && parts.next().is_none_or(|s| s.parse::<u32>().is_ok())
        && parts.next().is_none()
}

pub fn supported() -> bool {
    cfg!(target_arch = "aarch64")
        && Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .is_ok_and(|out| {
                out.status.success() && compatible(&String::from_utf8_lossy(&out.stdout))
            })
}

pub async fn upgrade(handle: AppHandle) {
    if !supported() {
        return;
    }
    let state = handle.state::<UpdateState>();
    // 与启动自检和普通更新互斥。保留用户先前选择「稍后」的 Tauri 包。
    let Ok(_guard) = state.pending.try_lock() else {
        dialog_info(&handle, "应用更新正在处理，请稍候。");
        return;
    };
    let Some(window) = handle.get_webview_window("main") else {
        return;
    };
    let title = window.title().ok();
    let result = prepare_and_install(&handle, &window).await;
    if let Some(title) = title {
        let _ = window.set_title(&title);
    }
    if let Err(error) = result {
        dialog_error(&handle, &format!("未能升级到原生版。\n\n{error:#}"));
    }
}

async fn prepare_and_install(handle: &AppHandle, window: &WebviewWindow) -> Result<()> {
    let _ = window.set_title("康熙字典 · 正在检查原生版…");
    let updater = updater_builder(handle, "KXZD_NATIVE_UPDATER_URL", &ENDPOINTS)?
        .target(TARGET)
        .build()?;
    let Some(update) = updater
        .check()
        .await
        .context("原生版更新源暂不可用，请稍后重试")?
    else {
        dialog_info(handle, "暂时没有可升级的 macOS 原生版。");
        return Ok(());
    };
    // 迁移包用 signer sign --app-version 签名。restore_update 强制签名绑定版本。
    let update = updater
        .restore_update(update.raw_json)?
        .context("原生版版本无效")?;
    ensure!(
        update.raw_json["platforms"][TARGET].is_object() && update.download_url.scheme() == "https",
        "需要原生版专用的 HTTPS 更新清单"
    );
    let version = update.version.clone();
    let app = app_path(&tauri::utils::platform::current_exe()?)?;
    let _ = window.set_title("康熙字典 · 正在下载并校验原生版…");
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .context("下载或验签失败")?;
    let staged = tokio::task::spawn_blocking(move || stage(&app, &bytes, &version)).await??;
    let source = handle.state::<Source>();
    let warning = if staged.adhoc {
        "本版使用 ad-hoc 签名，未经 Apple 公证。macOS 可能阻止首次打开。仅在信任来源时按系统提示确认，之后可重新选择本菜单恢复进度。"
    } else {
        "首次打开时请按系统提示确认。"
    };
    if !dialog_ask(
        handle,
        "安装并打开 macOS 原生版？",
        &format!("已验证 v{} 更新包。将并排安装到 {}，保留当前 Tauri 版和已下载的数据。\n\n{}\n\n请在原生版授权原目录以继续阅读。", update.version, staged.installed.display(), warning),
        "安装并打开",
    ).await {
        return Ok(());
    }

    // 用户可以在下载期间继续翻页、改目录，在最终确认后才取快照并锁住数据集操作。
    let _idle = source
        .downloader
        .changing()
        .await
        .context("请先暂停数据集下载或等待更新完成")?;
    let progress = saved_progress(window, &source.origin).await?;
    let root = source.downloader.migration_dir().map(|dir| {
        let absolute = crate::server::absolute(dir);
        absolute.canonicalize().unwrap_or(absolute)
    });
    if let Some(root) = &root {
        ensure!(
            !root.starts_with(&staged.installed),
            "请先将数据集移到应用包以外，再选择新目录"
        );
        ensure!(
            root.join("data/catalog.json").is_file()
                || !root.join("manifest.json").is_file()
                || !root.join("catalog").is_dir(),
            "原生版无法读取组装后的站点。请先选择包含 data/catalog.json 的数据集目录"
        );
    }
    let handoff = handoff(root.as_deref(), progress)?;
    let _ = window.set_title("康熙字典 · 正在切换到原生版…");
    tokio::task::spawn_blocking(move || staged.install(|path| launch(path, &handoff))).await??;
    Ok(())
}

struct Progress {
    page: Option<u32>,
    zoom: Option<String>,
}

fn handoff(root: Option<&Path>, progress: Progress) -> Result<String> {
    let path = root
        .map(|dir| dir.to_str().context("原数据集目录无法编码"))
        .transpose()?;
    Ok(serde_json::to_string(&serde_json::json!({
        "schema": 1, "datasetDir": path, "page": progress.page, "zoom": progress.zoom,
    }))?)
}

async fn saved_progress(window: &WebviewWindow, origin: &str) -> Result<Progress> {
    // 用当前窗口的源读取 localStorage，不猜端口，也不把目录或授权交给网页。
    let script = format!(
        "location.origin === {} ? [localStorage.getItem('kangxi-dataset-page'), \
         localStorage.getItem('kangxi-dataset-scan-zoom')] : []",
        serde_json::to_string(origin)?
    );
    let (send, mut receive) = tokio::sync::mpsc::channel(1);
    window.eval_with_callback(script, move |value| {
        let _ = send.try_send(value);
    })?;
    let value = tokio::time::timeout(Duration::from_secs(5), receive.recv())
        .await?
        .context("无法读取当前窗口的阅读进度")?;
    decode_progress(&value)
}

fn decode_progress(value: &str) -> Result<Progress> {
    let [saved, zoom]: [Option<String>; 2] =
        serde_json::from_str(value).context("无法读取阅读进度，请回到康熙字典阅读器后重试")?;
    let page = saved
        .and_then(|s| s.parse().ok())
        .filter(|n| (310..=99999).contains(n));
    Ok(Progress {
        page,
        zoom: zoom.filter(|s| s.len() <= 32),
    })
}

fn app_path(executable: &Path) -> Result<PathBuf> {
    let root = executable.ancestors().nth(3).context("请先安装应用")?;
    ensure!(
        root.extension().is_some_and(|ext| ext == "app")
            && executable.parent() == Some(root.join("Contents/MacOS").as_path()),
        "请从已安装的康熙字典.app 运行升级"
    );
    Ok(root.to_owned())
}

fn verify_info(info: &plist::Dictionary, version: &str) -> Result<()> {
    ensure!(
        info.get("KXZDTauriMigration")
            .and_then(plist::Value::as_unsigned_integer)
            == Some(1),
        "原生版未声明支持阅读进度迁移"
    );
    for (key, expected) in [
        ("CFBundleIdentifier", "com.jwj.KangxiDictionary"),
        ("CFBundleExecutable", "KangxiDictionary"),
        ("CFBundleShortVersionString", version),
        ("LSMinimumSystemVersion", "27.2"),
    ] {
        ensure!(
            info.get(key).and_then(plist::Value::as_string) == Some(expected),
            "原生版应用信息不匹配（{key}）"
        );
    }
    Ok(())
}

struct Staged {
    directory: tempfile::TempDir,
    installed: PathBuf,
    adhoc: bool,
    cdhash: String,
}

fn check_signature(bundle: &Path) -> Result<(String, bool)> {
    ensure!(bundle.symlink_metadata()?.is_dir(), "原生版更新包结构异常");
    ensure!(
        Command::new("/usr/bin/codesign")
            .args(["--verify", "--deep", "--strict", "--all-architectures"])
            .arg(bundle)
            .status()?
            .success(),
        "原生版代码签名无效"
    );
    let report = Command::new("/usr/bin/codesign")
        .args(["-dvvv", "--arch", "arm64"])
        .arg(bundle)
        .output()?;
    ensure!(report.status.success(), "无法读取原生版签名");
    let lines = std::str::from_utf8(&report.stderr)?;
    let hash = lines
        .lines()
        .find_map(|s| s.strip_prefix("CandidateCDHashFull sha256="))
        .filter(|s| s.len() == 64 && s.bytes().all(|c| c.is_ascii_hexdigit()))
        .context("无法识别原生版代码摘要")?;
    Ok((
        hash.to_owned(),
        lines.lines().any(|s| s == "Signature=adhoc"),
    ))
}

fn stage(tauri: &Path, bytes: &[u8], version: &str) -> Result<Staged> {
    let parent = tauri.parent().context("找不到应用目录")?;
    let directory = tempfile::Builder::new()
        .prefix(".kxzd-")
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(parent)
        .context("请先将 Tauri 版移到可写的「应用程序」目录")?;
    tar::Archive::new(GzDecoder::new(bytes)).unpack(directory.path())?;
    let bundle = directory.path().join(APP);
    let (cdhash, adhoc) = check_signature(&bundle)?;
    let info = plist::Value::from_file(bundle.join("Contents/Info.plist"))?;
    let info = info.as_dictionary().context("缺少原生版应用信息")?;
    verify_info(info, version)?;
    let declared = info
        .get("KXZDDistribution")
        .and_then(plist::Value::as_string);
    ensure!(
        adhoc == (declared == Some("adhoc")),
        "原生版分发类型与签名不符"
    );
    if !adhoc {
        ensure!(
            Command::new("/usr/sbin/spctl")
                .args(["--assess", "--type", "execute"])
                .arg(&bundle)
                .status()?
                .success(),
            "原生版未通过 macOS 安全检查"
        );
    }
    // reqwest 下载不会像浏览器那样添加隔离属性。让 LaunchServices 执行系统的首次打开检查。
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)?
        .as_secs();
    ensure!(
        Command::new("/usr/bin/xattr")
            .args([
                "-w",
                "com.apple.quarantine",
                &format!("0083;{now:x};KangxiDictionary;")
            ])
            .arg(&bundle)
            .status()?
            .success(),
        "无法标记网络下载的应用，已停止安装"
    );
    Ok(Staged {
        installed: parent.join(APP),
        directory,
        adhoc,
        cdhash,
    })
}

// 原子地新增原生版，绝不覆盖同名应用。用户在系统设置确认后，可以重试同一份安装。
fn place(staged: &Path, installed: &Path) -> io::Result<()> {
    let a = CString::new(staged.as_os_str().as_bytes())?;
    let b = CString::new(installed.as_os_str().as_bytes())?;
    // SAFETY: 两个路径由本次调用持有，以 NUL 结尾且不含内嵌 NUL。
    if unsafe { libc::renamex_np(a.as_ptr(), b.as_ptr(), libc::RENAME_EXCL) } == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

impl Staged {
    fn install(self, open: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
        if let Err(error) = place(&self.directory.path().join(APP), &self.installed) {
            if error.kind() != io::ErrorKind::AlreadyExists {
                return Err(error).context("无法在 Tauri 版旁安装原生版");
            }
        }
        let (hash, adhoc) =
            check_signature(&self.installed).context("原生版校验失败，未覆盖已有应用")?;
        ensure!(hash == self.cdhash && adhoc == self.adhoc,
             "已有不同版本的 KangxiDictionary.app，未覆盖。请直接打开已安装的原生版，或先将它移到其他位置");
        open(&self.installed)
    }
}

fn launch(path: &Path, handoff: &str) -> Result<()> {
    let status = Command::new("/usr/bin/open")
        .args(["-n", "--env"])
        .arg(format!("KXZD_TAURI_MIGRATION={handoff}"))
        .arg(path)
        .status()?;
    ensure!(status.success(), "macOS 没有打开原生版。Tauri 版仍可使用。确认来源可信并完成系统授权后，请再选一次「升级到 macOS 原生版…」以恢复进度。");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn system_version_is_numeric_and_unknown_versions_stay_on_tauri() {
        for version in ["13.3", "26.9", "27.1.99", "27", "27.2beta", "27.2.0.1", ""] {
            assert!(!compatible(version), "{version}");
        }
        for version in ["27.2\n", "27.2.1", "27.10", "28.0"] {
            assert!(compatible(version), "{version}");
        }
    }

    #[test]
    fn migration_has_no_ordinary_update_target() {
        assert_ne!(Some(TARGET), tauri_plugin_updater::target().as_deref());
        for endpoint in ENDPOINTS {
            assert!(endpoint.starts_with("https://"));
            assert!(!super::super::UPDATER_ENDPOINTS.contains(&endpoint));
        }
        assert_eq!(
            app_path(Path::new("/Applications/康熙字典.app/Contents/MacOS/kxzd")).unwrap(),
            Path::new("/Applications/康熙字典.app")
        );
        assert!(app_path(Path::new("/tmp/target/debug/kxzd")).is_err());
    }

    #[test]
    fn webview_progress_and_directory_survive_the_handoff() -> Result<()> {
        let progress = decode_progress(r#"["794","frame"]"#)?;
        assert_eq!(progress.page, Some(794));
        assert_eq!(decode_progress("[null,null]")?.page, None);
        for value in ["309", "-1", "1.5", "100000"] {
            assert_eq!(decode_progress(&format!(r#"["{value}",null]"#))?.page, None);
        }
        for value in ["[]", "null", "", "{}", "[true]"] {
            assert!(decode_progress(value).is_err());
        }
        let dir = Path::new("/Volumes/旧书 A=1/下载");
        let received: serde_json::Value = serde_json::from_str(&handoff(Some(dir), progress)?)?;
        assert_eq!(
            received,
            serde_json::json!({"schema":1,"datasetDir":dir,"page":794,"zoom":"frame"})
        );
        Ok(())
    }

    #[test]
    fn only_matching_native_builds_accept_migration() {
        let mut info = plist::Dictionary::new();
        info.insert(
            "CFBundleIdentifier".into(),
            "com.jwj.KangxiDictionary".into(),
        );
        info.insert("CFBundleExecutable".into(), "KangxiDictionary".into());
        info.insert("CFBundleShortVersionString".into(), "1.0.0".into());
        info.insert("LSMinimumSystemVersion".into(), "27.2".into());
        info.insert("KXZDTauriMigration".into(), 1i64.into());
        verify_info(&info, "1.0.0").unwrap();
        assert!(verify_info(&info, "2.0.0").is_err());
        for field in info.keys() {
            let mut other = info.clone();
            other.insert(field.clone(), "unexpected".into());
            assert!(verify_info(&other, "1.0.0").is_err(), "{field}");
        }
    }

    #[test]
    fn side_by_side_never_overwrites_a_file_directory_or_link() -> Result<()> {
        let home = tempfile::tempdir()?;
        let tauri = home.path().join("康熙字典.app");
        let staged = home.path().join("staged.app");
        let dest = home.path().join(APP);
        fs::create_dir(&tauri)?;
        fs::write(tauri.join("old"), "original")?;
        fs::create_dir(&staged)?;
        fs::write(staged.join("new"), "native")?;
        fs::write(&dest, "other")?;
        assert!(place(&staged, &dest).is_err());
        assert_eq!(fs::read(&dest)?, b"other");
        fs::remove_file(&dest)?;
        std::os::unix::fs::symlink(&tauri, &dest)?;
        assert!(place(&staged, &dest).is_err());
        fs::remove_file(&dest)?;
        fs::create_dir(&dest)?;
        assert!(place(&staged, &dest).is_err());
        fs::remove_dir(&dest)?;
        place(&staged, &dest)?;
        assert_eq!(fs::read(dest.join("new"))?, b"native");
        assert_eq!(fs::read(tauri.join("old"))?, b"original");
        Ok(())
    }
}
