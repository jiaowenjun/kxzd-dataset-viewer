//! 分集完成后从已经校验的单页标注提取目录和检索文本。旧版没有缓存时首次升级补齐。
use super::{
    manifest::{Group, Manifest},
    replace,
    transfer::destination,
};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
    sync::Arc,
};

pub type Row = (u32, String, Option<String>);

#[derive(Deserialize)]
struct Doc {
    schema_version: Option<String>,
    transcription: String,
    layout_detection: Layout,
}
#[derive(Deserialize)]
struct Layout {
    fish_tail_column: Option<Tail>,
}
#[derive(Deserialize)]
struct Tail {
    source_register: Option<String>,
}

pub fn cache(name: &str) -> String {
    format!(".kxzd-reader/{name}.json")
}

pub fn registers(name: &str) -> String {
    format!(".kxzd-reader/{name}.registers.json")
}

pub fn local(dir: &Path, name: &str) -> Option<std::path::PathBuf> {
    let path = dir.join(cache(name));
    (!dir.join(".kxzd-reader").is_symlink() && !path.is_symlink() && path.is_file()).then_some(path)
}

#[derive(Default)]
pub struct Inputs {
    pub staged: Arc<HashSet<String>>,
    // 文件已是新内容（如用户提前修复了标注）时也要刷新对应旧索引。
    pub refresh: Arc<HashSet<String>>,
}

// 只读本次校验、下载过的文件。暂停或失败留下的其他暂存文件不能覆盖当前版本。
pub fn build(
    dir: &Path,
    output: &Path,
    manifest: &Manifest,
    group: &Group,
    inputs: &Inputs,
) -> Result<()> {
    let source = |path: &str| {
        if inputs.staged.contains(path) {
            output.join(path)
        } else {
            dir.join(path)
        }
    };
    let official = manifest.base == super::release::base(&manifest.revision);
    let metadata = |path: &str, schema: &str, list: &str| -> Result<serde_json::Value> {
        let doc: serde_json::Value = serde_json::from_slice(&fs::read(source(path))?)?;
        if official || doc.get("schema_version").is_some() {
            ensure!(
                doc["schema_version"] == schema && doc[list].is_array(),
                "不支持的数据格式 {path}，请检查 App 版本"
            );
        }
        Ok(doc)
    };
    let catalog = metadata(
        "data/catalog.json",
        "kxzd-collection-catalog/1.0",
        "collections",
    )?;
    let book = metadata(
        &format!("data/{}/manifest.json", group.name),
        "kxzd-collection-manifest/1.0",
        "pages",
    )?;
    let coverage = metadata(
        &format!("data/{}/labels/coverage.json", group.name),
        "kxzd-label-coverage/1.0",
        "pages",
    )?;
    if official {
        let name = &group.name;
        ensure!(
            catalog["collections"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["name"] == *name && c["manifest"] == format!("{name}/manifest.json"))
                && book["collection_name"] == *name,
            "分集清单与总目录不匹配"
        );
        let mut uncovered: HashSet<_> = coverage["pages"]
            .as_array()
            .unwrap()
            .iter()
            .map(|p| p["page"].as_u64())
            .collect();
        let files: HashSet<_> = group
            .indices
            .iter()
            .map(|&i| manifest.files[i].path.as_str())
            .collect();
        let mut pages = HashSet::new();
        for item in book["pages"].as_array().unwrap() {
            let page = item["page"].as_u64().context("页码无效")?;
            let id = format!("kwyd-{page:05}");
            ensure!(
                pages.insert(page) && item["page_id"] == id,
                "页目重复或无效 {page}"
            );
            let annotation = format!("data/{name}/labels/annotations/{id}.json");
            ensure!(
                files.contains(annotation.as_str()) != uncovered.remove(&Some(page)),
                "第 {page} 页标注与覆盖表不匹配"
            );
        }
        ensure!(
            !pages.is_empty() && uncovered.is_empty(),
            "分集页目与覆盖表不匹配"
        );
    }
    let key = cache(&group.name);
    let (out, _) = destination(output, &key)?;
    let previous: Vec<Row> = if output != dir {
        local(dir, &group.name)
            .and_then(|path| fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    } else {
        vec![]
    };
    let mut prev: BTreeMap<_, _> = previous.into_iter().map(|r| (r.0, r)).collect();
    let mut rows = Vec::new();
    for &i in &group.indices {
        let path = &manifest.files[i].path;
        let Some(number) = path
            .split_once("/labels/annotations/kwyd-")
            .and_then(|(_, tail)| tail.strip_suffix(".json"))
        else {
            continue;
        };
        let page: u32 = number.parse()?;
        if !inputs.staged.contains(path) && !inputs.refresh.contains(path) {
            if let Some(row) = prev.remove(&page) {
                rows.push(row);
                continue;
            }
        }
        let data = fs::read(source(path))?;
        let doc: Doc =
            serde_json::from_slice(&data).with_context(|| format!("无法读取标注 {path}"))?;
        ensure!(
            !official || doc.schema_version.as_deref() == Some("kangxi-page-annotation/2.0"),
            "不支持的标注格式 {path}"
        );
        let register = doc
            .layout_detection
            .fish_tail_column
            .and_then(|t| t.source_register)
            .filter(|s| !s.is_empty());
        rows.push((page, doc.transcription, register));
    }
    rows.sort_by_key(|r| r.0);
    ensure!(rows.windows(2).all(|w| w[0].0 < w[1].0), "分集页码重复");
    let labels: Vec<_> = rows
        .iter()
        .filter_map(|(page, _, label)| label.as_ref().map(|s| (page, s)))
        .collect();
    replace(&destination(output, &registers(&group.name))?.0, &labels)?;
    replace(&out, &rows)
}
