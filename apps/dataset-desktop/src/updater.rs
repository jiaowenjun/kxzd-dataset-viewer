//! 应用自身的自动更新（tauri-plugin-updater），与数据集更新（download.rs，
//! 换的是 ModelScope 数据文件）互不影响：这里只替换桌面程序和内嵌的查看器
//! 资源，不碰用户选择的数据集目录、下载记录和数据文件。
//!
//! 更新清单默认 Gitee 国内源优先、GitHub Releases 回退。后台下载并校验
//! minisign 签名后才提示重启更新，用户确认后安装并重启应用。

use anyhow::Result;
use std::{fs, io, path::PathBuf, sync::Arc, time::Duration};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[cfg(target_os = "macos")]
pub mod native;

struct DownloadedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

/// 启动检查和手动检查共用一个更新任务；暂缓重启时保留本次运行已下载的包。
pub struct UpdateState {
    pending: Mutex<Option<Arc<DownloadedUpdate>>>,
    config_dir: PathBuf,
}

impl UpdateState {
    pub fn new(config_dir: PathBuf) -> Self {
        Self {
            pending: Mutex::default(),
            config_dir,
        }
    }

    fn install_target(&self) -> PathBuf {
        self.config_dir.join("pending-app-update")
    }

    fn record_install_target(&self, version: &str) -> io::Result<()> {
        fs::create_dir_all(&self.config_dir)?;
        fs::write(self.install_target(), version)
    }

    // 只核对安装后的第一次启动。若安装被取消或回滚，也要丢弃旧记录。
    fn take_update_notice(&self, running_version: &str) -> io::Result<Option<String>> {
        let path = self.install_target();
        let target = match fs::read(&path) {
            Ok(target) => target,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(error) => return Err(error),
        };
        fs::remove_file(path)?;
        Ok((target == running_version.as_bytes())
            .then(|| format!("已更新到最新版 v{running_version}")))
    }
}

/// 更新 manifest 默认端点（按序回退）：Gitee 国内源优先——主要用户群在
/// 大陆，GitHub 直连常不可达；数据源 = 仓库 app-latest 分支的 latest.json
/// （发布脚本把下载直链改写成 Gitee 发行版后以孤儿提交推送到该分支，raw
/// 直链稳定无版本号，弥补 Gitee 没有 latest/download 别名的缺口）。
/// GitHub Releases latest-download 重定向作海外/故障回退（仓库公开，免
/// 鉴权）。KXZD_UPDATER_URL 可覆盖为单端点（本地联调；release 构建仅接受
/// https，http 需在 tauri.conf 开 dangerousInsecureTransportProtocol）。
const UPDATER_ENDPOINTS: [&str; 2] = [
    "https://gitee.com/jiaowenjun/kxzd-dataset-viewer/raw/app-latest/latest.json",
    "https://github.com/jiaowenjun/kxzd-dataset-viewer/releases/latest/download/latest.json",
];

fn env_or(name: &str, default: &str) -> String {
    std::env::var(name)
        .ok()
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| default.to_string())
}

/// 主窗口创建后提示本次更新结果，再按原计划静默自检。
pub fn on_startup(window: &WebviewWindow) {
    let handle = window.app_handle().clone();
    let version = handle.package_info().version.to_string();
    match handle.state::<UpdateState>().take_update_notice(&version) {
        Ok(Some(message)) => handle
            .dialog()
            .message(message)
            .parent(window)
            .title("更新成功")
            .buttons(MessageDialogButtons::OkCustom("确定".into()))
            .show(|_| {}),
        Ok(None) => {}
        Err(error) => tracing::warn!("读取应用更新记录失败: {error}"),
    }

    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        check_update(handle, false).await;
    });
}

/// 构建更新器：默认端点 UPDATER_ENDPOINTS 按序回退（Gitee 优先、GitHub
/// 兜底——单端点超时或请求失败自动试下一个），KXZD_UPDATER_URL 可覆盖为
/// 单端点（本地联调）。
fn build_updater(handle: &AppHandle) -> Result<tauri_plugin_updater::Updater> {
    Ok(updater_builder(handle, "KXZD_UPDATER_URL", &UPDATER_ENDPOINTS)?.build()?)
}

fn updater_builder(
    handle: &AppHandle,
    variable: &str,
    defaults: &[&str],
) -> Result<tauri_plugin_updater::UpdaterBuilder> {
    let override_url = env_or(variable, "");
    let endpoints: Vec<tauri::Url> = if override_url.is_empty() {
        defaults
            .iter()
            .map(|url| url.parse::<tauri::Url>())
            .collect::<Result<Vec<_>, _>>()?
    } else {
        vec![override_url.parse::<tauri::Url>()?]
    };
    // 与数据集下载一致，限制连接及读取停滞时间，避免后台任务一直占用更新入口。
    Ok(handle
        .updater_builder()
        .endpoints(endpoints)?
        .configure_client(|client| {
            client
                .connect_timeout(Duration::from_secs(30))
                .read_timeout(Duration::from_secs(30))
        }))
}

/// 检查并后台下载更新，校验完成后经确认安装。manual=true 为菜单手动触发
/// （无更新/检查或下载失败均弹窗告知）；启动自检静默失败。
pub async fn check_update(handle: AppHandle, manual: bool) {
    let state = handle.state::<UpdateState>();
    let Ok(mut pending) = state.pending.try_lock() else {
        if manual {
            dialog_info(&handle, "应用更新正在处理，请稍候。");
        }
        return;
    };
    if pending.is_none() {
        *pending = download_update(&handle, manual).await.map(Arc::new);
    } else if !manual {
        // 手动检查可能已经下载完成并选择稍后，启动自检无需再次提示。
        return;
    }
    let Some(package) = pending.as_ref().cloned() else {
        return;
    };
    let version = package.update.version.clone();
    let go = dialog_ask(
        &handle,
        "应用更新已就绪",
        &format!("v{version} 已下载并通过校验。\n\n是否立即安装更新并重启应用？"),
        "立即重启更新",
    )
    .await;
    if !go {
        return;
    }

    tracing::info!("开始安装更新 v{version}");
    // Windows 安装器会直接退出当前进程，必须在 install 前记录目标版本。
    if let Err(error) = state.record_install_target(&version) {
        tracing::warn!("记录应用更新版本失败: {error}");
    }
    let result = tokio::task::spawn_blocking(move || package.update.install(&package.bytes))
        .await
        .map_err(anyhow::Error::from)
        .and_then(|result| result.map_err(Into::into));
    if let Err(error) = result {
        if let Err(error) = fs::remove_file(state.install_target()) {
            if error.kind() != io::ErrorKind::NotFound {
                tracing::warn!("清除应用更新记录失败: {error}");
            }
        }
        tracing::error!("更新安装失败: {error}");
        dialog_error(&handle, &format!("更新安装失败：{error}"));
        return;
    }
    // Windows 安装器接管退出及重启；macOS 安装返回后由应用重启。
    tracing::info!("已更新到 v{version}，重启生效");
    handle.restart();
}

async fn download_update(handle: &AppHandle, manual: bool) -> Option<DownloadedUpdate> {
    let updater = match build_updater(handle) {
        Ok(updater) => updater,
        Err(error) => {
            tracing::warn!("更新器初始化失败: {error:#}");
            if manual {
                dialog_error(handle, &format!("更新器初始化失败：{error:#}"));
            }
            return None;
        }
    };
    let update = match updater.check().await {
        Ok(Some(update)) => update,
        Ok(None) => {
            if manual {
                dialog_info(handle, "已是最新版本");
            }
            return None;
        }
        Err(error) => {
            tracing::warn!("检查更新失败: {error}");
            if manual {
                dialog_error(handle, &format!("检查更新失败：{error}"));
            }
            return None;
        }
    };
    tracing::info!("发现新版本 v{}，开始后台下载", update.version);
    match update.download(|_, _| {}, || {}).await {
        Ok(bytes) => {
            tracing::info!("更新包 v{} 已下载并通过签名校验", update.version);
            Some(DownloadedUpdate { update, bytes })
        }
        Err(error) => {
            tracing::warn!("下载或校验更新失败: {error}");
            if manual {
                dialog_error(handle, &format!("下载或校验更新失败：{error}"));
            }
            None
        }
    }
}

// --------------------------------------------------------------------------- //
// 原生对话框（异步等待用户确认）
// --------------------------------------------------------------------------- //

async fn dialog_ask(handle: &AppHandle, title: &str, message: &str, confirm: &str) -> bool {
    let (send, receive) = tokio::sync::oneshot::channel();
    let mut dialog = handle.dialog().message(message);
    if let Some(window) = handle.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    dialog
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            confirm.into(),
            "稍后".into(),
        ))
        .show(move |ok| {
            let _ = send.send(ok);
        });
    receive.await.unwrap_or(false)
}

fn dialog_info(handle: &AppHandle, message: &str) {
    handle.dialog().message(message).show(|_| {});
}

fn dialog_error(handle: &AppHandle, message: &str) {
    handle
        .dialog()
        .message(message)
        .kind(MessageDialogKind::Error)
        .show(|_| {});
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_first_launch_of_the_installed_version_shows_success() -> io::Result<()> {
        let home = tempfile::tempdir()?;
        let config = home.path().join("config");
        let before = UpdateState::new(config.clone());
        assert_eq!(before.take_update_notice("0.2.1")?, None);
        before.record_install_target("0.2.2")?;

        let restarted = UpdateState::new(config);
        assert_eq!(
            restarted.take_update_notice("0.2.2")?.as_deref(),
            Some("已更新到最新版 v0.2.2")
        );
        assert_eq!(restarted.take_update_notice("0.2.2")?, None);
        Ok(())
    }

    #[test]
    fn a_cancelled_install_cannot_trigger_a_later_notice() -> io::Result<()> {
        let home = tempfile::tempdir()?;
        let state = UpdateState::new(home.path().to_owned());
        state.record_install_target("0.2.2")?;
        assert_eq!(state.take_update_notice("0.2.1")?, None);
        assert_eq!(state.take_update_notice("0.2.2")?, None);
        Ok(())
    }

    #[test]
    fn a_corrupt_install_record_is_discarded() -> io::Result<()> {
        let home = tempfile::tempdir()?;
        let state = UpdateState::new(home.path().to_owned());
        fs::write(state.install_target(), [0xff])?;
        assert_eq!(state.take_update_notice("0.2.2")?, None);
        assert!(!state.install_target().exists());
        Ok(())
    }
}
