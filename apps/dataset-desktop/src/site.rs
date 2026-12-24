//! 数据集目录的定位与校验。不依赖 Tauri，服务层与桌面壳共用。

use std::path::{Path, PathBuf};

/// 数据源仓库带有分集目录。已组装的查看器站点带有页目清单和分桶目录。
pub fn dataset_problem(path: Option<&Path>) -> Option<String> {
    let path = path?;
    let shown = path.display();
    if !path.exists() {
        return Some(format!("目录不存在：{shown}"));
    }
    if !path.is_dir() {
        return Some(format!("不是目录：{shown}"));
    }
    match crate::download::available(path) {
        Ok(Some(names)) if names.is_empty() => {
            return Some(format!("尚未下载完整正文分集 {shown}"))
        }
        Err(error) => return Some(format!("下载记录不可用 {error}")),
        _ => (),
    }
    let source = path.join("data/catalog.json").is_file();
    let site = path.join("manifest.json").is_file() && path.join("catalog").is_dir();
    if !source && !site {
        return Some(format!(
            "不是数据集目录，根下没有 data/catalog.json 或已组装的查看器站点：{shown}"
        ));
    }
    None
}

/// 把请求路径落在数据集根目录下。拒绝绝对路径、反斜杠、空段和 `.`、`..` 段，
/// 另外拒绝在 Windows 上另有含义的段：带 `:` 的（`root.join("C:/x")` 会被盘符
/// 整个换掉根目录，`a:b` 是备用数据流）和设备名（`CON`、`NUL`、`COM1` 这类）。
///
/// 不解析符号链接，与 Nginx 的 `root`、`python3 -m http.server` 一致：
/// `pnpm build:local` 生成的 `local/` 靠符号链接引用外置盘上的原图。
pub fn resolve(root: &Path, request: &str) -> Option<PathBuf> {
    if request.contains(['\\', '\0']) {
        return None;
    }
    let mut file = root.to_path_buf();
    for segment in request.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || means_something_else_on_windows(segment)
        {
            return None;
        }
        file.push(segment);
    }
    Some(file)
}

fn means_something_else_on_windows(segment: &str) -> bool {
    if segment.contains(':') {
        return true;
    }
    // 设备名只看扩展名之前的部分：`NUL`、`LPT9.txt` 都是设备，`COM10` 不是
    let stem = segment
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    let serial_port = |kind: &[u8]| {
        let name = stem.as_bytes();
        name.len() == 4 && name.starts_with(kind) && (b'1'..=b'9').contains(&name[3])
    };
    matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || serial_port(b"COM")
        || serial_port(b"LPT")
}

/// 查看器发布站点中的标注位于 `annotations/`。
pub fn annotation_file(root: &Path, rest: &str) -> Option<PathBuf> {
    resolve(root, &format!("annotations/{rest}"))
}

/// 启动参数（不含开头的可执行文件路径）里第一个不是选项的参数当作数据集目录。
pub fn dataset_argument(mut args: impl Iterator<Item = String>) -> Option<PathBuf> {
    args.find(|arg| !arg.is_empty() && !arg.starts_with('-'))
        .map(PathBuf::from)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_joins_segments_under_the_root() {
        let root = Path::new("/data/site");
        let file = resolve(root, "images/00.总目/00_0004_L.jpg");
        assert_eq!(
            file.as_deref(),
            Some(Path::new("/data/site/images/00.总目/00_0004_L.jpg"))
        );
    }

    #[test]
    fn resolve_rejects_paths_that_could_leave_the_root() {
        let root = Path::new("/data/site");
        for request in [
            "",
            "/etc/passwd",
            "../secret",
            "a/../../secret",
            "./a",
            "a/./b",
            "a//b",
            "a/",
            "a\\b",
            "a\0b",
        ] {
            assert!(resolve(root, request).is_none(), "{request:?} 应被拒绝");
        }
    }

    #[test]
    fn resolve_rejects_segments_that_mean_something_else_on_windows() {
        let root = Path::new("/data/site");
        for request in [
            "C:",
            "C:/Windows/win.ini",
            "d:/a/b.jpg",
            "a/b:c",
            "NUL",
            "con",
            "images/COM1",
            "LPT9.txt",
        ] {
            assert!(resolve(root, request).is_none(), "{request:?} 应被拒绝");
        }
        // 带点的普通名字照常放行，设备名的判定只看扩展名之前的部分
        assert!(resolve(root, "images/00.总目/console.json").is_some());
        assert!(resolve(root, "images/COM10.jpg").is_some());
    }

    #[test]
    fn dataset_is_usable_when_the_root_holds_a_collection_catalog() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("data")).unwrap();
        std::fs::write(dir.path().join("data/catalog.json"), "{\"collections\":[]}").unwrap();
        assert_eq!(dataset_problem(Some(dir.path())), None);
    }

    #[test]
    fn an_assembled_viewer_site_is_usable() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("catalog")).unwrap();
        std::fs::write(dir.path().join("manifest.json"), "{\"pages\":[]}").unwrap();
        assert_eq!(dataset_problem(Some(dir.path())), None);
    }

    #[test]
    fn having_no_dataset_at_all_is_not_a_problem() {
        assert_eq!(dataset_problem(None), None);
    }

    #[test]
    fn dataset_problem_names_what_is_wrong_with_the_path() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        assert_eq!(
            dataset_problem(Some(&missing)),
            Some(format!("目录不存在：{}", missing.display()))
        );

        let file = dir.path().join("site.json");
        std::fs::write(&file, "{}").unwrap();
        assert_eq!(
            dataset_problem(Some(&file)),
            Some(format!("不是目录：{}", file.display()))
        );

        let bare = dir.path().join("bare");
        std::fs::create_dir(&bare).unwrap();
        assert_eq!(
            dataset_problem(Some(&bare)),
            Some(format!(
                "不是数据集目录，根下没有 data/catalog.json 或已组装的查看器站点：{}",
                bare.display()
            ))
        );
    }

    #[test]
    fn annotations_are_read_from_the_viewer_site() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("annotations")).unwrap();
        let site = dir.path().join("annotations/kwyd-00312.json");
        assert_eq!(annotation_file(dir.path(), "kwyd-00312.json"), Some(site));
    }

    #[test]
    fn annotations_cannot_escape_the_root_either() {
        let dir = tempfile::tempdir().unwrap();
        assert!(annotation_file(dir.path(), "../../secret.json").is_none());
    }

    #[test]
    fn dataset_argument_takes_the_first_bare_path() {
        let args = ["-psn_0_123456", "--flag", "/data/site", "/other"].map(String::from);
        assert_eq!(
            dataset_argument(args.into_iter()).as_deref(),
            Some(Path::new("/data/site"))
        );
    }

    #[test]
    fn dataset_argument_ignores_a_pure_option_list() {
        let args = ["-psn_0_123456", "--flag", ""].map(String::from);
        assert_eq!(dataset_argument(args.into_iter()), None);
    }
}
