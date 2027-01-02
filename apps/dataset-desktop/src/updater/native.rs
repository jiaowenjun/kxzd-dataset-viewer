//! macOS Tauri 客户端只提供安装说明。用户通过访达安装后，在原生版中重新授权原目录。
use crate::download::Downloader;
use std::{path::Path, process::Command, sync::Arc};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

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

fn supported() -> bool {
    cfg!(target_arch = "aarch64")
        && Command::new("/usr/bin/sw_vers")
            .arg("-productVersion")
            .output()
            .is_ok_and(|out| {
                out.status.success() && compatible(&String::from_utf8_lossy(&out.stdout))
            })
}

fn notice(supported: bool, directory: Option<&Path>) -> String {
    if !supported {
        return "原生版需要 Apple Silicon 和 macOS 27.2 或更高版本。请保留当前 Tauri 版继续使用。"
            .into();
    }
    let mut text = String::from(
        "请从 https://weimo.ink/kxzd-dataset/ 下载 macOS 原生版安装包。退出并卸载当前 Tauri 版后，打开 DMG，将原生版拖入「应用程序」。\n\n只删除应用本身，已下载的数据集将保留。首次打开原生版时，请重新选择原数据集目录。",
    );
    if let Some(path) = directory {
        text.push_str(&format!("\n\n数据集目录\n{}", path.display()));
    }
    text
}

pub fn show_notice(handle: &AppHandle) {
    let Some(window) = handle.get_webview_window("main") else {
        return;
    };
    let root = handle
        .state::<Arc<Downloader>>()
        .migration_dir()
        .map(crate::server::absolute);
    handle
        .dialog()
        .message(notice(supported(), root.as_deref()))
        .parent(&window)
        .title("macOS 原生版安装说明")
        .buttons(MessageDialogButtons::OkCustom("知道了".into()))
        .show(|_| {});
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
    fn supported_mac_shows_download_and_original_folder() {
        let path = Path::new("/Volumes/旧书 A=1/下载");
        let text = notice(true, Some(path));
        assert!(text.contains("https://weimo.ink/kxzd-dataset/"));
        assert!(text.contains("卸载当前 Tauri 版"));
        assert!(text.contains("已下载的数据集将保留"));
        assert!(text.contains(path.to_str().unwrap()));
        assert!(!notice(true, None).contains("数据集目录\n"));
    }

    #[test]
    fn unsupported_mac_keeps_the_current_app() {
        let text = notice(false, None);
        assert!(text.contains("Apple Silicon") && text.contains("macOS 27.2"));
        assert!(text.contains("保留当前 Tauri 版"));
        assert!(!text.contains("卸载"));
    }
}
