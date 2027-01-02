mod store;

use std::sync::Arc;

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Path, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, patch},
    Json, Router,
};
use serde_json::json;
pub use store::{CorrectionStore, CorrectionUpdate, NewCorrection};

#[derive(Clone)]
struct ApiState {
    store: Arc<CorrectionStore>,
    admin_token: Option<Arc<str>>,
}

pub fn router(store: Arc<CorrectionStore>, admin_token: Option<String>) -> Router {
    let state = ApiState {
        store,
        admin_token: admin_token.map(Arc::from),
    };
    Router::new()
        .route(
            "/__app/corrections",
            get(list_corrections).post(create_correction),
        )
        .route("/__app/corrections/{id}", patch(update_correction))
        .layer(DefaultBodyLimit::max(64 * 1024))
        .with_state(state)
}

async fn list_corrections(State(state): State<ApiState>) -> Response {
    let mut response = Json(state.store.collection()).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

async fn create_correction(
    State(state): State<ApiState>,
    Json(input): Json<NewCorrection>,
) -> Response {
    match state.store.create(input) {
        Ok(record) => (StatusCode::CREATED, Json(record)).into_response(),
        Err(message) => problem(StatusCode::BAD_REQUEST, message),
    }
}

async fn update_correction(
    State(state): State<ApiState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Json(input): Json<CorrectionUpdate>,
) -> Response {
    let Some(expected) = state.admin_token.as_deref() else {
        return problem(
            StatusCode::SERVICE_UNAVAILABLE,
            "管理员状态更新接口尚未配置认证凭据".into(),
        );
    };
    let supplied = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.strip_prefix("Bearer "));
    if !supplied.is_some_and(|token| constant_time_eq(token.as_bytes(), expected.as_bytes())) {
        return problem(StatusCode::UNAUTHORIZED, "管理员认证失败".into());
    }
    match state.store.update(&id, input) {
        Ok(record) => Json(record).into_response(),
        Err(message) if message == "找不到勘误记录" => {
            problem(StatusCode::NOT_FOUND, message)
        }
        Err(message) => problem(StatusCode::BAD_REQUEST, message),
    }
}

fn constant_time_eq(left: &[u8], right: &[u8]) -> bool {
    let mut difference = left.len() ^ right.len();
    for index in 0..left.len().max(right.len()) {
        difference |= usize::from(
            left.get(index).copied().unwrap_or_default()
                ^ right.get(index).copied().unwrap_or_default(),
        );
    }
    difference == 0
}

fn problem(status: StatusCode, message: String) -> Response<Body> {
    (status, Json(json!({ "error": message }))).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::to_bytes, http::Request};
    use serde_json::{json, Value};
    use tower::ServiceExt;

    fn input() -> Value {
        json!({
          "pageId": "kwyd-00312", "page": 312,
          "range": { "start": 1, "end": 2, "direction": "forward" },
          "selectedText": "一",
          "markedCellIds": [],
          "markedSpans": [],
          "location": { "volume": "子集上", "radical": "一部", "headword": "一" }
        })
    }

    async fn send(
        app: Router,
        method: &str,
        uri: &str,
        token: Option<&str>,
        body: Option<Value>,
    ) -> (StatusCode, Value) {
        let mut request = Request::builder().method(method).uri(uri);
        if let Some(token) = token {
            request = request.header(header::AUTHORIZATION, format!("Bearer {token}"));
        }
        let request = request
            .header(header::CONTENT_TYPE, "application/json")
            .body(body.map_or_else(Body::empty, |value| Body::from(value.to_string())))
            .unwrap();
        let response = app.oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 1024 * 1024).await.unwrap();
        (
            status,
            serde_json::from_slice(&bytes).unwrap_or(Value::Null),
        )
    }

    #[tokio::test]
    async fn cross_page_submission_round_trips_beside_legacy_records() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("records.json");
        let store = CorrectionStore::load(path.clone()).unwrap();
        store
            .create(serde_json::from_value(input()).unwrap())
            .unwrap();
        let app = router(Arc::new(CorrectionStore::load(path.clone()).unwrap()), None);
        let uri = "/__app/corrections";
        let record = json!({
            "page":1180, "pageId":"kwyd-01180",
            "range":{"start":401,"end":404,"direction":"forward"},
            "selectedText":"吳越春秋", "markedCellIds":["cell-p1180-b7-l1-run-0-g23","cell-p1181-b0-l0-run-0-g0"], "markedSpans":[[2,3],[3,4]],
            "location":{"volume":"丑集下","radical":"大部","headword":"夷"},
            "segments":[
                {"page":1180,"pageId":"kwyd-01180","range":{"start":401,"end":404,"direction":"forward"},
                 "selectedText":"吳越春","markedCellIds":["cell-p1180-b7-l1-run-0-g23"],"markedSpans":[[2,3]]},
                {"page":1181,"pageId":"kwyd-01181","range":{"start":0,"end":1,"direction":"forward"},
                 "selectedText":"秋","markedCellIds":["cell-p1181-b0-l0-run-0-g0"],"markedSpans":[[0,1]]}
            ]
        });
        for (key, value) in [
            ("/segments/1/page", json!(1182)),
            ("/segments/1/pageId", json!("kwyd-01180")),
            ("/segments/1/range/end", json!(2)),
            ("/segments/1/selectedText", json!("冬")),
            ("/segments/1/markedSpans", json!([[1, 2]])),
            ("/markedSpans", json!([[2, 3], [2, 3]])),
            ("/range/start", json!(400)),
            ("/segments", json!([])),
            ("/segments/0/markedCellIds", json!([])),
        ] {
            let mut bad = record.clone();
            *bad.pointer_mut(key).unwrap() = value;
            assert_eq!(
                send(app.clone(), "POST", uri, None, Some(bad)).await.0,
                StatusCode::BAD_REQUEST,
                "{key}"
            );
        }
        let mut swapped = record.clone();
        swapped["segments"][1]["markedCellIds"][0] = json!("cell-p1180-b0-l0-run-0-g0");
        swapped["markedCellIds"][1] = swapped["segments"][1]["markedCellIds"][0].clone();
        assert_eq!(
            send(app.clone(), "POST", uri, None, Some(swapped)).await.0,
            StatusCode::BAD_REQUEST,
        );
        let (status, created) = send(app, "POST", uri, None, Some(record.clone())).await;
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(created["original"], "吳越春秋");
        assert_eq!(created["segments"], record["segments"]);
        let data = serde_json::to_value(CorrectionStore::load(path).unwrap().collection()).unwrap();
        assert_eq!(data["records"].as_array().unwrap().len(), 2);
        assert!(data["records"][0].get("segments").is_none());
        assert_eq!(data["records"][1], created);
    }

    #[tokio::test]
    async fn public_list_and_submission_use_versioned_records() {
        let app = router(Arc::new(CorrectionStore::memory()), None);
        let (status, payload) = send(app.clone(), "GET", "/__app/corrections", None, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(payload["schemaVersion"], "kxzd-correction-record/v7");
        assert_eq!(payload["records"], json!([]));
        let (status, created) = send(
            app.clone(),
            "POST",
            "/__app/corrections",
            None,
            Some(input()),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        assert_eq!(created["status"], "unresolved");
        assert_eq!(created["range"]["start"], 1);
        assert_eq!(created["original"], "一");
        assert_eq!(created["markedCellIds"], json!([]));
        assert_eq!(created["markedSpans"], json!([]));
        assert!(created.get("category").is_none());
        assert!(created.get("summary").is_none());
        assert!(created.get("detail").is_none());
        assert!(created.get("corrected").is_none());
        for field in ["summary", "detail", "corrected", "category", "markedSpans"] {
            let mut legacy_input = input();
            legacy_input[field] = json!("旧字段");
            let (status, _) = send(
                app.clone(),
                "POST",
                "/__app/corrections",
                None,
                Some(legacy_input),
            )
            .await;
            assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "field {field}");
        }
        let (status, listed) = send(app, "GET", "/__app/corrections", None, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(listed["records"], json!([created]));
    }

    #[tokio::test]
    async fn submission_requires_position_ids_and_rejects_duplicates() {
        let app = router(Arc::new(CorrectionStore::memory()), None);
        let mut record = input();
        record.as_object_mut().unwrap().remove("markedCellIds");
        let (status, _) = send(
            app.clone(),
            "POST",
            "/__app/corrections",
            None,
            Some(record.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
        record["markedCellIds"] = json!(["cell-p0312-b3-l0-e0-g0", "cell-p0312-b3-l0-e0-g0"]);
        let (status, _) = send(app, "POST", "/__app/corrections", None, Some(record)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn admin_status_update_requires_bearer_token() {
        let app = router(
            Arc::new(CorrectionStore::memory()),
            Some("secret-token".into()),
        );
        let (status, created) = send(
            app.clone(),
            "POST",
            "/__app/corrections",
            None,
            Some(input()),
        )
        .await;
        assert_eq!(status, StatusCode::CREATED);
        let id = created["id"].as_str().unwrap();
        let body = json!({ "status": "resolved" });
        let (status, _) = send(
            app.clone(),
            "PATCH",
            &format!("/__app/corrections/{id}"),
            None,
            Some(body.clone()),
        )
        .await;
        assert_eq!(status, StatusCode::UNAUTHORIZED);
        let (status, updated) = send(
            app.clone(),
            "PATCH",
            &format!("/__app/corrections/{id}"),
            Some("secret-token"),
            Some(body),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(updated["status"], "resolved");
        assert_eq!(updated["original"], "一");
        assert!(updated.get("corrected").is_none());
        assert!(updated.get("summary").is_none());
        assert!(updated.get("detail").is_none());
        // 携带旧版 corrected 的结案请求应被整体拒绝，杜绝错写复发。
        let (status, _) = send(
            app,
            "PATCH",
            &format!("/__app/corrections/{id}"),
            Some("secret-token"),
            Some(json!({ "status": "rejected", "corrected": "旧文" })),
        )
        .await;
        assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    }

    #[tokio::test]
    async fn status_updates_are_disabled_until_admin_token_is_configured() {
        let app = router(Arc::new(CorrectionStore::memory()), None);
        let (status, _) = send(
            app,
            "PATCH",
            "/__app/corrections/not-configured",
            Some("anything"),
            Some(json!({ "status": "rejected" })),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }
}
