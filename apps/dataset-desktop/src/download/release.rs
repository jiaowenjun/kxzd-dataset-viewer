//! ModelScope 数据集卡片是发布入口。清单和文件都从卡片对应的同一不可变提交读取。
use super::{
    manifest::{Manifest, RemoteFile, NAMES},
    Downloader,
};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::Duration;

const TREE: &str = "https://www.modelscope.cn/api/v1/datasets/248024/repo/tree";
const REPO: &str = "https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr/resolve";

pub fn base(revision: &str) -> String {
    format!("{REPO}/{revision}")
}

pub fn number(version: &str) -> Result<[u32; 3]> {
    let s = version.strip_prefix('v').context("数据版本缺少 v 前缀")?;
    let mut parts = s.split('.');
    let mut result = [0; 3];
    for n in &mut result {
        let part = parts.next().context("数据版本不完整")?;
        *n = part.parse()?;
        ensure!(n.to_string() == part, "数据版本格式无效");
    }
    ensure!(parts.next().is_none(), "数据版本格式无效");
    Ok(result)
}

fn card_version(card: &str) -> Result<String> {
    let prefix = "数据版本 [";
    let version = card
        .lines()
        .find_map(|line| {
            let (v, rest) = line.trim().strip_prefix(prefix)?.split_once("](")?;
            rest.starts_with(&format!(
                "https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/{v})"
            ))
            .then_some(v)
        })
        .context("未找到受支持的正式数据版本")?;
    number(version)?;
    Ok(version.to_owned())
}

#[derive(Deserialize)]
struct Response {
    #[serde(rename = "Data")]
    data: Tree,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Tree {
    files: Vec<Entry>,
    total_count: usize,
}
#[derive(Deserialize)]
#[serde(rename_all = "PascalCase")]
struct Entry {
    path: String,
    #[serde(rename = "Type")]
    kind: String,
    size: u64,
    sha256: String,
    revision: String,
}

impl Downloader {
    async fn get_metadata(&self, url: String, limit: usize) -> Result<Vec<u8>> {
        let mut response = self
            .client
            .get(url)
            .timeout(Duration::from_secs(45))
            .send()
            .await?
            .error_for_status()?;
        let mut body = Vec::new();
        while let Some(bytes) = response.chunk().await? {
            ensure!(body.len() + bytes.len() <= limit, "发布信息超出大小限制");
            body.extend_from_slice(&bytes);
        }
        Ok(body)
    }

    async fn tree(&self, rev: &str, page: usize, recursive: bool) -> Result<Tree> {
        let url = format!(
            "{TREE}?Revision={rev}&Root=&Recursive={recursive}&PageNumber={page}&PageSize=3000"
        );
        let bytes = self.get_metadata(url, 12 << 20).await?;
        Ok(serde_json::from_slice::<Response>(&bytes)?.data)
    }

    pub(super) async fn latest(&self, current: &Manifest) -> Result<Option<Manifest>> {
        let card = self
            .tree("master", 1, false)
            .await?
            .files
            .into_iter()
            .find(|f| f.path == "README.md" && f.kind == "blob")
            .context("未找到 ModelScope 数据集卡片")?;
        let rev = card.revision;
        ensure!(valid_revision(&rev), "数据集提交号无效");
        if rev == current.revision {
            return Ok(None);
        }
        let root = base(&rev);
        let bytes = self
            .get_metadata(format!("{root}/README.md"), 512 << 10)
            .await?;
        ensure!(
            bytes.len() as u64 == card.size
                && format!("{:x}", Sha256::digest(&bytes)) == card.sha256,
            "数据集卡片校验失败"
        );
        let version = card_version(std::str::from_utf8(&bytes)?)?;
        let local = number(&current.version)?;
        ensure!(
            number(&version)? >= local,
            "远程版本早于本地，已保留现有数据"
        );
        if number(&version)? == local {
            return Ok(None);
        }
        let mut files = vec![];
        let mut count = None;
        let mut seen = 0;
        for page in 1.. {
            let listing = self.tree(&rev, page, true).await?;
            ensure!(
                !listing.files.is_empty()
                    && listing.total_count <= 100_000
                    && *count.get_or_insert(listing.total_count) == listing.total_count,
                "远程文件清单分页异常"
            );
            seen += listing.files.len();
            ensure!(seen <= listing.total_count, "文件清单条目数不符");
            for f in listing.files {
                if f.kind == "blob"
                    && (f.path.starts_with("fonts/") || f.path.starts_with("data/"))
                    && f.path != "data/README.md"
                {
                    files.push(RemoteFile {
                        path: f.path,
                        size: f.size,
                        sha256: f.sha256,
                    });
                }
            }
            if seen == listing.total_count {
                break;
            }
        }
        files.sort_by(|a, b| a.path.cmp(&b.path));
        let target = Manifest::checked(version, rev, root, files)?;
        ensure!(target.groups.len() == NAMES.len() + 1, "发布清单缺少分集");
        for group in &target.groups[1..] {
            for name in [
                "manifest.json",
                "labels/coverage.json",
                "images/metadata.jsonl",
            ] {
                let path = format!("data/{}/{name}", group.name);
                ensure!(
                    group.indices.iter().any(|i| target.files[*i].path == path),
                    "发布清单缺少 {path}"
                );
            }
        }
        for file in &current.files {
            if file.path.starts_with("fonts/") || file.path.ends_with(".jpg") {
                ensure!(
                    target
                        .files
                        .binary_search_by(|f| f.path.cmp(&file.path))
                        .is_ok(),
                    "发布清单缺少原图或字体 {}",
                    file.path
                );
            }
        }
        Ok(Some(target))
    }
}

pub fn valid_revision(rev: &str) -> bool {
    rev.len() == 40 && rev.bytes().all(|b| b.is_ascii_hexdigit())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_accepts_matching_release_tags_and_orders_numbers() {
        let card =
            "数据版本 [v0.0.10](https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/v0.0.10)。";
        assert!(number(&card_version(card).unwrap()).unwrap() > number("v0.0.9").unwrap());
        assert!(card_version(&card.replace("tree/v0.0.10", "tree/v0.0.11")).is_err());
        assert!(number("v1.0.3-preview").is_err());
    }
}

#[cfg(test)]
#[tokio::test]
#[ignore = "手动验证 ModelScope 发布元数据，需联网"]
async fn official_release() -> Result<()> {
    let local = Manifest::parse(include_str!("../modelscope.json"))?;
    let home = tempfile::tempdir()?;
    let worker = Downloader::new(local, home.path().into(), home.path().into())?;
    let target = worker
        .latest(&worker.manifest)
        .await?
        .context("没有新版本")?;
    let old: std::collections::HashMap<_, _> = worker
        .manifest
        .files
        .iter()
        .map(|f| (f.path.as_str(), f.sha256.as_str()))
        .collect();
    let changes: Vec<_> = target
        .files
        .iter()
        .filter(|f| old.get(f.path.as_str()).copied() != Some(f.sha256.as_str()))
        .collect();
    let bytes = changes.iter().map(|f| f.size).sum::<u64>();
    println!(
        "{} {}: {} files, {} changes, {} bytes",
        target.version,
        target.revision,
        target.files.len(),
        changes.len(),
        bytes
    );
    if target.version == "v0.0.3" {
        assert_eq!((changes.len(), bytes), (39, 11697158));
    }
    Ok(())
}
