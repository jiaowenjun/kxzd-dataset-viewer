//! 勘误记录的本地持久化与 HTTP 数据模型。
//!
//! 记录保存在应用配置目录，不写入数据集目录。这样切换数据集时仍能保留
//! 记录，也不会修改用户下载的只读数据。文件是一个版本化 JSON 文档，后端
//! 接入数据库时可以直接把 `records` 数组迁移过去。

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
  path: Option<PathBuf>,
  records: Mutex<Vec<CorrectionRecord>>,
}

impl CorrectionStore {
  /// 建立内存存储，供下载界面和单元测试使用。
  pub fn memory() -> Self {
    Self { path: None, records: Mutex::new(demo_records()) }
  }

  /// 从应用配置文件载入记录。文件不存在时使用三条前端演示记录作为初始内容。
  pub fn load(path: PathBuf) -> Self {
    let records = fs::read(&path)
      .ok()
      .and_then(|bytes| serde_json::from_slice::<CorrectionCollection>(&bytes).ok())
      .map(|collection| collection.records)
      .unwrap_or_else(demo_records);
    Self { path: Some(path), records: Mutex::new(records) }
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
    let previous = records.clone();
    records.push(record.clone());
    if let Err(error) = self.persist(&records) {
      *records = previous;
      return Err(error);
    }
    Ok(record)
  }

  pub fn update(&self, id: &str, input: CorrectionUpdate) -> Result<CorrectionRecord, String> {
    if matches!(&input.status, CorrectionStatus::Unresolved) {
      return Err("管理员只能将勘误标记为已解决或已否决".into());
    }
    let mut records = self.records.lock().expect("勘误记录锁中毒");
    let index = records.iter().position(|record| record.id == id)
      .ok_or_else(|| "找不到勘误记录".to_string())?;
    if matches!(&input.status, CorrectionStatus::Resolved)
      && input.corrected.as_deref().or(records[index].corrected.as_deref()).map_or(true, str::is_empty) {
      return Err("标记为已解决时必须提供 corrected".into());
    }
    let previous = records[index].clone();
    {
      let record = &mut records[index];
      record.status = input.status;
      if input.corrected.is_some() { record.corrected = input.corrected; }
      if let Some(detail) = input.detail { record.detail = detail; }
      record.resolved_at = matches!(record.status, CorrectionStatus::Resolved)
        .then(|| now_string());
    }
    let updated = records[index].clone();
    if let Err(error) = self.persist(&records) {
      records[index] = previous;
      return Err(error);
    }
    Ok(updated)
  }

  fn persist(&self, records: &[CorrectionRecord]) -> Result<(), String> {
    let Some(path) = &self.path else { return Ok(()) };
    if let Some(parent) = path.parent() {
      fs::create_dir_all(parent).map_err(|error| format!("创建勘误记录目录失败：{error}"))?;
    }
    let collection = CorrectionCollection {
      schema_version: SCHEMA_VERSION.into(),
      range_encoding: RANGE_ENCODING.into(),
      records: records.to_vec(),
    };
    let bytes = serde_json::to_vec_pretty(&collection).map_err(|error| format!("编码勘误记录失败：{error}"))?;
    let temporary = path.with_extension("json.tmp");
    fs::write(&temporary, bytes).map_err(|error| format!("写入勘误记录失败：{error}"))?;
    if let Err(error) = fs::rename(&temporary, path) {
      // Unix rename 会原子替换目标文件，Windows 则要求先移除已有目标。
      // 只在目标已存在时走兼容分支，临时文件仍然先完整写入。
      if error.kind() != std::io::ErrorKind::AlreadyExists {
        return Err(format!("替换勘误记录失败：{error}"));
      }
      fs::remove_file(path).map_err(|error| format!("移除旧勘误记录失败：{error}"))?;
      fs::rename(&temporary, path).map_err(|error| format!("替换勘误记录失败：{error}"))?;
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
  if !matches!(input.range.direction.as_str(), "forward" | "backward" | "none") {
    return Err("range.direction 无效".into());
  }
  if input.selected_text.is_empty() || input.original.is_empty() {
    return Err("selectedText 和 original 不能为空".into());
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

  fn input() -> NewCorrection {
    NewCorrection {
      page_id: "kwyd-00312".into(), page: 312,
      range: CorrectionRange { start: 1, end: 2, direction: "forward".into() },
      selected_text: "一".into(), category: CorrectionCategory::Glyph,
      location: CorrectionLocation { volume: "子集上".into(), radical: "一部".into(), headword: "一".into() },
      original: "一".into(), corrected: None, summary: "字形有误".into(), detail: "请复核扫描原稿".into(),
    }
  }

  #[test]
  fn memory_store_seeds_demo_records_and_creates_unresolved_records() {
    let store = CorrectionStore::memory();
    assert_eq!(store.collection().records.len(), 3);
    let record = store.create(input()).unwrap();
    assert!(matches!(record.status, CorrectionStatus::Unresolved));
    assert_eq!(store.collection().records.len(), 4);
  }

  #[test]
  fn update_requires_corrected_text_for_resolved_records() {
    let store = CorrectionStore::memory();
    let id = store.collection().records[1].id.clone();
    let error = store.update(&id, CorrectionUpdate { status: CorrectionStatus::Resolved, corrected: None, detail: None }).unwrap_err();
    assert!(error.contains("corrected"));
    let record = store.update(&id, CorrectionUpdate { status: CorrectionStatus::Resolved, corrected: Some("一".into()), detail: None }).unwrap();
    assert!(matches!(record.status, CorrectionStatus::Resolved));
  }

  #[test]
  fn create_rejects_a_range_that_does_not_match_utf16_selection_length() {
    let store = CorrectionStore::memory();
    let mut value = input();
    value.selected_text = "𠀀".into();
    value.original = value.selected_text.clone();
    value.range = CorrectionRange { start: 1, end: 2, direction: "forward".into() };
    let error = store.create(value).unwrap_err();
    assert!(error.contains("UTF-16"));
  }

  #[test]
  fn persistent_store_round_trips_records() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("corrections.json");
    let store = CorrectionStore::load(path.clone());
    let created = store.create(input()).unwrap();
    let loaded = CorrectionStore::load(path);
    assert!(loaded.collection().records.iter().any(|record| record.id == created.id));
  }
}
