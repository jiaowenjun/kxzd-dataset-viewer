use super::manifest::RemoteFile;
use super::{Active, Downloader, Job};
use anyhow::{bail, ensure, Result};
use reqwest::header::{CONTENT_RANGE, RANGE, RETRY_AFTER};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    time::{Duration, SystemTime},
};
use tokio::io::AsyncWriteExt;

const MAX_RETRIES: u32 = 5;
const PROGRESS_STEP: u64 = 256 * 1024;

/// 单次响应内只统计等待网络的时间。连续低速只在这个请求曾经正常传输后生效。
#[derive(Default)]
struct RateMonitor {
    elapsed: Duration,
    bytes: u64,
    was_fast: bool,
    slow: Duration,
}

impl RateMonitor {
    fn stalled(&mut self, waited: Duration, bytes: usize) -> bool {
        self.elapsed += waited;
        self.bytes += bytes as u64;
        if self.elapsed < Duration::from_secs(10) {
            return false;
        }
        let rate = self.bytes as f64 / self.elapsed.as_secs_f64();
        self.was_fast |= rate >= 16.0 * 1024.0;
        if self.was_fast && rate <= 3.0 * 1024.0 {
            self.slow += self.elapsed;
        } else {
            self.slow = Duration::ZERO;
        }
        self.elapsed = Duration::ZERO;
        self.bytes = 0;
        self.slow >= Duration::from_secs(60)
    }
}

fn retry_after(response: &reqwest::Response) -> Option<Duration> {
    let value = response.headers().get(RETRY_AFTER)?.to_str().ok()?.trim();
    if let Ok(seconds) = value.parse() {
        return Some(Duration::from_secs(seconds));
    }
    httpdate::parse_http_date(value)
        .ok()?
        .duration_since(SystemTime::now())
        .ok()
}

fn network_error(error: reqwest::Error) -> String {
    if error.is_timeout() {
        format!("{} 秒未收到响应数据", super::IDLE_TIMEOUT.as_secs())
    } else {
        error.without_url().to_string()
    }
}

pub(super) fn destination(root: &Path, name: &str) -> Result<(PathBuf, PathBuf)> {
    let mut parent = root.to_path_buf();
    ensure!(root.is_dir() && !root.is_symlink(), "下载目录不可用");
    let (dirs, _) = name.rsplit_once('/').unwrap();
    for segment in dirs.split('/') {
        parent.push(segment);
        if !parent.try_exists()? {
            match fs::create_dir(&parent) {
                Err(e) if e.kind() != io::ErrorKind::AlreadyExists => return Err(e.into()),
                _ => (),
            }
        }
        ensure!(
            parent.is_dir() && !parent.is_symlink(),
            "目录不可用 {}",
            parent.display()
        );
    }
    let path = root.join(name);
    let part = root.join(format!("{name}.part"));
    for file in [&path, &part] {
        ensure!(
            !file.is_symlink() && (!file.try_exists()? || file.is_file()),
            "文件不可用 {}",
            file.display()
        );
    }
    Ok((path, part))
}

pub(super) async fn valid(path: &Path, f: &RemoteFile) -> Result<bool> {
    if !path.try_exists()? || path.metadata()?.len() != f.size {
        return Ok(false);
    }
    let file = path.to_path_buf();
    let hash = tokio::task::spawn_blocking(move || sha256_file(&file)).await??;
    Ok(hash.eq_ignore_ascii_case(&f.sha256))
}

pub(super) fn matches_file(path: &Path, f: &RemoteFile) -> Result<bool> {
    if !path.try_exists()? || path.metadata()?.len() != f.size {
        return Ok(false);
    }
    Ok(sha256_file(path)?.eq_ignore_ascii_case(&f.sha256))
}

pub(super) fn sha256_file(path: &Path) -> io::Result<String> {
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

impl Downloader {
    pub(super) async fn fetch(&self, job: &Job, f: &RemoteFile) -> Result<()> {
        let (path, part) = destination(&job.dir, &f.path)?;
        let mut resumed = false;
        let mut restarted = false;
        let progress = || job.progress.lock().unwrap();
        progress().active.push(Active {
            path: f.path.clone(),
            size: f.size,
            bytes: 0,
            recovery: None,
        });
        let reused = valid(&path, f).await?;
        if !reused {
            if let Some(name) = f.group().filter(|_| job.install.is_none()) {
                job.invalidate(name)?;
            }
            let url = format!("{}/{}", job.manifest.base.trim_end_matches('/'), f.path);
            let mut retries = 0;
            let mut checkpoint = None;
            let mut bad_hashes = 0;
            loop {
                let mut offset = fs::metadata(&part).map_or(0, |m| m.len());
                if offset >= f.size {
                    if valid(&part, f).await? {
                        fs::rename(&part, &path)?;
                        break;
                    }
                    fs::remove_file(&part)?;
                    progress().update(&f.path, 0, 0);
                    restarted = true;
                    bad_hashes += 1;
                    ensure!(bad_hashes < 3, "SHA-256 校验失败");
                    offset = 0;
                }
                progress().update(&f.path, offset, 0);
                let last_progress = checkpoint.get_or_insert(offset);
                let mut request = self.client.get(&url).header("Accept-Encoding", "identity");
                if offset != 0 {
                    request = request.header(RANGE, format!("bytes={offset}-"));
                }
                let mut retry_after_hint = None;
                let reason = match request.send().await {
                    Err(error) => network_error(error),
                    Ok(mut response) => {
                        let status = response.status().as_u16();
                        tracing::debug!(path = %f.path, offset, status, range = ?response.headers().get(CONTENT_RANGE), "下载响应");
                        match status {
                            200 if offset > 0 => {
                                // 小文件有时忽略 Range，直接使用这次返回的完整响应。
                                restarted = true;
                                offset = 0;
                            }
                            206 => {
                                let expected = format!("bytes {offset}-{}/{}", f.size - 1, f.size);
                                ensure!(
                                    response
                                        .headers()
                                        .get(CONTENT_RANGE)
                                        .and_then(|v| v.to_str().ok())
                                        == Some(&expected),
                                    "Content-Range 与请求不符，保留原断点"
                                );
                                resumed |= offset != 0;
                            }
                            416 if offset > 0 => {
                                fs::remove_file(&part)?;
                                restarted = true;
                                continue;
                            }
                            200 => (),
                            408 | 429 | 500..=599 => retry_after_hint = retry_after(&response),
                            _ => bail!("HTTP {status}"),
                        }
                        if status == 200 || status == 206 {
                            ensure!(
                                response
                                    .content_length()
                                    .is_none_or(|len| len == f.size - offset),
                                "响应长度不符"
                            );
                            let mut out = tokio::fs::OpenOptions::new()
                                .write(true)
                                .create(true)
                                .truncate(offset == 0)
                                .append(offset > 0)
                                .open(&part)
                                .await?;
                            progress().update(&f.path, offset, 0);
                            let mut rate = RateMonitor::default();
                            let mut reconnecting = retries > 0;
                            let error = loop {
                                let before = tokio::time::Instant::now();
                                let chunk = match response.chunk().await {
                                    Ok(Some(chunk)) => chunk,
                                    Ok(None) => break "传输中断".to_owned(),
                                    Err(e) => break network_error(e),
                                };
                                let slow = rate.stalled(before.elapsed(), chunk.len());
                                ensure!(chunk.len() as u64 <= f.size - offset, "响应超出文件长度");
                                out.write_all(&chunk).await?;
                                offset += chunk.len() as u64;
                                progress().update(&f.path, offset, chunk.len());
                                if reconnecting && !chunk.is_empty() {
                                    progress().recovery(&f.path, "已自动恢复".into());
                                    reconnecting = false;
                                }
                                if slow && offset < f.size {
                                    break "下载速度持续过低".into();
                                }
                            };
                            out.flush().await?;
                            if offset == f.size {
                                continue;
                            }
                            // 不把旧断点、忽略 Range 时重下的前缀或偶尔收到的零星字节算作有效进展。
                            if offset.saturating_sub(*last_progress) >= PROGRESS_STEP {
                                *last_progress = offset;
                                retries = 0;
                            }
                            error
                        } else {
                            format!("HTTP {status}")
                        }
                    }
                };
                ensure!(
                    retries < MAX_RETRIES,
                    "自动重试 {retries} 次后仍未恢复，{reason}"
                );
                let base = self.backoff * (1 << retries);
                let delay = retry_after_hint
                    .unwrap_or_default()
                    .max(base + base.mul_f64(fastrand::f64() * 0.25));
                ensure!(
                    delay.as_secs() <= 86400,
                    "{reason}，服务器要求等待超过一天，请稍后重试"
                );
                retries += 1;
                tracing::warn!(path = %f.path, offset, retries, ?delay, %reason, "等待自动重试");
                progress().recovery(&f.path, format!("{reason}，等待第 {retries} 次自动重试"));
                tokio::time::sleep(delay).await;
                progress().recovery(&f.path, format!("正在自动重连（第 {retries} 次）"));
            }
        }
        let mut p = progress();
        p.active.retain(|a| a.path != f.path);
        p.record.finished += 1;
        p.record.bytes += f.size;
        p.record.reused += usize::from(reused);
        p.record.resumed += usize::from(resumed);
        p.record.restarted += usize::from(restarted);
        Ok(())
    }
}
