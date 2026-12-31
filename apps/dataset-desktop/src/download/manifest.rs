use anyhow::{ensure, Result};
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, path::Path};

pub const FONT: &str = "字体";
pub const CATALOG: &str = "data/catalog.json";
pub(super) const NAMES: [&str; 13] = [
    "子集", "丑集", "寅集", "卯集", "辰集", "巳集", "午集", "未集", "申集", "酉集", "戌集", "亥集",
    "補遺",
];

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RemoteFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
}

impl RemoteFile {
    pub(super) fn group(&self) -> Option<&str> {
        let mut parts = self.path.split('/');
        match (parts.next(), parts.next(), parts.next()) {
            (Some("fonts"), Some(_), None) => Some(FONT),
            (Some("data"), Some(name), Some(_)) if NAMES.contains(&name) => Some(name),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Group {
    pub name: String,
    pub bytes: u64,
    pub files: usize,
    #[serde(skip)]
    pub indices: Vec<usize>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Manifest {
    #[serde(default)]
    pub version: String,
    pub revision: String,
    pub base: String,
    pub files: Vec<RemoteFile>,
    #[serde(skip)]
    pub groups: Vec<Group>,
    #[serde(skip)]
    pub catalog: usize,
}

impl Manifest {
    pub fn load() -> Result<Self> {
        match std::env::var_os("KXZD_DOWNLOAD_MANIFEST") {
            Some(path) => Self::parse(&std::fs::read_to_string(path)?),
            None => Self::parse(include_str!("../modelscope.json")),
        }
    }

    pub fn parse(json: &str) -> Result<Self> {
        let m: Self = serde_json::from_str(json)?;
        Self::checked(m.version, m.revision, m.base, m.files)
    }

    pub(super) fn checked(
        version: String,
        revision: String,
        base: String,
        files: Vec<RemoteFile>,
    ) -> Result<Self> {
        let mut m = Self {
            version,
            revision,
            base,
            files,
            groups: vec![],
            catalog: 0,
        };
        ensure!(super::release::valid_revision(&m.revision), "提交号无效");
        let url = reqwest::Url::parse(&m.base)?;
        ensure!(
            url.scheme() == "https" || url.host_str() == Some("127.0.0.1"),
            "请使用 HTTPS 下载地址"
        );
        let mut paths = HashSet::new();
        let mut catalog = None;
        let mut groups: Vec<_> = std::iter::once(FONT)
            .chain(NAMES)
            .map(|name| Group {
                name: name.to_owned(),
                bytes: 0,
                files: 0,
                indices: vec![],
            })
            .collect();
        let mut total = 0u64;
        for (i, f) in m.files.iter().enumerate() {
            let path = &f.path;
            ensure!(
                crate::site::resolve(Path::new(""), path).is_some()
                    && !path.contains(['?', '#', '%'])
                    && !path.ends_with(".part")
                    && path.split('/').all(|s| !s.starts_with('.')
                        && !s.ends_with([' ', '.'])
                        && !s.chars().any(char::is_control))
                    && paths.insert(path.to_lowercase()),
                "文件路径无效或重复 {path}"
            );
            ensure!(
                f.size > 0
                    && f.sha256.len() == 64
                    && f.sha256.bytes().all(|c| c.is_ascii_hexdigit()),
                "文件校验信息无效 {path}"
            );
            total = total
                .checked_add(f.size)
                .ok_or_else(|| anyhow::anyhow!("总大小溢出"))?;
            if path == CATALOG {
                catalog = Some(i);
                continue;
            }
            let name = f
                .group()
                .ok_or_else(|| anyhow::anyhow!("未知分集 {path}"))?;
            let group = groups.iter_mut().find(|g| g.name == name).unwrap();
            group.indices.push(i);
            group.bytes += f.size;
            group.files += 1;
        }
        ensure!(groups[0].files > 0, "缺少字体");
        groups.retain(|group| group.files > 0);
        m.catalog = catalog.ok_or_else(|| anyhow::anyhow!("缺少总目录"))?;
        m.groups = groups;
        Ok(m)
    }

    // 空选择只取字体。选了任意正文时只取一次总目录，各集按书序下载。
    pub fn plan(&self, names: &[String]) -> Result<Vec<usize>> {
        for name in names {
            ensure!(
                self.groups[1..].iter().any(|g| &g.name == name),
                "未知正文分集 {name}"
            );
        }
        let mut indices = self.groups[0].indices.clone();
        if !names.is_empty() {
            indices.push(self.catalog);
            for group in &self.groups[1..] {
                if names.contains(&group.name) {
                    indices.extend(&group.indices);
                }
            }
        }
        Ok(indices)
    }
}

#[test]
fn rejects_incomplete_and_invalid_file_entries() {
    let sha = "a".repeat(64);
    let parse = |path: &str, size: u64, hash: &str| {
        Manifest::parse(
            &serde_json::json!({
              "revision": "b".repeat(40),
              "base": "https://example.com",
              "files": [[CATALOG, 1, sha], ["fonts/font.ttf", 1, sha], [path, size, hash]]
            })
            .to_string(),
        )
    };
    for path in [
        "fonts",
        "fonts/font.TTF",
        "fonts/../other",
        "data/未知/file",
        "fonts/x.part",
        "fonts/a%2fb",
    ] {
        assert!(parse(path, 1, &sha).is_err(), "{path}");
    }
    assert!(parse("fonts/x.ttf", 0, &sha).is_err());
    assert!(parse("fonts/x.ttf", 1, "bad").is_err());
}

#[test]
fn release_index_matches_modelscope() {
    let m = Manifest::parse(include_str!("../modelscope.json")).unwrap();
    assert_eq!(m.groups.len(), 14);
    assert_eq!(m.groups[0].name, FONT);
    let fonts = m.plan(&[]).unwrap();
    assert_eq!(fonts.len(), 5);
    assert_eq!(m.groups[0].bytes, 138_513_814);
    let all = m.plan(&NAMES.map(String::from)).unwrap();
    assert_eq!(all.len(), 14_539);
    assert_eq!(
        all.iter().map(|&i| m.files[i].size).sum::<u64>(),
        16_290_812_038
    );
    for name in NAMES {
        let batch = m.plan(&[name.into(), name.into()]).unwrap();
        assert_eq!(batch[fonts.len()], m.catalog);
        assert!(batch[fonts.len() + 1..]
            .iter()
            .all(|&i| m.files[i].path.starts_with(&format!("data/{name}/"))));
        assert!(batch
            .iter()
            .any(|&i| m.files[i].path == format!("data/{name}/manifest.json")));
        assert!(batch
            .iter()
            .any(|&i| m.files[i].path == format!("data/{name}/labels/coverage.json")));
    }
    assert!(m.plan(&["原图".into()]).is_err());
}
