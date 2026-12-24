use std::{fs, path::PathBuf, sync::Mutex, time::SystemTime};

use serde::{Deserialize, Serialize};

const SCHEMA_VERSION: &str = "kxzd-correction-record/v1";
const RANGE_ENCODING: &str = "utf-16-half-open";
const DEMO_RECORDS: &str = include_str!("../../dataset-viewer/src/corrections-demo.json");

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionRange {
    pub start: usize,
    pub end: usize,
    pub direction: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionLocation {
    pub volume: String,
    pub radical: String,
    pub headword: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CorrectionCategory {
    Glyph,
    Space,
    Title,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum CorrectionStatus {
    Unresolved,
    Resolved,
    Rejected,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionRecord {
    pub id: String,
    pub page_id: String,
    pub page: u32,
    pub range: CorrectionRange,
    pub selected_text: String,
    pub category: CorrectionCategory,
    pub location: CorrectionLocation,
    pub original: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corrected: Option<String>,
    pub summary: String,
    pub detail: String,
    pub status: CorrectionStatus,
    pub submitted_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub resolved_at: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CorrectionCollection {
    pub schema_version: String,
    pub range_encoding: String,
    pub records: Vec<CorrectionRecord>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct NewCorrection {
    pub page_id: String,
    pub page: u32,
    pub range: CorrectionRange,
    pub selected_text: String,
    pub category: CorrectionCategory,
    pub location: CorrectionLocation,
    pub original: String,
    #[serde(default)]
    pub corrected: Option<String>,
    pub summary: String,
    pub detail: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CorrectionUpdate {
    pub status: CorrectionStatus,
    #[serde(default)]
    pub corrected: Option<String>,
    #[serde(default)]
    pub detail: Option<String>,
}

pub struct CorrectionStore {
    path: PathBuf,
    records: Mutex<Vec<CorrectionRecord>>,
}

impl CorrectionStore {
    pub fn memory() -> Self {
        Self {
            path: PathBuf::new(),
            records: Mutex::new(demo_records()),
        }
    }

    pub fn load(path: PathBuf) -> Result<Self, String> {
        let records = match fs::read(&path) {
            Ok(bytes) => {
                let collection = serde_json::from_slice::<CorrectionCollection>(&bytes)
                    .map_err(|error| format!("读取勘误记录文件失败：{error}"))?;
                if collection.schema_version != SCHEMA_VERSION
                    || collection.range_encoding != RANGE_ENCODING
                {
                    return Err("勘误记录文件的 schemaVersion 或 rangeEncoding 不受支持".into());
                }
                collection.records
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => demo_records(),
            Err(error) => return Err(format!("打开勘误记录文件失败：{error}")),
        };
        Ok(Self {
            path,
            records: Mutex::new(records),
        })
    }

    pub fn collection(&self) -> CorrectionCollection {
        CorrectionCollection {
            schema_version: SCHEMA_VERSION.into(),
            range_encoding: RANGE_ENCODING.into(),
            records: self.records.lock().expect("勘误记录锁中毒").clone(),
        }
    }

    pub fn create(&self, input: NewCorrection) -> Result<CorrectionRecord, String> {
        validate_input(&input)?;
        let record = CorrectionRecord {
            id: format!("correction-{:032x}", fastrand::u128(..)),
            page_id: input.page_id,
            page: input.page,
            range: input.range,
            selected_text: input.selected_text,
            category: input.category,
            location: input.location,
            original: input.original,
            corrected: input.corrected,
            summary: input.summary,
            detail: input.detail,
            status: CorrectionStatus::Unresolved,
            submitted_at: now_string(),
            resolved_at: None,
        };
        let mut records = self.records.lock().expect("勘误记录锁中毒");
        records.push(record.clone());
        if let Err(error) = self.persist(&records) {
            records.pop();
            return Err(error);
        }
        Ok(record)
    }

    pub fn update(&self, id: &str, input: CorrectionUpdate) -> Result<CorrectionRecord, String> {
        if matches!(&input.status, CorrectionStatus::Unresolved) {
            return Err("管理员只能将勘误标记为已解决或已否决".into());
        }
        let mut records = self.records.lock().expect("勘误记录锁中毒");
        let index = records
            .iter()
            .position(|record| record.id == id)
            .ok_or_else(|| "找不到勘误记录".to_string())?;
        if matches!(&input.status, CorrectionStatus::Resolved)
            && input
                .corrected
                .as_deref()
                .or(records[index].corrected.as_deref())
                .is_none_or(|value| value.trim().is_empty())
        {
            return Err("标记为已解决时必须提供 corrected".into());
        }
        let previous = records[index].clone();
        {
            let record = &mut records[index];
            record.status = input.status;
            if input.corrected.is_some() {
                record.corrected = input.corrected;
            }
            if let Some(detail) = input.detail {
                record.detail = detail;
            }
            record.resolved_at =
                matches!(record.status, CorrectionStatus::Resolved).then(now_string);
        }
        let updated = records[index].clone();
        if let Err(error) = self.persist(&records) {
            records[index] = previous;
            return Err(error);
        }
        Ok(updated)
    }

    fn persist(&self, records: &[CorrectionRecord]) -> Result<(), String> {
        if self.path.as_os_str().is_empty() {
            return Ok(());
        }
        if let Some(parent) = self
            .path
            .parent()
            .filter(|parent| !parent.as_os_str().is_empty())
        {
            fs::create_dir_all(parent).map_err(|error| format!("创建勘误记录目录失败：{error}"))?;
        }
        let collection = CorrectionCollection {
            schema_version: SCHEMA_VERSION.into(),
            range_encoding: RANGE_ENCODING.into(),
            records: records.to_vec(),
        };
        let bytes = serde_json::to_vec_pretty(&collection)
            .map_err(|error| format!("编码勘误记录失败：{error}"))?;
        let temporary = self.path.with_extension("json.tmp");
        fs::write(&temporary, bytes).map_err(|error| format!("写入勘误记录失败：{error}"))?;
        fs::rename(&temporary, &self.path).map_err(|error| format!("替换勘误记录失败：{error}"))?;
        Ok(())
    }
}

fn validate_input(input: &NewCorrection) -> Result<(), String> {
    let expected = format!("kwyd-{:05}", input.page);
    if input.page == 0 || input.page > 99_999 || input.page_id != expected {
        return Err("pageId 必须与 page 一致，格式为 kwyd-xxxxx".into());
    }
    if input.range.start >= input.range.end {
        return Err("range 必须是非空的半开区间".into());
    }
    if input.range.end - input.range.start != input.selected_text.encode_utf16().count() {
        return Err("range 长度必须与 selectedText 的 UTF-16 长度一致".into());
    }
    if !matches!(
        input.range.direction.as_str(),
        "forward" | "backward" | "none"
    ) {
        return Err("range.direction 无效".into());
    }
    if input.selected_text.is_empty() || input.original.is_empty() {
        return Err("selectedText 和 original 不能为空".into());
    }
    if input.original != input.selected_text {
        return Err("original 必须与 selectedText 一致".into());
    }
    if input.summary.trim().is_empty() || input.detail.trim().is_empty() {
        return Err("summary 和 detail 不能为空".into());
    }
    Ok(())
}

fn now_string() -> String {
    httpdate::fmt_http_date(SystemTime::now())
}

fn demo_records() -> Vec<CorrectionRecord> {
    serde_json::from_str::<CorrectionCollection>(DEMO_RECORDS)
        .map(|collection| collection.records)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_record() -> NewCorrection {
        NewCorrection {
            page_id: "kwyd-00312".into(),
            page: 312,
            range: CorrectionRange {
                start: 1,
                end: 2,
                direction: "forward".into(),
            },
            selected_text: "一".into(),
            category: CorrectionCategory::Glyph,
            location: CorrectionLocation {
                volume: "子集上".into(),
                radical: "一部".into(),
                headword: "一".into(),
            },
            original: "一".into(),
            corrected: None,
            summary: "字形有误".into(),
            detail: "请复核扫描原稿".into(),
        }
    }

    #[test]
    fn seeds_examples_and_creates_unresolved_records() {
        let store = CorrectionStore::memory();
        assert_eq!(store.collection().records.len(), 3);
        let created = store.create(new_record()).unwrap();
        assert!(matches!(created.status, CorrectionStatus::Unresolved));
        assert_eq!(store.collection().records.len(), 4);
    }

    #[test]
    fn checks_utf16_ranges_and_requires_replacement_for_resolved_status() {
        let store = CorrectionStore::memory();
        let mut invalid = new_record();
        invalid.selected_text = "𠀀".into();
        assert!(store.create(invalid).unwrap_err().contains("UTF-16"));
        let id = store.collection().records[1].id.clone();
        assert!(store
            .update(
                &id,
                CorrectionUpdate {
                    status: CorrectionStatus::Resolved,
                    corrected: None,
                    detail: None
                }
            )
            .is_err());
        let updated = store
            .update(
                &id,
                CorrectionUpdate {
                    status: CorrectionStatus::Resolved,
                    corrected: Some("壹".into()),
                    detail: None,
                },
            )
            .unwrap();
        assert_eq!(updated.corrected.as_deref(), Some("壹"));
    }

    #[test]
    fn persistent_store_round_trips_records() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("corrections.json");
        let created = CorrectionStore::load(path.clone())
            .unwrap()
            .create(new_record())
            .unwrap();
        let loaded = CorrectionStore::load(path).unwrap();
        assert!(loaded
            .collection()
            .records
            .iter()
            .any(|record| record.id == created.id));
    }
}
