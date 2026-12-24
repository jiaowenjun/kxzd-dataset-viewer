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
          "selectedText": "一", "category": "glyph",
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
    async fn public_list_and_submission_use_versioned_records() {
        let app = router(Arc::new(CorrectionStore::memory()), None);
        let (status, payload) = send(app.clone(), "GET", "/__app/corrections", None, None).await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(payload["schemaVersion"], "kxzd-correction-record/v4");
        assert_eq!(payload["records"].as_array().unwrap().len(), 3);
        assert_eq!(payload["records"][0]["original"], "廣韻");
        assert_eq!(payload["records"][1]["corrected"], "壹");
        assert!(payload["records"][0].get("summary").is_none());
        assert!(payload["records"][0].get("detail").is_none());
        assert!(payload["records"][0].get("corrected").is_none());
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
        assert!(created.get("summary").is_none());
        assert!(created.get("detail").is_none());
        assert!(created.get("corrected").is_none());
        for field in ["summary", "detail", "corrected"] {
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
        assert_eq!(listed["records"].as_array().unwrap().len(), 4);
    }

    #[tokio::test]
    async fn admin_status_update_requires_bearer_token() {
        let app = router(
            Arc::new(CorrectionStore::memory()),
            Some("secret-token".into()),
        );
        let id = "kwyd-00312-glyph";
        let body = json!({ "status": "resolved", "corrected": "壹" });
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
            app,
            "PATCH",
            &format!("/__app/corrections/{id}"),
            Some("secret-token"),
            Some(body),
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert_eq!(updated["status"], "resolved");
        assert_eq!(updated["original"], "一");
        assert_eq!(updated["corrected"], "壹");
        assert!(updated.get("summary").is_none());
        assert!(updated.get("detail").is_none());
    }

    #[tokio::test]
    async fn status_updates_are_disabled_until_admin_token_is_configured() {
        let app = router(Arc::new(CorrectionStore::memory()), None);
        let (status, _) = send(
            app,
            "PATCH",
            "/__app/corrections/kwyd-00312-glyph",
            Some("anything"),
            Some(json!({ "status": "rejected" })),
        )
        .await;
        assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    }
}
