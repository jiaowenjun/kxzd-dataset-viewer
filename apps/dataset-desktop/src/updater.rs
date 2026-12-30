//! 应用自身的自动更新（tauri-plugin-updater），与数据集更新（download.rs，
//! 换的是 ModelScope 数据文件）互不影响：这里只替换桌面程序和内嵌的查看器
//! 资源，不碰用户选择的数据集目录、下载记录和数据文件。
//!
//! 更新清单默认 Gitee 国内源优先、GitHub Releases 回退。后台下载并校验
//! minisign 签名后才提示重启更新，用户确认后安装并重启应用。

use anyhow::Result;
use std::{sync::Arc, time::Duration};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

struct DownloadedUpdate {
    update: Update,
    bytes: Vec<u8>,
}

/// 启动检查和手动检查共用一个更新任务；暂缓重启时保留本次运行已下载的包。
#[derive(Default)]
pub struct UpdateState(Mutex<Option<Arc<DownloadedUpdate>>>);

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

/// 启动后静默自检更新（手动检查走「文件 › 检查应用更新…」）。
pub fn spawn_silent_check(handle: AppHandle) {
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_secs(5)).await;
        check_update(handle, false).await;
    });
}

/// 构建更新器：默认端点 UPDATER_ENDPOINTS 按序回退（Gitee 优先、GitHub
/// 兜底——单端点超时或请求失败自动试下一个），KXZD_UPDATER_URL 可覆盖为
/// 单端点（本地联调）。
fn build_updater(handle: &AppHandle) -> Result<tauri_plugin_updater::Updater> {
    let mut builder = handle.updater_builder();
    let override_url = env_or("KXZD_UPDATER_URL", "");
    let endpoints: Vec<tauri::Url> = if override_url.is_empty() {
        UPDATER_ENDPOINTS
            .iter()
            .map(|url| url.parse::<tauri::Url>())
            .collect::<Result<Vec<_>, _>>()?
    } else {
        vec![override_url.parse::<tauri::Url>()?]
    };
    // 与数据集下载一致，限制连接及读取停滞时间，避免后台任务一直占用更新入口。
    builder = builder.endpoints(endpoints)?.configure_client(|client| {
        client
            .connect_timeout(Duration::from_secs(30))
            .read_timeout(Duration::from_secs(30))
    });
    Ok(builder.build()?)
}

/// 检查并后台下载更新，校验完成后经确认安装。manual=true 为菜单手动触发
/// （无更新/检查或下载失败均弹窗告知）；启动自检静默失败。
pub async fn check_update(handle: AppHandle, manual: bool) {
    let state = handle.state::<UpdateState>();
    let Ok(mut pending) = state.0.try_lock() else {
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
    )
    .await;
    if !go {
        return;
    }

    tracing::info!("开始安装更新 v{version}");
    let result = tokio::task::spawn_blocking(move || package.update.install(&package.bytes))
        .await
        .map_err(anyhow::Error::from)
        .and_then(|result| result.map_err(Into::into));
    if let Err(error) = result {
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

async fn dialog_ask(handle: &AppHandle, title: &str, message: &str) -> bool {
    let (send, receive) = tokio::sync::oneshot::channel();
    handle
        .dialog()
        .message(message)
        .title(title)
        .buttons(MessageDialogButtons::OkCancelCustom(
            "立即重启更新".into(),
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
