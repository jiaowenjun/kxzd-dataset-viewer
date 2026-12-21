//! 下载数据集：按内置的清单（downloads.json，由 scripts/fetch-downloads.ts 生成）把发行附件
//! 与高清包下到本地，逐包核对 SHA-256、解包，最后得到一个可以直接打开的数据集目录。
//! 不依赖 Tauri，服务层与桌面壳共用。
//!
//! 目标目录里的 `.kxzd-download.json` 记着哪些包已经完成，没下完的包留在 `.parts/` 里：
//! 关窗、崩溃之后从断点接着下。应用配置目录里的 download.json 记着上一次下载到哪个目录。
//! 发行附件不带 catalog/，查看器只凭目录条目的 `original` 字段换高清原图，所以解包之后照
//! viewer/prepare.ts 的 viewerCatalog 生成 catalog/，只给已经下到原图的页写 `original`。

use std::{
  collections::{BTreeMap, HashSet},
  fs::File,
  io::{self, Read},
  path::{Path, PathBuf},
  sync::{
    atomic::{AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex,
  },
  time::Duration,
};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::sync::watch;
use tokio_util::sync::CancellationToken;

const EMBEDDED: &str = include_str!("downloads.json");

/// 目标目录里的进度记录，没下完的包放在 `.parts/`
const RECORD: &str = ".kxzd-download.json";
const PARTS: &str = ".parts";
/// 应用配置目录里记着上一次下载到哪个目录
const POINTER: &str = "download.json";
/// 同时下几个包
const WIDTH: usize = 3;
/// 空间余量：没下完的包解包时整包和解开的文件短暂并存
const HEADROOM: u64 = 1 << 30;
/// 连续这么多次没有进展就判失败
const ATTEMPTS: u32 = 10;
/// 摘要对不上时整包重下几次
const HASH_ATTEMPTS: u32 = 3;
/// 一次失败之后又下到这么多字节，失败次数重新算
const PROGRESS: u64 = 1 << 20;

// --------------------------------------------------------------------------- //
// 清单
// --------------------------------------------------------------------------- //

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
  pub version: String,
  pub pages: u32,
  pub start: u32,
  pub end: u32,
  /// 来源名 → 包所在目录的地址，拼上包名就是下载地址
  pub sources: BTreeMap<String, String>,
  pub packages: Vec<Package>,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Package {
  pub name: String,
  pub source: String,
  pub tier: Tier,
  /// 包的字节数
  pub size: u64,
  /// 解开之后的字节数
  pub unpacked: u64,
  pub sha256: String,
}

/// 预览与标注在前，高清原图在后；下完前一档就可以先浏览。
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Tier {
  Previews,
  Originals,
}

impl Manifest {
  pub fn parse(json: &str) -> Result<Manifest, String> {
    let manifest: Manifest = serde_json::from_str(json).map_err(|error| format!("下载清单读不懂：{error}"))?;
    let mut names = HashSet::new();
    for package in &manifest.packages {
      if !manifest.sources.contains_key(&package.source) {
        return Err(format!("下载清单里 {} 的来源 {} 没有地址", package.name, package.source));
      }
      if !names.insert(&package.name) {
        return Err(format!("下载清单里 {} 出现了两次", package.name));
      }
    }
    Ok(manifest)
  }

  /// 编进二进制的清单；联调时用 KXZD_DOWNLOAD_MANIFEST 换成别的文件。
  pub fn load() -> Manifest {
    match std::env::var_os("KXZD_DOWNLOAD_MANIFEST") {
      Some(file) => {
        let json = std::fs::read_to_string(file).expect("读不到 KXZD_DOWNLOAD_MANIFEST");
        Manifest::parse(&json).expect("KXZD_DOWNLOAD_MANIFEST 读不懂")
      }
      None => Manifest::embedded(),
    }
  }

  pub fn embedded() -> Manifest {
    Manifest::parse(EMBEDDED).expect("内置的下载清单读不懂")
  }

  pub fn url(&self, package: &Package) -> String {
    format!("{}{}", self.sources[&package.source], package.name)
  }

  /// 这一档的包在清单里的序号
  fn tier(&self, tier: Tier) -> impl Iterator<Item = usize> + '_ {
    self.packages.iter().enumerate().filter(move |(_, package)| package.tier == tier).map(|(at, _)| at)
  }

  fn total(&self) -> u64 {
    self.packages.iter().map(|package| package.size).sum()
  }

  /// 还没下完的包解开后还要占多少空间；都下完了就是 0。
  fn needed(&self, done: &HashSet<String>) -> u64 {
    let pending = |tier: Tier| self.tier(tier).filter(|at| !done.contains(&self.packages[*at].name));
    let unpacked: u64 = pending(Tier::Previews).chain(pending(Tier::Originals)).map(|at| self.packages[at].unpacked).sum();
    if unpacked == 0 { 0 } else { unpacked + HEADROOM }
  }

  fn part(&self, dir: &Path, at: usize) -> PathBuf {
    dir.join(PARTS).join(format!("{}.part", self.packages[at].name))
  }
}

// --------------------------------------------------------------------------- //
// 进度记录
// --------------------------------------------------------------------------- //

/// 目标目录里的 `.kxzd-download.json`。
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Record {
  version: String,
  /// 目录是不是下载器自己建的；取消时自己建的目录一并删掉
  created: bool,
  done: Vec<String>,
  #[serde(default)]
  paused: bool,
  #[serde(default)]
  error: Option<String>,
}

impl Record {
  fn new(version: &str, created: bool) -> Record {
    Record { version: version.into(), created, done: Vec::new(), paused: false, error: None }
  }

  /// 读不到、读不懂都当作没有。
  fn load(dir: &Path) -> Option<Record> {
    serde_json::from_slice(&std::fs::read(dir.join(RECORD)).ok()?).ok()
  }

  /// 先写临时文件再改名，写到一半退出也不会留下读不懂的记录。
  fn save(&self, dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut json = serde_json::to_vec(self)?;
    json.push(b'\n');
    replace(&dir.join(RECORD), &json)
  }
}

/// 先写临时文件再改名。
fn replace(path: &Path, bytes: &[u8]) -> io::Result<()> {
  let temporary = path.with_extension("tmp");
  std::fs::write(&temporary, bytes)?;
  std::fs::rename(&temporary, path)
}

fn pointer(config_dir: &Path) -> Option<PathBuf> {
  #[derive(Deserialize)]
  struct Pointer {
    dir: PathBuf,
  }
  let pointer: Pointer = serde_json::from_slice(&std::fs::read(config_dir.join(POINTER)).ok()?).ok()?;
  Some(pointer.dir)
}

fn remember(config_dir: &Path, dir: &Path) {
  let mut json = serde_json::to_vec(&serde_json::json!({ "dir": dir })).expect("目录序列化失败");
  json.push(b'\n');
  if let Err(error) = std::fs::create_dir_all(config_dir).and_then(|()| replace(&config_dir.join(POINTER), &json)) {
    tracing::warn!("记不住下载目录: {error}");
  }
}

fn forget(config_dir: &Path) {
  let _ = std::fs::remove_file(config_dir.join(POINTER));
}

fn part_len(path: &Path) -> u64 {
  std::fs::metadata(path).map(|meta| meta.len()).unwrap_or(0)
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
      Prefix::Disk(letter) | Prefix::VerbatimDisk(letter) => format!("{}:", char::from(letter)),
      Prefix::UNC(server, share) | Prefix::VerbatimUNC(server, share) => {
        format!("\\\\{}\\{}", server.to_string_lossy(), share.to_string_lossy())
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
      Some(format!("磁盘空间不够：{volume}{gap}只剩 {}，这次下载还需要约 {}", gigabytes(free), gigabytes(needed)))
    }
    _ => None,
  }
}

// --------------------------------------------------------------------------- //
// 状态
// --------------------------------------------------------------------------- //

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
  /// 还没有下载过
  #[serde(rename = "none")]
  Absent,
  Running,
  Paused,
  Failed,
  Done,
  /// 上次下载的目录不在了（例如外置盘没接上）
  Missing,
}

/// 给界面看的一次快照。
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
  pub state: State,
  /// 这次下载的目录；没有下载过时为 `None`
  pub dir: Option<String>,
  pub default_dir: String,
  pub version: String,
  pub pages: u32,
  pub start: u32,
  pub end: u32,
  /// 已经下载的字节数，没下完的包算已经落盘的部分
  pub bytes: u64,
  pub total: u64,
  /// 全部解开之后的字节数
  pub unpacked: u64,
  pub previews_done: usize,
  pub previews_total: usize,
  pub originals_done: usize,
  pub originals_total: usize,
  /// 预览与标注已经齐了，可以先浏览
  pub ready: bool,
  /// 目标目录所在磁盘的剩余空间
  pub free: Option<u64>,
  /// `free` 是哪个盘的：Windows 上是盘符（`D:`），macOS、Linux 上是卷或「本机磁盘」
  pub volume: String,
  /// 下完还需要约多少空间
  pub needed: u64,
  pub error: Option<String>,
}

impl Status {
  /// 还没下完（在下载、暂停、出错、目录不见了）；打开着数据集时界面靠它决定要不要带进度条。
  pub fn incomplete(&self) -> bool {
    matches!(self.state, State::Running | State::Paused | State::Failed | State::Missing)
  }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Outcome {
  Complete,
  Stopped,
  Failed(String),
}

// --------------------------------------------------------------------------- //
// 下载器
// --------------------------------------------------------------------------- //

pub struct Downloader {
  manifest: Arc<Manifest>,
  client: reqwest::Client,
  config_dir: PathBuf,
  default_dir: PathBuf,
  /// 重试间隔的基数
  backoff: Duration,
  /// 最近一次启动的任务，跑完也留着：进度以它为准，再点开始才换新的
  running: Mutex<Option<Arc<Job>>>,
  /// 下完时的回调（打开这个数据集）
  on_complete: Mutex<Option<Box<dyn Fn(&Path) + Send + Sync>>>,
}

/// 一次下载任务。
struct Job {
  dir: PathBuf,
  /// 目录是不是下载器自己建的
  created: bool,
  stop: CancellationToken,
  progress: Progress,
  /// 进度记录一次只让一个包改
  saving: Mutex<()>,
  outcome: Mutex<Option<Outcome>>,
  /// 任务结束时置真
  finished: watch::Sender<bool>,
}

/// 进度表：哪些包下完了，每个包落盘了多少。
struct Progress {
  done: Mutex<HashSet<String>>,
  bytes: Vec<AtomicU64>,
}

impl Progress {
  fn new(manifest: &Manifest, done: &[String], bytes: impl Fn(usize) -> u64) -> Progress {
    Progress {
      done: Mutex::new(done.iter().cloned().collect()),
      bytes: (0..manifest.packages.len()).map(|at| AtomicU64::new(bytes(at))).collect(),
    }
  }

  fn done(&self) -> HashSet<String> {
    self.done.lock().expect("进度锁中毒").clone()
  }

  fn contains(&self, name: &str) -> bool {
    self.done.lock().expect("进度锁中毒").contains(name)
  }

  fn names(&self) -> Vec<String> {
    let mut names: Vec<String> = self.done.lock().expect("进度锁中毒").iter().cloned().collect();
    names.sort();
    names
  }

  fn complete(&self, name: &str, at: usize, size: u64) {
    self.done.lock().expect("进度锁中毒").insert(name.to_owned());
    self.bytes[at].store(size, Ordering::Relaxed);
  }

  /// 照现在的进度生成记录文件的内容。
  fn record(&self, version: &str, created: bool) -> Record {
    Record { version: version.into(), created, done: self.names(), paused: false, error: None }
  }
}

enum Failure {
  Stopped,
  Error(String),
}

impl Downloader {
  pub fn new(manifest: Manifest, config_dir: PathBuf, default_dir: PathBuf) -> io::Result<Self> {
    Self::with(manifest, config_dir, default_dir, Duration::from_secs(1), true)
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
      .connect_timeout(Duration::from_secs(30))
      // 连接挂住超过一分钟就当断线，从断点重连
      .read_timeout(Duration::from_secs(60));
    // 测试连的是本机的假来源，不经系统代理
    if !proxy {
      builder = builder.no_proxy();
    }
    let client = builder.build().map_err(io::Error::other)?;

    Ok(Self {
      manifest: Arc::new(manifest),
      client,
      config_dir,
      default_dir,
      backoff,
      running: Mutex::new(None),
      on_complete: Mutex::new(None),
    })
  }

  /// 下完时的回调。
  pub fn set_on_complete(&self, listener: impl Fn(&Path) + Send + Sync + 'static) {
    *self.on_complete.lock().expect("回调锁中毒") = Some(Box::new(listener));
  }

  fn job(&self) -> Option<Arc<Job>> {
    self.running.lock().expect("任务锁中毒").clone()
  }

  pub fn status(&self) -> Status {
    if let Some(job) = self.job() {
      let state = match job.outcome.lock().expect("任务锁中毒").clone() {
        None => (State::Running, None),
        Some(Outcome::Complete) => (State::Done, None),
        Some(Outcome::Stopped) => (State::Paused, None),
        Some(Outcome::Failed(error)) => (State::Failed, Some(error)),
      };
      let done = job.progress.done();
      let bytes = &job.progress.bytes;
      return self.describe(Some(job.dir.clone()), &done, |at| bytes[at].load(Ordering::Relaxed), state.0, state.1);
    }
    // 不在跑：看上一次下载到哪儿
    let Some(dir) = pointer(&self.config_dir) else {
      return self.describe(None, &HashSet::new(), |_| 0, State::Absent, None);
    };
    let placed = dir.clone();
    let part_bytes = move |at: usize| part_len(&self.manifest.part(&placed, at));
    match Record::load(&dir) {
      Some(record) if record.version == self.manifest.version => {
        let complete = record.done.len() == self.manifest.packages.len();
        let (state, error) = match (complete, record.error) {
          (true, _) => (State::Done, None),
          (false, Some(error)) => (State::Failed, Some(error)),
          (false, None) => (State::Paused, None),
        };
        let done = record.done.iter().cloned().collect();
        self.describe(Some(dir), &done, part_bytes, state, error)
      }
      _ if !dir.is_dir() => self.describe(Some(dir), &HashSet::new(), |_| 0, State::Missing, None),
      // 目录在，但里面是别的版本的记录、或者读不出进度记录
      _ => self.describe(None, &HashSet::new(), |_| 0, State::Absent, None),
    }
  }

  /// 面板里换了保存目录、还没开始下时：剩余空间、还要占多少空间按那个目录算。
  /// 那个目录里要是留着这个版本没下完的进度，只有没下完的包还要占空间。
  pub fn status_at(&self, dir: &Path) -> Status {
    let mut status = self.status();
    let dir = crate::server::absolute(dir.to_path_buf());
    let shown = dir.display().to_string();
    if status.dir.as_deref() == Some(shown.as_str()) {
      return status;
    }
    let done: HashSet<String> = Record::load(&dir)
      .filter(|record| record.version == self.manifest.version)
      .map(|record| record.done.iter().cloned().collect())
      .unwrap_or_default();
    status.free = free_space(&dir);
    status.volume = volume(&dir);
    status.needed = self.manifest.needed(&done);
    status
  }

  fn describe(
    &self,
    dir: Option<PathBuf>,
    done: &HashSet<String>,
    bytes: impl Fn(usize) -> u64,
    state: State,
    error: Option<String>,
  ) -> Status {
    let count = |tier: Tier| self.manifest.tier(tier).filter(|at| done.contains(&self.manifest.packages[*at].name)).count();
    let previews_done = count(Tier::Previews);
    let previews_total = self.manifest.tier(Tier::Previews).count();
    let place = dir.as_deref().unwrap_or(self.default_dir.as_path());
    Status {
      bytes: self
        .manifest
        .packages
        .iter()
        .enumerate()
        .map(|(at, package)| if done.contains(&package.name) { package.size } else { bytes(at).min(package.size) })
        .sum(),
      total: self.manifest.total(),
      unpacked: self.manifest.packages.iter().map(|package| package.unpacked).sum(),
      needed: self.manifest.needed(done),
      previews_done,
      previews_total,
      originals_done: count(Tier::Originals),
      originals_total: self.manifest.tier(Tier::Originals).count(),
      ready: previews_total > 0 && previews_done == previews_total,
      state,
      dir: dir.as_ref().map(|dir| dir.display().to_string()),
      default_dir: self.default_dir.display().to_string(),
      version: self.manifest.version.clone(),
      pages: self.manifest.pages,
      start: self.manifest.start,
      end: self.manifest.end,
      free: free_space(place),
      volume: volume(place),
      error,
    }
  }

  /// 开始下载，或者接着上次的下。目录：这次给的 > 上次下载的 > 默认的。
  pub async fn start(self: &Arc<Self>, dir: Option<PathBuf>) -> Result<Status, String> {
    if self.job().is_some_and(|job| !*job.finished.borrow()) {
      return Ok(self.status());
    }
    let dir = dir
      .map(crate::server::absolute)
      .or_else(|| pointer(&self.config_dir))
      .unwrap_or_else(|| self.default_dir.clone());
    let mut record = self.prepare(&dir)?;
    let done: HashSet<String> = record.done.iter().cloned().collect();
    if let Some(problem) = space_problem(free_space(&dir), self.manifest.needed(&done), &dir) {
      return Err(problem);
    }
    record.paused = false;
    record.error = None;
    record.save(&dir).map_err(|error| format!("写不进下载目录 {}：{error}", dir.display()))?;
    remember(&self.config_dir, &dir);
    let progress = Progress::new(&self.manifest, &record.done, |at| part_len(&self.manifest.part(&dir, at)));
    let job = Arc::new(Job {
      dir: dir.clone(),
      created: record.created,
      stop: CancellationToken::new(),
      progress,
      saving: Mutex::new(()),
      outcome: Mutex::new(None),
      finished: watch::channel(false).0,
    });
    *self.running.lock().expect("任务锁中毒") = Some(job.clone());
    let downloader = self.clone();
    tokio::spawn(async move { downloader.run(job).await });
    Ok(self.status())
  }

  /// 目标目录要么是新的，要么是空的，要么是上次没下完的那个。
  fn prepare(&self, dir: &Path) -> Result<Record, String> {
    if !dir.exists() {
      std::fs::create_dir_all(dir).map_err(|error| format!("建不了目录 {}：{error}", dir.display()))?;
      return Ok(Record::new(&self.manifest.version, true));
    }
    if !dir.is_dir() {
      return Err(format!("不是目录：{}", dir.display()));
    }
    if let Some(record) = Record::load(dir) {
      return if record.version == self.manifest.version {
        Ok(record)
      } else {
        Err(format!("{} 里是另一个版本（{}）的下载数据，请换一个空目录", dir.display(), record.version))
      };
    }
    let unreadable = |error: io::Error| format!("读不了目录 {}：{error}", dir.display());
    match std::fs::read_dir(dir).map_err(unreadable)?.next() {
      Some(entry) => {
        entry.map_err(unreadable)?;
        Err(format!("{} 里已经有文件，请选一个空目录", dir.display()))
      }
      None => Ok(Record::new(&self.manifest.version, false)),
    }
  }

  /// 暂停：落盘的部分留着，下次从断点接着下。
  pub fn pause(&self) {
    if let Some(job) = self.job().filter(|job| !*job.finished.borrow()) {
      job.stop.cancel();
    }
  }

  /// 取消：停下，删掉没下完的目录。不是这个版本下载目录的不动。
  pub async fn cancel(&self) -> io::Result<()> {
    // 在跑：等它停下来（它先把进度记录写好再收尾）。锁只在这一句里拿着，不跨 await
    let job = self.running.lock().expect("任务锁中毒").take();
    if let Some(job) = job {
      job.stop.cancel();
      let mut finished = job.finished.subscribe();
      let _ = finished.wait_for(|finished| *finished).await;
      self.discard(&job.dir)?;
    } else if let Some(dir) = pointer(&self.config_dir) {
      self.discard(&dir)?;
    } else {
      return Ok(());
    }
    forget(&self.config_dir);
    Ok(())
  }

  /// 启动时接着上次的下：用户自己暂停的、出错停下的、已经下完的都不自动续。
  pub async fn resume_on_launch(self: &Arc<Self>) {
    let Some(dir) = pointer(&self.config_dir) else { return };
    match Record::load(&dir) {
      Some(record)
        if record.version == self.manifest.version
          && !record.paused
          && record.error.is_none()
          && record.done.len() < self.manifest.packages.len() =>
      {
        if let Err(problem) = self.start(None).await {
          tracing::warn!("没有接着下载数据集: {problem}");
        }
      }
      _ => {}
    }
  }

  /// 取消时清场：自己建的目录整个删掉，用户给的空目录只清空内容。
  fn discard(&self, dir: &Path) -> io::Result<()> {
    if !dir.exists() {
      return Ok(());
    }
    let record = Record::load(dir);
    if record.as_ref().is_some_and(|record| record.version != self.manifest.version) {
      return Ok(());
    }
    if record.is_some_and(|record| record.created) {
      return std::fs::remove_dir_all(dir);
    }
    for entry in std::fs::read_dir(dir)? {
      let entry = entry?;
      if entry.file_type()?.is_dir() { std::fs::remove_dir_all(entry.path())? } else { std::fs::remove_file(entry.path())? }
    }
    Ok(())
  }

  /// 任务主体：两档依次下，结束时把结果写进进度记录。
  async fn run(self: Arc<Self>, job: Arc<Job>) {
    let dir = &job.dir;
    tracing::info!("开始下载数据集 {}：{}", self.manifest.version, dir.display());
    let outcome = match self.download(&job).await {
      Ok(()) => Outcome::Complete,
      Err(Failure::Stopped) => Outcome::Stopped,
      Err(Failure::Error(message)) => Outcome::Failed(message),
    };
    let mut record = job.progress.record(&self.manifest.version, job.created);
    match &outcome {
      // 半截的包不再需要。进度记录和指针留着：下次启动还认得这个目录是下好的，
      // 示例提示条上给的是「打开数据集」，目录不在了也说得出原因
      Outcome::Complete => {
        let _ = std::fs::remove_dir_all(dir.join(PARTS));
        tracing::info!("数据集 {} 下好了：{}", self.manifest.version, dir.display());
        let listener = self.on_complete.lock().expect("回调锁中毒");
        if let Some(listener) = listener.as_ref() {
          listener(dir);
        }
      }
      Outcome::Stopped => record.paused = true,
      Outcome::Failed(message) => {
        record.paused = false;
        record.error = Some(message.clone());
        tracing::warn!("下载没有完成：{message}");
      }
    }
    if let Err(error) = record.save(dir) {
      tracing::warn!("写不下进度记录: {error}");
    }
    *job.outcome.lock().expect("任务锁中毒") = Some(outcome);
    job.finished.send_replace(true);
  }

  /// 预览与标注在前，高清原图在后。前一档里带清单的那个包最后单独下：根下有了 manifest.json，
  /// App 才把目录当数据集，它最后出现就不会打开一个只有清单的半成品。
  async fn download(self: &Arc<Self>, job: &Arc<Job>) -> Result<(), Failure> {
    let pending = |tier: Tier| -> Vec<usize> {
      self.manifest.tier(tier).filter(|at| !job.progress.contains(&self.manifest.packages[*at].name)).collect()
    };
    let previews = pending(Tier::Previews);
    let split = previews.len().saturating_sub(1);
    self.several(job, previews[..split].to_vec()).await?;
    self.several(job, previews[split..].to_vec()).await?;
    self.several(job, pending(Tier::Originals)).await
  }

  /// 几个包同时下，各自取下一个没下的；有一个确定失败，其余的下完手上的就停。
  async fn several(self: &Arc<Self>, job: &Arc<Job>, packages: Vec<usize>) -> Result<(), Failure> {
    let next = Arc::new(AtomicUsize::new(0));
    let failure: Arc<Mutex<Option<Failure>>> = Arc::default();
    let mut workers = tokio::task::JoinSet::new();
    for _ in 0..packages.len().min(WIDTH) {
      let (downloader, job, packages, failure, next) =
        (self.clone(), job.clone(), packages.clone(), failure.clone(), next.clone());
      workers.spawn(async move {
        loop {
          if job.stop.is_cancelled() || failure.lock().expect("失败锁中毒").is_some() {
            break;
          }
          let taken = next.fetch_update(Ordering::SeqCst, Ordering::SeqCst, |at| (at < packages.len()).then_some(at + 1));
          let Ok(at) = taken else { break };
          if let Err(error) = downloader.fetch(&job, packages[at]).await {
            if let Failure::Error(message) = &error {
              tracing::warn!("{} 没下成：{message}", downloader.manifest.packages[packages[at]].name);
            }
            let mut first = failure.lock().expect("失败锁中毒");
            if first.is_none() {
              *first = Some(error);
            }
            break;
          }
        }
      });
    }
    while workers.join_next().await.is_some() {}
    let failure = failure.lock().expect("失败锁中毒").take();
    failure.map_or(Ok(()), Err)
  }

  /// 下一个包：下到 `.parts/<包名>.part`，核对摘要，解包。断了从落盘的字节数接着要；服务端不按
  /// 区间应答（GitHub 的缓存节点会对区间请求成片回 501）就整包重下。
  async fn fetch(self: &Arc<Self>, job: &Arc<Job>, at: usize) -> Result<(), Failure> {
    let package = &self.manifest.packages[at];
    let name = &package.name;
    let part = self.manifest.part(&job.dir, at);
    let url = self.manifest.url(package);
    let counter = &job.progress.bytes[at];
    if let Some(parent) = part.parent() {
      tokio::fs::create_dir_all(parent)
        .await
        .map_err(|error| Failure::Error(format!("建不了目录 {}：{error}", parent.display())))?;
    }
    let mut attempts = 0;
    let mut restarts = 0;
    let mut mismatches = 0;
    // 区间请求被拒之后改用整包请求
    let mut ranged = true;

    'package: loop {
      // ---- 下到 part：落盘的字节数就是接着要的起点 ----
      loop {
        stopped(job)?;
        let mut offset = part_len(&part).min(package.size);
        if offset == package.size {
          break;
        }
        let plain = offset == 0 || !ranged;
        if plain && offset > 0 {
          discard_part(&part, counter).await?;
          offset = 0;
        }
        let request = if plain {
          self.client.get(&url)
        } else {
          self.client.get(&url).header(reqwest::header::RANGE, format!("bytes={offset}-"))
        };
        let mut response = tokio::select! {
          _ = job.stop.cancelled() => return Err(Failure::Stopped),
          response = request.send() => match response {
            Ok(response) => response,
            Err(error) => {
              self.wait(job, &mut attempts, format!("{name}：{}", short(error))).await?;
              continue;
            }
          },
        };
        let status = response.status().as_u16();
        let starts_there = content_range(&response).is_some_and(|(start, total)| start == offset && total == package.size);
        // 服务端没按区间来：落盘的部分作废，整包重下；区间请求被缓存节点拒了（501）就改用整包请求
        let unwanted = status == 416
          || status == 200 && offset > 0
          || status == 206 && !starts_there
          || status == 501 && !plain;
        if unwanted {
          restarts += 1;
          if restarts > 3 {
            return Err(Failure::Error(format!("{name} 的下载地址不按区间应答（HTTP {status}）")));
          }
          ranged = status != 501 && ranged;
          discard_part(&part, counter).await?;
          continue;
        }
        if matches!(status, 408 | 429 | 500..=599) {
          self.wait(job, &mut attempts, format!("{name}（HTTP {status}）")).await?;
          continue;
        }
        if status != 200 && status != 206 {
          return Err(Failure::Error(format!("下载地址失效：{name}（HTTP {status}）")));
        }
        restarts = 0;

        // 追加写
        let mut file = tokio::fs::OpenOptions::new()
          .create(true)
          .append(true)
          .open(&part)
          .await
          .map_err(|error| Failure::Error(format!("写不了 {}：{error}", part.display())))?;
        let mut since = 0;
        let delivered = loop {
          tokio::select! {
            _ = job.stop.cancelled() => break Err(None),
            chunk = response.chunk() => match chunk {
              Ok(Some(bytes)) => {
                file.write_all(&bytes).await.map_err(|error| Failure::Error(format!("写不了 {}：{error}", part.display())))?;
                since += bytes.len() as u64;
                counter.fetch_add(bytes.len() as u64, Ordering::Relaxed);
                if since >= PROGRESS {
                  attempts = 0;
                  since = 0;
                }
              }
              Ok(None) => break Ok(()),
              Err(error) => break Err(Some(error)),
            },
          }
        };
        // tokio 的文件写入先攒在内存里，放手之后由后台线程落盘。不先 flush 就去读长度会读到旧值，
        // 续传的起点就错了，所以中断、出错、下完各条路都先 flush。
        file.flush().await.map_err(|error| Failure::Error(format!("写不了 {}：{error}", part.display())))?;
        drop(file);
        match delivered {
          Err(None) => return Err(Failure::Stopped),
          Err(Some(error)) => {
            self.wait(job, &mut attempts, format!("{name}：{}", short(error))).await?;
            continue;
          }
          Ok(()) => {}
        }
        // 落盘的比清单里记的长：来源给的不是这个包。和摘要对不上同样数着次数，数满了就报错，不一声不响地反复重下
        let landed = part_len(&part);
        if landed > package.size {
          discard_part(&part, counter).await?;
          mismatches += 1;
          if mismatches >= HASH_ATTEMPTS {
            return Err(Failure::Error(format!("{name} 下下来了 {landed} 字节，比清单里记的 {} 字节长", package.size)));
          }
          continue;
        }
      }

      // ---- 核对摘要 ----
      let hashing = part.clone();
      let digest = tokio::task::spawn_blocking(move || sha256_file(&hashing))
        .await
        .map_err(|error| Failure::Error(format!("核对 {name} 的线程出了问题：{error}")))?
        .map_err(|error| Failure::Error(format!("读不了 {}：{error}", part.display())))?;
      if digest == package.sha256 {
        break 'package;
      }
      mismatches += 1;
      discard_part(&part, counter).await?;
      if mismatches >= HASH_ATTEMPTS {
        return Err(Failure::Error(format!("{name} 下下来了，但 SHA-256 对不上（{}）", &digest[..16])));
      }
      tracing::warn!("{name} 的 SHA-256 对不上，重下");
      attempts = 0;
    }

    // ---- 解包，记账 ----
    let dir = job.dir.clone();
    let archive = part.clone();
    tokio::task::spawn_blocking(move || unpack(&archive, &dir))
      .await
      .map_err(|error| Failure::Error(format!("解包 {name} 的线程出了问题：{error}")))?
      .map_err(|error| Failure::Error(format!("解包失败：{name}：{error}")))?;
    let _ = std::fs::remove_file(&part);
    job.progress.complete(name, at, package.size);
    {
      let _saving = job.saving.lock().expect("进度锁中毒");
      if let Err(error) = job.progress.record(&self.manifest.version, job.created).save(&job.dir) {
        tracing::warn!("写不下进度记录: {error}");
      }
    }
    // 页目跟着现状走：下到原图的页从此有高清图
    let dir = job.dir.clone();
    if let Err(error) = tokio::task::spawn_blocking(move || write_catalogs(&dir)).await.map_err(io::Error::other).and_then(|result| result) {
      tracing::warn!("写不了 catalog：{error}");
    }
    tracing::info!("下好了 {name}（{}/{}）", job.progress.names().len(), self.manifest.packages.len());
    Ok(())
  }

  /// 一次失败：计到次数，等一会儿再试。
  async fn wait(&self, job: &Job, attempts: &mut u32, what: String) -> Result<(), Failure> {
    *attempts += 1;
    if *attempts >= ATTEMPTS {
      return Err(Failure::Error(format!("网络不通，试了 {} 次都不行：{what}", ATTEMPTS)));
    }
    let backoff = (self.backoff * (1 << (*attempts - 1).min(6))).min(Duration::from_secs(60));
    tokio::select! {
      _ = job.stop.cancelled() => Err(Failure::Stopped),
      _ = tokio::time::sleep(backoff) => Ok(()),
    }
  }
}

// --------------------------------------------------------------------------- //
// 落盘的细节
// --------------------------------------------------------------------------- //

fn stopped(job: &Job) -> Result<(), Failure> {
  if job.stop.is_cancelled() { Err(Failure::Stopped) } else { Ok(()) }
}

/// 应答头 Content-Range：`bytes <起>-<止>/<总长>`。
fn content_range(response: &reqwest::Response) -> Option<(u64, u64)> {
  let header = response.headers().get(reqwest::header::CONTENT_RANGE)?.to_str().ok()?;
  let (range, total) = header.strip_prefix("bytes ")?.split_once('/')?;
  Some((range.split_once('-')?.0.parse().ok()?, total.parse().ok()?))
}

/// 错误的原话里带着长长的地址，界面只要原因。
fn short(error: reqwest::Error) -> String {
  error.without_url().to_string()
}

async fn discard_part(part: &Path, counter: &AtomicU64) -> Result<(), Failure> {
  counter.store(0, Ordering::Relaxed);
  match tokio::fs::remove_file(part).await {
    Err(error) if error.kind() != io::ErrorKind::NotFound => Err(Failure::Error(format!("删不了 {}：{error}", part.display()))),
    _ => Ok(()),
  }
}

fn sha256_file(path: &Path) -> io::Result<String> {
  let mut file = File::open(path)?;
  let mut hasher = Sha256::new();
  let mut buffer = vec![0; 1 << 20];
  loop {
    let read = file.read(&mut buffer)?;
    if read == 0 {
      return Ok(format!("{:x}", hasher.finalize()));
    }
    hasher.update(&buffer[..read]);
  }
}

/// 把包里的文件解到目录下。条目名只能落在目录之内（`site::resolve`），符号链接一律拒绝。
fn unpack(archive: &Path, dir: &Path) -> io::Result<()> {
  let shown = archive.display();
  let mut zip = zip::ZipArchive::new(File::open(archive)?).map_err(|error| io::Error::other(error.to_string()))?;
  for index in 0..zip.len() {
    let mut entry = zip.by_index(index).map_err(|error| io::Error::other(error.to_string()))?;
    if entry.is_dir() {
      continue;
    }
    let name = entry.name().map_err(|error| io::Error::other(error.to_string()))?.into_owned();
    if entry.is_symlink() {
      return Err(io::Error::other(format!("{shown} 里有符号链接：{name}")));
    }
    let Some(target) = crate::site::resolve(dir, &name) else {
      return Err(io::Error::other(format!("{shown} 里有越界的路径：{name:?}")));
    };
    if let Some(parent) = target.parent() {
      std::fs::create_dir_all(parent)?;
    }
    io::copy(&mut entry, &mut File::create(&target)?)?;
  }
  Ok(())
}

/// 照 viewer/prepare.ts 的 viewerCatalog 生成 catalog/：有了站点清单才写；高清原图下到哪一页，
/// 哪一页的条目才有 `original`。内容没变的桶不重写。
fn write_catalogs(dir: &Path) -> io::Result<()> {
  let Ok(bytes) = std::fs::read(dir.join("manifest.json")) else {
    return Ok(());
  };
  let manifest: Value = serde_json::from_slice(&bytes)?;
  let Some(pages) = manifest.get("pages").and_then(Value::as_array) else {
    return Ok(());
  };
  let mut buckets: BTreeMap<u64, Vec<Value>> = BTreeMap::new();
  for entry in pages {
    let Some(page) = entry.get("page").and_then(Value::as_u64) else {
      continue;
    };
    let mut item = entry.clone();
    if let Some(original) = original(entry, page, dir) {
      item["original"] = Value::String(original);
    }
    buckets.entry(page / 100).or_default().push(item);
  }
  std::fs::create_dir_all(dir.join("catalog"))?;
  for (bucket, entries) in buckets {
    let path = dir.join("catalog").join(format!("{bucket}.json"));
    write_if_changed(&path, &serde_json::to_vec(&entries)?)?;
  }
  Ok(())
}

/// 预览图是 `images/<桶>/kwyd-<页>.webp` 时，原图按约定在 `images/original/<桶>/kwyd-<页>.jpg`；
/// 文件在才写进目录。
fn original(entry: &Value, page: u64, dir: &Path) -> Option<String> {
  let image = entry.get("image")?.as_str()?;
  if image != format!("images/{:03}/kwyd-{page:05}.webp", page / 100) || !entry.get("preview").is_some_and(Value::is_object) {
    return None;
  }
  let path = format!("images/original/{:03}/kwyd-{page:05}.jpg", page / 100);
  dir.join(&path).is_file().then(|| format!("./{path}"))
}

fn write_if_changed(path: &Path, bytes: &[u8]) -> io::Result<()> {
  if std::fs::read(path).is_ok_and(|current| current == bytes) {
    return Ok(());
  }
  replace(path, bytes)
}

// --------------------------------------------------------------------------- //
// 测试用的假来源
// --------------------------------------------------------------------------- //

/// 几个包放在内存里的下载来源：按区间应答，还能给某个包的先后请求排故障。服务层的测试也用它。
#[cfg(test)]
pub(crate) mod testing {
  use super::{
    Digest, Downloader, Duration, Manifest, Package, Record, Sha256, State, Status, Tier, remember,
  };
  use std::{
    collections::{HashMap, VecDeque},
    io::{self, Write},
    path::Path,
    sync::{Arc, Mutex},
  };
  use tokio::io::{AsyncReadExt, AsyncWriteExt};

  /// 给某个包的请求排的故障，按先后顺序各用一次，用完就正常应答。
  #[derive(Clone, Debug)]
  pub(crate) enum Behavior {
    /// 报着整包的长度，只发前 n 字节就断线
    Truncate(usize),
    /// 只回一个状态码
    Status(u16),
    /// 不理区间，整包应答
    IgnoreRange,
    /// 内容错一个字节
    Corrupt,
    /// 正文比清单里记的整包长
    Long,
    /// 拖着不应答，等到放行才回
    Hold(Arc<tokio::sync::Semaphore>),
  }

  pub(crate) struct Source {
    pub manifest: Manifest,
    /// 收到的请求：包名与 Range 头
    pub requests: Arc<Mutex<Vec<(String, Option<String>)>>>,
    files: Arc<HashMap<String, Arc<Vec<u8>>>>,
    script: Arc<Mutex<HashMap<String, VecDeque<Behavior>>>>,
  }

  impl Source {
    /// 给某个包的接下来几个请求排故障。
    pub(crate) fn script(&self, name: &str, behaviors: impl IntoIterator<Item = Behavior>) {
      self.script.lock().unwrap().insert(name.into(), behaviors.into_iter().collect());
    }

    /// 某个包收到的请求的 Range 头，按先后。
    pub(crate) fn ranges(&self, name: &str) -> Vec<Option<String>> {
      self.requests.lock().unwrap().iter().filter(|(path, _)| path == name).map(|(_, range)| range.clone()).collect()
    }

    /// 等到某个包收到第 count 个请求。
    pub(crate) async fn requested(&self, name: &str, count: usize) {
      let deadline = std::time::Instant::now() + Duration::from_secs(30);
      while self.ranges(name).len() < count {
        assert!(std::time::Instant::now() < deadline, "{name} 一直没有收到第 {count} 个请求");
        tokio::time::sleep(Duration::from_millis(5)).await;
      }
    }
  }

  /// 打一个 zip：以 .json 结尾的条目用 deflate，其余存储，照着真实的包。
  pub(crate) fn zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    for (name, content) in entries {
      let method = if name.ends_with(".json") { zip::CompressionMethod::Deflated } else { zip::CompressionMethod::Stored };
      writer.start_file(*name, zip::write::SimpleFileOptions::default().compression_method(method)).unwrap();
      writer.write_all(content).unwrap();
    }
    writer.finish().unwrap().into_inner()
  }

  /// 一个下载器：配置目录和默认目录都在临时目录里，重试不等，不经系统代理。
  /// 带 `--nocapture` 跑时能看到假来源收到的每个请求。
  pub(crate) fn downloader(manifest: Manifest) -> (Arc<Downloader>, tempfile::TempDir) {
    let _ = tracing_subscriber::fmt().with_test_writer().with_max_level(tracing::Level::DEBUG).try_init();
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("config");
    let default = home.path().join("数据集");
    let downloader = Downloader::with(manifest, config, default, Duration::from_millis(5), false).unwrap();
    (Arc::new(downloader), home)
  }

  /// 等任务收尾（暂停、出错、下完都算）。
  pub(crate) async fn settle(downloader: &Downloader) -> Status {
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    loop {
      let status = downloader.status();
      if status.state != State::Running || std::time::Instant::now() > deadline {
        return status;
      }
      tokio::time::sleep(Duration::from_millis(5)).await;
    }
  }

  /// 像是关窗时还在下：目录里有进度记录、没有暂停，应用配置目录记着它。
  pub(crate) fn interrupted(downloader: &Downloader, dir: &Path) {
    std::fs::create_dir_all(dir).unwrap();
    Record::new(&downloader.manifest.version, false).save(dir).unwrap();
    remember(&downloader.config_dir, dir);
  }

  /// 一套小号的假数据集：预览档三个包（标注、预览图、最后是带站点清单的 web），高清档一个包，
  /// 只给第 312 页原图。两个来源名指向同一个地址。
  pub(crate) async fn sample() -> Source {
    let site = serde_json::json!({
      "version": "test",
      "pages": [
        { "page": 312, "image": "images/003/kwyd-00312.webp", "width": 1891, "height": 3284, "sha256": "312",
          "preview": { "width": 830, "height": 1441, "sha256": "p312" }, "annotation": "annotations/kwyd-00312.json.gz" },
        { "page": 313, "image": "images/003/kwyd-00313.webp", "width": 1918, "height": 3279, "sha256": "313",
          "preview": { "width": 830, "height": 1419, "sha256": "p313" }, "annotation": "annotations/kwyd-00313.json.gz" }
      ]
    })
    .to_string();
    let source = source(&[
      (Tier::Previews, "annotations.zip", &[
        ("annotations/kwyd-00312.json.gz", b"\x1f\x8b\x08\x00gzip 312".as_slice()),
        ("annotations/kwyd-00313.json.gz", b"\x1f\x8b\x08\x00gzip 313".as_slice()),
      ]),
      (Tier::Previews, "images.zip", &[
        ("images/003/kwyd-00312.webp", b"RIFF\x00\x00\x00\x00WEBP 312".as_slice()),
        ("images/003/kwyd-00313.webp", b"RIFF\x00\x00\x00\x00WEBP 313".as_slice()),
      ]),
      (Tier::Previews, "web.zip", &[("manifest.json", site.as_bytes()), ("fonts.css", b"@font-face {}".as_slice())]),
      (Tier::Originals, "originals.zip", &[
        ("images/original/003/kwyd-00312.jpg", b"\xff\xd8\xff\xe0jpg 312".as_slice()),
        ("annotations/kwyd-00312.json", b"{\"page\":312}".as_slice()),
      ]),
    ])
    .await;
    source
  }

  async fn source(tiered: &[(Tier, &str, &[(&str, &[u8])])]) -> Source {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}/", listener.local_addr().unwrap());
    let mut files = HashMap::new();
    let mut packages = Vec::new();
    for (tier, name, entries) in tiered {
      let bytes = Arc::new(zip(entries));
      packages.push(Package {
        name: name.to_string(),
        source: match tier {
          Tier::Previews => "release",
          Tier::Originals => "huggingface",
        }
        .into(),
        tier: *tier,
        size: bytes.len() as u64,
        unpacked: entries.iter().map(|(_, content)| content.len() as u64).sum(),
        sha256: format!("{:x}", Sha256::digest(&bytes[..])),
      });
      files.insert(name.to_string(), bytes);
    }
    let source = Source {
      manifest: Manifest {
        version: "test".into(),
        pages: 2,
        start: 312,
        end: 313,
        sources: [("release".to_string(), base.clone()), ("huggingface".to_string(), base)].into_iter().collect(),
        packages,
      },
      requests: Arc::default(),
      files: Arc::new(files),
      script: Arc::default(),
    };
    // 一个只认 GET 的 HTTP/1.1 服务：读完请求头就应答，每次应答完就关连接
    let (requests, files, script) = (source.requests.clone(), source.files.clone(), source.script.clone());
    tokio::spawn(async move {
      while let Ok((mut stream, _)) = listener.accept().await {
        let (requests, files, script) = (requests.clone(), files.clone(), script.clone());
        tokio::spawn(async move {
          let _ = serve(&mut stream, &requests, &files, &script).await;
        });
      }
    });
    source
  }

  async fn serve(
    stream: &mut tokio::net::TcpStream,
    requests: &Mutex<Vec<(String, Option<String>)>>,
    files: &HashMap<String, Arc<Vec<u8>>>,
    script: &Mutex<HashMap<String, VecDeque<Behavior>>>,
  ) -> io::Result<()> {
    let mut head = Vec::new();
    let mut buffer = [0; 4096];
    loop {
      let read = stream.read(&mut buffer).await?;
      if read == 0 {
        return Ok(());
      }
      head.extend_from_slice(&buffer[..read]);
      if head.windows(4).any(|window| window == b"\r\n\r\n") {
        break;
      }
    }
    let head = String::from_utf8_lossy(&head);
    let mut lines = head.lines();
    let name = lines
      .next()
      .and_then(|line| line.split_whitespace().nth(1))
      .map(|path| path.trim_start_matches('/').to_owned())
      .unwrap_or_default();
    let name = name.as_str();
    let range = lines.find_map(|line| line.strip_prefix("range: ").map(str::to_owned));
    let behavior = script.lock().unwrap().get_mut(name).and_then(VecDeque::pop_front);
    requests.lock().unwrap().push((name.to_owned(), range.clone()));
    let port = stream.local_addr().map(|address| address.port()).unwrap_or_default();
    tracing::debug!(port, name, ?range, ?behavior, "假来源收到请求");
    let Some(file) = files.get(name) else {
      return stream.write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").await;
    };
    if let Some(Behavior::Status(code)) = behavior {
      let head = format!("HTTP/1.1 {code} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      return stream.write_all(head.as_bytes()).await;
    }
    let start = match &range {
      Some(range) if !matches!(behavior, Some(Behavior::IgnoreRange)) => {
        range.trim_start_matches("bytes=").split('-').next().unwrap_or("").parse::<usize>().unwrap_or(0)
      }
      _ => 0,
    };
    let start = start.min(file.len());
    let ranged = range.is_some() && !matches!(behavior, Some(Behavior::IgnoreRange));
    let mut body = file[start..].to_vec();
    if matches!(behavior, Some(Behavior::Corrupt)) {
      body[0] ^= 0xff;
    }
    if matches!(behavior, Some(Behavior::Long)) {
      body.extend_from_slice(b"extra");
    }
    if let Some(Behavior::Hold(gate)) = &behavior {
      let _ = gate.acquire().await;
    }
    let mut head = format!(
      "HTTP/1.1 {} \r\nContent-Type: application/zip\r\nContent-Length: {}\r\nConnection: close\r\n",
      if ranged { "206 Partial Content" } else { "200 OK" },
      body.len()
    );
    if ranged {
      head.push_str(&format!("Content-Range: bytes {start}-{}/{}\r\n", file.len() - 1, file.len()));
    }
    head.push_str("\r\n");
    stream.write_all(head.as_bytes()).await?;
    let sent = match behavior {
      Some(Behavior::Truncate(count)) => body.len().min(count),
      _ => body.len(),
    };
    stream.write_all(&body[..sent]).await?;
    stream.shutdown().await
  }
}

// --------------------------------------------------------------------------- //
// 引擎的用例
// --------------------------------------------------------------------------- //

#[cfg(test)]
mod tests {
  use super::testing::{downloader, sample, settle, zip, Behavior, Source};
  use super::*;

  fn size_of(source: &Source, name: &str) -> usize {
    source.manifest.packages.iter().find(|package| package.name == name).unwrap().size as usize
  }

  /// 半截 + 拖住：先断一次线留下半截，再来一个请求拖着不应答。用来测暂停和取消。
  fn half_then_hold(source: &Source, name: &str) -> (usize, Arc<tokio::sync::Semaphore>) {
    let half = size_of(source, name) / 2;
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    source.script(name, [Behavior::Truncate(half), Behavior::Hold(gate.clone())]);
    (half, gate)
  }

  fn dir_of(status: &Status) -> PathBuf {
    PathBuf::from(status.dir.as_deref().unwrap())
  }

  // ---- 清单 ----

  #[test]
  fn the_embedded_manifest_pins_the_release() {
    let manifest = Manifest::embedded();
    assert_eq!(manifest.version, "0.0.1");
    assert_eq!((manifest.start, manifest.end, manifest.pages), (312, 7731, 6772));
    let names = |tier: Tier| manifest.tier(tier).map(|at| manifest.packages[at].name.as_str()).collect::<Vec<_>>();
    assert_eq!(names(Tier::Previews).len(), 10);
    assert_eq!(names(Tier::Originals).len(), 75);
    // 带站点清单的包在预览档的最后
    assert!(names(Tier::Previews).last().unwrap().ends_with("-web.zip"));
    // 地址钉在版本上，不是会漂的分支名
    let revision = manifest.sources["huggingface"].split("/resolve/").nth(1).unwrap();
    assert_eq!(revision.trim_end_matches('/').len(), 40, "{revision}");
    assert!(manifest.sources["release"].ends_with("/download/v0.0.1/"), "{}", manifest.sources["release"]);
    for package in &manifest.packages {
      assert_eq!(package.sha256.len(), 64, "{}", package.name);
      assert!(package.size > 0 && package.unpacked >= package.size / 2, "{}", package.name);
    }
    let gigabytes = |bytes: u64| bytes as f64 / 1e9;
    assert!((13.0..14.0).contains(&gigabytes(manifest.total())), "{}", manifest.total());
    let unpacked: u64 = manifest.packages.iter().map(|package| package.unpacked).sum();
    assert!((14.5..15.5).contains(&gigabytes(unpacked)), "{unpacked}");
  }

  #[test]
  fn a_manifest_naming_an_unknown_source_is_rejected() {
    assert!(Manifest::parse(r#"{"version":"t","pages":0,"start":0,"end":0,"sources":{},"packages":[]}"#).is_ok());
    let package = r#"{"name":"a.zip","source":"nowhere","tier":"previews","size":1,"unpacked":1,"sha256":"x"}"#;
    assert!(Manifest::parse(&format!(r#"{{"version":"t","pages":0,"start":0,"end":0,"sources":{{}},"packages":[{package}]}}"#))
      .unwrap_err()
      .contains("nowhere"));
  }

  #[test]
  fn not_enough_space_is_explained() {
    let dir = Path::new("/data");
    let problem = space_problem(Some(1_000_000_000), 2_000_000_000, dir).unwrap();
    // 说的是哪个盘
    assert!(problem.contains("磁盘空间不够：本机磁盘只剩 1.0 GB") && problem.contains("还需要约 2.0 GB"), "{problem}");
    assert_eq!(space_problem(Some(4_000_000_000), 2_000_000_000, dir), None);
    // 查不到剩余空间就不拦
    assert_eq!(space_problem(None, 2_000_000_000, dir), None);
  }

  #[test]
  fn a_volume_is_named_by_its_mount_or_the_startup_disk() {
    assert_eq!(volume(Path::new("/")), "本机磁盘");
    assert_eq!(volume(Path::new("/Users/me/数据集")), "本机磁盘");
    assert_eq!(volume(Path::new("/Volumes/WD-2T/kxzd")), "/Volumes/WD-2T");
    assert_eq!(volume(Path::new("/Volumes/WD-2T")), "/Volumes/WD-2T");
    assert_eq!(volume(Path::new("/Volumes")), "本机磁盘");
  }

  #[cfg(windows)]
  #[test]
  fn a_windows_volume_is_named_by_drive_letter_or_share() {
    assert_eq!(volume(Path::new(r"D:\kxzd-dataset")), "D:");
    assert_eq!(volume(Path::new(r"\\server\share\kxzd")), r"\\server\share");
  }

  #[test]
  fn space_for_another_directory_is_judged_there() {
    let manifest = Manifest::parse(
      r#"{"version":"t","pages":0,"start":0,"end":0,"sources":{"release":"http://127.0.0.1:9/","huggingface":"http://127.0.0.1:9/"},"packages":[
        {"name":"a.zip","source":"release","tier":"previews","size":10,"unpacked":1000,"sha256":"a"},
        {"name":"b.zip","source":"release","tier":"previews","size":10,"unpacked":3000,"sha256":"b"}]}"#,
    )
    .unwrap();
    let (downloader, _home) = downloader(manifest);
    let elsewhere = tempfile::tempdir().unwrap();
    // 下载状态还是全局的（还没下载过），空间按问的那个目录算
    let before = downloader.status_at(elsewhere.path());
    assert_eq!((before.state.clone(), before.dir), (State::Absent, None));
    assert!(before.free.is_some());
    assert_eq!(before.volume, volume(elsewhere.path()));
    assert_eq!(before.needed, 4000 + HEADROOM);

    // 那个目录里留着这个版本没下完的进度：只有没下完的包还要占空间
    let mut record = Record::new("t", true);
    record.done.push("a.zip".into());
    record.save(elsewhere.path()).unwrap();
    assert_eq!(downloader.status_at(elsewhere.path()).needed, 3000 + HEADROOM);

    // 别的版本的进度不算
    record.version = "0.0.1".into();
    record.save(elsewhere.path()).unwrap();
    assert_eq!(downloader.status_at(elsewhere.path()).needed, 4000 + HEADROOM);

    // 问的就是这次的目录时，与普通的状态相同（剩余空间随时在变，不比它）
    assert_eq!(Status { free: None, ..downloader.status_at(&downloader.default_dir) }, Status { free: None, ..downloader.status() });
    // 目录还不存在：往上找得到已存在的上级就照常算，盘也照常说
    let unborn = elsewhere.path().join("还没建").join("更深");
    let asked = downloader.status_at(&unborn);
    assert!(asked.free.is_some());
    assert_eq!(asked.volume, volume(elsewhere.path()));
  }

  #[test]
  fn catalogs_follow_the_originals_that_arrived() {
    let dir = tempfile::tempdir().unwrap();
    let site = serde_json::json!({ "pages": [
      { "page": 312, "image": "images/003/kwyd-00312.webp", "preview": { "width": 830 }, "annotation": "annotations/kwyd-00312.json.gz" },
      { "page": 313, "image": "images/003/kwyd-00313.webp", "preview": { "width": 830 } },
      // 没有 preview 的条目不写 original，与 viewerCatalog 一致
      { "page": 314, "image": "images/003/kwyd-00314.webp" }
    ] });
    // 没有站点清单时什么都不写
    write_catalogs(dir.path()).unwrap();
    assert!(!dir.path().join("catalog").exists());

    std::fs::write(dir.path().join("manifest.json"), site.to_string()).unwrap();
    write_catalogs(dir.path()).unwrap();
    let catalog = |name: &str| -> Vec<Value> {
      serde_json::from_slice(&std::fs::read(dir.path().join("catalog").join(name)).unwrap()).unwrap()
    };
    let entries = catalog("3.json");
    assert_eq!(entries.len(), 3);
    assert!(entries.iter().all(|entry| entry.get("original").is_none()));

    let original = dir.path().join("images/original/003/kwyd-00312.jpg");
    std::fs::create_dir_all(original.parent().unwrap()).unwrap();
    std::fs::write(&original, b"jpg").unwrap();
    write_catalogs(dir.path()).unwrap();
    let entries = catalog("3.json");
    assert_eq!(entries[0]["original"], "./images/original/003/kwyd-00312.jpg");
    assert!(entries[1].get("original").is_none() && entries[2].get("original").is_none());
    // 清单里的字段原样保留
    assert_eq!(entries[0]["annotation"], "annotations/kwyd-00312.json.gz");
    // 不重写没变的文件
    let before = std::fs::metadata(dir.path().join("catalog/3.json")).unwrap().modified().unwrap();
    std::thread::sleep(Duration::from_millis(20));
    write_catalogs(dir.path()).unwrap();
    assert_eq!(std::fs::metadata(dir.path().join("catalog/3.json")).unwrap().modified().unwrap(), before);
  }

  #[test]
  fn entries_cannot_escape_the_directory() {
    let home = tempfile::tempdir().unwrap();
    let dir = home.path().join("数据集");
    std::fs::create_dir(&dir).unwrap();
    let archive = home.path().join("包.zip");
    for entry in ["../escape.txt", "/tmp/kxzd-escape.txt", "..\\escape.txt", "C:/escape.txt"] {
      std::fs::write(&archive, zip(&[(entry, b"evil".as_slice())])).unwrap();
      let error = unpack(&archive, &dir).unwrap_err().to_string();
      assert!(error.contains("越界"), "{entry}: {error}");
    }
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    assert!(!home.path().join("escape.txt").exists());
    assert!(!Path::new("/tmp/kxzd-escape.txt").exists());
  }

  #[test]
  fn a_corrupt_archive_is_reported_not_half_unpacked() {
    let home = tempfile::tempdir().unwrap();
    let archive = home.path().join("坏包.zip");
    std::fs::write(&archive, b"PK\x03\x04 not a zip").unwrap();
    assert!(unpack(&archive, home.path()).is_err());
  }

  // ---- 完整地下一遍 ----

  #[tokio::test]
  async fn downloads_every_package_and_assembles_a_dataset() {
    let source = sample().await;
    let (downloader, _home) = downloader(source.manifest.clone());
    let opened = Arc::new(Mutex::new(Vec::new()));
    downloader.set_on_complete({
      let opened = opened.clone();
      move |dir| opened.lock().unwrap().push(dir.to_path_buf())
    });
    // 剩余空间随时在变，只比其余字段
    let status = downloader.status();
    assert!(status.free.is_some());
    assert_eq!(Status { free: None, ..status }, Status {
      state: State::Absent,
      dir: None,
      default_dir: downloader.default_dir.display().to_string(),
      version: "test".into(),
      pages: 2,
      start: 312,
      end: 313,
      bytes: 0,
      total: source.manifest.total(),
      unpacked: source.manifest.packages.iter().map(|package| package.unpacked).sum::<u64>(),
      previews_done: 0,
      previews_total: 3,
      originals_done: 0,
      originals_total: 1,
      ready: false,
      free: None,
      volume: volume(&downloader.default_dir),
      needed: source.manifest.packages.iter().map(|package| package.unpacked).sum::<u64>() + HEADROOM,
      error: None,
    });

    // 不给目录就下到默认目录，目录是下载器自己建的
    assert_eq!(downloader.start(None).await.unwrap().state, State::Running);
    let status = settle(&downloader).await;
    assert_eq!(status.state, State::Done, "{status:?}");
    assert!(status.ready);
    assert_eq!((status.previews_done, status.originals_done), (3, 1));
    assert_eq!((status.bytes, status.needed), (status.total, 0));
    assert_eq!(opened.lock().unwrap().as_slice(), [dir_of(&status)]);

    let dir = dir_of(&status);
    assert_eq!(dir, downloader.default_dir);
    for file in [
      "manifest.json",
      "fonts.css",
      "images/003/kwyd-00312.webp",
      "annotations/kwyd-00312.json.gz",
      "images/original/003/kwyd-00312.jpg",
      "annotations/kwyd-00312.json",
    ] {
      assert!(dir.join(file).is_file(), "{file} 没有解开");
    }
    assert_eq!(std::fs::read(dir.join("images/original/003/kwyd-00312.jpg")).unwrap(), b"\xff\xd8\xff\xe0jpg 312");
    // 目录：只有下到原图的页有 original
    let catalog: Vec<Value> = serde_json::from_slice(&std::fs::read(dir.join("catalog/3.json")).unwrap()).unwrap();
    assert_eq!(catalog[0]["original"], "./images/original/003/kwyd-00312.jpg");
    assert!(catalog[1].get("original").is_none());
    // 半截的包清掉；进度记录和指针留着，下次启动还认得这个目录是下好的
    assert!(!dir.join(PARTS).exists());
    let record = Record::load(&dir).unwrap();
    assert_eq!((record.done.len(), record.paused, record.error.as_deref()), (source.manifest.packages.len(), false, None));
    assert_eq!(pointer(&downloader.config_dir), Some(dir.clone()));
    // 每个包都是整包请求一次
    for package in &source.manifest.packages {
      assert_eq!(source.ranges(&package.name), [None], "{}", package.name);
    }
  }

  #[tokio::test]
  async fn the_package_with_the_site_manifest_waits_for_the_rest_of_the_previews() {
    let source = sample().await;
    let gate = Arc::new(tokio::sync::Semaphore::new(0));
    source.script("annotations.zip", [Behavior::Hold(gate.clone())]);
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    source.requested("annotations.zip", 1).await;
    source.requested("images.zip", 1).await;
    tokio::time::sleep(Duration::from_millis(50)).await;
    assert!(source.ranges("web.zip").is_empty(), "带清单的包不该抢在前面下");
    assert!(!dir_of(&downloader.status()).join("manifest.json").exists());
    assert!(!downloader.status().ready);

    gate.add_permits(1);
    let status = settle(&downloader).await;
    assert_eq!(status.state, State::Done);
    assert!(status.ready);
  }

  #[tokio::test]
  async fn starting_while_running_starts_nothing_new() {
    let source = sample().await;
    let (_, gate) = half_then_hold(&source, "annotations.zip");
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    source.requested("annotations.zip", 2).await;
    let first = downloader.job().unwrap();
    assert_eq!(downloader.start(None).await.unwrap().state, State::Running);
    assert!(Arc::ptr_eq(&first, &downloader.job().unwrap()));
    gate.add_permits(1);
    assert_eq!(settle(&downloader).await.state, State::Done);
  }

  // ---- 断线与重试 ----

  #[tokio::test]
  async fn resumes_from_where_the_connection_dropped() {
    let source = sample().await;
    let size = size_of(&source, "annotations.zip");
    source.script("annotations.zip", [Behavior::Truncate(size / 2)]);
    let (downloader, _home) = downloader(source.manifest.clone());
    assert_eq!(downloader.start(None).await.unwrap().state, State::Running);
    assert_eq!(settle(&downloader).await.state, State::Done);
    assert_eq!(source.ranges("annotations.zip"), [None, Some(format!("bytes={}-", size / 2))]);
    assert_eq!(std::fs::read(dir_of(&downloader.status()).join("annotations/kwyd-00313.json.gz")).unwrap(), b"\x1f\x8b\x08\x00gzip 313");
  }

  #[tokio::test]
  async fn starts_over_when_the_server_ignores_the_range() {
    let source = sample().await;
    let size = size_of(&source, "annotations.zip");
    source.script("annotations.zip", [Behavior::Truncate(size / 2), Behavior::IgnoreRange]);
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    assert_eq!(settle(&downloader).await.state, State::Done);
    // 半截、服务端不理区间、于是丢掉半截整包重下
    assert_eq!(source.ranges("annotations.zip"), [None, Some(format!("bytes={}-", size / 2)), None]);
  }

  #[tokio::test]
  async fn switches_to_a_plain_download_when_ranges_are_rejected() {
    let source = sample().await;
    let size = size_of(&source, "annotations.zip");
    source.script("annotations.zip", [Behavior::Truncate(size / 2), Behavior::Status(501)]);
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    assert_eq!(settle(&downloader).await.state, State::Done);
    assert_eq!(source.ranges("annotations.zip"), [None, Some(format!("bytes={}-", size / 2)), None]);
  }

  #[tokio::test]
  async fn retries_after_server_errors() {
    let source = sample().await;
    source.script("annotations.zip", [Behavior::Status(503), Behavior::Status(429)]);
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    assert_eq!(settle(&downloader).await.state, State::Done);
    assert_eq!(source.ranges("annotations.zip"), [None, None, None]);
  }

  #[tokio::test]
  async fn downloads_again_when_the_hash_does_not_match() {
    let source = sample().await;
    source.script("annotations.zip", [Behavior::Corrupt]);
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    assert_eq!(settle(&downloader).await.state, State::Done);
    assert_eq!(source.ranges("annotations.zip"), [None, None]);
  }

  #[tokio::test]
  async fn gives_up_when_the_source_sends_more_than_the_manifest_records() {
    let source = sample().await;
    source.script("annotations.zip", std::iter::repeat_n(Behavior::Long, HASH_ATTEMPTS as usize));
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    let status = settle(&downloader).await;
    assert_eq!(status.state, State::Failed);
    let error = status.error.as_deref().unwrap();
    assert!(error.contains("annotations.zip") && error.contains("比清单里记的"), "{error}");
    assert_eq!(source.ranges("annotations.zip"), vec![None; HASH_ATTEMPTS as usize]);
    // 多出来的半截不留
    assert!(!dir_of(&status).join(PARTS).join("annotations.zip.part").exists());
  }

  #[tokio::test]
  async fn gives_up_after_too_many_failures_and_picks_up_when_asked_again() {
    let source = sample().await;
    source.script("annotations.zip", std::iter::repeat_n(Behavior::Status(503), ATTEMPTS as usize));
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    let status = settle(&downloader).await;
    assert_eq!(status.state, State::Failed);
    assert!(status.error.as_deref().unwrap().contains("503"), "{:?}", status.error);
    let record = Record::load(&dir_of(&status)).unwrap();
    assert_eq!(record.error, status.error);
    assert!(!record.paused);

    let status = downloader.start(None).await.unwrap();
    assert_eq!(status.state, State::Running);
    assert_eq!(settle(&downloader).await.state, State::Done);
  }

  #[tokio::test]
  async fn a_dead_link_is_reported_right_away() {
    let source = sample().await;
    source.script("originals.zip", [Behavior::Status(404)]);
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    let status = settle(&downloader).await;
    assert_eq!(status.state, State::Failed);
    let error = status.error.unwrap();
    assert!(error.contains("404") && error.contains("originals.zip"), "{error}");
    // 前面的包已经下好，记在进度里
    assert_eq!((status.previews_done, status.originals_done), (3, 0));
    assert!(status.ready);
  }

  // ---- 暂停、取消、续传 ----

  #[tokio::test]
  async fn pausing_keeps_the_partial_download_and_resuming_carries_on() {
    let source = sample().await;
    let (half, _gate) = half_then_hold(&source, "annotations.zip");
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    source.requested("annotations.zip", 2).await;
    downloader.pause();
    let status = settle(&downloader).await;
    assert_eq!(status.state, State::Paused);
    assert_eq!(status.error, None);
    // 另一个包已经下完，半截的包算已经落盘的部分
    assert_eq!(status.bytes, half as u64 + size_of(&source, "images.zip") as u64);
    let dir = dir_of(&status);
    assert_eq!(part_len(&downloader.manifest.part(&dir, 0)), half as u64);
    assert_eq!(Record::load(&dir).unwrap().paused, true);
    assert_eq!(pointer(&downloader.config_dir), Some(dir.clone()));

    // 自己暂停的不自动续
    downloader.resume_on_launch().await;
    assert_eq!(downloader.status().state, State::Paused);

    assert_eq!(downloader.start(None).await.unwrap().state, State::Running);
    assert_eq!(settle(&downloader).await.state, State::Done);
    assert_eq!(source.ranges("annotations.zip"), [None, Some(format!("bytes={half}-")), Some(format!("bytes={half}-"))]);
  }

  #[tokio::test]
  async fn cancelling_removes_a_directory_the_downloader_created() {
    let source = sample().await;
    let (_, gate) = half_then_hold(&source, "annotations.zip");
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    source.requested("annotations.zip", 2).await;
    downloader.cancel().await.unwrap();
    assert!(!downloader.default_dir.exists());
    assert_eq!(downloader.status().state, State::Absent);
    assert_eq!(pointer(&downloader.config_dir), None);
    // 取消之后可以重新开始
    gate.add_permits(1);
    assert_eq!(downloader.start(None).await.unwrap().state, State::Running);
    assert_eq!(settle(&downloader).await.state, State::Done);
  }

  #[tokio::test]
  async fn cancelling_empties_but_keeps_a_directory_the_user_picked() {
    let source = sample().await;
    let (_, _gate) = half_then_hold(&source, "annotations.zip");
    let (downloader, _home) = downloader(source.manifest.clone());
    let picked = tempfile::tempdir().unwrap();
    downloader.start(Some(picked.path().to_path_buf())).await.unwrap();
    source.requested("annotations.zip", 2).await;
    assert_eq!(dir_of(&downloader.status()), picked.path());
    downloader.cancel().await.unwrap();
    assert!(picked.path().is_dir());
    assert_eq!(std::fs::read_dir(picked.path()).unwrap().count(), 0);
  }

  #[tokio::test]
  async fn refusing_a_directory_explains_why_and_keeps_the_default() {
    let source = sample().await;
    let (downloader, _home) = downloader(source.manifest.clone());
    let home = tempfile::tempdir().unwrap();
    let occupied = home.path().join("有东西");
    std::fs::create_dir(&occupied).unwrap();
    std::fs::write(occupied.join("note.txt"), "mine").unwrap();
    let problem = downloader.start(Some(occupied.clone())).await.unwrap_err();
    assert!(problem.contains("已经有文件") && problem.contains(&occupied.display().to_string()), "{problem}");
    assert_eq!(std::fs::read_to_string(occupied.join("note.txt")).unwrap(), "mine");

    let file = home.path().join("file.txt");
    std::fs::write(&file, "x").unwrap();
    assert!(downloader.start(Some(file)).await.unwrap_err().contains("不是目录"));

    // 另一个版本没下完的目录也不动
    std::fs::create_dir_all(&downloader.default_dir).unwrap();
    let foreign = Record::new("0.0.1", false);
    foreign.save(&downloader.default_dir).unwrap();
    let problem = downloader.start(None).await.unwrap_err();
    assert!(problem.contains("另一个版本"), "{problem}");
    assert_eq!(Record::load(&downloader.default_dir), Some(foreign));
    assert_eq!(downloader.status().state, State::Absent);
  }

  #[tokio::test]
  async fn an_interrupted_download_resumes_by_itself_on_launch() {
    let source = sample().await;
    let (downloader, _home) = downloader(source.manifest.clone());
    // 像是关窗时还在下：进度记录写着没暂停
    std::fs::create_dir_all(&downloader.default_dir).unwrap();
    Record::new("test", true).save(&downloader.default_dir).unwrap();
    remember(&downloader.config_dir, &downloader.default_dir);
    downloader.resume_on_launch().await;
    assert_eq!(downloader.status().state, State::Running);
    assert_eq!(settle(&downloader).await.state, State::Done);
  }

  #[tokio::test]
  async fn a_finished_download_is_still_recognised_after_a_relaunch() {
    let source = sample().await;
    let (downloader, _home) = downloader(source.manifest.clone());
    downloader.start(None).await.unwrap();
    assert_eq!(settle(&downloader).await.state, State::Done);

    // 下一次启动：新的下载器，同一份配置和默认目录
    let relaunched = Arc::new(Downloader::with(source.manifest.clone(), downloader.config_dir.clone(), downloader.default_dir.clone(), Duration::ZERO, false).unwrap());
    let status = relaunched.status();
    assert_eq!((status.state, status.bytes), (State::Done, source.manifest.total()));
    assert_eq!(status.dir.as_deref(), Some(downloader.default_dir.display().to_string().as_str()));
    // 下完了的没什么可接着下的
    relaunched.resume_on_launch().await;
    assert!(relaunched.job().is_none());

    // 目录被删了：说得出是哪个目录；不要它了就回到没下载过的状态
    std::fs::remove_dir_all(&downloader.default_dir).unwrap();
    assert_eq!(relaunched.status().state, State::Missing);
    relaunched.cancel().await.unwrap();
    assert_eq!(relaunched.status().state, State::Absent);
  }

  #[tokio::test]
  async fn a_directory_that_is_gone_is_reported_not_resumed() {
    let source = sample().await;
    let (downloader, _home) = downloader(source.manifest.clone());
    remember(&downloader.config_dir, &downloader.default_dir);
    let status = downloader.status();
    assert_eq!(status.state, State::Missing);
    assert_eq!(status.dir.as_deref(), Some(downloader.default_dir.display().to_string().as_str()));
    downloader.resume_on_launch().await;
    assert_eq!(downloader.status().state, State::Missing);
    // 用户不要它了：取消只清掉记录，不建目录
    downloader.cancel().await.unwrap();
    assert!(!downloader.default_dir.exists());
    assert_eq!(downloader.status().state, State::Absent);
  }

  /// 对着真实的来源完整下一遍（85 个包、13.3 GB，十几分钟到几小时）。平时不跑，手动给出一个
  /// 剩余空间够的目录才跑：
  ///
  ///   KXZD_REAL_DOWNLOAD_DIR=/Volumes/外置盘/kxzd var/…/kxzd_dataset_desktop real_sources --ignored --nocapture
  ///
  /// 结果目录留着不删，下完之后可以拿 App 打开核对。
  #[tokio::test]
  #[ignore]
  async fn real_sources_download_the_whole_dataset() {
    let Some(root) = std::env::var_os("KXZD_REAL_DOWNLOAD_DIR") else {
      return;
    };
    let root = PathBuf::from(root);
    let downloader = Arc::new(Downloader::new(Manifest::embedded(), root.join("config"), root.join("dataset")).unwrap());
    downloader.start(None).await.unwrap();
    let started = std::time::Instant::now();
    let mut status;
    let mut last = (std::time::Instant::now(), 0);
    loop {
      tokio::time::sleep(Duration::from_secs(5)).await;
      status = downloader.status();
      let (now, bytes) = (std::time::Instant::now(), status.bytes);
      let speed = (bytes - last.1) as f64 / now.duration_since(last.0).as_secs_f64() / 1e6;
      let minutes = started.elapsed().as_secs() / 60;
      eprintln!(
        "[{minutes:>3} 分] 预览 {}/{}，高清 {}/{}，{:.2}/{:.2} GB，{:.1} MB/s，{}",
        status.previews_done,
        status.previews_total,
        status.originals_done,
        status.originals_total,
        bytes as f64 / 1e9,
        status.total as f64 / 1e9,
        speed,
        status.error.as_deref().unwrap_or("在下载")
      );
      last = (now, bytes);
      if status.state != State::Running {
        break;
      }
    }
    assert_eq!(status.state, State::Done, "{status:?}");
    assert_eq!(status.bytes, status.total);

    // 抽查：第 312 页的原图与站点清单里记的 SHA-256 一致
    let dir = dir_of(&status);
    let catalog: Vec<Value> = serde_json::from_slice(&std::fs::read(dir.join("catalog/3.json")).unwrap()).unwrap();
    let first = &catalog[0];
    assert_eq!(first["original"], "./images/original/003/kwyd-00312.jpg");
    assert_eq!(sha256_file(&dir.join("images/original/003/kwyd-00312.jpg")).unwrap(), first["sha256"].as_str().unwrap());
    // 原图、预览、两份标注各 6,772 个
    fn files_under(dir: &Path) -> usize {
      std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| {
          let path = entry.unwrap().path();
          if path.is_dir() { files_under(&path) } else { 1 }
        })
        .sum()
    }
    let pages = status.pages as usize;
    let originals = dir.join("images/original");
    assert_eq!(files_under(&originals), pages);
    assert_eq!(files_under(&dir.join("images")) - pages, pages);
    assert_eq!(
      std::fs::read_dir(dir.join("annotations")).unwrap().filter(|entry| entry.as_ref().unwrap().file_name().to_string_lossy().ends_with(".json.gz")).count(),
      pages
    );
    assert_eq!(std::fs::read_dir(dir.join("annotations")).unwrap().count(), pages * 2);
  }
}
