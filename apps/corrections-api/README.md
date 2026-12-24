# KXZD 勘误 API

此 Rust 服务为 Web 查看器提供勘误列表读取、公开提交和管理员状态更新。桌面端保持现有回环 API 和路由。Web 查看器通过同源 `/__app/corrections` 请求访问本服务，开发时由 Vite 代理，线上由 Nginx 代理。

## 本地运行

先准备一个服务进程可写的 JSON 文件路径，再启动服务。未设置管理员令牌时，公开读取和提交仍可用，管理员 PATCH 会返回 `503`。

```sh
KXZD_CORRECTIONS_DATA="$HOME/.local/share/kxzd/corrections.json" \
KXZD_CORRECTIONS_BIND=127.0.0.1:39315 \
cargo run --manifest-path apps/corrections-api/Cargo.toml
```

前端开发服务器会将 `/__app/corrections` 转发到 `127.0.0.1:39315`。可以用 `KXZD_CORRECTIONS_API` 覆盖代理目标。

正式运行时，设置 `KXZD_CORRECTIONS_DATA` 为服务专用的持久化文件，并设置随机的 `KXZD_CORRECTIONS_ADMIN_TOKEN`。令牌只保存在服务环境或权限受限的环境文件中，禁止放入前端变量、静态资源或 Git。生产服务应绑定回环地址，并通过 HTTPS Nginx 代理。

Nginx 站点配置需包含 `apps/dataset-viewer/deploy/kxzd.conf` 中的 corrections location，并确保它指向同一端口。这里只提供配置示例，没有修改服务器或部署线上服务。

## HTTP 接口

### `GET /__app/corrections`

返回 `CorrectionCollection`，首次启动时从查看器的三条虚构记录初始化。读取结果使用 `Cache-Control: no-store`。

### `POST /__app/corrections`

公开提交一条勘误记录。服务端生成 ID 和时间戳，并将状态设为 `unresolved`。请求体最多 64 KiB。`range` 使用 UTF-16 半开区间，与浏览器字符串选区一致。

```json
{
  "pageId": "kwyd-00312",
  "page": 312,
  "range": { "start": 18, "end": 19, "direction": "forward" },
  "selectedText": "一",
  "category": "glyph",
  "location": { "volume": "子集上", "radical": "一部", "headword": "一" },
  "original": "一",
  "summary": "字形待核对",
  "detail": "请根据扫描原稿复核。"
}
```

完整记录使用当前版本 `kxzd-correction-record/v1`，包含 `id`、`pageId`、`page`、`range`、`selectedText`、`category`、`location`、`original`、可选的 `corrected`、`summary`、`detail`、`status`、`submittedAt` 和可选的 `resolvedAt`。状态值是 `unresolved`、`resolved`、`rejected`。类别值是 `glyph`、`space`、`title`。

### `PATCH /__app/corrections/{id}`

管理员状态更新需要 `Authorization: Bearer <KXZD_CORRECTIONS_ADMIN_TOKEN>`。此凭据不能由浏览器公开页面持有。

```json
{ "status": "resolved", "corrected": "壹", "detail": "已对照原稿修正。" }
```

`status` 仅允许 `resolved` 或 `rejected`。标记为已解决时必须提供非空 `corrected`，前端会据此生成修正后的渲染图。拒绝示例为 `{ "status": "rejected", "detail": "与原稿一致。" }`。

## 持久化

数据以带 `schemaVersion` 和 `rangeEncoding` 的 JSON 文档原子写入配置文件。文件存在但无法解析或版本不匹配时服务会拒绝启动，避免把损坏数据当作演示记录覆盖。文件不存在时，三条示例记录作为初始内容载入，并在首次成功提交或管理员更新时写入文件。
