# 页面加载流程与时序规范

适用于 Web 本地开发站、[线上全量站](https://weimo.ink/kxzd-dataset/) 和桌面 App。三端共用 React 查看器。排版图由浏览器根据标注、字格和字体生成。**只要标注可用，就能开始排版，无须等待高清原图。** 扫描预览、正文、字形和高清图分别记录就绪时间。

| 运行方式 | 页目来源 | 当前页第一张图 | 标注 | 字体入口 |
| --- | --- | --- | --- | --- |
| [Web 本地开发](#web-本地开发站点) | Vite 注入摘要，内存分桶 | 源 JPEG，匹配发布预览时为 WebP | 分集 JSON | 分组 CSS 可选，否则根样式表和 TTF |
| [Web 线上](#web-线上部署站点) | 构建注入摘要，静态分桶 | WebP | 单页 JSON.gz | 分组 CSS → WOFF2，根样式表提供全书分块 |
| [App 打开分集目录](#桌面-app) | WebView 读取总目录、各集清单和覆盖表 | 源 JPEG | 分集 JSON | 数据目录内的根样式表和 TTF |
| App 打开组装站点或内置示例 | 回环服务注入摘要，读取本地分桶 | 按目录项决定 | 依数据包而定 | 按目录项和实际文件决定 |

## 共用流程

Web 推广页通过同站 iframe 打开第 312 页，外层页面跳过页目和字体预载。试读复用正式阅读器，页码、缩放和线框设置只在预览内生效。预览只加载当前页，站点提供 WebP 时，放大或 WebP 加载失败才请求高清原图。点击预览左上角的「打开当前页阅读」可从当前页进入完整阅读器，按下文流程预热后续页面。

### 定位页码与清理旧页

1. 启动后读取 HTML 中的 `#dataset-directory`。有摘要时直接使用页号列表，缺少摘要时走分集读取流程。空页目或入口读取失败时显示错误，停止当前导航。
2. 目录初始化默认启用 `skipBlankPages`，从覆盖表确认为空白的页面会从 `pages` 中过滤掉。依次尝试地址栏 `?page=`、本地存储 `kangxi-dataset-page`、第 312 页、页目首项。只有存在于可见 `pages` 的页号才有效。翻页按列表下标取前后项，目录、搜索和页码输入也进入同一查询流程，因此不会落到空白页。需要保留空白页时，可向 `DatasetApp` 或 `loadDirectory` 传入 `{ skipBlankPages: false }`。
3. 以 `floor(page / 100)` 为桶号。每个目录实例按桶缓存 Promise，预热和前台查询共用请求。失败时移除该桶以便再次查询。桶中没有目标页则报错。跨桶时可能先由预热取下一桶。
4. 翻页使上一页的异步查询结果失效，取消旧标注和下一页图文预热，保留上次成功查询对应的样式表直到新页目返回，撤销 Blob URL 并清空选区及图像尺寸。高清队列只有一个槽位，目标 URL 相同就复用下载，换目标则中止旧下载。同组保留原 link 节点，跨组才替换。回翻和跳转不另做多页图像预取。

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

若选择三页构建，311～313 同组。311 只预热 312 的预览和标注，312 开始预热 314～316 的字体，313 复用任务。高清图另按下文调度。

### 当前页与下一页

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

- `DATASET_DIR` 指向分集数据仓库。开发页目保留有标注、待处理、无标注及缺图页。发布预览只替换匹配页的首图，不替换正在编辑的分集标注。变更清单或文件映射后重启开发服务，已映射的文件在每次请求时打开。
- [本地资源映射](../apps/dataset-viewer/scripts/viewer/local.ts) 读取 `DATASET_RELEASE_DIR`，默认查找查看器仓库的 `var/dataset/0.0.1`。使用发布目录时指向包含 `site/` 和 `page-fonts/` 的父目录。支持 WOFF 与 WOFF2。没有匹配预览时直接展示 JPEG。目录中的 `image` 和 `original` 可能指向同一文件，后续高清流程仍可发起 fetch。
- 根样式表优先使用数据仓库的 `fonts.css`，缺少时用[查看器内置样式表](../apps/dataset-viewer/scripts/viewer/fonts.css)。`DATASET_FONT_DIR` 可覆盖 TTF 目录。映射文件中 JSON、CSS 和 TTF 使用 `no-cache`，图片、WOFF 与 WOFF2 使用 `private, max-age=300`。内存分桶单独返回，未显式设置该缓存头。
- 开发环境启用 React StrictMode，首次挂载可能看到被取消的请求。分析生产时序时要另测正式构建。

## Web 线上部署站点

[完整构建](../apps/dataset-viewer/scripts/full/build.sh) 从锁定的数据快照排除无标注页和待处理页，生成预览、压缩标注、全书分块字体和分组子集。[安装步骤](../apps/dataset-viewer/scripts/viewer/prepare.ts) 将页码摘要注入 HTML 并写出分桶。浏览器无需先下载整本 `manifest.json`。0.1.3 使用数据提交 `cda87d18a3ae`，有 6,824 个可访问页和 76 个桶。首末可访问页为 8 和 7731，默认打开 312。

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
    participant D as 本地数据或内置示例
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
    else 无可用目录
        S-->>W: 内置示例第 312 页摘要、提示和下载界面
        W->>S: GET catalog/3.json
    end
    W->>S: 按所得目录项请求资源
    S->>D: 读取数据文件或示例
    S-->>W: 同源响应，执行共用渲染流程
```

- HTML 和 `assets/` 来自 App 内嵌查看器。读取外部站点时也使用内嵌代码。线上部署不会升级已安装 App 的 JS 和 CSS。
- 用户目录缺失或不可用时回退到第 312 页示例。交互选择无效目录时保持原目录并说明原因。当前目录可用时，单个资源缺失返回 404，不混入示例的同名文件。
- 源目录模式优先读取数据目录的 `fonts.css`。只有 `fonts/` 时，桌面服务使用查看器内嵌的字体样式表。内置示例可读取同版本已完成字体分集中的 TTF，逐页字体仍取决于打包时的资源。
- [下载器](../apps/dataset-desktop/src/download.rs) 从 ModelScope 下载共享字体及选定分集。磁盘保留原始 `data/catalog.json`，本地服务只向查看器返回完整校验过的分集。仅下载字体时保留示例。正文下载完成时，示例窗口自动切换，同一目录的阅读窗口刷新，其他目录保持原选择。
- 回环服务对查看器和数据文件使用 `no-store`，切换目录后不复用上一目录的 HTTP 缓存。分桶 Promise 和高清队列仍在当前页面内复用。App 注入的摘要不启用 Web 首页预载。组内复用已挂载样式表。预热 CSS 响应带 `no-store` 时跳过其字体文件的预取，跨组按需读盘。预览与标注的预热仍可能重复读盘。打开本地数据无须依赖线上站点。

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
- **线上**　检查首页和资源响应状态、类型与缓存头。抽查 8、312、7731 页。顺翻 1801 → 1802 → 1803 → 1804，核对组内 link 对象不变及下一组预热次数，跨集 776 → 792，跳页后快速回翻。确认预热未污染本页样式，旧请求不覆盖新页，标注与高清图对齐。
- **App**　分别使用分集目录、组装站点和内置示例。切换目录后核对同页不同资源是否更新，断开外置盘后重开首页检查示例回退。
- **故障演练**　在隔离测试环境模拟分组 CSS 404、缺少单个字体、预览失败、JPEG 摘要不匹配和缺少标注，核对各自的回退及重试行为。测试缓存复用时保持浏览器缓存开启。
