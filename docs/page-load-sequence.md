# 页面加载流程与时序规范

适用于 Web 本地开发站、[线上全量站](https://weimo.ink/kxzd-dataset/) 和桌面 App。三端共用 React 查看器。排版图由浏览器根据标注、字格和字体生成。标注可用时即可计算排版。Web 端独立显示各部分，桌面 App 翻页时将首图和标注一起切换。 扫描预览、正文、字形和高清图分别记录就绪时间。

| 运行方式 | 页目来源 | 当前页第一张图 | 标注 | 字体入口 |
| --- | --- | --- | --- | --- |
| [Web 本地开发](#web-本地开发站点) | Vite 注入摘要，内存分桶 | 源 JPEG，匹配发布预览时为 WebP | 分集 JSON | 分组 CSS 可选，否则根样式表和 TTF |
| [Web 线上](#web-线上部署站点) | 构建注入摘要，静态分桶 | WebP | 单页 JSON.gz | 分组 CSS → WOFF2，根样式表提供全书分块 |
| [App 打开分集目录](#桌面-app) | WebView 读取总目录、各集清单和覆盖表 | 源 JPEG | 分集 JSON | 数据目录内的根样式表和 TTF |
| App 打开组装站点或在线数据 | 回环服务读取本地分桶，缺失资源按固定清单在线读取 | 按目录项决定 | 依数据包而定 | 按目录项和实际文件决定 |

## 共用流程

Web 推广页的「在线预览」入口打开第 312 页。内嵌试读同样通过同站 iframe 打开第 312 页以展示各类标注，外层页面跳过页目和字体预载。试读复用正式阅读器，页码、缩放和线框设置只在预览内生效。预览只加载当前页，站点提供 WebP 时，放大或 WebP 加载失败才请求高清原图。点击预览左上角的「打开当前页阅读」可从当前页进入完整阅读器，按下文流程预热后续页面。

### 定位页码与清理旧页

1. 启动后读取 HTML 中的 `#dataset-directory`。有摘要时直接使用页号列表，缺少摘要时走分集读取流程。空页目或入口读取失败时显示错误，停止当前导航。
2. 第 1–309 页尚未经过系统人工校对，暂时排除。默认再跳过已确认的空白页。目录、搜索、页码输入和前后翻页共用可读页目。向 `DatasetApp` 或 `loadDirectory` 传入 `{ skipBlankPages: false }` 只恢复数据包内的空白页。卷首旧链接直接打开可读首项，其他情况依次尝试有效的 `?page=`、本地进度 `kangxi-dataset-page`、可读首项。全书从第 310 页起读，部分下载时从已下载分集的首个可读页起读。
3. 以 `floor(page / 100)` 为桶号。每个目录实例按桶缓存 Promise，预热和前台查询共用请求。失败时移除该桶以便再次查询。桶中没有目标页则报错。跨桶时可能先由预热取下一桶。
4. Web 翻页使上一页的异步查询结果失效，取消旧标注和下一页图文预热，保留上次成功查询对应的样式表直到新页目返回，撤销 Blob URL 并清空选区及图像尺寸。高清队列只有一个槽位，目标 URL 相同就复用下载，换目标则中止旧下载。同组保留原 link 节点，跨组才替换。回翻和跳转不另做多页图像预取。

实现见 [DatasetApp](../apps/dataset-viewer/src/dataset-app.tsx)、[目录初始化与页样式](../apps/dataset-viewer/src/use-page-directory.ts)、[分桶与解压](../apps/dataset-viewer/src/catalog.ts)。

### 字体分组与生命周期

[构建脚本](../apps/dataset-viewer/scripts/viewer/page_fonts.py)默认按版心分组，先右半叶（上半叶），再左半叶（下半叶）。例如第 312 页鱼尾栏有「子集上 一部 一」，第 313 页对应栏留白。两页共用一份 CSS。只配对同集连续页码的上下半叶。第 329 页无转写，328 单独成组，330 与 331 仍配对。可选的三页模式按集内有效阅读顺序分组，跳过无转写页，可跨百页目录桶，集末剩余一两页独立收尾。

每组分别取大字和小字所需码位的并集，小字还包含书名和鱼尾字段。宋体、武英殿体各按平面 0、2、F 的顺序消除重复码位，分别输出一份 WOFF2。没有大字时省略大字文件。源 TTF 不变。[实测对照](page-font-groups.md)说明一至三页方案的取舍。

- 每个页面直接使用目录中的 `fontCss`，不按页码取模。新路径为 `page-fonts/<首页桶>/kwyd-<组首页>-g<实际页数>-<摘要>.css`，摘要来自组内字体二进制。新小字文件沿用 `GujiPlane0`、`GujiWuyingdianPlane0` 族名，扩展区字形同样包含在内。旧清单没有映射时，安装器仍按原逐页路径寻址。
- [字体预热](../apps/dataset-viewer/src/page-fonts.ts)只向后看两个阅读位置。下一页是新组时直接取其地址，否则比较下两页。应用层按当前样式表和模式保留任务，组内换页引起的扫描组件重挂不打断任务。切组、切换模式、隐藏文本面板或卸载时取消旧任务。只预取文件，不提前挂载下一组样式。
- 排版模式预热大字和武英殿体，纯文本模式预热宋体。实际渲染仍按 CSS 回退链按需取字。不同浏览器可能加载额外的回退字族。

| 以子集为例 | 当前样式表 | 低优先级预热 |
| --- | --- | --- |
| 312 上半叶 | 挂载 312～313 | 313 预览和标注，预热 314～315 字体 |
| 313 下半叶 | 复用 | 314 预览和标注，保留已有字体任务。直接跳到 313 时补做下一组预热 |
| 314 上半叶 | 挂载 314～315 | 315 预览和标注，预热 316～317 字体 |
| 328 单页 | 挂载 328 | 330 预览和标注，预热 330～331 字体 |

若从第 310 页开始按三页构建，310～312 同组。310 只预热 311 的预览和标注，311 开始预热 313～315 的字体，312 复用任务。高清图另按下文调度。

### 当前页与下一页

以下为 Web 流程。桌面端复用相同的标注校验和排版逻辑，首图与预读时序见[桌面 App](#桌面-app)。

下图以目录项同时含预览、高清原图、标注和分组字体的页面为例。并行分支间没有固定完成顺序。

```mermaid
sequenceDiagram
    participant V as 查看器
    participant D as 页目
    participant S as 资源服务
    participant B as 浏览器
    V->>D: 查询当前页，必要时读取桶
    D-->>V: 当前页目录项
    par 标注
        V->>S: 读取当页标注
        S-->>V: JSON 或 gzip 数据
        V->>B: 检查页码、尺寸和摘要，挂载正文与字格
    and 字体
        V->>B: 挂载或复用本组样式表
        B->>S: 获取 CSS
        S-->>B: 字族与文件映射
        B->>S: 按实际排版需要请求字体
        B->>B: 字体可用后重绘
    and 扫描
        V->>S: 高优先级加载预览
        S-->>V: 预览 onLoad
        par 预览就绪后约 100 ms
            V->>D: 查询下一项
            V->>S: 低优先级预热下一页预览和标注
            opt 当前组只剩一到两页且有下一组
                V->>S: 预热下一组 CSS 和当前模式所需字体
            end
        and 预览就绪后约 180 ms
            V->>S: 低优先级取得当前 JPEG 或复用队列
            S-->>V: 原图 Blob
            V->>B: 校验、解码、显示原图
            V->>S: 高清就绪后约 400 ms 预取下一页原图
        end
    end
```

| 触发时点 | 执行动作 | 条件与限制 |
| --- | --- | --- |
| 目录项就绪 | 首图 `fetchPriority="high"`，标注用默认优先级，动态挂载字体 CSS | OCR 开启时预留面板。字体请求由浏览器按样式和实际字形触发 |
| 首图可用后约 100 ms | 查下一项，低优先级预热 WebP 和可用的标注 | 下一项必须有图和 `preview`。首图失败时可由当前高清就绪触发。 |
| 首图可用后约 100 ms | 独立检查下一组字体 | 当前文本面板开启，有分组样式且接近组末。每组同一模式连续阅读只触发一次 |
| 首图可用后约 180 ms | 低优先级获取当前 `original` | 需要有原图路径。首图失败或手动重试时改为 0 ms 调度，仍为低优先级 |
| 高清就绪 | 将 `.scan-original` 的 `data-ready` 设为 `true`，约 360 ms 淡入 | 预览保留在下层，SVG 始终使用原图坐标 |
| 高清就绪后约 400 ms | 低优先级预取下一项的 `original` | 有下一项和原图路径即可，独立于普通预热 |

定时器从对应状态就绪后开始计时。100 ms 和 180 ms 定时器到期时，如果浏览器正在加载字体，等待 `document.fonts.ready` 或最多再等 1,200 ms，先到者触发。首图失败和手动重试跳过等待。实际发起和完成时间受事件循环、网络与浏览器调度影响。低优先级是调度提示，不能保证字体一定先到。开启 `saveData` 或页面在预热检查时不可见会跳过相应预热。预热失败不影响前台读取，是否复用还取决于缓存策略。

### 渲染与异常处理

- **标注**　没有图像路径时提示暂无原图。有路径但图像文件暂不可读时，已通过清单校验的 OCR 仍可显示。没有标注路径、返回 404 或 HTML 时提示暂无标注。其他读取或解析失败提示标注读取失败。对 `.gz` 检查 gzip 魔数，浏览器已解压的响应直接解析，避免二次解压。
- **一致性**　当前解析器要求 `kangxi-page-annotation/2.0`、对应的 `page_id`、`original-scan` 和源页码。核对标注与目录的原图宽高和 SHA-256 字段，再核对实际加载的首图尺寸。尺寸不符时不显示错位标注。布局不可用时保留可用的纯文本和图层。框线需要图像和标注都可用。
- **字体**　有 `fontCss` 时挂载该页样式表。缺少该字段或样式表加载失败时使用 `fonts.css`。单个字体文件失败不会触发整张样式表回退。大字优先 `GujiLarge`，再按字族回退。排版小字优先武英殿体，纯文本优先宋体。允许先显示回退字形再重绘。只有在未使用逐页样式、目录也未声明 `fontFormat: woff2` 且处于排版模式时，才用 FontFace 并行载入三份武英殿 TTF，成功后统一注册。
- **高清**　存在期望摘要且 Web Crypto 可用时先校验下载字节。随后核对自然宽高，等待 `decode()`，已通过加载和尺寸检查时允许解码接口报错。下载、摘要、尺寸或图像加载失败时保留可用预览并显示「重试高清原图」。重试会清空原图队列。

实现见 [标注和扫描图层](../apps/dataset-viewer/src/scan-layers.tsx)、[解析器](../apps/dataset-viewer/src/page-document.ts)、[字体选择](../apps/dataset-viewer/src/use-render-small-font.ts)、[渐进图像与预热](../apps/dataset-viewer/src/progressive-scan.tsx)、[原图队列](../apps/dataset-viewer/src/originals.ts)。

## Web 本地开发站点

`make dev` 先生成检索和目录索引，随后启动 [Vite](../apps/dataset-viewer/vite.config.ts)，默认监听 [127.0.0.1:5176](http://127.0.0.1:5176/)。浏览器的资源请求均发给 Vite，磁盘路径由中间件映射。

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant V as Vite
    participant D as 分集数据目录
    participant R as 可选发布目录
    V->>D: 读取总目录、分集清单、覆盖表并检查标注路径
    opt 有发布资源
        V->>R: 读取 site/manifest.json，枚举分组字体
        V->>V: 按页码、原图 SHA-256 和宽高匹配预览
    end
    B->>V: GET /?page=312
    V-->>B: 开发页与页目摘要
    B->>V: GET /catalog/3.json
    V-->>B: 内存中的页目
    B->>V: 请求首图、标注和字体
    V->>D: 读取源 JSON、原图及所需的全量字体
    opt 当前页匹配预览
        V->>R: 读取 WebP 和可用的分组资源
    end
    V-->>B: 按各自请求返回文件
```

- `DATASET_DIR` 指向分集数据仓库。开发页目从第 310 页开始，在此范围内保留有标注、待处理、无标注及缺图页，阅读时默认跳过已确认的空白页。发布预览只替换匹配页的首图，不替换正在编辑的分集标注。变更清单或文件映射后重启开发服务，已映射的文件在每次请求时打开。
- [本地资源映射](../apps/dataset-viewer/scripts/viewer/local.ts) 读取 `DATASET_RELEASE_DIR`，默认查找查看器仓库的 `var/dataset/0.0.1`。使用发布目录时指向包含 `site/` 和 `page-fonts/` 的父目录。支持 WOFF 与 WOFF2。没有匹配预览时直接展示 JPEG。目录中的 `image` 和 `original` 可能指向同一文件，后续高清流程仍可发起 fetch。
- 根样式表优先使用数据仓库的 `fonts.css`，缺少时用[查看器内置样式表](../apps/dataset-viewer/scripts/viewer/fonts.css)。`DATASET_FONT_DIR` 可覆盖 TTF 目录。映射文件中 JSON、CSS 和 TTF 使用 `no-cache`，图片、WOFF 与 WOFF2 使用 `private, max-age=300`。内存分桶单独返回，未显式设置该缓存头。
- 开发环境启用 React StrictMode，首次挂载可能看到被取消的请求。分析生产时序时要另测正式构建。

## Web 线上部署站点

[完整构建](../apps/dataset-viewer/scripts/full/build.sh) 从锁定的数据快照选取第 310 页起有标注的页面，生成预览、压缩标注、全书分块字体和分组子集。[安装步骤](../apps/dataset-viewer/scripts/viewer/prepare.ts) 将页码摘要注入 HTML 并写出分桶。浏览器无需先下载整本 `manifest.json`。使用数据提交 `cda87d18a3ae` 和当前阅读范围，可生成 6,774 个可读页和 75 个桶，首末可读页为 310 和 7731。历史版本 0.1.3 的清单还包含卷首 50 个有标注的页，当前查看器读取时会排除它们。

```mermaid
sequenceDiagram
    participant B as 浏览器
    participant N as weimo.ink
    participant R as 当前发布目录
    B->>N: GET /kxzd-dataset/?page=312
    N->>R: 读取 index.html
    N-->>B: 页目摘要与应用资源引用
    par 应用
        B->>N: 获取带哈希的 JS 和 CSS
    and 首页预载
        B->>N: GET catalog/3.json
        N-->>B: 返回第 312 页所在组的资源地址
        B->>N: 预载 312～313 组 CSS 和武英殿体
    end
    par 扫描
        B->>N: images/003/kwyd-00312.webp
    and 排版
        B->>N: annotations/kwyd-00312.json.gz
    and 字体
        B->>B: 挂载组 CSS，复用已预载资源
        B->>N: 按需取得同目录中的 WOFF2
    end
    Note over B,N: 按共用时序预热 313 页图文、下一组字体并加载当前高清图
    B->>N: images/original/003/kwyd-00312.jpg
```

Web 页面摘要带 `data-grouped-fonts` 且未开启省流量时，[首页脚本](../apps/dataset-viewer/index.html)按同一页码优先级提前读取首桶，与应用脚本并行。React 复用对应 Promise。请求失败时按通常方式重新取桶。只有新格式的组 CSS 才预载样式和必有的武英殿体，大字由实际排版触发，避免请求不存在的大字文件。Vite 使用匹配的分组资源时也走此流程。

[Nginx 配置](../apps/dataset-viewer/deploy/kxzd.conf) 下，HTML、目录桶和根样式表使用 `no-cache`，可缓存但需重新验证。带哈希的 `assets/` 缓存一年且标为 immutable。图片、标注、分组字体及其 CSS、全书字体文件缓存一天。分组 URL 随内容变化。升级仍须保留缓存中旧 CSS 对应的 WOFF 和 WOFF2。全书正文检索索引首次打开搜索时才动态加载。

### 发布与回滚

仅修改前端交互、样式或文案时，使用 [txy 快速部署流程](deploy-txy.md)，复用线上数据，按改动范围验收。两种方式都会在构建时把北京时间的日期自动写入首页页脚，无需手工维护。以下步骤用于完整站点发布。

1. 按 [Web 构建说明](../apps/dataset-viewer/README.md#完整站点构建)核对外置工作卷，设置外置临时目录、生成目录和 `FONT_PYTHON`。用锁定提交的干净数据工作副本运行 `make check-dataset` 和 `make release-web`，输出到新目录。
2. 核对发布包 SHA-256、ZIP CRC、清单与各桶的页码和资源路径、每张分组 CSS 与字体文件的引用关系。将 `site/` 的内容及同级 `page-fonts/` 放入服务器独立版本目录。使用 ZIP 时需同时提供 Web、标注、各卷预览和逐页字体包。
3. 高清 JPEG 独立存放，须将发布根下的 `images/original` 指向与清单匹配的扫描目录。复用旧文件前核对摘要。保留缓存仍可能引用的旧资源，避免改写与旧版本共用的文件。
4. 检查新目录可读、当前入口仍指向预期旧版。记录旧目标，同一文件系统内用临时符号链接原子替换 `/var/www/guji-ocr/kxzd-dataset`。用 HTTPS 和浏览器完成下文验收。若新版本存在访问或渲染故障，将入口原子切回记录的旧目标并复验，保留两版资源供排查。

## 桌面 App

[Tauri 启动逻辑](../apps/dataset-desktop/src/main.rs) 按启动参数、`KXZD_DATASET_DIR`、`settings.json` 依次选择数据路径。[回环服务](../apps/dataset-desktop/src/server.rs) 只绑定 127.0.0.1，优先使用 `KXZD_PORT`，再尝试 39312、39313、39314，最后申请系统分配端口。端口改变会影响按源隔离的阅读进度和设置。

```mermaid
sequenceDiagram
    participant W as WebView
    participant S as App 回环服务
    participant D as 本地数据或线上数据
    W->>S: GET /
    S->>D: 检查当前目录
    alt 组装站点，有 manifest.json 和 catalog/
        S->>D: 从清单生成页目摘要
        S-->>W: 内嵌 HTML 加摘要
        W->>S: 请求对应 catalog 分桶
    else 分集源目录
        S-->>W: 内嵌 HTML，无摘要
        W->>S: GET data/catalog.json
        W->>S: 并行读取各集 manifest.json 与 labels/coverage.json
        W->>W: 按页码排序，在内存中按桶查询
    else 无可用本地目录
        S-->>W: Web 首页和在线数据目录
        W->>S: GET data/catalog.json
    end
    W->>S: 按所得目录项请求资源
    S->>D: 优先读本地文件，缺失时读取固定线上版本
    S-->>W: 同源响应，执行共用渲染流程
```

- HTML 和 `assets/` 来自 App 内嵌查看器。读取外部站点时也使用内嵌代码。线上部署不会升级已安装 App 的 JS 和 CSS。
- 用户目录缺失或不可用时显示 Web 首页并读取固定线上版本。下载器选择空目录后可以直接下载，卷不可用时保留路径并提示。当前目录可用时，单个资源优先从本地读取，缺失时按固定清单在线读取。
- 源目录模式优先读取数据目录的 `fonts.css`。只有 `fonts/` 时，桌面服务使用查看器内嵌的字体样式表。缺失字体按固定线上清单读取。
- [下载器](../apps/dataset-desktop/src/download.rs) 从 ModelScope 下载共享字体及选定分集。磁盘保留原始 `data/catalog.json`，本地服务同时保留线上目录中的未下载分集，并按分集优先读取本地资源。阅读、下载和更新使用同一目录。只有下载器页面的「更改…」保存目录配置。打开面板或切换目录时根据本地清单识别已下载的字体和分集，关闭面板后刷新已更换的目录。
- 通过 App 下载的分集在完成校验后从本地标注生成目录和搜索文本。回环服务在总目录响应中附加当前数据版本与鱼尾栏信息。搜索菜单首次打开时，按集读取 `/__app/reader/<集名>` 的本地索引，限定在可见页目。没有本地索引的旧分集继续使用内嵌快照。
- 仅首次打开未安装数据的下载面板或主动检查更新时读取远程发布信息。本地版本更高，或 Git 仓库在同名发布标签之后已有数据或字体改动时，提示本地版本更新。其余情况按固定提交清单核对本地摘要，只下载差异，在同卷暂存文件和新索引，完成后重新载入。普通阅读不向 ModelScope 发请求。
- App 注入的摘要不启用 Web 首页预载。同组保留已挂载样式表。预热 CSS 响应带 `no-store` 时跳过字体预取，跨组按需读盘。

### 桌面缓存隔离

[回环服务](../apps/dataset-desktop/src/server.rs)在启动及每次成功选择目录时分配新标识，与目录一起读取。HTML 将标识传给当前阅读器，切换目录后重新加载。旧标识的请求到达服务时返回 409，避免拿到其他目录的同名资源。标识用于隔离缓存，不含用户目录路径。

| 资源 | HTTP 策略 | 复用条件 |
| --- | --- | --- |
| HTML、目录桶、清单、覆盖表、样式 | `no-store` | 每次从当前来源读取 |
| 已版本化且不超过 8 MiB 的 JPEG 和 WebP 首图 | `private, max-age=31536000, immutable` | URL 带 `dataset` 和该图自己的 `sha256`，服务端校验实际字节。校验失败不缓存，未版本化或超出上限的图片继续流式传输并使用 `no-store` |
| 标注、字体 | `private, no-cache` | 每次验证目录标识、文件大小和修改时间组成的弱 `ETag`。提供 `Last-Modified`，单凭秒级日期不返回 304 |

标注中的 `image.sha256` 对应扫描图。正文或字格改变时该值可以不变，因此标注不使用原图摘要作版本。当前阅读器最多保留三页已解析标注及对应的压缩首图。只保留服务端允许长期复用且单张不超过 8 MiB 的图片字节，额外压缩图缓存合计不超过 24 MiB。回访标注时显式发送 `If-None-Match`，收到 304 且仍匹配当前页目才复用。目录实例改变时清空。手动替换同大小、同修改时间的文件后，应重新选择目录以刷新标识。

### 桌面翻页

本地读盘、JPEG 解码和标注解析都需要时间。如果页码先变、随即卸载旧页，再等这些步骤结束才挂载新页，就会出现两栏同时空白的画面。

1. [阅读器](../apps/dataset-viewer/src/dataset-app.tsx)单独记录导航目标和已显示页。连续按键从目标页继续，页码、目录、阅读进度和选区跟随已显示页。等待超过 500 ms 时，标注栏提示正在打开的页号。
2. [桌面页加载器](../apps/dataset-viewer/src/desktop-pages.ts)并行读取首图和标注。分集源 JPEG 校验摘要后解码，[标注](../apps/dataset-viewer/src/load-annotations.ts)按页码、尺寸和摘要校验。两者都返回后再切换页面，同时更新版框位置。直接挂载已解码的图片节点，缓存未命中时也只需读取一次源 JPEG。含独立预览的组装站点仍可在显示预览后换高清图。
3. [页面调度](../apps/dataset-viewer/src/use-page-directory.ts)在显示后约 100 ms 调度下一可见页，沿用字体等待、后台隐藏和节省流量策略。只保留一个预读位置，顺翻可复用进行中或已完成的任务。切换目标取消无关预读，旧结果不能覆盖新页。切换目录或卸载时丢弃任务。
4. 首图和标注读盘超过 15 秒后中止未完成的请求。缺图时保留通过校验的正文并沿用原图重试，缺标注时显示扫描图和状态。若两栏都超时或页目查询失败，保留已打开的页面并提示错误，再次翻页即可重试。

复测时可从第 7437 页打开排版、线框和按版框缩放，依次顺翻、回翻、连续翻三页、立即反向。分别让首图和标注延后返回。逐帧检查页码与扫描图一致，双栏和线框从完整旧页直接切到完整新页。再检查本地请求记录，正常顺翻时目标页的源 JPEG 和标注应各读取一次。

## 计时与验收

把首次访问、已预热的顺序翻页和未预热的跳页分开统计。固定页码、浏览器、缓存状态、网络条件和排版模式。首屏从导航开始计时，翻页从翻页事件计时。使用浏览器 Network、Performance 和 Resource Timing 区分排队、等待首字节、传输、解压、布局与重绘。App 可用 `RUST_LOG=kxzd_dataset_desktop=debug` 记录回环请求路径及状态，字体呈现仍需在 WebView 内观察。

| 观测点 | 判断依据 |
| --- | --- |
| 目录可用 | 当前页 lookup 完成。缓存命中时可能没有新的目录网络请求 |
| 首图可用 | 当前 `.scan-image` 加载完成且自然尺寸符合预期 |
| 排版可用 | 当前页标注解析成功，出现对应的 `.ocr-sheet` 和字格 |
| 字体就绪 | 确认当前页样式表与正文已生效，等待对应 Guji 字体加载成功及下一帧，抽查实际渲染字体。样式表返回、上一页的 `document.fonts.ready` 或系统字体显示均不能单独作为依据 |
| 高清就绪 | `.scan-original[data-ready="true"]` 出现且自然尺寸与原图一致。淡入结束另计 |

- **本地**　分别在有、无发布目录时打开第 312 页。确认原始标注路径、根样式表回退、TTF 和逐页字体的 MIME 类型，核对大字与武英殿小字。
- **线上**　检查首页和资源响应状态、类型与缓存头。验证第 8 页旧链接回到 310，目录从「子集」开始，上一页禁用。双向翻阅 328 ↔ 330，抽查 312、7731 页。顺翻 1801 → 1802 → 1803 → 1804，核对组内 link 对象不变及下一组预热次数，跨集 776 → 792，跳页后快速回翻。确认预热未污染本页样式，旧请求不覆盖新页，标注与高清图对齐。
- **App**　分别使用分集目录和组装站点。切换目录后核对同页不同资源是否更新，断开外置盘后重开首页检查线上数据回退。
- **故障演练**　在隔离测试环境模拟分组 CSS 404、缺少单个字体、预览失败、JPEG 摘要不匹配和缺少标注，核对各自的回退及重试行为。测试缓存复用时保持浏览器缓存开启。

### 搜索诊断日志

桌面端搜索默认把时间线写入应用配置目录的 `search-diagnostics.log`（macOS：`~/Library/Application Support/ink.weimo.kxzd-dataset/search-diagnostics.log`；`KXZD_CONFIG_DIR` 可改根目录）。Web 端在地址后加 `?searchdiag=1`，在浏览器控制台查看同一批 `[kxzd-search]` 记录。日志按 JSON Lines 追加，单个文件超过 4 MiB 时滚动为 `search-diagnostics.log.1`。

搜索结果上限按平台区分：macOS 桌面端首屏列出前 10 条，滚动到底部可用「載入更多」每次再列 10 条，最多 100 条；Web 与 Windows 桌面端维持首屏 100 条。总数始终取全书命中页数，查询字词变化或清空重输都回到首屏数量；加载更多不重置结果列表的滚动位置，并会像新查询一样留下 `search-compute`、`results-commit`、`results-paint` 记录。

每条记录带 `session`、`seq`、`event`、`at`（`performance.now()` 毫秒）、`wallTime`，桌面服务落盘时补 `serverReceivedAtMs`。`queryId` 关联一次输入，`computeId` 关联一次搜索结果计算，`loadId` 关联一次索引加载。

| 事件 | 关键字段 | 用途 |
| --- | --- | --- |
| `session` | `desktop`、`page`、`viewport`、`dpr`、`userAgent`、`fontsStatus` | 固定环境；Web 调试模式也走同一记录格式 |
| `keydown`、`composition-start/update/end`、`query-input` | `queryId`、`inputType`、`composing`、`data`、`valueLength` | 区分键盘、粘贴、输入法组字与每次受控值更新 |
| `index-load-start` | `loadId`、`source`（`reader` / `static`） | 实际开始构建索引；命中内存缓存时不出现 |
| `index-load-ready` | `totalMs`、`readMs`、`buildMs`、`rows`、`docs`、`pages`、`textLength`、`resources` | 拆分读分集、过滤、正文去空白与建索引；桌面端 `resources` 含各 `/__app/reader/` 的等待和传输时间 |
| `index-load-error` | `loadId`、`source`、`error` | 索引读取或构建失败 |
| `search-compute` | `queryId`、`computeId`、`computeMs`、`sinceInputMs`、`totalPages`、`shownPages` | 从输入到搜索计算结束的等待，以及 `searchBook` 本身耗时 |
| `results-commit` | `computeId`、`sinceInputMs`、`domRows`、`windowStart`、`windowEnd`、`fontsStatus`、`resultsScrollHeight` | React 已把结果挂进 DOM 的时刻；`domRows` 是实际挂载行数，`shownPages` 是结果总数 |
| `results-paint` | `computeId`、`sinceInputMs`、`sinceCommitMs`、`domRows`、`windowStart`、`windowEnd`、`fontsStatus` | 提交后经过两帧回调；`sinceCommitMs` 大指向排版、字体或绘制 |
| `long-task` | `startTime`、`duration`、`queryId`、`query` | 大于 50ms 的主线程长任务，观察是否与换字后的结果渲染重叠 |
| `scroll-start` | `scrollId`、`scrollTop`、`windowStart`、`windowEnd`、`domRows`、`fontsStatus` | 一次滚动交互（连续滚动事件）开始 |
| `scroll-end` | `scrollId`、`durationMs`、`frames`、`frameTimesMs`、`slowFrames`、`droppedFrames`、`averageFrameMs`、`p95FrameMs`、`maxFrameMs`、`windowChanges`、`slowFrameDetails`、`scrollGaps` | 停止滚动约 180ms 后汇总整段交互；`frameTimesMs` 保存逐帧间隔，`droppedFrames` 为超过 33.4ms 的帧数，`slowFrameDetails` 保存 ≥25ms 帧的窗口位置 |
| `scroll-gap` | `scrollId`、`gapMs`、`sinceStartMs`、`framesObserved`、`fromWindowStart/End`、`windowStart/End`、`domRows`、`reason` | 滚动结束或长帧回调时发现超过 100ms 的帧间隔，记录停顿和前后窗口；空闲结束时尚未执行的帧也会在此记录，不再被定时器静默取消 |
| `virtual-window-change` | `scrollId`、`fromStart`、`fromEnd`、`windowStart`、`windowEnd`、`domRows`、`scrollTop` | 虚拟窗口实际切换；与 `scroll-end` 的帧数组对照可看换窗发生在哪一帧 |
| `row-measure` | `scrollId`、`measureMs`、`rows`、`changed`、`reason`、虚拟窗口、`scrollTop` | `getBoundingClientRect` 测量已挂载行高的耗时；大值表示触发了昂贵的同步布局 |

先看 `sinceInputMs` 落在哪个事件：若主要耗在 `index-load-ready`，是首次索引装配；若 `computeMs` 很小而 `sinceInputMs` 到 `results-commit` 才变大，是 React 渲染或布局；若主要耗在 `sinceCommitMs`，是 WebKit 绘制、字形回退或字体加载。`long-task` 与 `results-commit`～`results-paint` 重叠时，可进一步确认主线程被结果列表阻塞。

搜索结果使用虚拟列表：只挂载视口及上下各两行缓冲，窗口不足 8 行时补到 8 行；已挂载行的真实高度由 `ResizeObserver` 回写，其余行按估算高度支撑滚动条。`results-commit` 的 `windowStart`/`windowEnd` 是当前挂载的半开区间，`domRows` 应与区间长度一致；翻页、方向键选择或滚动后窗口会随之移动。

滚动日志用 `scrollId` 把一次连续滚动事件串起来。桌面端帧数据只留在内存，等滚动结束时在 `scroll-end` 一次性写入，避免每帧写日志反过来拖慢滚动；慢帧的明细在 `slowFrameDetails`。`scroll-gap` 专门记录超过 100ms 的帧间隔；如果主线程在空闲定时器触发时仍卡住，会按 `idle-pending-frame` 记录，防止长停顿从帧数组里消失。结合同一 `scrollId` 的 `scroll-gap`、`virtual-window-change` 和 `row-measure`，可以判断停顿是否紧随换窗或字形排版。`scroll-end` 在停止滚动约 180ms 后写入，所以 `durationMs` 与帧数组包含这段静止尾部。
