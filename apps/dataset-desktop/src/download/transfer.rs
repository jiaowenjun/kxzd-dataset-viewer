use super::manifest::RemoteFile;
use super::{Active, Downloader, Job};
use anyhow::{bail, ensure, Result};
use reqwest::header::{CONTENT_RANGE, RANGE};
use sha2::{Digest, Sha256};
use std::{
  fs::{self, File},
  io::{self, Read},
  path::{Path, PathBuf},
};
use tokio::io::AsyncWriteExt;

fn destination(root: &Path, name: &str) -> Result<(PathBuf, PathBuf)> {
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

async fn valid(path: &Path, f: &RemoteFile) -> Result<bool> {
  if !path.try_exists()? || path.metadata()?.len() != f.size {
    return Ok(false);
  }
  let file = path.to_path_buf();
  let hash = tokio::task::spawn_blocking(move || sha256_file(&file)).await??;
  Ok(hash.eq_ignore_ascii_case(&f.sha256))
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
    });
    let reused = valid(&path, f).await?;
    if !reused {
      if let Some(name) = f.group() {
        job.invalidate(name)?;
      }
      let url = format!("{}/{}", self.manifest.base.trim_end_matches('/'), f.path);
      let mut retries = 0;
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
        let mut request = self.client.get(&url).header("Accept-Encoding", "identity");
        if offset != 0 {
          request = request.header(RANGE, format!("bytes={offset}-"));
        }
        let result = request.send().await;
        let reason = match result {
          Err(error) => error.without_url().to_string(),
          Ok(mut response) => {
            let status = response.status().as_u16();
            match status {
              200 if offset > 0 => {
                // 小文件有时忽略 Range，直接使用这次返回的完整响应。
                restarted = true;
                offset = 0;
              }
              206 => {
                let expected = format!("bytes {offset}-{}/{}", f.size - 1, f.size);
                ensure!(
                  response.headers().get(CONTENT_RANGE).and_then(|v| v.to_str().ok()) == Some(&expected),
                  "Content-Range 与请求不符，保留原断点"
                );
                resumed |= offset != 0;
              }
              416 if offset > 0 => {
                fs::remove_file(&part)?;
                restarted = true;
                continue;
              }
              200 | 408 | 429 | 500..=599 => (),
              _ => bail!("HTTP {status}"),
            }
            if status == 200 || status == 206 {
              ensure!(
                response.content_length().is_none_or(|len| len == f.size - offset),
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
              let mut error = None;
              loop {
                match response.chunk().await {
                  Ok(Some(chunk)) => {
                    ensure!(chunk.len() as u64 <= f.size - offset, "响应超出文件长度");
                    out.write_all(&chunk).await?;
                    offset += chunk.len() as u64;
                    progress().update(&f.path, offset, chunk.len());
                  }
                  Ok(None) => break,
                  Err(e) => {
                    error = Some(e.without_url().to_string());
                    break;
                  }
                }
              }
              out.flush().await?;
              if offset == f.size {
                continue;
              }
              error.unwrap_or_else(|| "传输中断".into())
            } else {
              format!("HTTP {status}")
            }
          }
        };
        ensure!(retries < 5, "{reason}");
        tokio::time::sleep(self.backoff * (1 << retries)).await;
        retries += 1;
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
