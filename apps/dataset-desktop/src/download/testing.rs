use super::*;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const FONT_FILE: &str = "fonts/font.ttf";
const CONTENT: &[(&str, &str)] = &[
  (FONT_FILE, "abcdefghij"),
  (
    "data/catalog.json",
    r#"{"collections":[{"name":"子集","manifest":"子集/manifest.json"},{"name":"丑集","manifest":"丑集/manifest.json"}]}"#,
  ),
  ("data/子集/manifest.json", "{}"),
  ("data/子集/images/1.jpg", "scan"),
  ("data/子集/labels/coverage.json", "{}"),
  ("data/丑集/manifest.json", "{}"),
  ("data/丑集/labels/coverage.json", "{}"),
];

pub(crate) fn fixture(base: &str) -> Manifest {
  let files: Vec<_> = CONTENT
    .iter()
    .map(|(name, bytes)| (name, bytes.len(), format!("{:x}", Sha256::digest(bytes))))
    .collect();
  Manifest::parse(&serde_json::json!({"revision":"a".repeat(40),"base":base,"files":files}).to_string()).unwrap()
}
/// 给某个文件的请求排的故障，按先后顺序各用一次，用完就正常应答。
#[derive(Clone, Debug)]
pub(crate) enum Behavior {
  /// 报着完整文件的长度，只发前 n 字节就断线
  Truncate(usize),
  /// 只回一个状态码
  Status(u16),
  /// 不理区间，完整文件应答
  IgnoreRange,
  WrongRange,
  /// 内容错一个字节
  Corrupt,
  /// 正文比清单里记的完整文件长
  Long,
  /// 拖着不应答，等到放行才回
  Hold(Arc<tokio::sync::Semaphore>),
}

type Requests = Mutex<Vec<(String, Option<String>)>>;

pub(crate) struct Source {
  pub manifest: Manifest,
  /// 收到的请求：文件名与 Range 头
  requests: Arc<Requests>,
  files: Arc<HashMap<String, Arc<Vec<u8>>>>,
  script: Arc<Mutex<HashMap<String, VecDeque<Behavior>>>>,
}

impl Source {
  /// 给某个文件的接下来几个请求排故障。
  pub(crate) fn script(&self, name: &str, behaviors: impl IntoIterator<Item = Behavior>) {
    self
      .script
      .lock()
      .unwrap()
      .insert(name.into(), behaviors.into_iter().collect());
  }

  /// 某个文件收到的请求的 Range 头，按先后。
  pub(crate) fn ranges(&self, name: &str) -> Vec<Option<String>> {
    self
      .requests
      .lock()
      .unwrap()
      .iter()
      .filter(|(path, _)| path == name)
      .map(|(_, range)| range.clone())
      .collect()
  }

  /// 等到某个文件收到第 count 个请求。
  pub(crate) async fn requested(&self, name: &str, count: usize) {
    let deadline = std::time::Instant::now() + Duration::from_secs(30);
    while self.ranges(name).len() < count {
      assert!(
        std::time::Instant::now() < deadline,
        "{name} 一直没有收到第 {count} 个请求"
      );
      tokio::time::sleep(Duration::from_millis(5)).await;
    }
  }
}
pub(crate) fn downloader(manifest: Manifest) -> (Arc<Downloader>, tempfile::TempDir) {
  let _ = tracing_subscriber::fmt()
    .with_test_writer()
    .with_max_level(tracing::Level::DEBUG)
    .try_init();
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
    if status.record.state != State::Running || std::time::Instant::now() > deadline {
      return status;
    }
    tokio::time::sleep(Duration::from_millis(5)).await;
  }
}

pub(crate) async fn sample() -> Source {
  let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
  let base = format!("http://{}", listener.local_addr().unwrap());
  let files = CONTENT
    .iter()
    .map(|(name, bytes)| (name.to_string(), Arc::new(bytes.as_bytes().to_vec())))
    .collect();
  let source = Source {
    manifest: fixture(&base),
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
  requests: &Requests,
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
  let name = files
    .keys()
    .find(|p| reqwest::Url::parse(&format!("http://localhost/{p}")).unwrap().path()[1..] == name)
    .map(String::as_str)
    .unwrap_or(&name);
  let range = lines.find_map(|line| line.strip_prefix("range: ").map(str::to_owned));
  let behavior = script.lock().unwrap().get_mut(name).and_then(VecDeque::pop_front);
  requests.lock().unwrap().push((name.to_owned(), range.clone()));
  let port = stream.local_addr().map(|address| address.port()).unwrap_or_default();
  tracing::debug!(port, name, ?range, ?behavior, "假来源收到请求");
  let Some(file) = files.get(name) else {
    return stream
      .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
      .await;
  };
  if let Some(Behavior::Status(code)) = behavior {
    let head = format!("HTTP/1.1 {code} X\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    return stream.write_all(head.as_bytes()).await;
  }
  let start = match &range {
    Some(range) if !matches!(behavior, Some(Behavior::IgnoreRange)) => range
      .trim_start_matches("bytes=")
      .split('-')
      .next()
      .unwrap_or("")
      .parse::<usize>()
      .unwrap_or(0),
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
    "HTTP/1.1 {} \r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n",
    if ranged { "206 Partial Content" } else { "200 OK" },
    body.len()
  );
  if ranged {
    let start = if matches!(behavior, Some(Behavior::WrongRange)) {
      start + 1
    } else {
      start
    };
    head.push_str(&format!(
      "Content-Range: bytes {start}-{}/{}\r\n",
      file.len() - 1,
      file.len()
    ));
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

#[tokio::test]
async fn matching_python_index_preserves_partials_and_mismatches_refuse_to_write() {
  let source = sample().await;
  let (d, _home) = downloader(source.manifest.clone());
  fs::create_dir_all(d.default_dir.join("fonts")).unwrap();
  let partial = d.default_dir.join("fonts/font.ttf.part");
  let index = d.default_dir.join(".index.json");
  fs::write(&partial, b"abc").unwrap();
  fs::write(&index, "[]").unwrap();
  assert!(d.start(None, Some(vec![])).await.is_err());
  assert!(!d.default_dir.join(RECORD).exists());
  assert_eq!(fs::read(&partial).unwrap(), b"abc");
  let rows: Vec<_> = source
    .manifest
    .files
    .iter()
    .map(|f| (&f.path, f.size, &f.sha256))
    .collect();
  fs::write(index, serde_json::to_vec(&rows).unwrap()).unwrap();
  d.start(None, Some(vec![])).await.unwrap();
  let status = settle(&d).await;
  assert_eq!(status.record.state, State::Done);
  assert_eq!(source.ranges(FONT_FILE), [Some("bytes=3-".into())]);
  assert!(!d.default_dir.join("data").exists());
}

#[tokio::test]
async fn failed_transfer_resumes_from_disk_and_reuses_verified_files() {
  let source = sample().await;
  let (d, _home) = downloader(source.manifest.clone());
  source.script(FONT_FILE, [Behavior::Status(503), Behavior::Truncate(4)]);
  d.start(None, Some(vec!["子集".into()])).await.unwrap();
  let done = settle(&d).await;
  assert_eq!(done.record.state, State::Done, "{done:?}");
  assert_eq!(source.ranges(FONT_FILE), [None, None, Some("bytes=4-".into())]);
  assert_eq!(done.record.resumed, 1);
  assert_eq!(done.record.bytes, done.record.total);
  assert_eq!(done.record.finished, 5);
  assert!(done.ready);
  assert!(!d.default_dir.join("data/丑集").exists());
  d.start(None, Some(vec!["丑集".into()])).await.unwrap();
  let done = settle(&d).await;
  assert_eq!(done.record.reused, 2);
  assert_eq!(done.record.completed, ["字体", "子集", "丑集"]);
  assert_eq!(source.ranges("data/catalog.json"), [None]);
}

#[tokio::test]
async fn wrong_range_preserves_partial_then_200_restarts_only_that_file() {
  let source = sample().await;
  let (d, _home) = downloader(source.manifest.clone());
  source.script(
    FONT_FILE,
    [Behavior::Truncate(4), Behavior::WrongRange, Behavior::IgnoreRange],
  );
  d.start(None, Some(vec![])).await.unwrap();
  assert_eq!(settle(&d).await.record.state, State::Failed);
  assert_eq!(fs::read(d.default_dir.join("fonts/font.ttf.part")).unwrap(), b"abcd");
  d.start(None, None).await.unwrap();
  let done = settle(&d).await;
  assert_eq!(done.record.state, State::Done);
  assert_eq!(done.record.restarted, 1);
  assert_eq!(fs::read(d.default_dir.join(FONT_FILE)).unwrap(), b"abcdefghij");
}

#[tokio::test]
async fn bad_digest_and_wrong_length_are_never_published() {
  let source = sample().await;
  let (d, _home) = downloader(source.manifest.clone());
  let name = "data/子集/images/1.jpg";
  source.script(
    name,
    [Behavior::Long, Behavior::Corrupt, Behavior::Corrupt, Behavior::Corrupt],
  );
  for _ in 0..2 {
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    let failed = settle(&d).await;
    assert_eq!(failed.record.state, State::Failed);
    assert!(!failed.ready);
    assert!(!d.default_dir.join(name).exists());
    assert!(crate::site::dataset_problem(Some(&d.default_dir)).is_some());
  }
  fs::write(d.default_dir.join(FONT_FILE), b"1234567890").unwrap();
  d.start(None, None).await.unwrap();
  assert!(settle(&d).await.ready);
  assert_eq!(source.ranges(FONT_FILE).len(), 2);
}

#[tokio::test]
async fn a_failed_repair_withdraws_the_damaged_collection_until_verified() {
  let source = sample().await;
  let (d, _home) = downloader(source.manifest.clone());
  d.start(None, Some(vec!["子集".into()])).await.unwrap();
  assert!(settle(&d).await.ready);
  let image = "data/子集/images/1.jpg";
  fs::write(d.default_dir.join(image), b"oops").unwrap();
  source.script(image, [Behavior::Status(404)]);
  d.start(None, None).await.unwrap();
  let failed = settle(&d).await;
  assert_eq!(failed.record.state, State::Failed);
  assert!(!failed.ready);
  assert_eq!(failed.record.completed, ["字体"]);
  assert_eq!(available(&d.default_dir).unwrap(), Some(vec![]));
  d.start(None, None).await.unwrap();
  assert!(settle(&d).await.ready);
  assert_eq!(fs::read(d.default_dir.join(image)).unwrap(), b"scan");
}

#[tokio::test]
async fn pause_is_persistent_and_another_job_cannot_overwrite_the_same_files() {
  let source = sample().await;
  let (d, _home) = downloader(source.manifest.clone());
  source.script(
    FONT_FILE,
    [
      Behavior::Truncate(3),
      Behavior::Hold(Arc::new(tokio::sync::Semaphore::new(0))),
    ],
  );
  d.start(None, Some(vec!["子集".into()])).await.unwrap();
  source.requested(FONT_FILE, 2).await;
  assert!(d.start(None, None).await.is_err());
  let other = Arc::new(
    Downloader::with(
      source.manifest.clone(),
      d.config_dir.clone(),
      d.default_dir.clone(),
      Duration::ZERO,
      false,
    )
    .unwrap(),
  );
  assert!(other.start(None, None).await.is_err());
  d.pause();
  assert_eq!(settle(&d).await.record.state, State::Paused);
  other.resume_on_launch().await;
  assert_eq!(other.status().record.state, State::Paused);
  other.start(None, None).await.unwrap();
  assert!(settle(&other).await.ready);
  assert_eq!(
    source.ranges(FONT_FILE),
    [None, Some("bytes=3-".into()), Some("bytes=3-".into())]
  );
}

#[cfg(unix)]
#[tokio::test]
async fn rejects_symlinks_inside_download() {
  let source = sample().await;
  let (d, home) = downloader(source.manifest.clone());
  d.start(None, Some(vec![])).await.unwrap();
  assert_eq!(settle(&d).await.record.state, State::Done);
  std::os::unix::fs::symlink(home.path(), d.default_dir.join("data")).unwrap();
  d.start(None, Some(vec!["子集".into()])).await.unwrap();
  assert_eq!(settle(&d).await.record.state, State::Failed);
  assert!(!home.path().join("catalog.json").exists());
}
