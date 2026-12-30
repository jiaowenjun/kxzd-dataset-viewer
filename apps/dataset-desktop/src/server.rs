//! 回环静态服务：内嵌查看器与本地优先的数据集资源。
//!
//! 与 weimo-douban/app 的做法一致——窗口直接开 `http://127.0.0.1:<端口>/`，
//! 前后端同源：查看器源码零改动，不依赖 Tauri IPC。查看器的构建产物
//! （dist-viewer）在编译期内嵌，数据集目录里不必装过查看器；清单、标注、
//! 扫描图和字体优先从用户选定或已下载的目录读取，缺失文件从下载清单对应的
//! ModelScope 版本读取。
//!
//! 数据集也可以由 App 自己下载（download.rs）：`/__app/download*` 是它的接口，
//! 下载面板（download-ui.html）由服务端注入共享首页。

use axum::{
    body::{to_bytes, Body},
    extract::{Path, Query, Request, State},
    http::{header, HeaderMap, HeaderValue, Method, StatusCode},
    middleware::Next,
    response::{IntoResponse, Response},
    routing::{any, get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    future::Future,
    path::PathBuf,
    pin::Pin,
    sync::{Arc, RwLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::io::AsyncWriteExt;
use tokio_util::io::ReaderStream;

use crate::download::{reader, Downloader};
use crate::site::{annotation_file, dataset_problem, resolve};

/// 桌面端独有的数据集下载面板，由首页按钮和原生 App 菜单打开。
const DOWNLOAD_UI: &str = include_str!("download-ui.html");
const FONT_CSS: &[u8] = include_bytes!("../../dataset-viewer/scripts/viewer/fonts.css");

/// 桌面特有操作发起请求时带的请求头。跨站页面发不出带自定义头的请求
/// （预检不会被应答），所以别的网页无法替用户弹出目录选择框、下载数据集。
const APP_HEADER: &str = "x-kxzd-app";

/// Web 端唯一的勘误服务。桌面端保持同源路径，由回环服务代理到这里。
const CORRECTIONS_ENDPOINT: &str = "https://weimo.ink/kxzd-dataset/__app/corrections";
const CORRECTIONS_BODY_LIMIT: usize = 64 * 1024;
/// 浏览器搜索诊断一次最多接收这么多事件，响应体也有限，避免本地接口被滥用。
const DIAGNOSTICS_BODY_LIMIT: usize = 64 * 1024;
const DIAGNOSTICS_MAX_EVENTS: usize = 200;
const DIAGNOSTICS_LOG_LIMIT: u64 = 4 * 1024 * 1024;

/// 回环服务端口候选（按序尝试，全部被占才回退随机端口）。
///
/// localStorage 按源隔离且端口属于源：随机端口会让线框勾选、缩放方式
/// 这些设置每次启动都读不回。固定优先端口让源跨启动稳定，被占时按序
/// 回退。KXZD_PORT 可注入自定义
/// 首选（联调、排障用）。
const PORT_CANDIDATES: [u16; 3] = [39312, 39313, 39314];

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// 弹出系统的目录选择框，返回选中的目录；用户取消时返回 `None`。
pub type PickFolder = Arc<dyn Fn() -> BoxFuture<'static, Option<PathBuf>> + Send + Sync>;

/// 查看器的构建产物。
pub trait Assets: Send + Sync {
    fn get(&self, path: &str) -> Option<Cow<'_, [u8]>>;
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    /// 当前选中的数据集目录，尚未选择时为 `None`。
    pub dataset_dir: Option<String>,
    /// 要告知用户的问题：当前目录不可用，或刚选的目录被拒绝。`None` 表示可用。
    pub problem: Option<String>,
}

type DatasetListener = Arc<dyn Fn(&Snapshot) + Send + Sync>;

pub struct Server {
    port: u16,
    assets: Arc<dyn Assets>,
    /// 下载数据集（download.rs）。
    downloader: Arc<Downloader>,
    pick_folder: PickFolder,
    /// 当前选中的数据集目录（启动时可以原样记下一个暂不可用的路径）。
    dataset: RwLock<(Option<PathBuf>, String)>,
    /// 搜索诊断日志路径；未配置时不写文件，只接受请求。
    diagnostics_log: RwLock<Option<PathBuf>>,
    diagnostics_lock: tokio::sync::Mutex<()>,
    /// 勘误记录集中保存在 Web 服务端，桌面端只做代理。
    corrections_client: reqwest::Client,
    corrections_url: reqwest::Url,
    /// 数据集目录更改后的回调，用于保存配置。
    changed: RwLock<Option<DatasetListener>>,
}

/// 相对路径按当前工作目录补全，符号链接原样保留（给人看的还是他选的那个路径）。
pub fn absolute(path: PathBuf) -> PathBuf {
    std::path::absolute(&path).unwrap_or(path)
}

// 每次更改目录都换标识。目录与标识一起加锁，不能把旧标识发给新目录。
fn new_dataset_id() -> String {
    format!("{:032x}", fastrand::u128(..))
}

impl Server {
    pub fn new(
        port: u16,
        dataset: Option<PathBuf>,
        assets: Arc<dyn Assets>,
        downloader: Arc<Downloader>,
        pick_folder: PickFolder,
    ) -> Self {
        let dataset = dataset.map(absolute);
        if let Some(dir) = &dataset {
            downloader.select(dir.clone());
        }
        Self {
            port,
            assets,
            downloader,
            pick_folder,
            dataset: RwLock::new((dataset, new_dataset_id())),
            diagnostics_log: RwLock::new(None),
            diagnostics_lock: tokio::sync::Mutex::new(()),
            corrections_client: reqwest::Client::new(),
            corrections_url: reqwest::Url::parse(CORRECTIONS_ENDPOINT)
                .expect("勘误 API 地址必须是有效 URL"),
            changed: RwLock::new(None),
        }
    }

    pub fn set_listener(&self, listener: impl Fn(&Snapshot) + Send + Sync + 'static) {
        *self.changed.write().expect("监听者锁中毒") = Some(Arc::new(listener));
    }

    pub fn set_diagnostics_log(&self, path: PathBuf) {
        *self.diagnostics_log.write().expect("诊断日志锁中毒") = Some(path);
    }

    pub fn download_router(self: &Arc<Self>) -> Router {
        Router::new()
      .route("/", get(|| async {
        let html = format!(r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>康熙字典 · ModelScope 分集下载</title></head><body data-download-only>{DOWNLOAD_UI}</body></html>"#);
        respond(html.as_bytes(), "text/html; charset=utf-8")
      }))
      .route("/__app/download", get(download_status))
      .route("/__app/download/start", post(start_download))
      .route("/__app/download/pause", post(pause_download))
      .route("/__app/download/check", post(check_update))
      .route("/__app/download/update", post(apply_update))
      .with_state(self.clone())
    }

    pub fn router(self: &Arc<Self>) -> Router {
        Router::new()
            .route("/", any(serve_index))
            .route("/index.html", any(serve_index))
            .route("/assets/{*path}", any(serve_asset))
            .route("/annotations/{*path}", any(serve_annotation))
            .route("/__app/state", get(serve_state))
            .route("/__app/download", get(download_status))
            .route("/__app/download/start", post(start_download))
            .route("/__app/download/pause", post(pause_download))
            .route("/__app/download/check", post(check_update))
            .route("/__app/download/update", post(apply_update))
            .route("/__app/download/place", post(place_download))
            .route("/__app/diagnostics", post(record_diagnostics))
            .route(
                "/__app/corrections",
                get(proxy_corrections_get).post(proxy_corrections_post),
            )
            .route("/{*path}", any(serve_file))
            .layer(axum::middleware::from_fn(log_requests))
            .with_state(self.clone())
    }

    fn source(&self) -> (Option<PathBuf>, String) {
        let (root, id) = self.dataset.read().expect("数据集锁中毒").clone();
        let usable = root
            .filter(|path| dataset_problem(Some(path)).is_none())
            .or_else(|| self.downloader.available_dir());
        let id = if usable.is_some() {
            id
        } else {
            self.downloader.remote_revision_id()
        };
        (usable, id)
    }

    pub fn snapshot(&self) -> Snapshot {
        let dataset = self.dataset.read().expect("数据集锁中毒").0.clone();
        let problem = dataset_problem(dataset.as_deref());
        Snapshot {
            dataset_dir: dataset.as_ref().map(|path| path.display().to_string()),
            problem,
        }
    }

    /// 下载页选中的目录同时作为数据集目录。目录可以尚未下载完成，
    /// 因此这里只记住路径，数据资源仍会回退到线上版本。
    pub fn set_dataset_dir(&self, path: PathBuf) -> Snapshot {
        let path = absolute(path);
        self.downloader.select(path.clone());
        *self.dataset.write().expect("数据集锁中毒") = (Some(path), new_dataset_id());
        let snapshot = self.snapshot();
        let changed = self.changed.read().expect("监听者锁中毒").clone();
        if let Some(changed) = changed {
            changed(&snapshot);
        }
        snapshot
    }

    pub fn url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }
}

pub fn port_candidates(preferred: Option<u16>) -> Vec<u16> {
    let mut candidates = preferred.into_iter().collect::<Vec<_>>();
    candidates.extend(PORT_CANDIDATES);
    // 末位随机兜底：端口 0 由系统分配，实际不会失败
    candidates.push(0);
    candidates
}

pub async fn bind(preferred: Option<u16>) -> std::io::Result<tokio::net::TcpListener> {
    let mut last = None;
    for port in port_candidates(preferred) {
        match tokio::net::TcpListener::bind(("127.0.0.1", port)).await {
            Ok(listener) => return Ok(listener),
            Err(error) => {
                tracing::debug!(port, %error, "回环端口被占，尝试下一候选");
                last = Some(error);
            }
        }
    }
    Err(last.expect("候选列表非空"))
}

/// 与 scripts/viewer/prepare.ts 的 `installViewer` 一致：站点已经按百页
/// 分好 `catalog/` 时，把页目摘要交给查看器，它就不再读整份清单。
pub fn directory_json(manifest: &[u8]) -> Option<String> {
    #[derive(Serialize)]
    struct Info<'a> {
        #[serde(skip_serializing_if = "Option::is_none")]
        version: Option<&'a serde_json::Value>,
        #[serde(rename = "fontFormat", skip_serializing_if = "Option::is_none")]
        font_format: Option<&'a serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        blank: Option<&'a serde_json::Value>,
        #[serde(skip_serializing_if = "Option::is_none")]
        unannotated: Option<&'a serde_json::Value>,
        pages: Vec<u64>,
    }
    let manifest: serde_json::Value = serde_json::from_slice(manifest).ok()?;
    let pages = manifest.get("pages")?.as_array()?;
    let info = Info {
        version: manifest.get("version"),
        font_format: manifest.get("fontFormat"),
        blank: manifest.get("blank"),
        unannotated: manifest.get("unannotated"),
        pages: pages
            .iter()
            .map(|entry| entry.get("page")?.as_u64())
            .collect::<Option<_>>()?,
    };
    let json = serde_json::to_string(&info).ok()?;
    Some(json.replace('<', "\\u003c"))
}

/// 首页由共享查看器渲染。桌面功能标记和下载面板仅由 App 服务注入。
async fn serve_index(State(server): State<Arc<Server>>) -> Response {
    let Some(index) = server.assets.get("index.html") else {
        tracing::error!("查看器构建产物里没有 index.html");
        return (StatusCode::INTERNAL_SERVER_ERROR, "查看器构建产物不完整").into_response();
    };
    let (_, id) = server.source();
    let scope = format!(r#"window.__KXZD_DATASET__="{id}";"#);
    let index = String::from_utf8_lossy(&index).replacen(
        "</head>",
        &format!("<script>window.__KXZD_DESKTOP__=true;{scope}</script></head>"),
        1,
    );
    let directory = if let Some(root) = server.source().0 {
        directory_script(&root).await
    } else {
        None
    };
    let html = with_directory_script(index, directory);
    respond(
        html.replacen("</body>", &format!("{DOWNLOAD_UI}</body>"), 1)
            .as_bytes(),
        "text/html; charset=utf-8",
    )
}

fn with_directory_script(index: String, script: Option<String>) -> String {
    match script {
        Some(script) => index.replacen("</head>", &format!("{script}</head>"), 1),
        None => index,
    }
}

/// 数据集目录带 `catalog/`（组装好的站点）时读它的清单，给出页目摘要脚本。
async fn directory_script(root: &std::path::Path) -> Option<String> {
    if !root.join("catalog").is_dir() {
        return None;
    }
    let manifest = tokio::fs::read(root.join("manifest.json")).await.ok()?;
    directory_json(&manifest).map(directory_script_html)
}

fn directory_script_html(json: String) -> String {
    format!("<script type=\"application/json\" id=\"dataset-directory\">{json}</script>")
}

/// 查看器自己的脚本和样式来自内嵌的构建产物，数据集目录里的同名文件不参与。
async fn serve_asset(State(server): State<Arc<Server>>, Path(path): Path<String>) -> Response {
    if resolve(std::path::Path::new(""), &path).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    match server.assets.get(&format!("assets/{path}")) {
        Some(bytes) => respond(
            &bytes,
            mime_guess::from_path(&path)
                .first_or_octet_stream()
                .as_ref(),
        ),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[derive(Deserialize)]
struct ResourceKey {
    dataset: Option<String>,
    sha256: Option<String>,
}

/// 标注和数据文件走同一套目录隔离和缓存校验。
async fn serve_annotation(
    state: State<Arc<Server>>,
    Path(path): Path<String>,
    method: Method,
    key: Query<ResourceKey>,
    headers: HeaderMap,
) -> Response {
    if annotation_file(std::path::Path::new(""), &path).is_none() {
        return StatusCode::NOT_FOUND.into_response();
    }
    serve_file(
        state,
        Path(format!("annotations/{path}")),
        method,
        key,
        headers,
    )
    .await
}

async fn serve_file(
    State(server): State<Arc<Server>>,
    Path(path): Path<String>,
    method: Method,
    Query(key): Query<ResourceKey>,
    headers: HeaderMap,
) -> Response {
    if path.starts_with('.') || path.ends_with(".part") {
        return StatusCode::NOT_FOUND.into_response();
    }
    let (dataset, id) = server.source();
    let source_id = if dataset.is_some() { id.as_str() } else { "" };
    let remote_id = server.downloader.remote_revision_id();
    if key.dataset.as_ref().is_some_and(|asked| {
        if dataset.is_some() {
            asked != source_id
        } else {
            asked != &remote_id
        }
    }) {
        return uncached_error(StatusCode::CONFLICT);
    }
    let head = method == Method::HEAD;
    let cache = if method == Method::GET || head {
        cache_policy(&path, &id, &key, &headers)
    } else {
        Cache::None
    };

    if path == "fonts.css" {
        if let Some(root) = dataset.as_ref() {
            if let Some(file) = resolve(root, &path).filter(|file| file.is_file()) {
                return send_file(Some(file), head, Cache::None).await;
            }
        }
        return respond(FONT_CSS, "text/css; charset=utf-8");
    }
    if path.starts_with("__app/reader/") {
        if let Some(root) = dataset.as_ref() {
            let name = &path["__app/reader/".len()..];
            let ready = crate::download::available(root)
                .ok()
                .flatten()
                .unwrap_or_default();
            if !ready.iter().any(|item| item == name) {
                return StatusCode::NOT_FOUND.into_response();
            }
            return send_file(reader::local(root, name), head, Cache::None).await;
        }
        return StatusCode::NOT_FOUND.into_response();
    }
    if path == "data/catalog.json" {
        return collection_catalog(&server, dataset.as_deref(), head).await;
    }

    if let Some(root) = dataset.as_ref() {
        if let Some(file) = resolve(root, &path).filter(|file| file.is_file()) {
            return send_file(Some(file), head, cache).await;
        }
    }

    match server.downloader.remote_file(&path).await {
        Ok(Some(bytes)) => send_remote(
            &path,
            bytes,
            server.downloader.remote_digest(&path),
            head,
            cache,
            &headers,
        ),
        Ok(None) => uncached_error(StatusCode::NOT_FOUND),
        Err(error) => {
            tracing::warn!(%error, path, "在线数据集资源读取失败");
            uncached_error(StatusCode::BAD_GATEWAY)
        }
    }
}

async fn collection_catalog(
    server: &Server,
    root: Option<&std::path::Path>,
    head: bool,
) -> Response {
    let bytes = if let Some(file) = root
        .and_then(|root| resolve(root, "data/catalog.json"))
        .filter(|file| file.is_file())
    {
        match tokio::fs::read(file).await {
            Ok(bytes) => bytes,
            Err(_) => return StatusCode::NOT_FOUND.into_response(),
        }
    } else {
        match server.downloader.remote_file("data/catalog.json").await {
            Ok(Some(bytes)) => bytes,
            Ok(None) => return StatusCode::NOT_FOUND.into_response(),
            Err(error) => {
                tracing::warn!(%error, "在线数据集总目录读取失败");
                return uncached_error(StatusCode::BAD_GATEWAY);
            }
        }
    };
    let Ok(mut catalog) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    let Some(collections) = catalog["collections"].as_array_mut() else {
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    };
    if let Some(root) = root {
        if let Ok(Some(names)) = crate::download::available(root) {
            for item in collections.iter_mut() {
                let Some(name) = item["name"]
                    .as_str()
                    .filter(|name| names.iter().any(|ready| ready == name))
                else {
                    continue;
                };
                let path = root.join(reader::registers(name));
                if reader::local(root, name).is_some() && !path.is_symlink() {
                    if let Ok(bytes) = tokio::fs::read(path).await {
                        if let Ok(labels) = serde_json::from_slice::<Vec<(u32, String)>>(&bytes) {
                            item["registers"] = serde_json::json!(labels);
                        }
                    }
                }
            }
            if let Some(version) = server.downloader.installed_version(root) {
                catalog["installedVersion"] = version.into();
            }
        }
    }
    let mut response = respond(catalog.to_string().as_bytes(), "application/json");
    if head {
        *response.body_mut() = Body::empty();
    }
    response
}

fn send_remote(
    path: &str,
    bytes: Vec<u8>,
    digest: Option<&str>,
    head: bool,
    cache: Cache<'_>,
    headers: &HeaderMap,
) -> Response {
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let mut response = (
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (header::CONTENT_LENGTH, bytes.len().to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        if head {
            Body::empty()
        } else {
            Body::from(bytes)
        },
    )
        .into_response();
    if let Cache::Image(expected) = cache {
        if digest.is_some_and(|actual| actual.eq_ignore_ascii_case(expected)) {
            response.headers_mut().insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, max-age=31536000, immutable"),
            );
        }
    } else if matches!(cache, Cache::Revalidate { .. }) {
        if let Some(digest) = digest {
            let tag = format!(r#"W/"{digest}""#);
            let out = response.headers_mut();
            out.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("private, no-cache"),
            );
            out.insert(header::ETAG, tag.parse().unwrap());
            if headers
                .get(header::IF_NONE_MATCH)
                .and_then(|value| value.to_str().ok())
                .is_some_and(|values| values.split(',').any(|value| value.trim() == tag))
            {
                out.remove(header::CONTENT_LENGTH);
                *response.status_mut() = StatusCode::NOT_MODIFIED;
                *response.body_mut() = Body::empty();
            }
        }
    }
    response
}

/// 入口、清单、样式和内嵌资源始终重新读取。
fn respond(body: &[u8], mime: &str) -> Response {
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from(body.to_vec()),
    )
        .into_response()
}

#[derive(Clone, Copy)]
enum Cache<'a> {
    None,
    Image(&'a str),
    Revalidate { id: &'a str, headers: &'a HeaderMap },
}

fn cache_policy<'a>(
    path: &str,
    id: &'a str,
    key: &'a ResourceKey,
    headers: &'a HeaderMap,
) -> Cache<'a> {
    let extension = path.rsplit('.').next().unwrap_or("");
    if matches!(extension, "jpg" | "jpeg" | "webp") && key.dataset.is_some() {
        if let Some(hash) = key
            .sha256
            .as_deref()
            .filter(|h| h.len() == 64 && h.bytes().all(|b| b.is_ascii_hexdigit()))
        {
            return Cache::Image(hash);
        }
    }
    let annotation = (path.starts_with("annotations/") || path.contains("/labels/annotations/"))
        && (path.ends_with(".json") || path.ends_with(".json.gz"));
    if annotation || matches!(extension, "ttf" | "woff" | "woff2" | "otf") {
        return Cache::Revalidate { id, headers };
    }
    Cache::None
}

fn uncached_error(status: StatusCode) -> Response {
    (status, [(header::CACHE_CONTROL, "no-store")]).into_response()
}

/// 只将已经验证的字节放进长期缓存。摘要错误时不把坏文件留给后续重试。
async fn verified_image(
    file: tokio::fs::File,
    size: u64,
    hash: &str,
    mime: &str,
    head: bool,
) -> Response {
    use tokio::io::AsyncReadExt;
    let mut bytes = Vec::with_capacity(size as usize + 1);
    if file.take(size + 1).read_to_end(&mut bytes).await.is_err() {
        return uncached_error(StatusCode::INTERNAL_SERVER_ERROR);
    }
    if !format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(hash) {
        return uncached_error(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let len = bytes.len().to_string();
    (
        [
            (header::CONTENT_TYPE, mime),
            (header::CONTENT_LENGTH, len.as_str()),
            (
                header::CACHE_CONTROL,
                "private, max-age=31536000, immutable",
            ),
        ],
        if head {
            Body::empty()
        } else {
            Body::from(bytes)
        },
    )
        .into_response()
}

/// 从磁盘流式发送；目录和打不开的路径一律 404。
async fn send_file(file: Option<PathBuf>, head: bool, cache: Cache<'_>) -> Response {
    let not_found = || uncached_error(StatusCode::NOT_FOUND);
    let Some(path) = file else {
        return not_found();
    };
    let Ok(file) = tokio::fs::File::open(&path).await else {
        return not_found();
    };
    let Ok(meta) = file.metadata().await else {
        return not_found();
    };
    if !meta.is_file() {
        return not_found();
    }
    let mime = mime_guess::from_path(&path).first_or_octet_stream();
    // 超过查看器的单图缓存上限时保持流式传输，由查看器校验摘要。
    if let Cache::Image(hash) = cache {
        if meta.len() <= 8 * 1024 * 1024 {
            return verified_image(file, meta.len(), hash, mime.as_ref(), head).await;
        }
    }
    let mut response = (
        [
            (header::CONTENT_TYPE, mime.to_string()),
            (header::CONTENT_LENGTH, meta.len().to_string()),
            (header::CACHE_CONTROL, "no-store".to_string()),
        ],
        Body::empty(),
    )
        .into_response();
    if let Cache::Revalidate { id, headers } = cache {
        if let Ok(modified) = meta.modified() {
            if let Ok(age) = modified.duration_since(std::time::UNIX_EPOCH) {
                // 修改日期只有秒精度，同秒换目录时也必须由带目录标识的标签确认。
                let tag = format!(r#"W/"{id}-{}-{}""#, meta.len(), age.as_nanos());
                let out = response.headers_mut();
                out.insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static("private, no-cache"),
                );
                out.insert(header::ETAG, tag.parse().unwrap());
                // HTTP 日期的年份最多四位。
                if age.as_secs() < 253_402_300_800 {
                    out.insert(
                        header::LAST_MODIFIED,
                        httpdate::fmt_http_date(modified).parse().unwrap(),
                    );
                }
                if headers
                    .get(header::IF_NONE_MATCH)
                    .and_then(|h| h.to_str().ok())
                    .is_some_and(|values| values.split(',').any(|value| value.trim() == tag))
                {
                    out.remove(header::CONTENT_LENGTH);
                    *response.status_mut() = StatusCode::NOT_MODIFIED;
                    return response;
                }
            }
        }
    }
    if !head {
        *response.body_mut() = Body::from_stream(ReaderStream::with_capacity(file, 64 * 1024));
    }
    response
}

async fn serve_state(State(server): State<Arc<Server>>) -> Json<Snapshot> {
    Json(server.snapshot())
}

async fn proxy_corrections_get(State(server): State<Arc<Server>>) -> Response {
    let result = server
        .corrections_client
        .get(server.corrections_url.clone())
        .send()
        .await;
    proxy_corrections_response(result).await
}

async fn proxy_corrections_post(State(server): State<Arc<Server>>, request: Request) -> Response {
    let body = match to_bytes(request.into_body(), CORRECTIONS_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => {
            return proxy_corrections_error(StatusCode::PAYLOAD_TOO_LARGE, "勘误提交内容过大")
        }
    };
    let result = server
        .corrections_client
        .post(server.corrections_url.clone())
        .header(header::CONTENT_TYPE, "application/json")
        .body(body)
        .send()
        .await;
    proxy_corrections_response(result).await
}

async fn proxy_corrections_response(result: Result<reqwest::Response, reqwest::Error>) -> Response {
    let response = match result {
        Ok(response) => response,
        Err(error) => {
            tracing::warn!(%error, "线上勘误服务请求失败");
            return proxy_corrections_error(StatusCode::BAD_GATEWAY, "线上勘误服务暂时不可用");
        }
    };
    let status =
        StatusCode::from_u16(response.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY);
    let body = match response.bytes().await {
        Ok(body) => body,
        Err(error) => {
            tracing::warn!(%error, "线上勘误服务响应读取失败");
            return proxy_corrections_error(StatusCode::BAD_GATEWAY, "线上勘误服务响应无效");
        }
    };
    (
        status,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        Body::from(body.to_vec()),
    )
        .into_response()
}

fn proxy_corrections_error(status: StatusCode, message: &str) -> Response {
    (
        status,
        [
            (
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            ),
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
        ],
        Body::from(serde_json::json!({ "error": message }).to_string()),
    )
        .into_response()
}

/// 只应答 App 自己的页面：带着自定义头，而且 Host 是本机的回环地址。别的网站把自己的域名
/// 解析到 127.0.0.1（DNS 重绑定）时，浏览器认为那是它自己的源、会直接带上自定义头，这时
/// 只有 Host 对不上。
fn from_app_page(headers: &HeaderMap, port: u16) -> bool {
    let header = headers.get(APP_HEADER) == Some(&HeaderValue::from_static("1"));
    let host = headers
        .get(header::HOST)
        .and_then(|value| value.to_str().ok());
    header && host.is_some_and(|host| host.strip_suffix(&format!(":{port}")) == Some("127.0.0.1"))
}

fn problem(status: StatusCode, message: String) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

/// 在阻塞线程读取目录，避免扫描外置盘时阻塞阅读请求。
async fn download_status(State(server): State<Arc<Server>>) -> Response {
    match tokio::task::spawn_blocking(move || server.downloader.status()).await {
        Ok(status) => Json(status).into_response(),
        Err(error) => problem(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()),
    }
}

#[derive(Default, Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    dir: Option<String>,
    names: Option<Vec<String>>,
}

/// 开始下载或继续上次的选择。
async fn start_download(
    State(server): State<Arc<Server>>,
    headers: HeaderMap,
    request: Option<Json<Selection>>,
) -> Response {
    if !from_app_page(&headers, server.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let selection = request.map(|Json(s)| s).unwrap_or_default();
    if selection.dir.is_some() {
        return StatusCode::FORBIDDEN.into_response();
    }
    match server.downloader.start(None, selection.names).await {
        Ok(status) => Json(status).into_response(),
        Err(message) => problem(StatusCode::BAD_REQUEST, message),
    }
}

async fn check_update(State(server): State<Arc<Server>>, headers: HeaderMap) -> Response {
    if !from_app_page(&headers, server.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    match server.downloader.check_update().await {
        Ok(Some(offer)) => Json(offer).into_response(),
        Ok(None) => {
            Json(serde_json::json!({ "newerThan": server.downloader.newer_than() })).into_response()
        }
        Err(e) => problem(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UpdateRequest {
    revision: String,
}

async fn apply_update(
    State(server): State<Arc<Server>>,
    headers: HeaderMap,
    request: Option<Json<UpdateRequest>>,
) -> Response {
    if !from_app_page(&headers, server.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(Json(request)) = request else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    match server.downloader.apply_update(&request.revision).await {
        Ok(status) => Json(status).into_response(),
        Err(e) => problem(StatusCode::BAD_REQUEST, format!("{e:#}")),
    }
}

async fn pause_download(State(server): State<Arc<Server>>, headers: HeaderMap) -> Response {
    if !from_app_page(&headers, server.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    server.downloader.pause();
    Json(server.downloader.status()).into_response()
}

/// 弹出目录选择框，给下载界面更改数据集目录；用户取消时 `dir` 为空。
async fn place_download(State(server): State<Arc<Server>>, headers: HeaderMap) -> Response {
    if !from_app_page(&headers, server.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(path) = (server.pick_folder)().await else {
        return Json(serde_json::json!({ "dir": null })).into_response();
    };
    let _guard = match server.downloader.changing().await {
        Ok(guard) => guard,
        Err(error) => return problem(StatusCode::CONFLICT, error.to_string()),
    };
    server.set_dataset_dir(path.clone());
    Json(serde_json::json!({ "dir": path.display().to_string() })).into_response()
}

fn unix_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0)
}

async fn append_diagnostics(path: &std::path::Path, text: &str) -> std::io::Result<()> {
    if tokio::fs::metadata(path)
        .await
        .is_ok_and(|metadata| metadata.len() > DIAGNOSTICS_LOG_LIMIT)
    {
        let previous = path.with_extension("log.1");
        let _ = tokio::fs::remove_file(&previous).await;
        let _ = tokio::fs::rename(path, &previous).await;
    }
    if let Some(parent) = path.parent() {
        tokio::fs::create_dir_all(parent).await?;
    }
    let mut file = tokio::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await?;
    file.write_all(text.as_bytes()).await?;
    file.flush().await
}

/// 查看器在桌面端把搜索耗时送给本机服务，按事件追加成 JSON Lines 文件。
/// 只接受 App 页面请求；诊断写盘失败绝不会反向影响搜索界面。
async fn record_diagnostics(
    State(server): State<Arc<Server>>,
    headers: HeaderMap,
    request: Request,
) -> Response {
    if !from_app_page(&headers, server.port) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let body = match to_bytes(request.into_body(), DIAGNOSTICS_BODY_LIMIT).await {
        Ok(body) => body,
        Err(_) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
    };
    let Ok(events) = serde_json::from_slice::<Vec<serde_json::Value>>(&body) else {
        return StatusCode::BAD_REQUEST.into_response();
    };
    if events.len() > DIAGNOSTICS_MAX_EVENTS || events.iter().any(|event| !event.is_object()) {
        return StatusCode::BAD_REQUEST.into_response();
    }
    let path = server
        .diagnostics_log
        .read()
        .expect("诊断日志锁中毒")
        .clone();
    let Some(path) = path else {
        return StatusCode::NO_CONTENT.into_response();
    };
    let received_at = unix_ms();
    let mut lines = String::new();
    for mut event in events {
        if let serde_json::Value::Object(map) = &mut event {
            map.insert(
                "serverReceivedAtMs".into(),
                serde_json::Value::from(received_at),
            );
        }
        lines.push_str(&event.to_string());
        lines.push('\n');
    }
    let _guard = server.diagnostics_lock.lock().await;
    if let Err(error) = append_diagnostics(&path, &lines).await {
        tracing::warn!(%error, path = %path.display(), "写入搜索诊断日志失败");
        return StatusCode::INTERNAL_SERVER_ERROR.into_response();
    }
    StatusCode::NO_CONTENT.into_response()
}

async fn log_requests(request: Request, next: Next) -> Response {
    let method = request.method().clone();
    let path = request.uri().path().to_owned();
    let response = next.run(request).await;
    let status = response.status().as_u16();
    if status >= 500 {
        tracing::error!(%method, path, status, "请求失败");
    } else if status >= 400 {
        tracing::info!(%method, path, status, "请求未命中");
    } else {
        tracing::debug!(%method, path, status, "请求");
    }
    response
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::download::{
        testing::{self, sample, settle},
        Downloader, State as DownloadState,
    };
    use axum::body::to_bytes;
    use std::{path::Path, sync::Mutex};
    use tower::ServiceExt;

    /// 查看器构建产物的替身：数据集目录里的同名文件不参与。
    struct TestAssets;

    impl Assets for TestAssets {
        fn get(&self, path: &str) -> Option<Cow<'_, [u8]>> {
            match path {
                "index.html" => Some(Cow::Borrowed(
                    &b"<!doctype html><html><head></head><body>viewer</body></html>"[..],
                )),
                "assets/app.js" => Some(Cow::Borrowed(&b"console.log('viewer')"[..])),
                _ => None,
            }
        }
    }

    /// 选目录框替身：`None` 表示用户取消，否则每次弹出都给出同一个目录。
    fn picker(path: Option<&Path>) -> PickFolder {
        let path = path.map(Path::to_path_buf);
        Arc::new(move || {
            let path = path.clone();
            Box::pin(async move { path })
        })
    }

    /// 下载器的配置目录跟着测试进程活到结束（Server 不负责清理它）。
    static KEPT: Mutex<Vec<tempfile::TempDir>> = Mutex::new(Vec::new());

    /// 一个不连任何来源的下载器：使用本地测试索引，只用来让接口应答。
    fn idle() -> Arc<Downloader> {
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join("config");
        KEPT.lock().unwrap().push(home);
        let manifest = testing::fixture("http://127.0.0.1:1");
        Arc::new(Downloader::new(manifest, config.clone(), config.join("数据集")).unwrap())
    }

    fn server(dataset: Option<&Path>) -> Arc<Server> {
        Arc::new(Server::new(
            39312,
            dataset.map(Path::to_path_buf),
            Arc::new(TestAssets),
            idle(),
            picker(None),
        ))
    }

    /// 连着假来源的下载器，和它的假来源。
    async fn live() -> (testing::Source, Arc<Downloader>) {
        let source = sample().await;
        let (downloader, home) = testing::downloader(source.manifest.clone());
        KEPT.lock().unwrap().push(home);
        (source, downloader)
    }

    /// 数据源目录直接带分集目录。组装好的站点另带根清单和页目分桶。
    fn dataset(with_catalog: bool) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        if with_catalog {
            let manifest = "{\"pages\":[{\"page\":312},{\"page\":400}],\"version\":\"v<9>\"}";
            std::fs::write(dir.path().join("manifest.json"), manifest).unwrap();
            std::fs::create_dir(dir.path().join("catalog")).unwrap();
        } else {
            std::fs::create_dir_all(dir.path().join("data")).unwrap();
            std::fs::write(dir.path().join("data/catalog.json"), "{\"collections\":[]}").unwrap();
        }
        dir
    }

    async fn send(router: &Router, method: &str, uri: &str) -> Response {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        router.clone().oneshot(request).await.unwrap()
    }

    /// App 自己的页面发出的请求：带自定义头，Host 是回环地址；`json` 是请求体。
    fn app_request(method: &str, uri: &str, json: Option<serde_json::Value>) -> Request<Body> {
        let mut request = Request::builder()
            .method(method)
            .uri(uri)
            .header(APP_HEADER, "1")
            .header(header::HOST, "127.0.0.1:39312");
        let body = match json {
            Some(json) => {
                request = request.header(header::CONTENT_TYPE, "application/json");
                Body::from(json.to_string())
            }
            None => Body::empty(),
        };
        request.body(body).unwrap()
    }

    async fn send_from_app(router: &Router, method: &str, uri: &str) -> Response {
        router
            .clone()
            .oneshot(app_request(method, uri, None))
            .await
            .unwrap()
    }

    fn correction_input() -> serde_json::Value {
        serde_json::json!({
          "pageId": "kwyd-00312",
          "page": 312,
          "range": { "start": 1, "end": 2, "direction": "forward" },
          "selectedText": "一",
          "markedCellIds": ["cell-p0312-b3-l0-e0-g0"],
          "markedSpans": [[0, 1]],
          "location": { "volume": "子集上", "radical": "一部", "headword": "一" }
        })
    }

    async fn mock_corrections(
        axum::extract::State(requests): axum::extract::State<Arc<Mutex<Vec<(Method, Vec<u8>)>>>>,
        request: Request,
    ) -> Response {
        let (parts, body) = request.into_parts();
        let body = to_bytes(body, CORRECTIONS_BODY_LIMIT).await.unwrap();
        requests
            .lock()
            .unwrap()
            .push((parts.method.clone(), body.to_vec()));
        let (status, response_body) = if parts.method == Method::GET {
            (
                StatusCode::OK,
                serde_json::json!({
                    "schemaVersion": "kxzd-correction-record/v7",
                    "rangeEncoding": "utf-16-half-open",
                    "records": []
                })
                .to_string(),
            )
        } else {
            (StatusCode::CREATED, r#"{"id":"online-record"}"#.into())
        };
        (
            status,
            [(header::CONTENT_TYPE, "application/json")],
            Body::from(response_body),
        )
            .into_response()
    }

    #[tokio::test]
    async fn correction_routes_proxy_web_list_and_submissions_to_the_online_api() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mock_url = format!(
            "http://{}/__app/corrections",
            listener.local_addr().unwrap()
        );
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (shutdown_tx, shutdown_rx) = tokio::sync::oneshot::channel::<()>();
        let mock_requests = requests.clone();
        let mock_server = tokio::spawn(async move {
            let app = Router::new()
                .route("/__app/corrections", any(mock_corrections))
                .with_state(mock_requests);
            axum::serve(listener, app)
                .with_graceful_shutdown(async {
                    let _ = shutdown_rx.await;
                })
                .await
                .unwrap();
        });

        let mut desktop = Server::new(39312, None, Arc::new(TestAssets), idle(), picker(None));
        desktop.corrections_url = reqwest::Url::parse(&mock_url).unwrap();
        let router = Arc::new(desktop).router();
        let list = send(&router, "GET", "/__app/corrections").await;
        assert_eq!(list.status(), StatusCode::OK);
        assert_eq!(list.headers()[header::CACHE_CONTROL], "no-store");
        let payload: serde_json::Value = serde_json::from_str(&text(list).await).unwrap();
        assert_eq!(payload["schemaVersion"], "kxzd-correction-record/v7");
        assert_eq!(payload["rangeEncoding"], "utf-16-half-open");
        assert!(payload["records"].as_array().unwrap().is_empty());
        let created = router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/__app/corrections")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(correction_input().to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(created.status(), StatusCode::CREATED);
        assert_eq!(created.headers()[header::CACHE_CONTROL], "no-store");
        let created: serde_json::Value = serde_json::from_str(&text(created).await).unwrap();
        assert_eq!(created["id"], "online-record");
        let captured = requests.lock().unwrap();
        assert_eq!(captured.len(), 2);
        assert_eq!(captured[0], (Method::GET, Vec::new()));
        assert_eq!(captured[1].0, Method::POST);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&captured[1].1).unwrap(),
            correction_input()
        );
        drop(captured);
        let _ = shutdown_tx.send(());
        mock_server.await.unwrap();
    }

    async fn text(response: Response) -> String {
        String::from_utf8(
            to_bytes(response.into_body(), usize::MAX)
                .await
                .unwrap()
                .to_vec(),
        )
        .unwrap()
    }

    fn shown(path: &Path) -> String {
        path.display().to_string()
    }

    /// 状态接口的应答原文：转义交给 serde_json（Windows 路径里的反斜杠在 JSON 里要写成两个），不要手拼。
    fn state_json(dataset_dir: &str, problem: Option<&str>) -> String {
        serde_json::json!({ "datasetDir": dataset_dir, "problem": problem }).to_string()
    }

    // ---- 首页：始终与 Web 端共享营销页 ----

    #[tokio::test]
    async fn without_local_data_the_home_page_still_contains_web_marketing_content() {
        let router = server(None).router();
        let response = send(&router, "GET", "/").await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = text(response).await;
        assert!(body.contains("<body>viewer"), "{body}");
        assert!(body.contains("window.__KXZD_DESKTOP__=true"), "{body}");
        assert!(body.contains(DOWNLOAD_UI), "共享首页注入下载面板");
        assert!(!body.contains("kwyd-00312.webp"), "安装包不带示例页");
    }

    #[tokio::test]
    async fn an_unusable_local_dataset_falls_back_to_the_online_web_dataset() {
        // 不带盘符的根路径在 Windows 上会补上当前盘符：给人看的路径按服务层的算法来
        let missing = absolute(Path::new("/nonexistent/kxzd-site").to_path_buf());
        let router = server(Some(&missing)).router();
        let body = text(send(&router, "GET", "/").await).await;
        assert!(
            body.contains("window.__KXZD_DESKTOP__=true") && !body.contains("dataset-directory"),
            "{body}"
        );
        assert!(!body.contains(&shown(&missing)), "{body}");
        let state: Snapshot =
            serde_json::from_str(&text(send(&router, "GET", "/__app/state").await).await).unwrap();
        assert_eq!(state.dataset_dir, Some(shown(&missing)));
        assert_eq!(
            state.problem,
            Some(format!("目录不存在：{}", shown(&missing)))
        );
    }

    #[tokio::test]
    async fn a_dataset_that_stops_being_usable_falls_back_to_online_resources() {
        let dir = dataset(false);
        let server = server(Some(dir.path()));
        std::fs::remove_file(dir.path().join("data/catalog.json")).unwrap();
        let router = server.router();
        assert_eq!(
            send(&router, "GET", "/manifest.json").await.status(),
            StatusCode::NOT_FOUND
        );
        assert!(text(send(&router, "GET", "/").await)
            .await
            .contains("window.__KXZD_DESKTOP__=true"));
    }

    #[tokio::test]
    async fn a_usable_dataset_opens_the_shared_web_viewer() {
        let dir = dataset(false);
        let router = server(Some(dir.path())).router();
        let response = send(&router, "GET", "/").await;
        assert_eq!(response.status(), StatusCode::OK);
        let body = text(response).await;
        assert!(
            !body.contains("dataset-directory"),
            "没有 catalog/ 时查看器自己读清单"
        );
        assert!(body.contains(DOWNLOAD_UI));
        assert!(!body.contains("kxzd-dl-chip"));
        assert!(body.contains("window.addEventListener('kxzd-download-datasets'"));
        assert!(body.contains("<body>viewer"));
    }

    #[tokio::test]
    async fn a_site_with_catalogs_gets_the_page_directory_injected() {
        let dir = dataset(true);
        let router = server(Some(dir.path())).router();
        let body = text(send(&router, "GET", "/").await).await;
        let script = "<script type=\"application/json\" id=\"dataset-directory\">{\"version\":\"v\\u003c9>\",\"pages\":[312,400]}</script>";
        assert!(body.contains(&format!("{script}</head>")), "{body}");
    }

    #[test]
    fn directory_json_omits_keys_the_manifest_does_not_have() {
        assert_eq!(
            directory_json(br#"{"pages":[{"page":312}]}"#),
            Some("{\"pages\":[312]}".into())
        );
    }

    #[test]
    fn directory_json_gives_up_without_a_page_list() {
        assert_eq!(directory_json(br#"{"version":"v1"}"#), None);
        assert_eq!(directory_json(b"not json"), None);
    }

    // ---- 查看器资源与数据文件 ----

    #[tokio::test]
    async fn viewer_assets_come_from_the_embedded_build_not_the_dataset() {
        let dir = dataset(false);
        std::fs::create_dir_all(dir.path().join("assets")).unwrap();
        std::fs::write(dir.path().join("assets/app.js"), "from the dataset").unwrap();
        let router = server(Some(dir.path())).router();
        let response = send(&router, "GET", "/assets/app.js").await;
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "text/javascript"
        );
        assert_eq!(text(response).await, "console.log('viewer')");
        assert_eq!(
            send(&router, "GET", "/assets/missing.js").await.status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn dataset_files_are_streamed_from_the_root_without_caching() {
        let dir = dataset(false);
        let bytes = b"\0\0\0\x18ftypwebp";
        std::fs::create_dir_all(dir.path().join("images/003")).unwrap();
        std::fs::write(dir.path().join("images/003/kwyd-00312.webp"), bytes).unwrap();
        let router = server(Some(dir.path())).router();
        let response = send(&router, "GET", "/images/003/kwyd-00312.webp").await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "image/webp"
        );
        assert_eq!(
            response.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-store"
        );
        let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        assert_eq!(body.as_ref(), bytes);
    }

    async fn dataset_id(router: &Router) -> String {
        let response = send(router, "GET", "/").await;
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
        let html = text(response).await;
        html.split("window.__KXZD_DATASET__=\"")
            .nth(1)
            .unwrap()
            .split('"')
            .next()
            .unwrap()
            .to_owned()
    }

    #[tokio::test]
    async fn cache_keys_follow_dataset_selection_and_verified_image_bytes() {
        let a = dataset(false);
        let b = dataset(false);
        std::fs::write(a.path().join("scan.jpg"), b"abc").unwrap();
        std::fs::write(b.path().join("scan.jpg"), b"xyz").unwrap();
        let app = server(Some(a.path()));
        let router = app.router();
        let id = dataset_id(&router).await;
        let digest = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        let url = format!("/scan.jpg?dataset={id}&sha256={digest}");
        let image = send(&router, "GET", &url).await;
        assert!(image.headers()[header::CACHE_CONTROL]
            .to_str()
            .unwrap()
            .contains("immutable"));
        assert_eq!(text(image).await, "abc");
        let catalog = send(
            &router,
            "GET",
            &format!("/data/catalog.json?dataset={id}&sha256={digest}"),
        )
        .await;
        assert_eq!(catalog.headers()[header::CACHE_CONTROL], "no-store");
        app.set_dataset_dir(b.path().to_owned());
        let other = dataset_id(&router).await;
        assert_ne!(id, other);
        assert_eq!(
            send(&router, "GET", &url).await.status(),
            StatusCode::CONFLICT
        );
        let wrong = send(&router, "GET", &url.replace(&id, &other)).await;
        assert_eq!(wrong.headers()[header::CACHE_CONTROL], "no-store");
        assert_ne!(wrong.status(), StatusCode::OK);
        std::fs::remove_file(b.path().join("data/catalog.json")).unwrap();
        assert_eq!(
            send(&router, "GET", &url.replace(&id, &other))
                .await
                .status(),
            StatusCode::CONFLICT
        );
    }

    #[tokio::test]
    async fn oversized_images_keep_streaming_and_missing_images_are_not_cached() {
        let dir = dataset(false);
        let router = server(Some(dir.path())).router();
        let id = dataset_id(&router).await;
        let url = format!("/large.jpg?dataset={id}&sha256={}", "0".repeat(64));
        let missing = send(&router, "GET", &url).await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);
        assert_eq!(missing.headers()[header::CACHE_CONTROL], "no-store");
        let file = std::fs::File::create(dir.path().join("large.jpg")).unwrap();
        file.set_len(9 * 1024 * 1024).unwrap();
        let response = send(&router, "GET", &url).await;
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()[header::CACHE_CONTROL], "no-store");
    }

    #[tokio::test]
    async fn cache_validators_do_not_cross_datasets_or_validate_on_date_alone() {
        let a = dataset(false);
        let b = dataset(false);
        let app = server(Some(a.path()));
        let router = app.router();
        for path in [
            "annotations/test.json.gz",
            "data/book/labels/annotations/test.json",
            "fonts/guji-large.ttf",
        ] {
            for (root, bytes) in [(&a, "old"), (&b, "new")] {
                let file = root.path().join(path);
                std::fs::create_dir_all(file.parent().unwrap()).unwrap();
                std::fs::write(file, bytes).unwrap();
            }
            app.set_dataset_dir(a.path().to_owned());
            let url = format!("/{path}");
            let response = send(&router, "GET", &url).await;
            assert_eq!(
                response.headers()[header::CACHE_CONTROL],
                "private, no-cache"
            );
            let tag = response.headers()[header::ETAG].clone();
            let date = response.headers()[header::LAST_MODIFIED].clone();
            let revalidate = || {
                Request::builder()
                    .uri(&url)
                    .header(header::IF_NONE_MATCH, &tag)
                    .header(header::IF_MODIFIED_SINCE, &date)
                    .body(Body::empty())
                    .unwrap()
            };
            let cached = router.clone().oneshot(revalidate()).await.unwrap();
            assert_eq!(cached.status(), StatusCode::NOT_MODIFIED);
            assert_eq!(cached.headers()[header::ETAG], tag);
            assert_eq!(text(cached).await, "");
            app.set_dataset_dir(b.path().to_owned());
            let changed = router.clone().oneshot(revalidate()).await.unwrap();
            assert_ne!(changed.headers()[header::ETAG], tag);
            assert_eq!(text(changed).await, "new");
            let date_only = Request::builder()
                .uri(&url)
                .header(header::IF_MODIFIED_SINCE, &date)
                .body(Body::empty())
                .unwrap();
            assert_eq!(
                router.clone().oneshot(date_only).await.unwrap().status(),
                StatusCode::OK
            );
        }
    }

    #[tokio::test]
    async fn missing_files_and_directories_are_not_found() {
        let dir = dataset(false);
        std::fs::create_dir_all(dir.path().join("images/003")).unwrap();
        let router = server(Some(dir.path())).router();
        assert_eq!(
            send(&router, "GET", "/images/003/missing.webp")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            send(&router, "GET", "/images/003").await.status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            send(&router, "GET", "/catalog/3.json").await.status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn an_uninstalled_collection_is_fetched_from_the_pinned_online_dataset() {
        let (source, downloader) = live().await;
        let router = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            downloader,
            picker(None),
        ))
        .router();
        let catalog = text(send(&router, "GET", "/data/catalog.json").await).await;
        assert!(
            catalog.contains("子集") && catalog.contains("丑集"),
            "{catalog}"
        );
        let manifest = send(&router, "GET", "/data/%E4%B8%91%E9%9B%86/manifest.json").await;
        assert_eq!(manifest.status(), StatusCode::OK);
        assert_eq!(text(manifest).await, "{}");
        assert_eq!(source.ranges("data/丑集/manifest.json"), [None]);
    }

    #[tokio::test]
    async fn requests_cannot_read_outside_the_dataset_root() {
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.txt"), "secret").unwrap();
        let root = outside.path().join("site");
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(root.join("data")).unwrap();
        std::fs::write(root.join("data/catalog.json"), "{\"collections\":[]}").unwrap();
        let router = server(Some(&root)).router();
        for uri in [
            "/..%2Fsecret.txt",
            "/%2e%2e/secret.txt",
            "/a/../../secret.txt",
            "/images/..%2F..%2Fsecret.txt",
        ] {
            let response = send(&router, "GET", uri).await;
            assert_eq!(response.status(), StatusCode::NOT_FOUND, "{uri}");
            assert!(!text(response).await.contains("secret"), "{uri}");
        }
    }

    #[tokio::test]
    async fn collection_files_are_served_from_their_dataset_paths() {
        let dir = dataset(false);
        let label = dir
            .path()
            .join("data/子集/labels/annotations/kwyd-00312.json");
        std::fs::create_dir_all(label.parent().unwrap()).unwrap();
        std::fs::write(&label, "{\"page\":312}").unwrap();
        let router = server(Some(dir.path())).router();
        let response = send(
            &router,
            "GET",
            "/data/%E5%AD%90%E9%9B%86/labels/annotations/kwyd-00312.json",
        )
        .await;
        assert_eq!(
            response.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/json"
        );
        assert_eq!(text(response).await, "{\"page\":312}");
    }

    #[tokio::test]
    async fn head_requests_report_the_size_without_a_body() {
        let dir = dataset(true);
        let router = server(Some(dir.path())).router();
        let get = send(&router, "GET", "/manifest.json").await;
        let size = get.headers().get(header::CONTENT_LENGTH).unwrap().clone();
        let head = send(&router, "HEAD", "/manifest.json").await;
        assert_eq!(head.status(), StatusCode::OK);
        assert_eq!(head.headers().get(header::CONTENT_LENGTH), Some(&size));
        assert_eq!(text(head).await, "");
    }

    // ---- 选目录与状态 ----

    #[tokio::test]
    async fn state_reports_the_current_dataset_and_its_problem() {
        let server = server(None);
        let router = server.router();
        assert_eq!(
            text(send(&router, "GET", "/__app/state").await).await,
            "{\"datasetDir\":null,\"problem\":null}"
        );

        let dir = dataset(false);
        server.set_dataset_dir(dir.path().to_path_buf());
        assert_eq!(
            text(send(&router, "GET", "/__app/state").await).await,
            state_json(&shown(dir.path()), None)
        );

        std::fs::remove_file(dir.path().join("data/catalog.json")).unwrap();
        let state = text(send(&router, "GET", "/__app/state").await).await;
        assert!(state.contains("data/catalog.json"), "{state}");
    }

    #[tokio::test]
    async fn the_server_url_is_the_loopback_root() {
        assert_eq!(
            Server::new(39312, None, Arc::new(TestAssets), idle(), picker(None)).url(),
            "http://127.0.0.1:39312/"
        );
    }

    #[tokio::test]
    async fn picking_a_usable_dataset_switches_to_it_and_tells_the_listener() {
        let picked = dataset(true);
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            idle(),
            picker(Some(picked.path())),
        ));
        let changes = Arc::new(std::sync::Mutex::new(Vec::new()));
        server.set_listener({
            let changes = changes.clone();
            move |snapshot| changes.lock().unwrap().push(snapshot.clone())
        });
        let response = send_from_app(&server.router(), "POST", "/__app/download/place").await;
        assert_eq!(
            text(response).await,
            serde_json::json!({ "dir": shown(picked.path()) }).to_string()
        );
        assert_eq!(changes.lock().unwrap().len(), 1);
        assert_eq!(
            server.snapshot(),
            Snapshot {
                dataset_dir: Some(shown(picked.path())),
                problem: None
            }
        );
        assert_eq!(server.downloader.status().dir, Some(shown(picked.path())));
        let body = text(send(&server.router(), "GET", "/").await).await;
        assert!(body.contains("id=\"dataset-directory\""), "{body}");
    }

    #[tokio::test]
    async fn changing_the_dataset_directory_only_answers_the_app_page() {
        let calls = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counting: PickFolder = {
            let calls = calls.clone();
            Arc::new(move || {
                calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
                Box::pin(async { None })
            })
        };
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            idle(),
            counting,
        ));
        assert_eq!(
            send(&server.router(), "POST", "/__app/download/place")
                .await
                .status(),
            StatusCode::FORBIDDEN
        );
        assert_eq!(calls.load(std::sync::atomic::Ordering::SeqCst), 0);
    }

    // ---- 下载 ----

    #[tokio::test]
    async fn download_status_is_reported_before_any_download() {
        let server = server(None);
        let response = send(&server.router(), "GET", "/__app/download").await;
        let status: serde_json::Value = serde_json::from_str(&text(response).await).unwrap();
        assert_eq!(status["state"], "none");
        assert_eq!(status["groups"][0]["name"], "字体");
        assert_eq!(status["groups"][1]["name"], "子集");
        assert_eq!(status["ready"], false);
        let elsewhere = tempfile::tempdir().unwrap();
        let asked = send(
            &server.router(),
            "GET",
            &format!("/__app/download?dir={}", elsewhere.path().display()),
        )
        .await;
        let value: serde_json::Value = serde_json::from_str(&text(asked).await).unwrap();
        assert!(value["free"].is_u64());
        assert_eq!(value["volume"], server.downloader.status().volume);
    }

    #[tokio::test]
    async fn the_download_endpoints_only_answer_the_app_page() {
        let router = server(None).router();
        for (method, uri) in [
            ("POST", "/__app/download/start"),
            ("POST", "/__app/download/pause"),
            ("POST", "/__app/download/place"),
            ("POST", "/__app/download/check"),
            ("POST", "/__app/download/update"),
        ] {
            assert_eq!(
                send(&router, method, uri).await.status(),
                StatusCode::FORBIDDEN,
                "{uri} 不带自定义头"
            );
            // 带了自定义头、Host 却不是回环地址（别的网站把自己的域名解析到 127.0.0.1）
            let request = Request::builder()
                .method(method)
                .uri(uri)
                .header(APP_HEADER, "1")
                .header(header::HOST, "evil.example:39312")
                .body(Body::empty())
                .unwrap();
            assert_eq!(
                router.clone().oneshot(request).await.unwrap().status(),
                StatusCode::FORBIDDEN,
                "{uri} Host 不是回环地址"
            );
        }
        // 没有下载时暂停也不出错
        assert_eq!(
            send_from_app(&router, "POST", "/__app/download/pause")
                .await
                .status(),
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn choosing_where_to_save_opens_the_folder_picker() {
        let picked = tempfile::tempdir().unwrap();
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            idle(),
            picker(Some(picked.path())),
        ));
        let response = send_from_app(&server.router(), "POST", "/__app/download/place").await;
        assert_eq!(
            text(response).await,
            serde_json::json!({ "dir": shown(picked.path()) }).to_string()
        );
    }

    #[tokio::test]
    async fn changing_the_dataset_also_changes_the_download_destination() {
        let (_source, downloader) = live().await;
        let picked = tempfile::tempdir().unwrap();
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            downloader.clone(),
            picker(Some(picked.path())),
        ));
        let router = server.router();
        let response = send_from_app(&router, "POST", "/__app/download/place").await;
        assert_eq!(response.status(), StatusCode::OK);
        let response = router
            .oneshot(app_request(
                "POST",
                "/__app/download/start",
                Some(serde_json::json!({"names":["子集"]})),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let done = settle(&downloader).await;
        assert_eq!(done.dir, Some(shown(picked.path())));
        assert!(picked.path().join("data/子集/images/1.jpg").is_file());
        assert!(server.snapshot().problem.is_none());
    }

    #[tokio::test]
    async fn starting_a_download_into_an_occupied_directory_explains_why() {
        let (_source, downloader) = live().await;
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            downloader.clone(),
            picker(None),
        ));
        let occupied = tempfile::tempdir().unwrap();
        std::fs::write(occupied.path().join("note.txt"), "x").unwrap();
        let response = server
            .router()
            .oneshot(app_request(
                "POST",
                "/__app/download/start",
                Some(serde_json::json!({ "dir": occupied.path() })),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::FORBIDDEN);
        server.set_dataset_dir(occupied.path().to_owned());
        let blocked = send_from_app(&server.router(), "POST", "/__app/download/start").await;
        assert_eq!(blocked.status(), StatusCode::BAD_REQUEST);
        assert!(text(blocked).await.contains("已经有文件"));
        assert_eq!(downloader.status().record.state, DownloadState::Absent);

        let empty = tempfile::tempdir().unwrap();
        server.set_dataset_dir(empty.path().to_owned());
        let response = server
            .router()
            .oneshot(app_request("POST", "/__app/download/start", None))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(settle(&downloader).await.record.state, DownloadState::Done);
    }

    #[tokio::test]
    async fn changing_to_an_unusable_directory_keeps_its_problem_visible() {
        // 下载页可以先记下空目录，下载完成前继续回退到线上数据
        let occupied = tempfile::tempdir().unwrap();
        std::fs::write(occupied.path().join("note.txt"), "x").unwrap();
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            idle(),
            picker(None),
        ));
        let snapshot = server.set_dataset_dir(occupied.path().to_path_buf());
        assert!(snapshot.problem.as_deref().is_some_and(
            |error| error.contains("不是数据集目录") && error.contains(&shown(occupied.path()))
        ),);
        assert_eq!(
            server.snapshot().dataset_dir.as_deref(),
            Some(occupied.path().display().to_string().as_str())
        );
    }

    #[tokio::test]
    async fn a_finished_download_is_a_dataset_the_window_can_open() {
        let (source, downloader) = live().await;
        let server = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            downloader.clone(),
            picker(None),
        ));
        let router = server.router();
        assert!(
            text(send(&router, "GET", "/").await)
                .await
                .contains(DOWNLOAD_UI),
            "首页带着下载面板"
        );

        let response = router
            .clone()
            .oneshot(app_request(
                "POST",
                "/__app/download/start",
                Some(serde_json::json!({"names":["子集"]})),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(downloader.status().record.state, DownloadState::Running);
        let status = settle(&downloader).await;
        assert_eq!(status.record.state, DownloadState::Done, "{status:?}");
        let dir = Path::new(status.dir.as_deref().unwrap());

        let local_path = "data/子集/images/1.jpg";
        let local_reads = source.ranges(local_path).len();
        assert_eq!(
            text(send(&router, "GET", "/data/%E5%AD%90%E9%9B%86/images/1.jpg").await).await,
            "scan"
        );
        assert_eq!(
            source.ranges(local_path).len(),
            local_reads,
            "已下载的原图由本地目录提供"
        );
        let online_reads = source.ranges("data/丑集/manifest.json").len();
        assert_eq!(
            text(send(&router, "GET", "/data/%E4%B8%91%E9%9B%86/manifest.json").await).await,
            "{}"
        );
        assert_eq!(
            source.ranges("data/丑集/manifest.json").len(),
            online_reads + 1,
            "未下载分集回落到在线源"
        );

        // 下载页的“更改”会把目录记为当前数据集；下载完成后由同一目录提供本地资源
        let opened = Arc::new(std::sync::Mutex::new(Vec::new()));
        server.set_listener({
            let opened = opened.clone();
            move |snapshot| opened.lock().unwrap().push(snapshot.dataset_dir.clone())
        });
        let snapshot = server.set_dataset_dir(dir.to_path_buf());
        assert_eq!(
            snapshot,
            Snapshot {
                dataset_dir: Some(shown(dir)),
                problem: None
            }
        );
        assert_eq!(opened.lock().unwrap().as_slice(), [Some(shown(dir))]);
        let body = text(send(&router, "GET", "/").await).await;
        assert!(body.contains(DOWNLOAD_UI));
        let catalog = text(send(&router, "GET", "/data/catalog.json").await).await;
        assert!(
            catalog.contains("子集") && catalog.contains("丑集"),
            "未下载分集仍保留在线目录入口：{catalog}"
        );
        assert!(catalog.contains("registers"), "{catalog}");
        let local = send(&router, "GET", "/__app/reader/%E5%AD%90%E9%9B%86").await;
        assert_eq!(local.headers()[header::CACHE_CONTROL], "no-store");
        assert_eq!(text(local).await, "[]");
        assert_eq!(
            send(&router, "GET", "/__app/reader/%E4%B8%91%E9%9B%86")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert!(std::fs::read_to_string(dir.join("data/catalog.json"))
            .unwrap()
            .contains("丑集"));
        assert!(text(send(&router, "GET", "/fonts.css").await)
            .await
            .contains("GujiLarge"));
        let scan = send(&router, "GET", "/data/%E5%AD%90%E9%9B%86/images/1.jpg").await;
        assert_eq!(text(scan).await, "scan");
        downloader
            .start(None, Some(vec!["丑集".into()]))
            .await
            .unwrap();
        let done = settle(&downloader).await;
        assert_eq!(done.record.state, DownloadState::Done);
        let catalog = text(send(&router, "GET", "/data/catalog.json").await).await;
        assert!(catalog.contains("子集") && catalog.contains("丑集"));
        std::fs::remove_file(dir.join("data/子集/labels/coverage.json")).unwrap();
        let catalog = text(send(&router, "GET", "/data/catalog.json").await).await;
        assert!(catalog.contains("子集") && catalog.contains("丑集"));
        assert_eq!(
            send(&router, "GET", "/.kxzd-modelscope.json")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }

    #[tokio::test]
    async fn browser_ui_cannot_pick_open_or_redirect_downloads() {
        let router = server(None).download_router();
        assert!(text(send(&router, "GET", "/").await)
            .await
            .contains("data-download-only"));
        for path in ["/__app/open", "/__app/pick", "/__app/download/place"] {
            assert_eq!(
                send_from_app(&router, "POST", path).await.status(),
                StatusCode::NOT_FOUND
            );
        }
        let request = app_request(
            "POST",
            "/__app/download/start",
            Some(serde_json::json!({"dir":"elsewhere"})),
        );
        assert_eq!(
            router.oneshot(request).await.unwrap().status(),
            StatusCode::FORBIDDEN
        );
    }

    #[tokio::test]
    async fn search_diagnostics_from_the_app_are_appended_to_the_configured_log() {
        let home = tempfile::tempdir().unwrap();
        let log = home.path().join("logs/search-diagnostics.log");
        let server = server(None);
        server.set_diagnostics_log(log.clone());
        let router = server.router();

        // 别的网页即使猜到端口也不能向本地日志写内容。
        assert_eq!(
            send(&router, "POST", "/__app/diagnostics").await.status(),
            StatusCode::FORBIDDEN
        );

        let first = router
            .clone()
            .oneshot(app_request(
                "POST",
                "/__app/diagnostics",
                Some(serde_json::json!([
                    {"event":"query-input","query":"韻","seq":1},
                    {"event":"results-paint","seq":2}
                ])),
            ))
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::NO_CONTENT);
        let text = std::fs::read_to_string(&log).unwrap();
        let lines: Vec<_> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        let record: serde_json::Value = serde_json::from_str(lines[0]).unwrap();
        assert_eq!(record["event"], "query-input");
        assert_eq!(record["query"], "韻");
        assert!(record["serverReceivedAtMs"].is_u64());

        let second = router
            .clone()
            .oneshot(app_request(
                "POST",
                "/__app/diagnostics",
                Some(serde_json::json!([{"event":"results-commit","seq":3}])),
            ))
            .await
            .unwrap();
        assert_eq!(second.status(), StatusCode::NO_CONTENT);
        assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 3);

        let invalid = router
            .clone()
            .oneshot(app_request(
                "POST",
                "/__app/diagnostics",
                Some(serde_json::json!({"event":"not-an-array"})),
            ))
            .await
            .unwrap();
        assert_eq!(invalid.status(), StatusCode::BAD_REQUEST);
        assert_eq!(std::fs::read_to_string(&log).unwrap().lines().count(), 3);
    }

    #[tokio::test]
    async fn search_diagnostics_without_a_configured_log_are_accepted_without_creating_files() {
        let router = server(None).router();
        let response = router
            .oneshot(app_request(
                "POST",
                "/__app/diagnostics",
                Some(serde_json::json!([{"event":"session"}])),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NO_CONTENT);
    }

    #[tokio::test]
    async fn changing_to_a_directory_that_is_not_a_dataset_reports_why() {
        let server = server(None);
        let bare = tempfile::tempdir().unwrap();
        let snapshot = server.set_dataset_dir(bare.path().to_path_buf());
        assert_eq!(
            snapshot,
            Snapshot {
                dataset_dir: Some(shown(bare.path())),
                problem: Some(format!(
                    "不是数据集目录，根下没有 data/catalog.json 或已组装的查看器站点：{}",
                    shown(bare.path())
                ))
            }
        );
    }

    // ---- 端口 ----

    #[test]
    fn port_candidates_prefer_the_override_then_the_fixed_ports_then_random() {
        assert_eq!(
            port_candidates(Some(40000)),
            vec![40000, 39312, 39313, 39314, 0]
        );
        assert_eq!(port_candidates(None), vec![39312, 39313, 39314, 0]);
    }

    #[tokio::test]
    async fn bind_falls_back_to_the_next_candidate_when_the_port_is_taken() {
        let taken = bind(Some(0)).await.unwrap();
        let port = taken.local_addr().unwrap().port();
        let second = bind(Some(port)).await.unwrap();
        assert_ne!(second.local_addr().unwrap().port(), port);
        assert!(second.local_addr().unwrap().ip().is_loopback());
    }
    #[tokio::test]
    async fn fonts_alone_are_not_a_readable_book() {
        let (_source, d) = live().await;
        let host = Arc::new(Server::new(
            39312,
            None,
            Arc::new(TestAssets),
            d.clone(),
            picker(None),
        ));
        let response = host
            .router()
            .oneshot(app_request(
                "POST",
                "/__app/download/start",
                Some(serde_json::json!({"names":[]})),
            ))
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let status = crate::download::testing::settle(&d).await;
        let root = std::path::Path::new(status.dir.as_deref().unwrap());
        assert!(root.join("fonts/font.ttf").is_file());
        assert!(!root.join("data").exists());
        assert!(!status.ready);
        assert!(host.source().0.is_none());
        std::fs::write(root.join("fonts/font.ttf.part"), "partial").unwrap();
        std::fs::write(root.join("fonts/other.ttf"), "extra").unwrap();
        std::fs::write(root.join("fonts.css"), "extra").unwrap();
        assert_eq!(
            text(send(&host.router(), "GET", "/fonts/font.ttf").await).await,
            "abcdefghij"
        );
        assert!(text(send(&host.router(), "GET", "/fonts.css").await)
            .await
            .contains("GujiLarge"));
        assert_eq!(
            send(&host.router(), "GET", "/fonts/font.ttf.part")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            send(&host.router(), "GET", "/fonts/other.ttf")
                .await
                .status(),
            StatusCode::NOT_FOUND
        );
    }
}
