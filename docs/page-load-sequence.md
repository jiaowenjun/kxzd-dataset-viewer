# 页面加载流程与时序规范

本文记录 Web 本地开发、Web 线上站点和桌面 App 的页面加载路径。三端共用 `apps/dataset-viewer/` 中的 React 查看器，数据资源的来源、目录入口和 HTTP 缓存策略不同。

## 资源名称

| 资源 | 内容 | 加载方式 |
| --- | --- | --- |
| 查看器资源 | HTML、带哈希的 JS 和 CSS | 页面启动时加载 |
| 目录摘要 | 全部有效页码、空页、数据版本 | 发布页直接写入 HTML。源数据布局由 App 或 Vite 读取分集清单 |
| 百页目录 | 每页的预览图、原图、标注和逐页字体路径 | 首次访问某个百页分桶时按需加载，运行期间缓存 |
| 预览图 | 页面 WebP 预览 | 当前页高优先级，下一页低优先级 |
| 标注 | 页面 JSON 或 gzip JSON | 当前页正常优先级，下一页低优先级 |
| 逐页字体 | 页面 CSS 和 CSS 引用的 WOFF2 子集 | 当前页随页面样式加载，下一页低优先级预热 |
| 高清原图 | 标注坐标对应的 JPEG | 当前页低优先级，预览失败时立即请求 |

## 共享的页面时序

```mermaid
sequenceDiagram
    participant V as 查看器
    participant C as 页面目录
    participant S as 静态资源服务
    participant F as 页面字体

    V->>C: 解析页码和当前百页分桶
    C->>S: catalog/<分桶>.json（首次访问时）
    S-->>C: 当前页和相邻页资源路径
    par 当前页资源并行请求
        V->>S: 预览 WebP（高优先级）
        V->>S: 标注 JSON 或 gzip JSON（正常优先级）
        V->>F: 当前页 CSS 和所需 WOFF2（正常优先级）
    end
    S-->>V: 预览完成，版面位置稳定
    Note over V,F: 字体使用 font-display: swap，载入中先显示系统回退字体
    V->>S: 高清 JPEG（预览完成后约 180ms，低优先级）
    V->>C: 查找下一有效页
    par 下一页预热，低优先级
        V->>S: 下一页预览 WebP
        V->>S: 下一页标注
        V->>F: 下一页字体 CSS 和 WOFF2
    end
    S-->>V: 高清 JPEG 下载、摘要和尺寸核对、解码
    V->>V: 用高清图替换预览，保留原坐标标注
```

进入当前页后，目录项就绪会同时启动预览、标注和字体 CSS。页面布局会先留出 OCR 面板位置，避免标注载入后改变扫描图尺寸。标注完成后，查看器校验页码、扫描摘要和图像尺寸，再绘制框线、排版图和文本。

字体就绪指页面实际使用的字体文件加载完成并用于字形绘制。CSS 文件返回本身不代表字体就绪。当前页高清 JPEG 设为低优先级，不能阻塞当前页字体请求。预览载入后约 180ms 才开始高清 JPEG 请求，预览失败时不等待。高清图校验摘要和尺寸并完成解码后才替换预览。

查看器只预热下一有效页。当前预览就绪约 100ms 后开始低优先级预热下一页的预览、标注、字体 CSS 和 CSS 引用的字体文件。当前高清图就绪约 400ms 后才预取下一页高清图。浏览器处于后台或开启省流量模式时跳过预热。用户跳到未预热页时按冷页流程加载。

### 时序目标与观测

| 时点 | 触发与目标 |
| --- | --- |
| `T0` | 页面开始导航 |
| `T目录` | 当前页百页目录返回并解析，当前页资源请求随即启动 |
| `T预览` | 当前预览图可显示，OCR 面板占位已稳定 |
| `T字体` | 当前页实际字形开始使用逐页字体。正常连接下，以页面目录就绪为起点，目标不超过 500ms |
| `T高清` | 当前高清原图完成 SHA-256、尺寸和解码检查后替换预览 |
| `T预热` | `T预览 + 100ms` 左右开始下一页预览、标注和字体预热 |

此前同路径 A/B 记录中，高清图请求使用自动优先级时字体约 4 秒就绪，改为低优先级后约 0.4 秒。本轮继续补充 WOFF2 和逐页字体预热，重新发布后应在相同页码、相同网络条件下复测。测量时分别记录目录 JSON、预览 WebP、标注、逐页 CSS、WOFF2 和高清 JPEG 的 Resource Timing。不要用 CSS 返回时间代替 `T字体`。

## Web 本地开发站点

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant V as Vite（127.0.0.1:5176）
    participant D as DATASET_DIR
    participant R as DATASET_RELEASE_DIR（可选）

    V->>D: 启动时读取 data/catalog.json 和分集清单
    V->>V: 生成当前内存中的百页目录并向 index 注入页码摘要
    B->>V: 请求 catalog 分桶
    V-->>B: 内存中的百页目录
    par 页面资源
        B->>R: 预览和逐页字体（设置 DATASET_RELEASE_DIR 时）
        B->>D: 原图和标注
        B->>D: fonts.css 与 TTF 回退资源
    end
```

Vite 启动时读取 `DATASET_DIR`，生成目录映射，并把页码摘要写入开发页。目录分桶由 Vite 中间件按需返回。清单中的原图和标注从数据仓库目录按请求读取，不复制到查看器仓库。

设置 `DATASET_RELEASE_DIR` 后，Vite 也会从该目录读取预览和逐页字体。逐页字体映射支持旧 WOFF 发布目录和当前 WOFF2。没有发布目录时，扫描图直接使用数据仓库里的原图，字体从数据仓库 `fonts.css` 和 TTF 载入。开发服务对 JSON、CSS 和 TTF 使用 `no-cache`，其余图片与字体资源使用五分钟本地缓存。

本地开发变量和生成目录须放到移动工作卷。`DATASET_DIR` 可指向日常数据 checkout。构建发布前则必须切换到 `dataset.lock.json` 中固定且干净的数据提交。

## Web 线上部署站点

线上站点是静态文件。构建时从锁定的数据提交生成 `site/`，将目录摘要注入首页，并生成百页目录。发布根目录还要并列包含 `page-fonts/`。线上页面不会调用桌面服务接口。

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant N as weimo.ink Nginx
    participant L as 当前版本目录

    B->>N: GET /kxzd-dataset/
    N->>L: 读取 index.html
    L-->>B: HTML、页码摘要和应用资源引用
    B->>N: 请求 JS/CSS 资源
    B->>N: 请求 catalog 分桶
    N->>L: 读取当前页资源路径
    B->>N: 并行取预览、标注和逐页字体
    B->>N: 低优先级取高清 JPEG
    B->>N: 低优先级预热下一页资源
```

Nginx 配置位于 [`apps/dataset-viewer/deploy/kxzd.conf`](../apps/dataset-viewer/deploy/kxzd.conf)。部署根目录是 `/var/www/guji-ocr`，`/kxzd-dataset` 是指向某个版本目录的符号链接。HTML 使用 `no-cache`，带哈希的应用资源缓存一年，扫描原图和逐页字体缓存一天。

线上发布顺序如下。

1. 在移动工作卷上创建新的输出目录和临时目录。为发布选用新的查看器版本号，设置 `DATASET_DIR` 为锁定提交的干净 checkout。
2. 运行 `make check-dataset`，再运行 `make release-web VIEWER_VERSION=<版本> OUT=<外置新目录>`。构建会生成站点、逐页 WOFF2、附件和 `SHA256SUMS`。
3. 将 `site/` 内容和 `page-fonts/` 同步到远端新的暂存目录，核对清单版本、目录数量、字体数量和附件摘要。暂存目录通过检查后移动为正式版本目录。
4. 在远端同一文件系统创建指向新版本的临时符号链接，再用原子改名替换 `/var/www/guji-ocr/kxzd-dataset`。保留旧版本目录和旧目标，便于回滚。
5. 用 HTTPS 请求核对首页、当前页目录、预览、标注、字体 CSS、至少一个 WOFF2 和高清原图的状态码、MIME 类型与缓存头。浏览器中再核对首屏、顺序翻页、跳页、OCR 和字体显示。

回滚时，把 `/kxzd-dataset` 原子切回发布前记录的符号链接目标。不要在完成线上核对前删除旧版本。

## 桌面 App

Tauri 启动后会开一个回环 HTTP 服务，窗口加载 `http://127.0.0.1:<端口>/`。首选端口为 39312，其次为 39313 和 39314，端口冲突时再由系统分配。查看器 JS 和 CSS 编译进 App，清单、标注、原图和字体从用户选定的数据集目录读取。

```mermaid
sequenceDiagram
    participant W as Tauri WebView
    participant S as 回环静态服务
    participant D as 本地数据目录或内置示例

    W->>S: GET /
    S->>D: 判断上次选择的数据目录是否可用
    alt 已组装站点，根目录含 manifest.json 和 catalog/
        S->>D: 读取 manifest.json 并注入页码摘要
        W->>S: 请求当前 catalog 分桶
    else 数据仓库源目录
        W->>S: 请求 data/catalog.json
        W->>S: 并行请求分集 manifest 和 coverage
    else 没有可用数据目录
        S->>D: 读取内置第 312、313 页示例
        S-->>W: 注入示例页码摘要和示例提示
    end
    W->>S: 并行请求当前页预览、标注和字体
    S->>D: 从本地文件或 App 内嵌示例读取
    W->>S: 低优先级读取高清原图并预热下一页
```

加载用户数据后，查看器调用与 Web 相同的目录、标注、字体和渐进扫描流程。回环服务的文件响应使用 `no-store`，避免切换数据目录后读到旧目录同路径文件的缓存。完整站点可使用其 `catalog/`、预览和逐页 WOFF2。源数据目录从 `data/catalog.json` 组成目录，并从数据目录读取原图、标注和 `fonts.css`。没有可用目录时使用内嵌两页样例。下载中的目录在完整校验完成后才切换到窗口中。

App 的应用构建资源和数据资源分开更新。更新 Web 查看器源码需要重新构建 App，才能把新版 JS/CSS 嵌入桌面程序。App 打开用户现有数据目录时不会联网更新字体或扫描图。
