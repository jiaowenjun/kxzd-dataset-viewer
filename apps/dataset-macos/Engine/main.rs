//! 与原生界面以 stdin/stdout 逐行交换 JSON。复用 Tauri 的下载器，不开放本机端口。
#[allow(dead_code)]
mod download;
#[allow(dead_code)]
mod site;

use anyhow::{bail, Context, Result};
use download::{Downloader, Manifest, State};
use serde::Deserialize;
use serde_json::json;
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
    sync::Arc,
    time::Duration,
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Command {
    Status,
    Start { names: Vec<String> },
    Pause,
    Resume,
    Check,
    Apply { revision: String },
}

async fn run(worker: &Arc<Downloader>, line: &str) -> Result<()> {
    match serde_json::from_str(line)? {
        Command::Status => {}
        Command::Start { names } => {
            worker
                .start(None, Some(names))
                .await
                .map_err(anyhow::Error::msg)?;
        }
        Command::Pause => worker.pause(),
        Command::Resume => {
            worker.start(None, None).await.map_err(anyhow::Error::msg)?;
        }
        Command::Check => {
            worker.check_update().await?;
        }
        Command::Apply { revision } => {
            worker.apply_update(&revision).await?;
        }
    }
    Ok(())
}

fn main() -> Result<()> {
    let mut args = std::env::args_os().skip(1);
    let dir = PathBuf::from(args.next().context("缺少数据集目录")?);
    let config = PathBuf::from(args.next().context("缺少缓存目录")?);
    if !dir.is_absolute() || !config.is_absolute() || !dir.is_dir() {
        bail!("请选择可用的数据集目录");
    }
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(3)
        .enable_all()
        .build()?;
    let worker = Arc::new(Downloader::new(
        Manifest::load()?,
        config.clone(),
        config.join("unused"),
    )?);
    worker.select(dir);
    for line in io::stdin().lock().lines() {
        let result = rt.block_on(run(&worker, &line?));
        let error = result.err().map(|e| format!("{e:#}"));
        let message = json!({"status":worker.status(), "problem":error});
        let mut out = io::stdout().lock();
        if writeln!(out, "{message}")
            .and_then(|_| out.flush())
            .is_err()
        {
            break;
        }
    }
    worker.pause();
    // 关闭窗口或退出应用时，让正在执行的下载有机会落盘保存断点。
    for _ in 0..100 {
        if worker.status().record.state != State::Running {
            break;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}
