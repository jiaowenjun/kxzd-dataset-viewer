# KXZD 勘误 API

此 Rust 服务为 Web 查看器提供勘误列表读取、公开提交和管理员状态更新。Web 查看器通过同源 `/__app/corrections` 请求访问本服务，开发时由 Vite 代理，线上由 Nginx 代理。桌面端也使用同一路径，但由回环服务代理到线上 Web API，因此所有客户端共享同一份记录。

## 本地运行

先准备一个服务进程可写的 JSON 文件路径，再启动服务。未设置管理员令牌时，公开读取和提交仍可用，管理员 PATCH 会返回 `503`。

```sh
KXZD_CORRECTIONS_DATA="$HOME/.local/share/kxzd/corrections.json" \
KXZD_CORRECTIONS_BIND=127.0.0.1:39315 \
cargo run --manifest-path apps/corrections-api/Cargo.toml
```

前端开发服务器会将 `/__app/corrections` 转发到 `127.0.0.1:39315`。可以用 `KXZD_CORRECTIONS_API` 覆盖代理目标。

正式运行时，设置 `KXZD_CORRECTIONS_DATA` 为服务专用的持久化文件，并设置随机的 `KXZD_CORRECTIONS_ADMIN_TOKEN`。令牌只保存在服务环境或权限受限的环境文件中，禁止放入前端变量、静态资源或 Git。生产服务应绑定回环地址，并通过 HTTPS Nginx 代理。

在 txy 上，systemd 单元见 [kxzd-corrections-api.service](deploy/kxzd-corrections-api.service)。服务从 `/etc/kxzd-corrections-api.env` 读取管理员令牌，记录保存在 `/var/lib/kxzd-corrections-api/corrections.json`。Nginx 配置需包含 `apps/dataset-viewer/deploy/kxzd.conf` 中的 corrections location。

## HTTP 接口

### `GET /__app/corrections`

返回 `CorrectionCollection`。首次启动时 `records` 为空数组。读取结果使用 `Cache-Control: no-store`。

### `POST /__app/corrections`

公开提交一条勘误记录。服务端生成 ID 和时间戳，将状态设为 `unresolved`，并把提交时的 `selectedText` 保存为 `original`。请求体最多 64 KiB。`range` 使用 UTF-16 半开区间，与浏览器字符串选区一致。

```json
{
  "pageId": "kwyd-00312",
  "page": 312,
  "range": { "start": 18, "end": 19, "direction": "forward" },
  "selectedText": "一",
  "markedCellIds": ["cell-p0312-b3-l0-e0-g0"],
  "markedSpans": [[0, 1]],
  "location": { "volume": "子集上", "radical": "一部", "headword": "一" }
}
```

`markedCellIds` 由选区内的字格位置 ID 组成。它是必填数组，未标记时传 `[]`。同页相同文字的不同字格有各自的 ID。

`markedSpans` 是必填数组，每项为相对于 `original` 的 UTF-16 半开区间 `[start, end]`。提交端根据当前页 OCR 和已标记字格计算，勘误列表据此直接标出原文字形。无标记或没有对应原文字符的标记格传 `[]`。

现有 v6 JSON 需先用页面标注迁移，再启动 v7 API。迁移脚本会原地更新文件，运行前先停止 API 服务。

```sh
node apps/dataset-viewer/scripts/migrate-corrections.ts /path/to/corrections.json
```

完整记录使用 `kxzd-correction-record/v7`，包含 `id`、`pageId`、`page`、`range`、`selectedText`、`markedCellIds`、`markedSpans`、`location`、`original`、`status`、`submittedAt` 和可选的 `resolvedAt`。状态值是 `unresolved`、`resolved`、`rejected`。旧文件里的 `corrected` 字段读取时被忽略，记录下次写入时自动丢弃，无需迁移。

### 标注换版后的选区迁移

如果新标注修改了已有勘误所在页的 OCR，部署前用两版 `kwyd-xxxxx.json.gz` 核对勘误选区。

```sh
node apps/dataset-viewer/scripts/rebase-corrections.ts \
  corrections.json /path/to/previous-annotations /path/to/next-annotations corrections.rebased.json
```

脚本按同一扫描图上的选中字格换算 `range` 和 `selectedText`，`original` 和 `markedSpans` 继续表示提交时的原文及标记。无法核实对应字格时，检查报出的记录并人工确认；脚本会在全部记录校验通过后生成新文件。换入文件前停止 API，确认服务当前记录与脚本输入一致，并备份当前记录。换入后启动 API，从详情面板和阅读器验证选区。

### `PATCH /__app/corrections/{id}`

管理员状态更新需要 `Authorization: Bearer <KXZD_CORRECTIONS_ADMIN_TOKEN>`。此凭据不能由浏览器公开页面持有。

```json
{ "status": "resolved" }
```

`status` 仅允许 `resolved` 或 `rejected`，服务只更新状态和处理时间，修订结果以数据集当前标注为准。请求体只接受 `status`，携带旧版 `corrected` 等多余字段会被拒绝（422）。拒绝示例为 `{ "status": "rejected" }`。服务使用 v7 持久化文件。

## 持久化

数据以带 `schemaVersion` 和 `rangeEncoding` 的 JSON 文档原子写入配置文件。文件存在但无法解析或版本不匹配时服务会拒绝启动。文件不存在时列表为空，首次成功提交时写入文件。
