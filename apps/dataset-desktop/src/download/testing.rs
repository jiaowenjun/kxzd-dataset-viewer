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
    Manifest::parse(
        &serde_json::json!({"revision":"a".repeat(40),"base":base,"files":files}).to_string(),
    )
    .unwrap()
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
    /// 不理区间，每次都只发同一段开头
    RepeatPrefix(usize),
    RetryAfter(u64),
    WrongRange,
    /// 内容错一个字节
    Corrupt,
    /// 正文比清单里记的完整文件长
    Long,
    /// 拖着不应答，等到放行才回
    Hold(Arc<tokio::sync::Semaphore>),
    /// 先发前 n 字节，此后每隔十秒只发一个字节
    Drip(usize),
    /// 先发前 n 字节，保持连接，不发剩余部分
    Stall(usize),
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
        self.script
            .lock()
            .unwrap()
            .insert(name.into(), behaviors.into_iter().collect());
    }

    /// 某个文件收到的请求的 Range 头，按先后。
    pub(crate) fn ranges(&self, name: &str) -> Vec<Option<String>> {
        self.requests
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
    let downloader =
        Downloader::with(manifest, config, default, Duration::from_millis(5), false).unwrap();
    (Arc::new(downloader), home)
}

#[test]
fn a_legacy_directory_is_read_without_rewriting_configuration() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("config");
    let default = home.path().join("数据集");
    let manual = home.path().join("手动数据集");
    std::fs::create_dir_all(manual.join("data")).unwrap();
    std::fs::write(manual.join("data/catalog.json"), "{\"collections\":[]}").unwrap();
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(config.join(POINTER), serde_json::to_vec(&manual).unwrap()).unwrap();

    let downloader = Downloader::with(
        fixture("http://127.0.0.1:1"),
        config.clone(),
        default.clone(),
        Duration::from_millis(5),
        false,
    )
    .unwrap();

    assert_eq!(
        downloader.status().default_dir,
        default.display().to_string()
    );
    assert_eq!(downloader.status().dir, Some(manual.display().to_string()));
    assert!(config.join(POINTER).exists());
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
    sample_with_font(CONTENT[0].1.as_bytes()).await
}

async fn sample_with_font(font: &[u8]) -> Source {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let mut manifest = fixture(&base);
    manifest.files[0].size = font.len() as u64;
    manifest.files[0].sha256 = format!("{:x}", Sha256::digest(font));
    manifest.groups[0].bytes = font.len() as u64;
    let mut files: HashMap<_, _> = CONTENT
        .iter()
        .map(|(name, bytes)| (name.to_string(), Arc::new(bytes.as_bytes().to_vec())))
        .collect();
    files.insert(FONT_FILE.to_owned(), Arc::new(font.to_vec()));
    let source = Source {
        manifest,
        requests: Arc::default(),
        files: Arc::new(files),
        script: Arc::default(),
    };
    // 一个只认 GET 的 HTTP/1.1 服务：读完请求头就应答，每次应答完就关连接
    let (requests, files, script) = (
        source.requests.clone(),
        source.files.clone(),
        source.script.clone(),
    );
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
        .find(|p| {
            reqwest::Url::parse(&format!("http://localhost/{p}"))
                .unwrap()
                .path()[1..]
                == name
        })
        .map(String::as_str)
        .unwrap_or(&name);
    let range = lines.find_map(|line| line.strip_prefix("range: ").map(str::to_owned));
    let behavior = script
        .lock()
        .unwrap()
        .get_mut(name)
        .and_then(VecDeque::pop_front);
    requests
        .lock()
        .unwrap()
        .push((name.to_owned(), range.clone()));
    let port = stream
        .local_addr()
        .map(|address| address.port())
        .unwrap_or_default();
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
    if let Some(Behavior::RetryAfter(seconds)) = behavior {
        let head = format!(
      "HTTP/1.1 429 X\r\nRetry-After: {seconds}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
    );
        return stream.write_all(head.as_bytes()).await;
    }
    let ignore_range = matches!(
        behavior,
        Some(Behavior::IgnoreRange | Behavior::RepeatPrefix(_))
    );
    let start = match &range {
        Some(range) if !ignore_range => range
            .trim_start_matches("bytes=")
            .split('-')
            .next()
            .unwrap_or("")
            .parse::<usize>()
            .unwrap_or(0),
        _ => 0,
    };
    let start = start.min(file.len());
    let ranged = range.is_some() && !ignore_range;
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
        Some(
            Behavior::Truncate(n)
            | Behavior::RepeatPrefix(n)
            | Behavior::Stall(n)
            | Behavior::Drip(n),
        ) => body.len().min(n),
        _ => body.len(),
    };
    stream.write_all(&body[..sent]).await?;
    if matches!(behavior, Some(Behavior::Stall(_))) {
        // 挂起响应，直到客户端超时断开连接。
        while stream.read(&mut buffer).await? != 0 {}
    }
    if matches!(behavior, Some(Behavior::Drip(_))) {
        for byte in &body[sent..] {
            tokio::time::sleep(Duration::from_secs(10)).await;
            stream.write_all(&[*byte]).await?;
        }
    }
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
    assert_eq!(
        source.ranges(FONT_FILE),
        [None, None, Some("bytes=4-".into())]
    );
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

// 暂停 Tokio 时钟时让网络和文件 I/O 继续运行。用真实时间限制等待，
// 避免 sleep 隐式推进时钟，跨过本来要检查的超时边界。
async fn wait_for(mut ready: impl FnMut() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !ready() {
        assert!(Instant::now() < deadline, "没有等到预期的下载进展");
        tokio::task::yield_now().await;
    }
}

fn recovering(d: &Downloader) -> bool {
    let status = serde_json::to_value(d.status()).unwrap();
    status["active"][0]["recovery"]
        .as_str()
        .is_some_and(|s| !s.is_empty())
}

#[tokio::test(start_paused = true)]
async fn stalled_response_reconnects_from_the_last_written_byte() {
    let source = sample().await;
    source.script(FONT_FILE, [Behavior::Stall(4)]);
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    wait_for(|| d.status().record.bytes == 4).await;
    tokio::time::advance(Duration::from_secs(31)).await;
    wait_for(|| recovering(&d)).await;
    tokio::time::resume();
    let status = settle(&d).await;
    assert_eq!(status.record.state, State::Done, "{status:?}");
    assert_eq!(source.ranges(FONT_FILE), [None, Some("bytes=4-".into())]);
    assert_eq!(status.record.resumed, 1);
    assert_eq!(
        fs::read(d.default_dir.join(FONT_FILE)).unwrap(),
        b"abcdefghij"
    );
}

#[tokio::test(start_paused = true)]
async fn stalled_headers_also_retry_without_waiting_for_a_body() {
    let source = sample().await;
    source.script(
        FONT_FILE,
        [Behavior::Hold(Arc::new(tokio::sync::Semaphore::new(0)))],
    );
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    wait_for(|| !source.ranges(FONT_FILE).is_empty()).await;
    tokio::time::advance(Duration::from_secs(31)).await;
    wait_for(|| recovering(&d)).await;
    tokio::time::resume();
    assert_eq!(settle(&d).await.record.state, State::Done);
    assert_eq!(source.ranges(FONT_FILE), [None, None]);
}

#[tokio::test(start_paused = true)]
async fn a_fast_transfer_that_drops_to_a_trickle_reconnects() {
    let font = vec![42; 512 * 1024];
    let source = sample_with_font(&font).await;
    source.script(FONT_FILE, [Behavior::Drip(262144)]);
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    wait_for(|| d.status().record.bytes == 262144).await;
    for n in 1..=7 {
        tokio::time::advance(Duration::from_secs(10)).await;
        wait_for(|| d.status().record.bytes == 262144 + n).await;
    }
    wait_for(|| recovering(&d)).await;
    tokio::time::resume();
    let status = settle(&d).await;
    assert_eq!(status.record.state, State::Done, "{status:?}");
    assert_eq!(
        source.ranges(FONT_FILE),
        [None, Some("bytes=262151-".into())]
    );
    assert_eq!(status.record.bytes, status.record.total);
    assert_eq!(fs::read(d.default_dir.join(FONT_FILE)).unwrap(), font);
}

#[tokio::test(start_paused = true)]
async fn a_consistently_slow_connection_is_not_restarted() {
    let source = sample().await;
    source.script(FONT_FILE, [Behavior::Drip(1)]);
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    for n in 1..=9 {
        wait_for(|| d.status().record.bytes == n).await;
        tokio::time::advance(Duration::from_secs(10)).await;
    }
    wait_for(|| d.status().record.bytes == 10).await;
    tokio::time::resume();
    assert_eq!(settle(&d).await.record.state, State::Done);
    assert_eq!(source.ranges(FONT_FILE), [None]);
}

#[tokio::test]
async fn progress_resets_the_retry_budget_for_repeated_stalls() {
    let font = vec![42; 2 * 1024 * 1024];
    let source = sample_with_font(&font).await;
    source.script(FONT_FILE, vec![Behavior::Truncate(256 * 1024); 6]);
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    let status = settle(&d).await;
    assert_eq!(status.record.state, State::Done, "{status:?}");
    assert_eq!(status.record.resumed, 1);
    assert_eq!(source.ranges(FONT_FILE).len(), 7);
    assert_eq!(fs::read(d.default_dir.join(FONT_FILE)).unwrap(), font);
}

#[tokio::test]
async fn replayed_prefix_cannot_reset_retries_forever() {
    let source = sample_with_font(&vec![42; 512 * 1024]).await;
    source.script(FONT_FILE, vec![Behavior::RepeatPrefix(256 * 1024); 6]);
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    let status = settle(&d).await;
    assert_eq!(status.record.state, State::Failed);
    assert_eq!(source.ranges(FONT_FILE).len(), 6);
    assert_eq!(status.record.bytes, 256 * 1024);
    assert!(!d.default_dir.join(FONT_FILE).exists());
}

#[tokio::test]
async fn pause_during_retry_after_stops_automatic_recovery() {
    let source = sample().await;
    source.script(FONT_FILE, [Behavior::RetryAfter(120)]);
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec![])).await.unwrap();
    source.requested(FONT_FILE, 1).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(source.ranges(FONT_FILE), [None]);
    assert!(recovering(&d));
    d.pause();
    assert_eq!(settle(&d).await.record.state, State::Paused);
    d.resume_on_launch().await;
    assert_eq!(d.status().record.state, State::Paused);
    assert_eq!(source.ranges(FONT_FILE), [None]);
}

#[tokio::test]
async fn wrong_range_preserves_partial_then_200_restarts_only_that_file() {
    let source = sample().await;
    let (d, _home) = downloader(source.manifest.clone());
    source.script(
        FONT_FILE,
        [
            Behavior::Truncate(4),
            Behavior::WrongRange,
            Behavior::IgnoreRange,
        ],
    );
    d.start(None, Some(vec![])).await.unwrap();
    assert_eq!(settle(&d).await.record.state, State::Failed);
    assert_eq!(
        fs::read(d.default_dir.join("fonts/font.ttf.part")).unwrap(),
        b"abcd"
    );
    d.start(None, None).await.unwrap();
    let done = settle(&d).await;
    assert_eq!(done.record.state, State::Done);
    assert_eq!(done.record.restarted, 1);
    assert_eq!(
        fs::read(d.default_dir.join(FONT_FILE)).unwrap(),
        b"abcdefghij"
    );
}

#[tokio::test]
async fn bad_digest_and_wrong_length_are_never_published() {
    let source = sample().await;
    let (d, _home) = downloader(source.manifest.clone());
    let name = "data/子集/images/1.jpg";
    source.script(
        name,
        [
            Behavior::Long,
            Behavior::Corrupt,
            Behavior::Corrupt,
            Behavior::Corrupt,
        ],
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

#[tokio::test]
async fn installed_annotations_drive_offline_search_and_contents() {
    let source = sample().await;
    let mut manifest = source.manifest.clone();
    let (d, _home) = downloader(manifest.clone());
    let folder = d.default_dir.join("data/子集/labels/annotations");
    fs::create_dir_all(&folder).unwrap();
    let doc = r#"{"transcription":"白 雲貌","source":{"source_page":312},"layout_detection":{"fish_tail_column":{"source_register":"{子集上 一部 一}"}}}"#;
    let name = "data/子集/labels/annotations/kwyd-00312.json";
    fs::write(d.default_dir.join(name), doc).unwrap();
    let mut files: Vec<_> = manifest
        .files
        .iter()
        .map(|f| (f.path.clone(), f.size, f.sha256.clone()))
        .collect();
    files.push((
        name.into(),
        doc.len() as u64,
        format!("{:x}", Sha256::digest(doc)),
    ));
    manifest = Manifest::parse(
        &serde_json::json!({"revision":manifest.revision,"base":manifest.base,"files":files})
            .to_string(),
    )
    .unwrap();
    fs::write(
        d.default_dir.join(".index.json"),
        serde_json::to_vec(&files).unwrap(),
    )
    .unwrap();
    let worker = Arc::new(
        Downloader::with(
            manifest,
            d.config_dir.clone(),
            d.default_dir.clone(),
            Duration::ZERO,
            false,
        )
        .unwrap(),
    );
    worker.start(None, Some(vec!["子集".into()])).await.unwrap();
    assert_eq!(settle(&worker).await.record.state, State::Done);
    let cache = d.default_dir.join(".kxzd-reader/子集.json");
    assert!(cache.is_file(), "完成分集后应生成与标注一致的离线索引");
    let rows: serde_json::Value = serde_json::from_slice(&fs::read(cache).unwrap()).unwrap();
    assert_eq!(
        rows,
        serde_json::json!([[312, "白 雲貌", "{子集上 一部 一}"]])
    );
}

// 这些基线曾随不保存内嵌清单的客户端发布。摘要覆盖按原顺序序列化的所有
// RemoteFile，防止只改版本号或套用另一版的文件校验值。
#[test]
fn old_bundled_revisions_are_resolved_offline_without_touching_the_book() -> Result<()> {
    let (d, _home) = downloader(Manifest::parse(include_str!("../modelscope.json"))?);
    let dir = &d.default_dir;
    fs::create_dir_all(dir)?;
    for (version, revision, digest) in [
        (
            "v0.0.2",
            "65d464d801aa18b6dad066b70574be8d9b7ee1f4",
            "0bf9dce0dcc89a3dd21a0f0cf5bc0c11da14c79ab830e61e6ecf0e260c4766d3",
        ),
        (
            "v0.0.5",
            "65cc36e1dbf1816e6461b45d113baa788dea309f",
            "5b0df6bcc094a1f11a6e9b45371249f1f1dd205eac7f8e7b7638fad151985b00",
        ),
        (
            "v0.0.6",
            "22bfa801e8803ed52211b29144f1f3a7e43387d9",
            "1d10b80f984f02a8c3294e0c6c64f433fc39aa04874323d85c818e7d5b466322",
        ),
    ] {
        Record {
            revision: revision.into(),
            state: State::Paused,
            ..Default::default()
        }
        .save(dir)?;
        let before = fs::read(dir.join(RECORD))?;
        let m = d.installed(dir)?;
        assert_eq!(m.revision, revision);
        assert_eq!(m.version, version);
        assert_eq!(m.base, release::base(revision));
        assert_eq!(
            format!("{:x}", Sha256::digest(serde_json::to_vec(&m.files)?)),
            digest
        );
        assert_eq!(d.installed_version(dir).as_deref(), Some(version));
        let status = d.status();
        assert_eq!(status.version, version);
        assert_eq!(status.record.state, State::Paused);
        assert!(!status.ready);
        assert_eq!(fs::read_dir(dir)?.count(), 1);
        assert_eq!(fs::read(dir.join(RECORD))?, before);
    }
    Ok(())
}

#[test]
fn missing_unknown_or_invalid_local_manifest_does_not_claim_the_bundled_version() -> Result<()> {
    let (d, _home) = downloader(Manifest::parse(include_str!("../modelscope.json"))?);
    let dir = &d.default_dir;
    fs::create_dir_all(dir)?;
    let check = |revision: &str| -> Result<()> {
        Record {
            revision: revision.into(),
            state: State::Done,
            ..Default::default()
        }
        .save(dir)?;
        let status = d.status();
        assert_eq!(status.record.state, State::Missing);
        assert!(status.record.error.is_some());
        assert!(status.version.is_empty());
        assert!(d.installed_version(dir).is_none());
        Ok(())
    };
    check(&"a".repeat(40))?;
    let revision = "65cc36e1dbf1816e6461b45d113baa788dea309f";
    let path = dir.join(format!(".kxzd-manifest-{revision}.json"));
    fs::write(&path, "broken")?;
    check(revision)?;
    replace(&path, d.manifest.as_ref())?;
    check(revision)?;
    #[cfg(unix)]
    {
        fs::remove_file(&path)?;
        std::os::unix::fs::symlink(dir.join("absent"), &path)?;
        check(revision)?;
    }
    Ok(())
}

#[tokio::test]
async fn bundled_download_survives_a_change_of_app_baseline_without_network_requests() {
    let mut first = sample().await;
    first.manifest.version = "v1.0.0".into();
    let (d, _home) = downloader(first.manifest.clone());
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    assert_eq!(settle(&d).await.record.state, State::Done);
    let mut next = sample().await;
    next.manifest.revision = "b".repeat(40);
    next.manifest.version = "v1.0.1".into();
    first.requests.lock().unwrap().clear();
    let upgraded = Arc::new(
        Downloader::with(
            next.manifest,
            d.config_dir.clone(),
            d.default_dir.clone(),
            Duration::ZERO,
            false,
        )
        .unwrap(),
    );
    upgraded.resume_on_launch().await;
    let status = upgraded.status();
    assert_eq!(status.version, "v1.0.0");
    assert_eq!(status.record.revision, first.manifest.revision);
    assert_eq!(status.record.state, State::Done);
    assert_eq!(status.record.completed, ["字体", "子集"]);
    assert!(status.ready);
    assert!(first.requests.lock().unwrap().is_empty());
    assert!(next.requests.lock().unwrap().is_empty());
    upgraded
        .start(None, Some(vec!["丑集".into()]))
        .await
        .unwrap();
    assert_eq!(
        settle(&upgraded).await.record.completed,
        ["字体", "子集", "丑集"]
    );
    assert_eq!(first.ranges("data/丑集/manifest.json"), [None]);
    assert!(next.requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn update_only_changes_installed_files_and_persists_for_future_batches() {
    let first = sample().await;
    let (d, _home) = downloader(first.manifest.clone());
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    let old = settle(&d).await;
    let mut next = sample_with_font(b"updated123").await;
    next.manifest.revision = "b".repeat(40);
    next.manifest.version = "v0.0.3".into();
    let offer = d.offer(next.manifest.clone()).unwrap();
    assert_eq!((offer.files, offer.bytes), (1, 10));
    assert_eq!(offer.names, ["子集"]);
    assert!(d.apply_update("c").await.is_err());
    next.script(FONT_FILE, [Behavior::Status(404)]);
    d.apply_update(&next.manifest.revision).await.unwrap();
    assert_eq!(settle(&d).await.record.state, State::Failed);
    assert_eq!(
        fs::read(d.default_dir.join(FONT_FILE)).unwrap(),
        b"abcdefghij"
    );
    assert_eq!(
        Record::load(&d.default_dir).unwrap().unwrap().revision,
        old.record.revision
    );
    assert_eq!(available(&d.default_dir).unwrap().unwrap(), ["子集"]);
    d.apply_update(&next.manifest.revision).await.unwrap();
    let done = settle(&d).await;
    assert_eq!(done.record.state, State::Done, "{done:?}");
    assert_eq!(done.record.revision, next.manifest.revision);
    assert_eq!(
        fs::read(d.default_dir.join(FONT_FILE)).unwrap(),
        b"updated123"
    );
    assert!(next.ranges("data/子集/images/1.jpg").is_empty());
    assert!(next.ranges("data/丑集/manifest.json").is_empty());
    let again = Arc::new(
        Downloader::with(
            first.manifest.clone(),
            d.config_dir.clone(),
            d.default_dir.clone(),
            Duration::ZERO,
            false,
        )
        .unwrap(),
    );
    assert_eq!(again.status().record.revision, next.manifest.revision);
    again.start(None, Some(vec!["丑集".into()])).await.unwrap();
    let finished = settle(&again).await;
    assert_eq!(finished.record.state, State::Done, "{finished:?}");
    assert_eq!(finished.record.completed, ["字体", "子集", "丑集"]);
    assert_eq!(next.ranges("data/丑集/manifest.json"), [None]);
    assert!(first.ranges("data/丑集/manifest.json").is_empty());
}

#[tokio::test]
async fn fresh_installs_use_the_checked_version_and_reject_older_releases() {
    let first = sample().await;
    let (d, _home) = downloader(first.manifest.clone());
    let mut next = sample().await;
    next.manifest.revision = "b".repeat(40);
    next.manifest.version = "v0.0.10".into();
    assert!(d.offer(next.manifest.clone()).unwrap().fresh);
    assert_eq!(d.status().version, "v0.0.10");
    d.start(None, Some(vec!["丑集".into()])).await.unwrap();
    let done = settle(&d).await;
    assert_eq!(done.record.state, State::Done, "{done:?}");
    assert_eq!(done.version, "v0.0.10");
    assert_eq!(next.ranges(FONT_FILE), [None]);
    assert!(first.ranges(FONT_FILE).is_empty());
    assert_eq!(d.offer(next.manifest.clone()).unwrap().files, 0);
    next.manifest.revision = "c".repeat(40);
    next.manifest.version = "v0.0.9".into();
    assert!(d.offer(next.manifest).is_err());
}

#[tokio::test]
async fn paused_update_resumes_only_changed_bytes_and_repairs_disk_corruption() {
    let first = sample().await;
    let (d, _home) = downloader(first.manifest.clone());
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    assert!(settle(&d).await.ready);
    let mut next = sample_with_font(b"newcontent").await;
    next.manifest.revision = "b".repeat(40);
    next.manifest.version = "v0.0.3".into();
    let image = "data/子集/images/1.jpg";
    fs::write(d.default_dir.join(image), b"oops").unwrap();
    next.script(
        FONT_FILE,
        [
            Behavior::Truncate(3),
            Behavior::Hold(Arc::new(tokio::sync::Semaphore::new(0))),
        ],
    );
    let offer = d.offer(next.manifest.clone()).unwrap();
    assert_eq!(offer.files, 2);
    d.apply_update(&offer.revision).await.unwrap();
    next.requested(FONT_FILE, 2).await;
    assert!(d.start(None, None).await.is_err());
    d.pause();
    let paused = settle(&d).await;
    assert_eq!(paused.record.state, State::Paused);
    assert!(paused.ready);
    assert_eq!(
        Record::load(&d.default_dir).unwrap().unwrap().state,
        State::Done
    );
    assert_eq!(
        fs::read(d.default_dir.join(FONT_FILE)).unwrap(),
        b"abcdefghij"
    );
    let again = Arc::new(
        Downloader::with(
            first.manifest,
            d.config_dir.clone(),
            d.default_dir.clone(),
            Duration::ZERO,
            false,
        )
        .unwrap(),
    );
    again.offer(next.manifest.clone()).unwrap();
    again.apply_update(&offer.revision).await.unwrap();
    let done = settle(&again).await;
    assert_eq!(done.record.state, State::Done, "{done:?}");
    assert_eq!(
        next.ranges(FONT_FILE),
        [None, Some("bytes=3-".into()), Some("bytes=3-".into())]
    );
    assert_eq!(fs::read(d.default_dir.join(image)).unwrap(), b"scan");
    assert_eq!(done.record.total, 14);
}

#[tokio::test]
async fn incompatible_release_keeps_the_verified_book() {
    let first = sample().await;
    let (d, _home) = downloader(first.manifest.clone());
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    assert!(settle(&d).await.ready);
    let mut next = sample().await;
    next.manifest.version = "v0.0.3".into();
    next.manifest.revision = "b".repeat(40);
    let path = "data/子集/manifest.json";
    let bad = br#"{"schema_version":"kxzd-collection-manifest/2.0"}"#;
    let stage = d
        .default_dir
        .join(format!(".kxzd-update-{}/files", next.manifest.revision));
    fs::create_dir_all(stage.join("data/子集")).unwrap();
    fs::write(stage.join(path), bad).unwrap();
    let file = next
        .manifest
        .files
        .iter_mut()
        .find(|f| f.path == path)
        .unwrap();
    file.size = bad.len() as u64;
    file.sha256 = format!("{:x}", Sha256::digest(bad));
    let offer = d.offer(next.manifest).unwrap();
    d.apply_update(&offer.revision).await.unwrap();
    assert_eq!(settle(&d).await.record.state, State::Failed);
    assert_eq!(fs::read(d.default_dir.join(path)).unwrap(), b"{}");
}

#[tokio::test]
async fn every_release_replaces_search_and_toc_from_the_verified_annotations() -> Result<()> {
    let source = sample().await;
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    assert!(settle(&d).await.ready);
    let name = "data/子集/labels/annotations/kwyd-00312.json";
    for (rev, version, text, register) in [
        ("b", "v0.0.3", "舊文", "{子集上 一部 一}"),
        ("c", "v0.0.4", "新文", "{子集上 人部 一}"),
    ] {
        let rev = rev.repeat(40);
        let bytes = serde_json::to_vec(&serde_json::json!({
          "transcription": text,
          "layout_detection": {"fish_tail_column":{"source_register":register}}
        }))?;
        let staged = d
            .default_dir
            .join(format!(".kxzd-update-{rev}/files/{name}"));
        fs::create_dir_all(staged.parent().unwrap())?;
        fs::write(&staged, &bytes)?;
        let mut files = source.manifest.files.clone();
        files.push(manifest::RemoteFile {
            path: name.into(),
            size: bytes.len() as u64,
            sha256: format!("{:x}", Sha256::digest(&bytes)),
        });
        let target = Manifest::checked(
            version.into(),
            rev.clone(),
            source.manifest.base.clone(),
            files,
        )?;
        let offer = d.offer(target)?;
        assert_eq!(offer.files, 1);
        assert_eq!(d.status().offer.unwrap().version, version);
        d.apply_update(&rev).await?;
        let done = settle(&d).await;
        assert_eq!(done.record.state, State::Done, "{done:?}");
        assert!(done.offer.is_none());
        let index = fs::read(d.default_dir.join(reader::cache("子集")))?;
        let labels = fs::read(d.default_dir.join(reader::registers("子集")))?;
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&index)?,
            serde_json::json!([[312, text, register]])
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&labels)?,
            serde_json::json!([[312, register]])
        );
        assert!(source.ranges(name).is_empty());
    }
    Ok(())
}

fn manual_book(dir: &Path) {
    for (name, text) in &CONTENT[..5] {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
}

#[tokio::test]
async fn local_inventory_is_saved_and_restored_across_app_restarts() {
    let source = sample().await;
    let (downloader, _home) = downloader(source.manifest.clone());
    manual_book(&downloader.default_dir);
    let first = downloader.status();
    assert_eq!(first.record.completed, ["字体", "子集"]);

    let cache_path = downloader.config_dir.join(INVENTORY_CACHE);
    assert!(cache_path.is_file());
    let restarted = Downloader::with(
        source.manifest.clone(),
        downloader.config_dir.clone(),
        downloader.default_dir.clone(),
        Duration::from_millis(5),
        false,
    )
    .unwrap();
    let restored = restarted.inventory.lock().unwrap().clone().unwrap();
    assert_eq!(restored.dir, downloader.default_dir);
    assert_eq!(restored.revision, source.manifest.revision);
    assert_eq!(restored.inventory.completed, first.record.completed);
    assert_eq!(restarted.status().record.completed, first.record.completed);

    fs::remove_file(downloader.default_dir.join("data/子集/images/1.jpg")).unwrap();
    assert_eq!(restarted.status().record.completed, ["字体"]);
}

#[tokio::test]
async fn manual_book_is_discovered_without_writing_and_another_batch_preserves_it() {
    let source = sample().await;
    let (d, _home) = downloader(source.manifest.clone());
    manual_book(&d.default_dir);
    fs::create_dir(d.default_dir.join("docs")).unwrap();
    fs::write(d.default_dir.join("notes"), "keep").unwrap();
    let status = d.status();
    assert_eq!(status.record.completed, ["字体", "子集"]);
    assert!(status.ready);
    assert!(!d.default_dir.join(RECORD).exists());
    d.start(None, Some(vec!["丑集".into()])).await.unwrap();
    let done = settle(&d).await;
    assert_eq!(done.record.completed, ["字体", "子集", "丑集"]);
    assert_eq!(fs::read(d.default_dir.join("notes")).unwrap(), b"keep");
    assert!(source.ranges(FONT_FILE).is_empty());
    assert!(source.ranges("data/catalog.json").is_empty());
}

#[tokio::test]
async fn same_release_can_repair_a_manual_book_and_only_fetch_the_changed_file() {
    let mut source = sample().await;
    source.manifest.version = "v0.0.3".into();
    let (d, _home) = downloader(source.manifest.clone());
    manual_book(&d.default_dir);
    let image = "data/子集/images/1.jpg";
    fs::write(d.default_dir.join(image), b"oops").unwrap();
    let offer = d.offer(source.manifest.clone()).unwrap();
    assert!(!offer.fresh);
    assert_eq!((offer.files, offer.bytes, offer.reused), (1, 4, 4));
    assert!(!d.default_dir.join(RECORD).exists());
    d.apply_update(&offer.revision).await.unwrap();
    let done = settle(&d).await;
    assert!(done.ready, "{done:?}");
    assert_eq!(done.record.completed, ["字体", "子集"]);
    assert_eq!(fs::read(d.default_dir.join(image)).unwrap(), b"scan");
    assert_eq!(source.requests.lock().unwrap().len(), 1);
    assert_eq!(d.offer(source.manifest).unwrap().files, 0);
}

#[tokio::test]
async fn newer_local_version_cannot_be_overwritten_by_download_or_update() {
    let mut source = sample().await;
    source.manifest.version = "v0.0.3".into();
    let (d, _home) = downloader(source.manifest.clone());
    manual_book(&d.default_dir);
    fs::write(d.default_dir.join("VERSION"), "v0.0.10\n").unwrap();
    assert_eq!(d.status().version, "v0.0.10");
    assert!(d.offer(source.manifest).is_err());
    assert!(d.start(None, Some(vec![])).await.is_err());
    assert!(!d.default_dir.join(RECORD).exists());
}

#[tokio::test]
async fn git_data_commits_after_the_matching_release_are_newer_but_docs_alone_are_not() {
    let mut source = sample().await;
    source.manifest.version = "v0.0.3".into();
    let (d, _home) = downloader(source.manifest.clone());
    let dir = &d.default_dir;
    manual_book(dir);
    fs::write(dir.join("VERSION"), "v0.0.3").unwrap();
    let git = |args: &[&str]| {
        assert!(std::process::Command::new("git")
            .current_dir(dir)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "-c",
                "commit.gpgSign=false",
                "-c",
                "tag.gpgSign=false"
            ])
            .args(args)
            .status()
            .unwrap()
            .success());
    };
    git(&["init", "-q"]);
    git(&["add", "."]);
    git(&["commit", "-qm", "release"]);
    git(&["tag", "v0.0.3"]);
    fs::write(dir.join("README.md"), "docs").unwrap();
    git(&["add", "."]);
    git(&["commit", "-qm", "docs"]);
    assert_eq!(d.offer(source.manifest.clone()).unwrap().files, 0);
    fs::write(dir.join(FONT_FILE), "newer font").unwrap();
    git(&["commit", "-qam", "fix font"]);
    assert!(d.offer(source.manifest.clone()).is_err());
    assert!(d.apply_update(&source.manifest.revision).await.is_err());
    assert!(d.start(None, Some(vec![])).await.is_err());
    assert_eq!(fs::read(dir.join(FONT_FILE)).unwrap(), b"newer font");
    assert!(!dir.join(RECORD).exists());
}

#[tokio::test]
#[ignore = "只读核验本机领先发布标签的数据集仓库和 ModelScope，需要联网"]
async fn local_checkout_ahead_of_official_release() -> Result<()> {
    let dir = PathBuf::from(std::env::var_os("DATASET_DIR").context("未指定 DATASET_DIR")?);
    let home = tempfile::tempdir()?;
    let d = Arc::new(Downloader::new(
        Manifest::load()?,
        home.path().into(),
        dir.clone(),
    )?);
    let start = Instant::now();
    let status = d.status();
    println!(
        "local {:?} {:?} {:?}",
        start.elapsed(),
        status.version,
        status.record.completed
    );
    assert!(status.ready);
    assert_eq!(status.record.completed.len(), 14);
    let start = Instant::now();
    let offer = d.check_update().await?;
    assert!(offer.is_none(), "{offer:?}");
    let status = d.status();
    println!(
        "check {:?} newerThan={:?}",
        start.elapsed(),
        status.newer_than
    );
    assert!(status.newer_than.is_some());
    assert!(!dir.join(RECORD).exists());
    Ok(())
}

#[test]
fn offline_collection_follows_local_pages_and_coverage_without_release_extras() {
    let (d, _home) = downloader(fixture("http://127.0.0.1:1"));
    let dir = &d.default_dir;
    manual_book(dir);
    let root = dir.join("data/子集");
    let path = root.join("labels/annotations/kwyd-00001.json");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(root.join("manifest.json"), r#"{"schema_version":"kxzd-collection-manifest/1.0","collection_name":"子集","pages":[{"page":1,"page_id":"kwyd-00001","image":{"path":"images/1.jpg"}},{"page":2,"page_id":"kwyd-00002","image":null,"image_status":"not_available"}]}"#).unwrap();
    fs::write(
        root.join("labels/coverage.json"),
        r#"{"schema_version":"kxzd-label-coverage/1.0","pages":[{"page":2,"status":"blank"}]}"#,
    )
    .unwrap();
    assert_eq!(d.status().record.completed, ["字体"]);
    fs::write(&path, r#"{"page_id":"kwyd-00001"}"#).unwrap();
    assert_eq!(d.status().record.completed, ["字体", "子集"]);
    fs::write(root.join("images/1.jpg"), "").unwrap();
    assert_eq!(d.status().record.completed, ["字体"]);
    fs::write(root.join("images/1.jpg"), "scan").unwrap();
    fs::write(dir.join(FONT_FILE), "mismatch!!").unwrap();
    assert_eq!(d.status().record.completed, ["子集"]);
}

#[tokio::test]
async fn a_completed_job_does_not_mask_file_removal_or_manual_additions() {
    let source = sample().await;
    let (d, _home) = downloader(source.manifest.clone());
    d.start(None, Some(vec!["子集".into()])).await.unwrap();
    assert!(settle(&d).await.ready);
    fs::remove_file(d.default_dir.join("data/子集/images/1.jpg")).unwrap();
    for (path, value) in &CONTENT[5..] {
        let path = d.default_dir.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, value).unwrap();
    }
    assert_eq!(d.status().record.completed, ["字体", "丑集"]);
}

#[tokio::test]
async fn adding_a_group_keeps_locally_verified_fonts_until_an_explicit_update() {
    let source = sample().await;
    let (d, _home) = downloader(source.manifest.clone());
    manual_book(&d.default_dir);
    let font = b"new local font";
    fs::write(d.default_dir.join(FONT_FILE), font).unwrap();
    fs::write(
        d.default_dir.join("fonts/SHA256SUMS"),
        format!("{:x}  font.ttf\n", Sha256::digest(font)),
    )
    .unwrap();
    assert_eq!(d.status().record.completed, ["字体", "子集"]);
    d.start(None, Some(vec!["丑集".into()])).await.unwrap();
    assert!(settle(&d).await.ready);
    assert_eq!(fs::read(d.default_dir.join(FONT_FILE)).unwrap(), font);
    assert!(source.ranges(FONT_FILE).is_empty());
}

#[cfg(target_os = "macos")]
#[test]
fn migration_preserves_default_and_offline_selected_directories() {
    let (d, home) = downloader(fixture("https://example.org"));
    assert_eq!(d.migration_dir(), None);
    let default = home.path().join("数据集");
    fs::create_dir_all(&default).unwrap();
    assert_eq!(d.migration_dir(), Some(default));
    let offline = home.path().join("移动盘");
    d.select(offline.clone());
    assert_eq!(d.migration_dir(), Some(offline.clone()));
    assert!(!offline.exists());
}
