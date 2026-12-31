//! 下载记录只描述任务。目录中的数据由本地清单和文件决定，扫描不写入目录。
use super::{manifest::*, release, transfer, *};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, process::Command};

pub(super) fn fingerprint(dir: &Path, manifest: &Manifest) -> String {
    let mut paths = vec![
        dir.to_owned(),
        dir.join("VERSION"),
        dir.join("data"),
        dir.join(CATALOG),
        dir.join("fonts"),
        dir.join("fonts/SHA256SUMS"),
    ];
    paths.extend(release::WYD.map(|file| dir.join(file)));
    for group in &manifest.groups[1..] {
        let root = dir.join("data").join(&group.name);
        paths.extend([
            root.clone(),
            root.join("manifest.json"),
            root.join("labels/coverage.json"),
            root.join("images"),
            root.join("labels/annotations"),
        ]);
    }

    let mut hash = Sha256::new();
    for path in paths {
        hash.update(path.to_string_lossy().as_bytes());
        if let Ok(metadata) = path.symlink_metadata() {
            hash.update(metadata.len().to_le_bytes());
            hash.update([metadata.is_file() as u8, metadata.is_dir() as u8]);
            let modified = metadata
                .modified()
                .ok()
                .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |time| time.as_nanos());
            hash.update(modified.to_le_bytes());
        } else {
            hash.update([0xff]);
        }
    }
    for group in &manifest.groups[1..] {
        let root = dir.join("data").join(&group.name);
        for child in [root.join("images"), root.join("labels/annotations")] {
            if let Ok(entries) = fs::read_dir(child) {
                for entry in entries.flatten() {
                    hash.update(entry.file_name().to_string_lossy().as_bytes());
                    if let Ok(metadata) = entry.metadata() {
                        hash.update(metadata.len().to_le_bytes());
                        let modified = metadata
                            .modified()
                            .ok()
                            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                            .map_or(0, |time| time.as_nanos());
                        hash.update(modified.to_le_bytes());
                    }
                }
            }
        }
    }
    for file in &manifest.files {
        if file.group() == Some(FONT) {
            let path = dir.join(&file.path);
            if let Ok(metadata) = path.metadata() {
                hash.update(metadata.len().to_le_bytes());
                let modified = metadata
                    .modified()
                    .ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |time| time.as_nanos());
                hash.update(modified.to_le_bytes());
            }
        }
    }
    format!("{:x}", hash.finalize())
}

pub(super) fn version(dir: &Path) -> Option<String> {
    let path = dir.join("VERSION");
    if path.is_symlink() || !path.metadata().is_ok_and(|m| m.is_file() && m.len() <= 64) {
        return None;
    }
    let value = fs::read_to_string(path).ok()?.trim().to_owned();
    release::number(&value).ok()?;
    Some(value)
}

// 两个仓库的提交号不同。只比较本地对应发布标签与 HEAD 的数据树，忽略文档提交。
pub(super) fn newer(dir: &Path, remote: &str) -> Result<bool> {
    if remote.is_empty() {
        return Ok(false);
    }
    let target = release::number(remote)?;
    if let Some(v) = version(dir) {
        match release::number(&v)?.cmp(&target) {
            std::cmp::Ordering::Greater => return Ok(true),
            std::cmp::Ordering::Less => return Ok(false),
            _ => (),
        }
    }
    if !dir.join(".git").exists() {
        return Ok(false);
    }
    let tag = format!("refs/tags/{remote}");
    let git = |args: &[&str]| -> Result<i32> {
        let mut cmd = Command::new("git");
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x08000000);
        }
        let output = cmd
            .current_dir(dir)
            .args(["--no-optional-locks", "--no-pager"])
            .args(args)
            .output()
            .context("无法运行 Git 核对本地版本，已保留本地数据")?;
        match output.status.code() {
            Some(code @ (0 | 1)) => Ok(code),
            _ => anyhow::bail!("无法核对 Git 数据版本，已保留本地数据"),
        }
    };
    if git(&["show-ref", "--verify", "--quiet", &tag])? != 0
        || git(&["merge-base", "--is-ancestor", &tag, "HEAD"])? != 0
    {
        return Ok(false);
    }
    Ok(git(&[
        "diff-tree",
        "--quiet",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=all",
        &tag,
        "HEAD",
        "--",
        "data",
        "fonts",
    ])? == 1)
}

fn json(path: &Path) -> Option<serde_json::Value> {
    if path.is_symlink()
        || !path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= 16 << 20)
    {
        return None;
    }
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn regular(path: &Path) -> bool {
    path.symlink_metadata()
        .is_ok_and(|m| m.is_file() && m.len() > 0)
}

fn fonts(dir: &Path, manifest: &Manifest) -> bool {
    let root = dir.join("fonts");
    if !root.is_dir() || root.is_symlink() {
        return false;
    }
    let checksums = root.join("SHA256SUMS");
    let sums = if regular(&checksums) {
        fs::read_to_string(checksums).unwrap_or_default()
    } else {
        String::new()
    };
    let valid = |file: &str, fallback: &str| {
        let path = dir.join(file);
        if !regular(&path) {
            return false;
        }
        let name = &file["fonts/".len()..];
        let expected = sums
            .lines()
            .filter_map(|s| s.split_once(char::is_whitespace))
            .find_map(|(hash, file)| (file.trim() == name).then_some(hash))
            .unwrap_or(fallback);
        transfer::sha256_file(&path).is_ok_and(|hash| hash.eq_ignore_ascii_case(expected))
    };
    // A manually supplied working tree may be newer than the bundled release.
    let merged = manifest
        .files
        .iter()
        .any(|f| f.path == release::LEGACY_WYD[0])
        && release::WYD.iter().all(|file| valid(file, ""));
    manifest.groups[0].indices.iter().all(|&i| {
        let f = &manifest.files[i];
        !f.path.ends_with(".ttf")
            || (merged && release::LEGACY_WYD.contains(&f.path.as_str()))
            || valid(&f.path, &f.sha256)
    })
}

// 先枚举目录，让外置卷批量读取目录项。排除链接、零字节文件和 Git LFS 占位文件。
fn entries(root: &Path, min_size: u64) -> HashSet<String> {
    fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|entry| {
            let file = entry.metadata().ok()?;
            if !file.is_file() || file.len() < min_size {
                return None;
            }
            entry.file_name().into_string().ok()
        })
        .collect()
}

fn collection(dir: &Path, group: &Group, manifest: &Manifest) -> Option<bool> {
    let root = dir.join("data").join(&group.name);
    if ["", "images", "labels", "labels/annotations"]
        .iter()
        .any(|p| root.join(p).is_symlink())
    {
        return None;
    }
    let book = json(&root.join("manifest.json"))?;
    let coverage = json(&root.join("labels/coverage.json"))?;
    if book.get("schema_version").is_none() && manifest.base != release::base(&manifest.revision) {
        return Some(group.indices.iter().all(|&i| {
            let f = &manifest.files[i];
            let path = dir.join(&f.path);
            regular(&path) && transfer::matches_file(&path, f).unwrap_or(false)
        }));
    }
    if book["schema_version"] != "kxzd-collection-manifest/1.0"
        || book["collection_name"] != group.name
        || coverage["schema_version"] != "kxzd-label-coverage/1.0"
    {
        return None;
    }
    let pages = book["pages"].as_array()?;
    let mut uncovered = HashSet::new();
    for p in coverage["pages"].as_array()? {
        if !uncovered.insert(p["page"].as_u64()?) {
            return None;
        }
    }
    let official = manifest.base == release::base(&manifest.revision);
    let images = entries(&root.join("images"), if official { 256 } else { 1 });
    let labels = entries(
        &root.join("labels/annotations"),
        if official { 256 } else { 1 },
    );
    let mut seen = HashSet::new();
    let mut complete = true;
    for p in pages {
        let page = p["page"].as_u64()?;
        let id = format!("kwyd-{page:05}");
        if !seen.insert(page) || p["page_id"] != id {
            return None;
        }
        if let Some(image) = p.get("image").filter(|v| !v.is_null()) {
            let path = image["path"].as_str()?;
            if !path.starts_with("images/")
                || !path.ends_with(".jpg")
                || path.matches('/').count() != 1
            {
                return None;
            }
            complete &= images.contains(&path["images/".len()..]);
        } else if p["image_status"] == "available" {
            return None;
        }
        if !uncovered.remove(&page) {
            complete &= labels.contains(&format!("{id}.json"));
        }
    }
    Some(complete && !seen.is_empty() && uncovered.is_empty() && (!official || !images.is_empty()))
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq, Serialize)]
pub(super) struct Inventory {
    pub completed: Vec<String>,
    pub present: Vec<String>,
    pub recognized: bool,
}

pub(super) fn inspect(dir: &Path, m: &Manifest) -> Inventory {
    let mut result = Inventory::default();
    if fonts(dir, m) {
        result.completed.push(FONT.to_owned());
        result.recognized = true;
    }
    if dir.join("data").is_symlink() {
        return result;
    }
    let Some(catalog) = json(&dir.join(CATALOG)) else {
        return result;
    };
    if m.base == release::base(&m.revision)
        && catalog["schema_version"] != "kxzd-collection-catalog/1.0"
    {
        return result;
    }
    let Some(items) = catalog["collections"].as_array() else {
        return result;
    };
    for group in &m.groups[1..] {
        let name = &group.name;
        if !items
            .iter()
            .any(|c| c["name"] == *name && c["manifest"] == format!("{name}/manifest.json"))
        {
            continue;
        }
        result.recognized = true;
        let root = dir.join("data").join(name);
        if !root.join("manifest.json").is_file() && !root.join("labels/coverage.json").is_file() {
            continue;
        }
        result.present.push(name.clone());
        if collection(dir, group, m) == Some(true) {
            result.completed.push(name.clone());
        }
    }
    result
}
