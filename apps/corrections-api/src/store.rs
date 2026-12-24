use std::{collections::HashSet, fs, path::PathBuf, sync::Mutex, time::SystemTime};

use serde::{Deserialize, Serialize};

const SCHEMA_VERSION: &str = "kxzd-correction-record/v6";
const RANGE_ENCODING: &str = "utf-16-half-open";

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
    pub marked_cell_ids: Vec<String>,
    pub location: CorrectionLocation,
    pub original: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub corrected: Option<String>,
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
    pub marked_cell_ids: Vec<String>,
    pub location: CorrectionLocation,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CorrectionUpdate {
    pub status: CorrectionStatus,
    #[serde(default)]
    pub corrected: Option<String>,
}

pub struct CorrectionStore {
    path: PathBuf,
    records: Mutex<Vec<CorrectionRecord>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyDesktopCollection {
  range_encoding: String,
  records: Vec<LegacyDesktopRecord>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyDesktopRecord {
  id: String,
  page_id: String,
  page: u32,
  range: CorrectionRange,
  selected_text: String,
  #[serde(default)]
  original: Option<String>,
  #[serde(default)]
  marked_cell_ids: Vec<String>,
  location: CorrectionLocation,
  #[serde(default)]
  corrected: Option<String>,
  status: CorrectionStatus,
  submitted_at: String,
  #[serde(default)]
  resolved_at: Option<String>,
}

impl CorrectionStore {
    pub fn memory() -> Self {
        Self {
            path: PathBuf::new(),
            records: Mutex::new(Vec::new()),
        }
    }

    pub fn load(path: PathBuf) -> Result<Self, String> {
    let (records, migrated) = match fs::read(&path) {
            Ok(bytes) => {
        let value: serde_json::Value = serde_json::from_slice(&bytes)
                    .map_err(|error| format!("读取勘误记录文件失败：{error}"))?;
        match value["schemaVersion"].as_str() {
          Some(SCHEMA_VERSION) => {
            let collection: CorrectionCollection = serde_json::from_value(value)
              .map_err(|error| format!("读取勘误记录文件失败：{error}"))?;
            if collection.range_encoding != RANGE_ENCODING {
                    return Err("勘误记录文件的 schemaVersion 或 rangeEncoding 不受支持".into());
                }
            (collection.records, false)
          }
          Some("kxzd-correction-record/v3") => {
            let collection: LegacyDesktopCollection = serde_json::from_value(value)
              .map_err(|error| format!("读取旧版勘误记录失败：{error}"))?;
            if collection.range_encoding != RANGE_ENCODING {
              return Err("勘误记录文件的 schemaVersion 或 rangeEncoding 不受支持".into());
            }
            let records = collection
              .records
              .into_iter()
              .map(|old| CorrectionRecord {
                id: old.id,
                page_id: old.page_id,
                page: old.page,
                range: old.range,
                original: old.original.unwrap_or_else(|| old.selected_text.clone()),
                selected_text: old.selected_text,
                marked_cell_ids: old.marked_cell_ids,
                location: old.location,
                corrected: old.corrected,
                status: old.status,
                submitted_at: old.submitted_at,
                resolved_at: old.resolved_at,
              })
              .collect();
            (records, true)
          }
          _ => return Err("勘误记录文件的 schemaVersion 或 rangeEncoding 不受支持".into()),
        }
            }
      Err(error) if error.kind() == std::io::ErrorKind::NotFound => (Vec::new(), false),
            Err(error) => return Err(format!("打开勘误记录文件失败：{error}")),
        };
    let store = Self {
            path,
            records: Mutex::new(records),
    };
    if migrated {
      let records = store.records.lock().expect("勘误记录锁中毒");
      store.persist(&records)?;
    }
    Ok(store)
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
            original: input.selected_text.clone(),
            selected_text: input.selected_text,
            marked_cell_ids: input.marked_cell_ids,
            location: input.location,
            corrected: None,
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
                .is_none_or(|text| text.trim().is_empty())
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
      record.resolved_at = matches!(record.status, CorrectionStatus::Resolved).then(now_string);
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
    if let Err(error) = fs::rename(&temporary, &self.path) {
      if error.kind() != std::io::ErrorKind::AlreadyExists {
        return Err(format!("替换勘误记录失败：{error}"));
      }
      fs::remove_file(&self.path).map_err(|error| format!("移除旧勘误记录失败：{error}"))?;
        fs::rename(&temporary, &self.path).map_err(|error| format!("替换勘误记录失败：{error}"))?;
    }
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
    if input.selected_text.is_empty() {
        return Err("selectedText 不能为空".into());
    }
    let mut marked = HashSet::new();
    if input
        .marked_cell_ids
        .iter()
        .any(|id| id.trim().is_empty() || !marked.insert(id))
    {
        return Err("markedCellIds 不能包含空 ID 或重复 ID".into());
    }
    Ok(())
}

fn now_string() -> String {
    httpdate::fmt_http_date(SystemTime::now())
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
            marked_cell_ids: Vec::new(),
            location: CorrectionLocation {
                volume: "子集上".into(),
                radical: "一部".into(),
                headword: "一".into(),
            },
        }
    }

    #[test]
    fn starts_empty_and_creates_unresolved_records() {
        let store = CorrectionStore::memory();
        assert!(store.collection().records.is_empty());
        let created = store.create(new_record()).unwrap();
        assert!(matches!(created.status, CorrectionStatus::Unresolved));
        assert_eq!(store.collection().records.len(), 1);
    }

    #[test]
    fn checks_utf16_ranges_and_requires_corrected_text_for_resolved_status() {
        let store = CorrectionStore::memory();
        let mut invalid = new_record();
        invalid.selected_text = "𠀀".into();
        assert!(store.create(invalid).unwrap_err().contains("UTF-16"));
        let id = store.create(new_record()).unwrap().id;
        assert!(store
            .update(
                &id,
                CorrectionUpdate {
                    status: CorrectionStatus::Resolved,
                    corrected: None,
                },
            )
            .unwrap_err()
            .contains("corrected"));
        let updated = store
            .update(
                &id,
                CorrectionUpdate {
                    status: CorrectionStatus::Resolved,
                    corrected: Some("壹".into()),
                },
            )
            .unwrap();
        assert!(matches!(updated.status, CorrectionStatus::Resolved));
        assert_eq!(updated.corrected.as_deref(), Some("壹"));
    }

    #[test]
    fn persistent_store_preserves_marked_cells() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("corrections.json");
        let store = CorrectionStore::load(path.clone()).unwrap();
        assert!(store.collection().records.is_empty());
        let mut input = new_record();
        input.marked_cell_ids = vec!["cell-p0312-b3-l0-e0-g0".into()];
        let created = store.create(input).unwrap();
        let loaded = CorrectionStore::load(path).unwrap();
        assert_eq!(loaded.collection().records, vec![created]);
    }

  #[test]
  fn legacy_desktop_records_migrate_to_the_web_record_format() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("corrections.json");
    fs::write(
      &path,
      r#"{
          "schemaVersion":"kxzd-correction-record/v3",
          "rangeEncoding":"utf-16-half-open",
          "records":[{
            "id":"correction-old","pageId":"kwyd-00312","page":312,
            "range":{"start":1,"end":2,"direction":"forward"},
            "selectedText":"一","category":"glyph",
            "location":{"volume":"子集上","radical":"一部","headword":"一"},
            "status":"unresolved","submittedAt":"Thu, 24 Dec 2026 05:07:48 GMT"
          }]
        }"#,
    )
    .unwrap();

    let store = CorrectionStore::load(path.clone()).unwrap();
    let record = &store.collection().records[0];
    assert_eq!(record.id, "correction-old");
    assert_eq!(record.original, "一");
    assert!(record.marked_cell_ids.is_empty());
    let saved: serde_json::Value = serde_json::from_slice(&fs::read(path).unwrap()).unwrap();
    assert_eq!(saved["schemaVersion"], "kxzd-correction-record/v6");
  }
}
