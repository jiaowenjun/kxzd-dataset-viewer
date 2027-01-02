//! 按 ModelScope 的原始相对路径保存文件。每个分集全部校验通过后才对查看器可见。
mod local;
mod manifest;
pub(crate) mod reader;
mod release;
#[cfg(test)]
pub(crate) mod testing;
mod transfer;
mod update;

use anyhow::{ensure, Context, Result};
pub use manifest::Manifest;
use manifest::{Group, FONT};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::task::JoinSet;
use tokio_util::sync::CancellationToken;

const RECORD: &str = ".kxzd-modelscope.json";
const POINTER: &str = "modelscope-download.json";
const INVENTORY_CACHE: &str = "dataset-inventory.json";
const INVENTORY_SCHEMA: u32 = 1;
const WIDTH: usize = 3;
const IDLE_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum State {
    #[default]
    #[serde(rename = "none")]
    Absent,
    Running,
    Paused,
    Failed,
    Done,
    Missing,
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Record {
    revision: String,
    #[serde(default)]
    transaction: Option<String>,
    pub state: State,
    names: Vec<String>,
    completed: Vec<String>,
    error: Option<String>,
    files: usize,
    total: u64,
    finished: usize,
    bytes: u64,
    reused: usize,
    resumed: usize,
    restarted: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    pub dir: Option<String>,
    pub default_dir: String,
    pub volume: String,
    pub free: Option<u64>,
    pub ready: bool,
    pub version: String,
    pub newer_than: Option<String>,
    pub local_only: bool,
    pub can_check: bool,
    pub target_version: Option<String>,
    pub offer: Option<update::Offer>,
    pub groups: Vec<Group>,
    pub catalog_bytes: u64,
    pub active: Vec<Active>,
    pub speed: u64,
    #[serde(flatten)]
    pub record: Record,
}

#[derive(Debug, Clone, Serialize)]
pub struct Active {
    path: String,
    bytes: u64,
    size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    recovery: Option<String>,
}

impl Record {
    fn load(dir: &Path) -> Result<Option<Self>> {
        let file = dir.join(RECORD);
        if !file.try_exists()? {
            return Ok(None);
        }
        ensure!(!file.is_symlink(), "下载记录不能是符号链接");
        Ok(Some(serde_json::from_slice(&fs::read(file)?)?))
    }

    fn save(&self, dir: &Path) -> Result<()> {
        replace(&dir.join(RECORD), self)
    }

    fn ready(&self) -> bool {
        self.completed.iter().any(|name| name != FONT)
            && self.completed.iter().any(|name| name == FONT)
    }
}

// 总目录本身保留上游内容和摘要。仅在响应查看器请求时过滤未就绪的集。
pub fn available(dir: &Path) -> Result<Option<Vec<String>>> {
    ensure!(
        !dir.join(update::JOURNAL).exists(),
        "正在切换数据版本，请稍后重新载入"
    );
    Ok(Record::load(dir)?.map(|record| {
        if record.ready() {
            record
                .completed
                .into_iter()
                .filter(|name| {
                    let root = dir.join("data").join(name);
                    manifest::NAMES.contains(&name.as_str())
                        && root.join("manifest.json").is_file()
                        && root.join("labels/coverage.json").is_file()
                })
                .collect()
        } else {
            vec![]
        }
    }))
}

fn replace(path: &Path, value: &impl Serialize) -> Result<()> {
    let tmp = path.with_extension("json.tmp");
    ensure!(!tmp.is_symlink(), "临时记录不能是符号链接");
    fs::write(&tmp, serde_json::to_vec(value)?)?;
    fs::rename(tmp, path)?;
    Ok(())
}

fn load_inventory(dir: &Path) -> Option<CachedInventory> {
    let path = dir.join(INVENTORY_CACHE);
    if path
        .symlink_metadata()
        .is_ok_and(|metadata| metadata.is_file() && metadata.len() <= 1 << 20)
    {
        serde_json::from_slice(&fs::read(path).ok()?).ok()
    } else {
        None
    }
}

fn save_inventory(dir: &Path, inventory: &CachedInventory) -> Result<()> {
    fs::create_dir_all(dir).context("创建应用配置目录失败")?;
    replace(&dir.join(INVENTORY_CACHE), inventory)
}

fn check_volume(path: &Path) -> Result<()> {
    ensure!(path.is_absolute(), "请使用绝对路径");
    #[cfg(target_os = "macos")]
    if path.starts_with("/Volumes") {
        use std::os::unix::fs::MetadataExt;
        let mount = PathBuf::from(volume(path));
        ensure!(
            mount.is_dir() && mount.metadata()?.dev() != fs::metadata("/Volumes")?.dev(),
            "请先挂载 {}",
            mount.display()
        );
    }
    Ok(())
}

/// 目录所在磁盘的剩余空间；目录还不存在时往上找最近的已存在的上级目录。
fn free_space(path: &Path) -> Option<u64> {
    let mut at = Some(path);
    while let Some(dir) = at {
        if dir.exists() {
            return fs4::available_space(dir).ok();
        }
        at = dir.parent();
    }
    None
}

fn gigabytes(bytes: u64) -> String {
    format!("{:.1} GB", bytes as f64 / 1e9)
}

/// 目录所在的「盘」，给「空间不够」的提示用：Windows 上是盘符（`D:`）或共享（`\\主机\共享`）；
/// macOS、Linux 上是 `/Volumes/` 下的卷，其余都在启动盘上。只看路径，不问文件系统。
fn volume(dir: &Path) -> String {
    use std::path::{Component, Prefix};
    let mut parts = dir.components();
    match parts.next() {
        Some(Component::Prefix(prefix)) => match prefix.kind() {
            Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => {
                format!("{}:", char::from(letter))
            }
            Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
                format!(
                    "\\\\{}\\{}",
                    server.to_string_lossy(),
                    share.to_string_lossy()
                )
            }
            _ => prefix.as_os_str().to_string_lossy().into_owned(),
        },
        Some(Component::RootDir) => match (parts.next(), parts.next()) {
            (Some(Component::Normal(first)), Some(name)) if first == "Volumes" => {
                format!("/Volumes/{}", name.as_os_str().to_string_lossy())
            }
            _ => "本机磁盘".into(),
        },
        _ => "本机磁盘".into(),
    }
}

fn space_problem(free: Option<u64>, needed: u64, dir: &Path) -> Option<String> {
    match free {
        Some(free) if free < needed => {
            let volume = volume(dir);
            // 盘符、卷名后面留个空格，「本机磁盘」后面不留
            let gap = if volume == "本机磁盘" { "" } else { " " };
            Some(format!(
                "磁盘空间不够：{volume}{gap}只剩 {}，这次下载还需要约 {}",
                gigabytes(free),
                gigabytes(needed)
            ))
        }
        _ => None,
    }
}

struct Progress {
    record: Record,
    active: Vec<Active>,
    received: u64,
    since: Instant,
    speed: u64,
}

impl Progress {
    fn recovery(&mut self, path: &str, message: String) {
        if let Some(file) = self.active.iter_mut().find(|f| f.path == path) {
            file.recovery = Some(message);
        }
    }

    fn snapshot(&self) -> Record {
        let mut record = self.record.clone();
        record.bytes += self.active.iter().map(|a| a.bytes).sum::<u64>();
        record
    }

    fn update(&mut self, path: &str, bytes: u64, received: usize) {
        if let Some(file) = self.active.iter_mut().find(|f| f.path == path) {
            file.bytes = bytes;
        }
        self.received += received as u64;
        let seconds = self.since.elapsed().as_secs_f64();
        if seconds >= 0.5 {
            self.speed = (self.received as f64 / seconds) as u64;
            self.received = 0;
            self.since = Instant::now();
        }
    }
}

struct Job {
    manifest: Arc<Manifest>,
    install: Option<PathBuf>,
    dir: PathBuf,
    stop: CancellationToken,
    progress: Mutex<Progress>,
}

impl Job {
    fn new(
        dir: PathBuf,
        manifest: Arc<Manifest>,
        record: Record,
        install: Option<PathBuf>,
    ) -> Self {
        Self {
            dir,
            manifest,
            install,
            stop: CancellationToken::new(),
            progress: Mutex::new(Progress {
                record,
                active: vec![],
                received: 0,
                since: Instant::now(),
                speed: 0,
            }),
        }
    }

    fn root(&self) -> &Path {
        self.install.as_deref().unwrap_or(&self.dir)
    }

    // 重新校验发现缺失或损坏时立即撤回完成标记，即使后续下载失败或中途退出。
    fn invalidate(&self, name: &str) -> Result<()> {
        let mut p = self.progress.lock().unwrap();
        if let Some(index) = p.record.completed.iter().position(|s| s == name) {
            p.record.completed.remove(index);
            p.record.save(&self.dir)?;
        }
        Ok(())
    }
}

fn lock_dir(dir: &Path) -> Result<fs::File> {
    let lock_path = dir.join(".kxzd.lock");
    ensure!(
        !dir.is_symlink() && !lock_path.is_symlink(),
        "下载目录或锁不能是符号链接"
    );
    let lock = fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(lock_path)?;
    lock.try_lock().context("此目录正在被另一个下载任务使用")?;
    Ok(lock)
}

pub struct Downloader {
    manifest: Arc<Manifest>,
    client: reqwest::Client,
    config_dir: PathBuf,
    inventory: Mutex<Option<CachedInventory>>,
    selected: Mutex<Option<PathBuf>>,
    newer_than: Mutex<Option<String>>,
    default_dir: PathBuf,
    backoff: Duration,
    running: Mutex<Option<Arc<Job>>>,
    candidate: Mutex<Option<update::Candidate>>,
    cached: Mutex<Option<Arc<Manifest>>>,
    control: tokio::sync::Mutex<()>,
}

#[derive(Clone, Deserialize, Serialize)]
struct CachedInventory {
    schema: u32,
    dir: PathBuf,
    revision: String,
    fingerprint: String,
    inventory: local::Inventory,
}

impl Downloader {
    pub fn new(manifest: Manifest, config_dir: PathBuf, default_dir: PathBuf) -> io::Result<Self> {
        Self::with(
            manifest,
            config_dir,
            default_dir,
            Duration::from_secs(1),
            true,
        )
    }

    /// `proxy` 关掉、`backoff` 调短是给测试用的：测试连的是本机的假来源，不经系统代理。
    pub(crate) fn with(
        manifest: Manifest,
        config_dir: PathBuf,
        default_dir: PathBuf,
        backoff: Duration,
        proxy: bool,
    ) -> io::Result<Self> {
        let mut builder = reqwest::Client::builder()
            .user_agent(concat!("kxzd-dataset-desktop/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(IDLE_TIMEOUT)
            .read_timeout(IDLE_TIMEOUT);
        // 测试连的是本机的假来源，不经系统代理
        if !proxy {
            builder = builder.no_proxy();
        }
        let client = builder.build().map_err(io::Error::other)?;

        // 只读兼容旧版指针；用户选择的目录始终优先。新版本仅保存 settings.json。
        let legacy = (config_dir != default_dir)
            .then(|| fs::read(config_dir.join(POINTER)).ok())
            .flatten()
            .and_then(|bytes| serde_json::from_slice::<PathBuf>(&bytes).ok())
            .filter(|p| {
                p.is_absolute()
                    && (p.join(RECORD).is_file()
                        || p.join(".index.json").is_file()
                        || p.join(manifest::CATALOG).is_file())
            });
        let worker = Self {
            manifest: Arc::new(manifest),
            client,
            inventory: Mutex::new(load_inventory(&config_dir)),
            config_dir,
            selected: Mutex::new(legacy),
            newer_than: Mutex::new(None),
            default_dir,
            backoff,
            running: Mutex::new(None),
            candidate: Mutex::new(None),
            cached: Mutex::new(None),
            control: tokio::sync::Mutex::new(()),
        };
        Ok(worker)
    }

    fn job(&self) -> Option<Arc<Job>> {
        self.running.lock().unwrap().clone()
    }

    pub fn newer_than(&self) -> Option<String> {
        self.newer_than.lock().unwrap().clone()
    }

    fn last_dir(&self) -> PathBuf {
        self.selected
            .lock()
            .unwrap()
            .clone()
            .unwrap_or_else(|| self.default_dir.clone())
    }

    /// 显式选择（包括离线外置盘）、旧版指针和已使用的默认目录均可交接。
    #[cfg(target_os = "macos")]
    pub fn migration_dir(&self) -> Option<PathBuf> {
        let selected = self.selected.lock().unwrap().clone();
        selected.or_else(|| self.default_dir.is_dir().then(|| self.default_dir.clone()))
    }

    fn inventory(&self, dir: &Path, manifest: &Manifest) -> local::Inventory {
        let fingerprint = local::fingerprint(dir, manifest);
        if let Some(cached) = self
            .inventory
            .lock()
            .unwrap()
            .as_ref()
            .filter(|cached| {
                cached.schema == INVENTORY_SCHEMA
                    && cached.dir == dir
                    && cached.revision == manifest.revision
                    && cached.fingerprint == fingerprint
            })
            .cloned()
        {
            return cached.inventory.clone();
        }

        let found = local::inspect(dir, manifest);
        let cached = CachedInventory {
            schema: INVENTORY_SCHEMA,
            dir: dir.to_owned(),
            revision: manifest.revision.clone(),
            fingerprint,
            inventory: found.clone(),
        };
        *self.inventory.lock().unwrap() = Some(cached.clone());
        if let Err(error) = save_inventory(&self.config_dir, &cached) {
            tracing::warn!(%error, "保存本地数据识别结果失败");
        }
        found
    }

    fn invalidate_inventory(&self) {
        *self.inventory.lock().unwrap() = None;
    }

    pub fn select(&self, path: PathBuf) {
        *self.selected.lock().unwrap() = Some(path);
        *self.running.lock().unwrap() = None;
        *self.candidate.lock().unwrap() = None;
        *self.newer_than.lock().unwrap() = None;
        *self.cached.lock().unwrap() = None;
    }

    pub async fn changing(&self) -> Result<tokio::sync::MutexGuard<'_, ()>> {
        let guard = self.control.lock().await;
        self.idle()?;
        Ok(guard)
    }

    fn saved(&self, dir: &Path) -> Record {
        let read = || -> Result<Record> {
            check_volume(dir)?;
            ensure!(
                dir.is_dir() || (!dir.try_exists()? && dir == self.default_dir),
                "数据集目录不可用，请检查磁盘。"
            );
            let m = self.installed(dir)?;
            let mut record = Record::load(dir)?.unwrap_or_default();
            if record.state != State::Running {
                let found = self.inventory(dir, &m);
                record.completed = found.completed;
                if record.state == State::Absent && !record.completed.is_empty() {
                    record.state = State::Done;
                    record.names = record
                        .completed
                        .iter()
                        .filter(|n| *n != FONT)
                        .cloned()
                        .collect();
                }
            }
            Ok(record)
        };
        read().unwrap_or_else(|e| Record {
            state: State::Missing,
            error: Some(format!("{e:#}")),
            ..Default::default()
        })
    }

    /// 可用的已下载分集目录。其他文件仍可以从固定的在线清单读取。
    pub fn available_dir(&self) -> Option<PathBuf> {
        let dir = self.last_dir();
        crate::site::dataset_problem(Some(&dir))
            .is_none()
            .then_some(dir)
    }

    /// 只读取固定下载清单中的路径。线上文件在进入 WebView 前校验长度与 SHA-256。
    pub async fn remote_file(&self, path: &str) -> Result<Option<Vec<u8>>> {
        let Some(file) = self.manifest.files.iter().find(|file| file.path == path) else {
            return Ok(None);
        };
        let url = format!("{}/{}", self.manifest.base.trim_end_matches('/'), file.path);
        let response = self
            .client
            .get(url)
            .header("Accept-Encoding", "identity")
            .send()
            .await
            .with_context(|| format!("在线资源请求失败 {path}"))?;
        if response.status().as_u16() == 404 {
            return Ok(None);
        }
        ensure!(
            response.status().is_success(),
            "在线资源返回 {} {path}",
            response.status()
        );
        let bytes = response
            .bytes()
            .await
            .with_context(|| format!("在线资源读取失败 {path}"))?;
        ensure!(
            bytes.len() as u64 == file.size,
            "在线资源长度与清单不符 {path}"
        );
        ensure!(
            format!("{:x}", Sha256::digest(&bytes)).eq_ignore_ascii_case(&file.sha256),
            "在线资源摘要与清单不符 {path}"
        );
        Ok(Some(bytes.to_vec()))
    }

    pub fn remote_digest(&self, path: &str) -> Option<&str> {
        self.manifest
            .files
            .iter()
            .find(|file| file.path == path)
            .map(|file| file.sha256.as_str())
    }

    /// 优先使用本地齐全的一套字体。缺少文件时，样式表只能引用固定线上清单能补齐的文件。
    pub fn use_legacy_fonts(&self, dir: Option<&Path>) -> bool {
        let local = |path: &&str| dir.is_some_and(|root| root.join(path).is_file());
        if release::WYD.iter().all(local) {
            return false;
        }
        if release::LEGACY_WYD.iter().all(local) {
            return true;
        }
        let available = |path: &&str| local(path) || self.remote_digest(path).is_some();
        !release::WYD.iter().all(available) && release::LEGACY_WYD.iter().all(available)
    }

    pub fn remote_revision_id(&self) -> String {
        format!("modelscope-{}", &self.manifest.revision[..8])
    }

    pub fn installed_version(&self, dir: &Path) -> Option<String> {
        if !dir.join(RECORD).is_file() {
            return local::version(dir);
        }
        let m = self.installed(dir).ok()?;
        (!m.version.is_empty()).then(|| m.version.clone())
    }

    pub fn status(&self) -> Status {
        let mut active = vec![];
        let mut speed = 0;
        let active_job = self
            .job()
            .filter(|job| job.progress.lock().unwrap().record.state != State::Done);
        let (dir, mut record, target_version) = if let Some(job) = active_job {
            let p = job.progress.lock().unwrap();
            if p.record.state == State::Running {
                active = p.active.clone();
                if p.since.elapsed() < Duration::from_secs(2) {
                    speed = p.speed;
                }
            }
            let pending = job.install.is_some() && p.record.state != State::Done;
            (
                job.root().to_owned(),
                p.snapshot(),
                pending.then(|| job.manifest.version.clone()),
            )
        } else {
            let dir = self.last_dir();
            let saved = self.saved(&dir);
            (dir, saved, None)
        };
        if record.state != State::Running
            && record.state != State::Absent
            && record.state != State::Missing
            && !dir.is_dir()
        {
            record.state = State::Missing;
            record.error = Some("下载目录不可用，请检查磁盘。".into());
        }
        let mut manifest = self
            .installed(&dir)
            .unwrap_or_else(|_| self.manifest.clone());
        let pending = self.candidate.lock().unwrap();
        let offer = pending.as_ref().filter(|c| c.dir == dir);
        if record.state == State::Absent {
            if let Some(c) = offer.filter(|c| c.offer.fresh) {
                manifest = c.target.clone();
            }
            record.revision = manifest.revision.clone();
        }
        let local_only = !dir.join(RECORD).is_file() && record.state == State::Done;
        let version = local::version(&dir)
            .filter(|v| {
                local_only || release::number(v).ok() > release::number(&manifest.version).ok()
            })
            .unwrap_or_else(|| {
                if local_only || record.state == State::Missing {
                    String::new()
                } else {
                    manifest.version.clone()
                }
            });
        Status {
            dir: Some(dir.display().to_string()),
            newer_than: self.newer_than(),
            local_only,
            default_dir: self.default_dir.display().to_string(),
            volume: volume(&dir),
            free: free_space(&dir),
            // 更新暂存期间，旧版仍由阅读器提供，即使比对发现需要修复的文件。
            ready: (record.ready() || target_version.is_some())
                && crate::site::dataset_problem(Some(&dir)).is_none(),
            groups: manifest.groups.clone(),
            catalog_bytes: manifest.files[manifest.catalog].size,
            version,
            can_check: self.manifest.base == release::base(&self.manifest.revision),
            target_version,
            offer: offer.map(|c| c.offer.clone()),
            active,
            speed,
            record,
        }
    }

    fn prepare(
        &self,
        dir: &Path,
        names: Vec<String>,
        manifest: &Manifest,
    ) -> Result<(Record, fs::File)> {
        let plan = manifest.plan(&names)?;
        check_volume(dir)?;
        ensure!(!dir.is_symlink(), "下载目录不能是符号链接");
        ensure!(
            dir == self.default_dir || dir.is_dir(),
            "数据集目录不可用，请检查磁盘。"
        );
        ensure!(
            !local::newer(dir, &manifest.version)?,
            "本地版本更新，已保留本地数据。"
        );
        fs::create_dir_all(dir).context("创建下载目录失败")?;
        let found = local::inspect(dir, manifest);
        if !dir.join(RECORD).try_exists()? && !found.recognized {
            let index = dir.join(".index.json");
            if index.try_exists()? {
                ensure!(!index.is_symlink(), "文件索引不能是符号链接");
                // 兼容 Python 版的缓存。比较全部路径、大小和摘要，保留它已有的 .part。
                let rows: Vec<(String, u64, String)> = serde_json::from_slice(&fs::read(&index)?)?;
                ensure!(
                    rows.iter()
                        .map(|(p, s, h)| (p, *s, h))
                        .eq(manifest.files.iter().map(|f| (&f.path, f.size, &f.sha256))),
                    "此目录的文件索引与当前版本不同"
                );
            } else {
                for entry in fs::read_dir(dir)? {
                    let name = entry?.file_name();
                    ensure!(
                        name == ".DS_Store"
                            || name == ".kxzd.lock"
                            || name == ".kxzd-modelscope.json.tmp",
                        "这个目录已经有文件，请选择空目录或有效的数据集目录"
                    );
                }
            }
        }
        let lock = lock_dir(dir)?;
        update::recover(dir)?;
        let previous = Record::load(dir)?.unwrap_or_default();
        ensure!(
            previous.revision.is_empty() || previous.revision == manifest.revision,
            "下载记录版本不一致"
        );
        let mut record = Record {
            revision: manifest.revision.clone(),
            names,
            state: State::Running,
            files: plan.len(),
            completed: found.completed,
            ..Default::default()
        };
        let mut needed = 0;
        let keep_fonts = record.completed.iter().any(|n| n == FONT);
        for i in plan {
            let file = &manifest.files[i];
            record.total += file.size;
            // 普通补下载只复用本地已校验的字体。换成远端版本需要显式下载更新。
            if keep_fonts && file.group() == Some(FONT) {
                record.finished += 1;
                record.reused += 1;
                record.bytes += file.size;
                continue;
            }
            if !fs::metadata(dir.join(&file.path)).is_ok_and(|m| m.len() == file.size) {
                let partial =
                    fs::metadata(dir.join(format!("{}.part", file.path))).map_or(0, |m| m.len());
                needed += file.size - partial.min(file.size);
            }
        }
        if let Some(reason) = space_problem(free_space(dir), needed, dir) {
            anyhow::bail!(reason);
        }
        self.save_manifest(dir, manifest)?;
        record.save(dir)?;
        Ok((record, lock))
    }

    pub async fn start(
        self: &Arc<Self>,
        dir: Option<PathBuf>,
        names: Option<Vec<String>>,
    ) -> Result<Status, String> {
        let _guard = self.control.lock().await;
        self.idle().map_err(|e| e.to_string())?;
        let dir = dir.unwrap_or_else(|| self.last_dir());
        if dir != self.last_dir() {
            return Err("数据集目录已更改".into());
        }
        let worker = self.clone();
        let path = dir.clone();
        let (record, lock, manifest) = tokio::task::spawn_blocking(move || -> Result<_> {
            check_volume(&path)?;
            update::recover_if_needed(&path)?;
            let mut manifest = worker.installed(&path)?;
            ensure!(
                worker.newer_than.lock().unwrap().is_none(),
                "本地版本更新，无需下载。"
            );
            if !path.join(RECORD).try_exists()? {
                let fresh = worker
                    .candidate
                    .lock()
                    .unwrap()
                    .as_ref()
                    .filter(|c| c.dir == path && (c.offer.fresh || c.offer.files == 0))
                    .map(|c| c.target.clone());
                manifest = fresh.unwrap_or(manifest);
            }
            let names = names.unwrap_or_else(|| worker.saved(&path).names);
            let (record, lock) = worker.prepare(&path, names, &manifest)?;
            Ok((record, lock, manifest))
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("{e:#}"))?;
        *self.candidate.lock().unwrap() = None;
        let job = Arc::new(Job::new(dir, manifest, record, None));
        *self.running.lock().unwrap() = Some(job.clone());
        tokio::spawn(self.clone().run(job, lock));
        Ok(self.status())
    }

    pub fn pause(&self) {
        if let Some(job) = self.job() {
            job.stop.cancel();
        }
    }

    pub async fn resume_on_launch(self: &Arc<Self>) {
        let dir = self.last_dir();
        if let Err(e) = update::recover_if_needed(&dir) {
            tracing::warn!("恢复上次数据集更新失败 {e:#}");
            return;
        }
        let Ok(Some(saved)) = Record::load(&dir) else {
            return;
        };
        if saved.state == State::Running {
            if let Err(error) = self
                .start(Some(dir.clone()), Some(saved.names.clone()))
                .await
            {
                tracing::warn!("上次下载未恢复 {error}");
                if self.job().is_none() {
                    let record = Record {
                        state: State::Failed,
                        error: Some(error),
                        ..saved
                    };
                    let manifest = self
                        .installed(&dir)
                        .unwrap_or_else(|_| self.manifest.clone());
                    *self.running.lock().unwrap() =
                        Some(Arc::new(Job::new(dir, manifest, record, None)));
                }
            }
        }
    }

    async fn run(self: Arc<Self>, job: Arc<Job>, lock: fs::File) {
        let result = match &job.install {
            Some(dir) => self.update(&job, dir).await,
            None => self.download(&job).await,
        };
        self.invalidate_inventory();
        let mut p = job.progress.lock().unwrap();
        let mut snapshot = p.snapshot();
        let committed = job.install.is_some() && snapshot.transaction.is_some();
        snapshot.state = if job.stop.is_cancelled() && !committed {
            State::Paused
        } else if let Err(error) = result {
            snapshot.error = Some(format!("{error:#}"));
            State::Failed
        } else {
            State::Done
        };
        if job.install.is_none() {
            if let Err(error) = snapshot.save(&job.dir) {
                snapshot.state = State::Failed;
                snapshot.error = Some(format!("保存下载记录失败 {error}"));
            }
        }
        drop(lock);
        p.active.clear();
        p.record = snapshot;
    }

    async fn download(self: &Arc<Self>, job: &Arc<Job>) -> Result<()> {
        let names = job.progress.lock().unwrap().record.names.clone();
        for (index, group) in job.manifest.groups.iter().enumerate() {
            if index != 0 && !names.contains(&group.name) {
                continue;
            }
            if job.stop.is_cancelled() {
                break;
            }
            let keep_fonts = index == 0
                && job
                    .progress
                    .lock()
                    .unwrap()
                    .record
                    .completed
                    .contains(&group.name);
            if !keep_fonts {
                self.several(job, &group.indices).await?;
            }
            if job.stop.is_cancelled() {
                break;
            }
            if index != 0 {
                let (root, manifest, group) =
                    (job.dir.clone(), job.manifest.clone(), group.clone());
                tokio::task::spawn_blocking(move || {
                    reader::build(&root, &root, &manifest, &group, &Default::default())
                })
                .await??;
            }
            {
                let mut p = job.progress.lock().unwrap();
                if !p.record.completed.contains(&group.name) {
                    p.record.completed.push(group.name.clone());
                }
                p.record.save(&job.dir)?;
            }
            if index == 0 && !names.is_empty() {
                self.several(job, &[job.manifest.catalog]).await?;
            }
        }
        Ok(())
    }

    async fn several(self: &Arc<Self>, job: &Arc<Job>, indices: &[usize]) -> Result<()> {
        let mut queue = indices.iter();
        let mut tasks = JoinSet::new();
        loop {
            while tasks.len() < WIDTH && !job.stop.is_cancelled() {
                let Some(&i) = queue.next() else {
                    break;
                };
                let (worker, job) = (self.clone(), job.clone());
                tasks.spawn(async move {
                    let f = &job.manifest.files[i];
                    worker.fetch(&job, f).await.with_context(|| f.path.clone())
                });
            }
            tokio::select! {
              _ = job.stop.cancelled() => { tasks.shutdown().await; return Ok(()); },
              result = tasks.join_next() => match result {
                None => return Ok(()),
                Some(Ok(Ok(()))) => (),
                Some(result) => { tasks.shutdown().await; return result?; }
              }
            }
        }
    }
}
