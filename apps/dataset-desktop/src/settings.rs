//! 记住上次打开的数据集目录：应用配置目录下的一份小 JSON。

use serde::{Deserialize, Serialize};
use std::{
    io,
    path::{Path, PathBuf},
};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Settings {
    /// 上次打开的数据集目录。可以是暂不可用的路径（例如没接入的外置盘），
    /// 原样记下，服务会回落到线上资源并保留该路径供界面说明。
    #[serde(rename = "datasetDir", default)]
    pub dataset_dir: Option<PathBuf>,
}

const FILE: &str = "settings.json";

/// 文件缺失或读不懂都当作没有保存过。
pub fn load(dir: &Path) -> Settings {
    std::fs::read(dir.join(FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

/// 先写临时文件再改名，写到一半退出也不会留下读不懂的设置。
pub fn save(dir: &Path, settings: &Settings) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let mut json = serde_json::to_string(settings)?;
    json.push('\n');
    let temporary = dir.join(FILE.to_owned() + ".tmp");
    std::fs::write(&temporary, json)?;
    std::fs::rename(&temporary, dir.join(FILE))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_settings_file_means_no_saved_dataset() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()), Settings { dataset_dir: None });
    }

    #[test]
    fn the_saved_dataset_survives_a_round_trip() {
        let dir = tempfile::tempdir().unwrap();
        let settings = Settings {
            dataset_dir: Some(PathBuf::from("/Volumes/WD-2T/kxzd/site")),
        };
        save(dir.path(), &settings).unwrap();
        assert_eq!(load(dir.path()), settings);
        assert_eq!(
            std::fs::read_to_string(dir.path().join("settings.json")).unwrap(),
            "{\"datasetDir\":\"/Volumes/WD-2T/kxzd/site\"}\n"
        );
    }

    #[test]
    fn an_unreadable_settings_file_is_ignored() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("settings.json"), "{not json").unwrap();
        assert_eq!(load(dir.path()), Settings { dataset_dir: None });
    }

    #[test]
    fn saving_reports_a_directory_that_cannot_be_written() {
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("file");
        std::fs::write(&blocked, "").unwrap();
        assert!(save(&blocked.join("config"), &Settings::default()).is_err());
    }
}
