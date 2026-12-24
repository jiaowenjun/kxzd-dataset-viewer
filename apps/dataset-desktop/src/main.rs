//! 康熙字典 OCR 数据集的桌面查看器（macOS、Windows）——Tauri 壳 + 内嵌回环静态服务。
//!
//! 与 weimo-douban/app 同构：启动时在回环端口（固定优先，见
//! `server::PORT_CANDIDATES`）拉起本地静态服务，窗口直接加载
//! `http://127.0.0.1:<端口>/`——前后端同源，查看器源码零改动、零 Tauri
//! IPC。查看器的构建产物编译期内嵌；清单、标注、扫描图和字体从用户选定的
//! 数据集目录读取（菜单 ⌘O／Ctrl+O、把文件夹拖进窗口、启动参数），上次
//! 打开的目录记在应用配置目录（macOS 是 `~/Library/Application Support/
//! ink.weimo.kxzd-dataset/`，Windows 是 `%APPDATA%\ink.weimo.kxzd-dataset\`）。
//!
//! 窗口打开 Web 营销首页，阅读资源优先来自本地数据集，缺少的资源从固定线上数据版本读取。
//! 数据集下载由原生应用菜单提供。关窗即退出，数据集本身不随 App 打包。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod download;
mod server;
mod settings;
mod site;

use anyhow::{Context, Result};
#[cfg(not(test))]
use rust_embed::RustEmbed;
use server::{Assets, BoxFuture, Server, Snapshot};
use std::{
    borrow::Cow,
    path::{Path, PathBuf},
    sync::Arc,
};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, DragDropEvent, Manager, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// 查看器的构建产物：`pnpm viewer` 把 apps/dataset-viewer 构建到
/// dist-viewer/，编译期进二进制。测试不依赖这份产物。
#[cfg_attr(not(test), derive(RustEmbed))]
#[cfg_attr(not(test), folder = "dist-viewer")]
struct Viewer;

#[cfg(not(test))]
impl Assets for Viewer {
    fn get(&self, path: &str) -> Option<Cow<'_, [u8]>> {
        Viewer::get(path).map(|file| file.data)
    }
}

#[cfg(test)]
impl Assets for Viewer {
    fn get(&self, _path: &str) -> Option<Cow<'_, [u8]>> {
        None
    }
}

struct App {
    server: Arc<Server>,
}

fn main() {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "kxzd_dataset_desktop=info".into()),
        )
        .init();
    tracing::info!("康熙字典数据集查看器 v{} 启动", env!("CARGO_PKG_VERSION"));

    if std::env::args().nth(1).as_deref() == Some("--download-ui") {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        if let Err(error) = runtime.block_on(download_ui()) {
            tracing::error!("{error:#}");
            std::process::exit(1);
        }
        return;
    }

    tauri::Builder::default()
        // 单实例：再次启动聚焦既有窗口，带了数据集目录参数时切换过去
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            // 参数含开头的可执行文件路径；相对路径按第二个实例的工作目录补全
            let dataset = site::dataset_argument(args.into_iter().skip(1))
                .map(|path| PathBuf::from(&cwd).join(path));
            if dataset.is_some() {
                choose(app, dataset);
            }
            show_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open-dataset" => pick_dataset(app),
            "reveal-dataset" => reveal_dataset(app),
            "download-dataset" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ =
                        window.eval("window.dispatchEvent(new Event('kxzd-download-datasets'))");
                }
            }
            "check-dataset" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.eval("window.dispatchEvent(new Event('kxzd-check-dataset'))");
                }
            }
            "reload" => reload(app),
            #[cfg(not(target_os = "macos"))]
            "about" => show_about(app),
            _ => {}
        })
        // 把数据集文件夹拖进窗口
        .on_window_event(|window, event| {
            if let WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) = event {
                // 只认拖进来的是单个文件夹
                if let [path] = paths.as_slice() {
                    choose(window.app_handle(), Some(path.clone()));
                }
            }
        })
        .setup(|app| {
            let handle = app.handle().clone();
            // 联调用：KXZD_CONFIG_DIR 把配置目录（记住的目录、下载的记录）和下载的默认位置一并指到别处
            let (config_dir, data_dir) = match std::env::var_os("KXZD_CONFIG_DIR") {
                Some(dir) => {
                    let dir = PathBuf::from(dir);
                    (dir.clone(), dir)
                }
                None => (
                    handle
                        .path()
                        .app_config_dir()
                        .context("获取应用配置目录失败")?,
                    handle
                        .path()
                        .app_local_data_dir()
                        .context("获取应用数据目录失败")?,
                ),
            };

            // 数据集目录：启动参数 > 环境变量 KXZD_DATASET_DIR（联调用）> 上次打开的目录
            let from_env = std::env::var_os("KXZD_DATASET_DIR").map(PathBuf::from);
            let dataset = site::dataset_argument(std::env::args().skip(1)).or(from_env);
            let dataset = dataset.or(settings::load(&config_dir).dataset_dir);

            let preferred = std::env::var("KXZD_PORT")
                .ok()
                .and_then(|port| port.parse().ok());
            let listener = tauri::async_runtime::block_on(server::bind(preferred))
                .context("绑定回环端口失败")?;
            let port = listener.local_addr()?.port();
            let pick_handle = handle.clone();
            let pick = Arc::new(move || pick_folder(&pick_handle));

            // 下载的数据集默认放在应用的数据目录下：macOS 是 ~/Library/Application Support/<bundle id>/，
            // Windows 是 %LOCALAPPDATA%\<bundle id>\（不跟着漫游配置走）
            let manifest = download::Manifest::load()?;
            let default_dir = std::env::var_os("KXZD_DOWNLOAD_DIR")
                .map(PathBuf::from)
                .unwrap_or_else(|| data_dir.join("modelscope").join(&manifest.revision[..8]));
            let downloader = Arc::new(
                download::Downloader::new(manifest, config_dir.clone(), default_dir)
                    .context("建不出 HTTP 客户端")?,
            );
            let server = Arc::new(
                Server::new(port, dataset, Arc::new(Viewer), downloader.clone(), pick)
                    .with_corrections(config_dir.join("corrections.json"))?,
            );

            let (menu, reveal) = build_menu(&handle)?;
            app.set_menu(menu)?;
            reveal.set_enabled(server.usable_dataset().is_some())?;
            server.set_listener({
                let reveal = reveal.clone();
                move |snapshot| {
                    let settings = settings::Settings {
                        dataset_dir: snapshot.dataset_dir.as_deref().map(PathBuf::from),
                    };
                    if let Err(error) = settings::save(&config_dir, &settings) {
                        tracing::warn!("记住数据集目录失败: {error}");
                    }
                    if let Err(error) = reveal.set_enabled(true) {
                        tracing::warn!("刷新菜单失败: {error}");
                    }
                }
            });
            // 当前无数据源或正使用目标下载目录时，下载完成后选中本地目录并保存设置。
            downloader.set_on_complete({
                let server = server.clone();
                move |dir| {
                    if server
                        .usable_dataset()
                        .as_deref()
                        .is_none_or(|current| current == dir)
                    {
                        server.select(Some(dir.to_path_buf()));
                    }
                }
            });
            // 上次没下完的（不是自己暂停的）接着下
            tauri::async_runtime::spawn(async move { downloader.resume_on_launch().await });
            tracing::info!("本地服务就绪: {}", server.url());

            // 监听套接字已经绑定，窗口此刻发出的连接先排在 backlog 里
            let router = server.router();
            let serve_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = axum::serve(listener, router).await {
                    tracing::error!("本地服务退出: {error:#}");
                    serve_handle.exit(1);
                }
            });

            create_main_window(&handle, &server.url())?;
            app.manage(App { server });
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("运行康熙字典数据集查看器失败");
}

fn create_main_window(handle: &AppHandle, url: &str) -> tauri::Result<()> {
    let url: tauri::Url = url.parse().expect("窗口地址构造失败");
    let window = WebviewWindowBuilder::new(handle, "main", WebviewUrl::External(url))
        .title("康熙字典 · 数据集")
        .inner_size(1280.0, 860.0)
        .min_inner_size(720.0, 480.0)
        .center()
        .build()?;
    tracing::info!("主窗口已创建: {:?}", window.inner_size()?);
    Ok(())
}

/// 原生菜单：标准编辑项、数据集目录操作、下载和更新入口。
/// macOS 按惯例带 application menu（应用、文件、编辑、显示、窗口）；Windows 没有
/// 这一层，「退出」并入文件、「关于」放进帮助，最小化与关闭交给标题栏。
fn build_menu(handle: &AppHandle) -> Result<(Menu<tauri::Wry>, MenuItem<tauri::Wry>)> {
    let name = handle.package_info().name.clone();
    let open = MenuItem::with_id(
        handle,
        "open-dataset",
        "打开数据集目录…",
        true,
        Some("CmdOrCtrl+O"),
    )?;
    let reveal = MenuItem::with_id(
        handle,
        "reveal-dataset",
        reveal_label(),
        false,
        None::<&str>,
    )?;
    let download = MenuItem::with_id(
        handle,
        "download-dataset",
        "下载数据集…",
        true,
        None::<&str>,
    )?;
    let check = MenuItem::with_id(
        handle,
        "check-dataset",
        "检查数据集更新…",
        true,
        None::<&str>,
    )?;
    let reload = MenuItem::with_id(handle, "reload", "重新载入", true, Some("CmdOrCtrl+R"))?;
    let edit = Submenu::with_items(
        handle,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(handle, Some("撤销"))?,
            &PredefinedMenuItem::redo(handle, Some("重做"))?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::cut(handle, Some("剪切"))?,
            // 两个平台的系统用词不同：macOS 叫「拷贝」，Windows 叫「复制」
            &PredefinedMenuItem::copy(
                handle,
                Some(if cfg!(target_os = "macos") {
                    "拷贝"
                } else {
                    "复制"
                }),
            )?,
            &PredefinedMenuItem::paste(handle, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(handle, Some("全选"))?,
        ],
    )?;
    let view = Submenu::with_items(
        handle,
        "显示",
        true,
        &[
            &reload,
            &PredefinedMenuItem::fullscreen(handle, Some("进入全屏"))?,
        ],
    )?;

    #[cfg(target_os = "macos")]
    let menu = Menu::with_items(
        handle,
        &[
            &Submenu::with_items(
                handle,
                name.clone(),
                true,
                &[
                    &PredefinedMenuItem::about(handle, Some("关于康熙字典"), None)?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::services(handle, Some("服务"))?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::hide(handle, Some(&format!("隐藏{name}")))?,
                    &PredefinedMenuItem::hide_others(handle, Some("隐藏其他"))?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::quit(handle, Some(&format!("退出{name}")))?,
                ],
            )?,
            &Submenu::with_items(
                handle,
                "文件",
                true,
                &[
                    &open,
                    &reveal,
                    &PredefinedMenuItem::separator(handle)?,
                    &download,
                    &check,
                ],
            )?,
            &edit,
            &view,
            &Submenu::with_items(
                handle,
                "窗口",
                true,
                &[
                    &PredefinedMenuItem::minimize(handle, Some("最小化"))?,
                    &PredefinedMenuItem::maximize(handle, Some("缩放"))?,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::close_window(handle, Some("关闭窗口"))?,
                ],
            )?,
        ],
    )?;

    #[cfg(not(target_os = "macos"))]
    let menu = Menu::with_items(
        handle,
        &[
            &Submenu::with_items(
                handle,
                "文件",
                true,
                &[
                    &open,
                    &reveal,
                    &PredefinedMenuItem::separator(handle)?,
                    &download,
                    &check,
                    &PredefinedMenuItem::separator(handle)?,
                    &PredefinedMenuItem::quit(handle, Some(&format!("退出{name}")))?,
                ],
            )?,
            &edit,
            &view,
            &Submenu::with_items(
                handle,
                "帮助",
                true,
                &[&MenuItem::with_id(
                    handle,
                    "about",
                    format!("关于{name}"),
                    true,
                    None::<&str>,
                )?],
            )?,
        ],
    )?;

    Ok((menu, reveal))
}

/// 菜单项的说法随平台的文件管理器走。
fn reveal_label() -> &'static str {
    if cfg!(target_os = "macos") {
        "在访达中显示数据集目录"
    } else {
        "在资源管理器中显示数据集目录"
    }
}

/// Windows 没有 application menu，「关于」放进帮助菜单，用系统对话框显示。
#[cfg(not(target_os = "macos"))]
fn show_about(app: &AppHandle) {
    app.dialog()
        .message(format!(
            "康熙字典 OCR 数据集离线查看器\n版本 {}",
            app.package_info().version
        ))
        .title("关于康熙字典")
        .kind(MessageDialogKind::Info)
        .show(|_| {});
}

// --------------------------------------------------------------------------- //
// 选择与切换数据集目录
// --------------------------------------------------------------------------- //

/// 弹出系统的目录选择框；用户取消时返回 `None`。
fn pick_folder(handle: &AppHandle) -> BoxFuture<'static, Option<PathBuf>> {
    let (send, receive) = tokio::sync::oneshot::channel();
    handle
        .dialog()
        .file()
        .set_title("选择数据集目录")
        .pick_folder(move |path| {
            let _ = send.send(path.and_then(|path| path.into_path().ok()));
        });
    Box::pin(async move { receive.await.ok().flatten() })
}

/// 菜单「文件 › 打开数据集目录…」。
fn pick_dataset(app: &AppHandle) {
    let server = app.state::<App>().server.clone();
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let snapshot = server.pick().await;
        switched(handle, snapshot);
    });
}

/// 拖进窗口的文件夹、再次启动时带的目录参数。
fn choose(app: &AppHandle, path: Option<PathBuf>) {
    let snapshot = app.state::<App>().server.select(path);
    switched(app.clone(), snapshot);
}

/// 目录换成另一个可用的之后窗口重新载入；被拒绝时说明原因（可用目录不变）。
fn switched(app: AppHandle, snapshot: Snapshot) {
    if let Some(problem) = snapshot.problem {
        tracing::warn!("没有切换数据集目录: {problem}");
        app.dialog()
            .message(problem)
            .title("没有切换数据集目录")
            .kind(MessageDialogKind::Error)
            .show(|_| {});
        return;
    }
    tracing::info!(
        "数据集目录: {}",
        snapshot.dataset_dir.as_deref().unwrap_or_default()
    );
    if let Some(window) = app.get_webview_window("main") {
        let url = app.state::<App>().server.url();
        if let Ok(url) = url.parse() {
            if let Err(error) = window.navigate(url) {
                tracing::warn!("重新载入失败: {error}");
            }
        }
    }
}

/// 在系统的文件管理器里定位数据集目录（只选中不打开）：macOS 用 `open -R`，
/// Windows 用 `explorer /select,<路径>`（opener crate 同款做法）。
fn reveal_command(dataset: &Path) -> std::process::Command {
    #[cfg(target_os = "macos")]
    let command = {
        let mut command = std::process::Command::new("open");
        command.arg("-R").arg(dataset);
        command
    };
    #[cfg(target_os = "windows")]
    let command = {
        let mut command = std::process::Command::new("explorer");
        command.arg(format!("/select,{}", dataset.display()));
        command
    };
    command
}

fn reveal_dataset(app: &AppHandle) {
    let dataset = app.state::<App>().server.usable_dataset();
    let Some(dataset) = dataset else { return };
    // 只选中不打开。explorer 成功时也返回非零退出码，只看有没有启动起来
    if let Err(error) = reveal_command(&dataset).status() {
        tracing::warn!("{}失败: {error}", reveal_label());
    }
}

fn reload(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.eval("location.reload()");
    }
}

fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

/// 独立下载服务共享下载任务和面板，浏览器不能更改写入位置。
async fn download_ui() -> Result<()> {
    let manifest = download::Manifest::load()?;
    let dir = std::env::var_os("KXZD_DOWNLOAD_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from("/Volumes/GujiOCR-Work/kxzd-dataset-viewer/var/modelscope")
                .join(&manifest.revision[..8])
        });
    let port = std::env::var("KXZD_PORT")
        .unwrap_or_else(|_| "8766".into())
        .parse::<u16>()?;
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await?;
    let port = listener.local_addr()?.port();
    let downloader = Arc::new(download::Downloader::new(manifest, dir.clone(), dir)?);
    let server = Arc::new(Server::new(
        port,
        None,
        Arc::new(Viewer),
        downloader.clone(),
        Arc::new(|| Box::pin(async { None })),
    ));
    downloader.resume_on_launch().await;
    tracing::info!("ModelScope 分集下载 http://127.0.0.1:{port}/");
    axum::serve(listener, server.download_router()).await?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;

    // 两个平台各自的分支在各自的平台上验证：Windows 的那一半由 app-windows 工作流在 Windows 上跑
    #[test]
    fn revealing_selects_the_dataset_in_the_platform_file_manager() {
        #[cfg(target_os = "macos")]
        {
            let command = reveal_command(Path::new("/data/site"));
            assert_eq!(command.get_program(), "open");
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                [OsStr::new("-R"), OsStr::new("/data/site")]
            );
        }
        #[cfg(target_os = "windows")]
        {
            let command = reveal_command(Path::new(r"C:\data\site"));
            assert_eq!(command.get_program(), "explorer");
            assert_eq!(
                command.get_args().collect::<Vec<_>>(),
                [OsStr::new(r"/select,C:\data\site")]
            );
        }
    }

    #[test]
    fn menu_wording_names_the_platform_file_manager() {
        #[cfg(target_os = "macos")]
        assert_eq!(reveal_label(), "在访达中显示数据集目录");
        #[cfg(target_os = "windows")]
        assert_eq!(reveal_label(), "在资源管理器中显示数据集目录");
    }
}
