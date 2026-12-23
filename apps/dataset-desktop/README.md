# 康熙字典 · 数据集（桌面 App）

启动、目录选择、资源时序和缓存策略见[页面加载流程与时序规范](../../docs/page-load-sequence.md#桌面-app)。

用 Rust 和 Tauri 2 把 [Web 查看器](../dataset-viewer/README.md)做成 macOS 与 Windows 应用，离线查看本地数据集。首次打开显示第 312 页示例。可选本地数据目录，也可以从 ModelScope 下载字体和正文分集。

## 架构

做法与 [weimo-douban/app](https://github.com/jiaowenjun/weimo-douban) 的 `app/` 相同：**Tauri 壳 + 内嵌回环静态服务，单进程自足运行**。

```text
桌面 App（单进程）
├─ Tauri 2（系统 WebView 的窗口壳：macOS 用 WKWebView，Windows 用 WebView2；不用 Tauri IPC）
├─ axum 回环静态服务（仅监听 127.0.0.1，固定优先端口 39312–39314）
│   ├─ /、/index.html        内嵌查看器与分集下载面板，使用示例时额外注入提示条
│   ├─ /assets/*             内嵌的查看器脚本与样式
│   ├─ /annotations/*        已组装查看器站点的压缩标注；数据仓库标注通过 /data/<集名>/labels/annotations/ 读取
│   ├─ 其余路径               数据仓库的分集清单、扫描图、标注和字体，或站点里的预览与原图；打开示例时取示例里的
│   └─ /__app/*              示例提示条与下载界面的接口：读状态、选目录、切到指定的目录，下载状态、开始、暂停、选保存位置、检查与应用数据更新
└─ 窗口加载 http://127.0.0.1:<端口>/
```

- **前后端同源，查看器源码零改动。** 查看器的资源都是相对路径，窗口直接开回环地址即可；高清原图的摘要校验（`crypto.subtle`）只在安全上下文可用，回环地址正好算。
- **查看器是编译期依赖。** `pnpm viewer` 把 `apps/dataset-viewer` 构建到本目录的 `dist-viewer/`，由 rust-embed 编进二进制，不碰查看器自己的 `dist-viewer/`。App 自带查看器，数据集目录里不必装过查看器。
- **内置示例只含第 312 页。** `pnpm sample` 将该页的预览、原图、标注和可用的字体子集写入 `dist-sample/`，由 rust-embed 嵌入应用。示例使用同一个查看器，搜索和目录按页目过滤。
- **固定优先端口。** 线框勾选、缩放方式等设置存在 localStorage，按源隔离且端口属于源。端口 39312–39314 依次尝试，全被占才回退随机端口。39312 取内置示例的页码 312。
- **符号链接原样跟随**，与 Nginx 的 `root`、`python3 -m http.server` 一致，`pnpm build:local` 生成的 `local/` 可以直接打开。请求路径拒绝绝对路径、`..`、空段和反斜杠，另外拒绝带盘符、备用数据流和设备名（`CON`、`NUL` 这类）的段——它们在 Windows 上会指向根目录之外，只能落在数据集根目录之内。
- **分级缓存。** 入口、页目、清单、覆盖表和内置示例保持 `no-store`。每次打开数据目录都分配新标识，按目录标识和内容摘要验证过的首图可在本机长期复用。标注和字体每次重新验证。翻页先保留旧页，待目标页首图和标注就绪后整体切换。
- **`/__app/*` 的写操作只应答本地页面。** 请求要带 `x-kxzd-app: 1` 头（跨站页面发不出带自定义头的请求），`Host` 还必须是 `127.0.0.1:<端口>`：别的网站把域名解析到回环地址（DNS 重绑定）也过不了这一关，替用户弹不了目录选择框，也开不了下载。
- 桌面端使用独立的数据版本。[内嵌索引](src/modelscope.json)用于兼容早期安装和首次检查失败时的回退。下载器在用户的下载目录保存已安装版本的文件清单，正常阅读和重启无需联网。

## 使用

首次启动或本地数据集不可用时，App 显示第 312 页。顶部的「内置示例 · 第 312 页」提示条提供「下载分集…」和「打开数据集目录…」两个入口，进入阅读态后随工具栏收起。打开自己的数据集后提示条消失。完整数据集的目录和翻页从第 310 页开始，默认跳过已确认的空白页。单页示例不会覆盖正式阅读进度。

打开数据集目录有三条路，打开过的目录会被记住，下次启动直接进入：

- 菜单「文件 › 打开数据集目录…」（⌘O，Windows 上是 Ctrl+O），或示例提示条上的「打开数据集目录…」按钮；
- 把数据集文件夹拖进窗口；
- 启动时把目录作为参数：`/path/to/康熙字典.app/Contents/MacOS/kxzd-dataset-desktop /path/to/dataset`，Windows 上是 `kxzd-dataset-desktop.exe C:\path\to\dataset`。App 已在运行时再次启动只会聚焦既有窗口，带了目录参数则切换过去。

可以打开的数据仓库根目录或已组装查看器站点：

| 目录形态 | 例子 | 表现 |
| --- | --- | --- |
| 数据仓库的根目录 | 通过 `DATASET_DIR` 指向的 `kxzd-ocr-dataset` checkout | 读取 `data/catalog.json` 和各集清单，按清单路径直接读原图和标注 |
| 组装好的站点 | 锁定数据版本生成的 `site/`，离线包解开并装好查看器的 `public/`，`pnpm build` 的 `dist/` | 与线上相同：按百页读 `catalog/`，先出预览再换高清原图，逐页字体可用 |
| 只解开附件的离线目录 | v0.0.1 附件解开、没装查看器 | 显示预览和标注；清单里没有原图路径时停在预览 |

选到的目录不可用时保持原来的数据集不变，并说明原因。记住的目录后来不可用（例如外置盘没接上）时，窗口回到内置示例，提示条给出路径和原因，接回磁盘后按 ⌘R（Ctrl+R）重新载入。通过启动参数或 `KXZD_DATASET_DIR` 打开的目录不会被记住，只有交互式选择的才记。

常规的窗口应用，关窗即退出。原生菜单保留标准的编辑菜单，正文里的 ⌘C、⌘A 照常可用；另有「显示 › 重新载入」（⌘R、Ctrl+R）和「文件 › 在访达中显示数据集目录」（Windows 上是「在资源管理器中显示数据集目录」）。菜单按各平台的惯例组织：macOS 有应用、文件、编辑、显示、窗口五个菜单；Windows 是文件、编辑、显示、帮助，「退出」在文件里，「关于」在帮助里，最小化与关闭交给标题栏。

记住的目录写在应用配置目录的 `settings.json`：macOS 是 `~/Library/Application Support/ink.weimo.kxzd-dataset/`，Windows 是 `%APPDATA%\ink.weimo.kxzd-dataset\`。删除它即回到首次启动的状态——选过数据集之后没有回到示例的入口，想再看示例就删它。

### 更新已下载的数据集

旧版用户需要先安装一次带有更新功能的 App。此后只要数据格式仍兼容，更新数据无需重新安装 App。

1. 在「文件 › 检查数据集更新…」查看本地版本、下载目录和新版预计下载量。也可在「下载分集」面板里检查更新。若仍有未完成的普通下载，请先完成这一批。
2. 点击「立即更新」。范围是面板所示目录内**全部已完成分集和字体**，与当前勾选项无关。手动打开的 Git 仓库和离线站点不受影响。只下载字体的用户也可以升级，以后补下载分集使用同一版本。
3. 更新时可继续阅读或暂停。若传输失败，请点击「重试更新」。若中途退出 App，重新检查并选择同一版本可复用暂存文件和续传断点。更新完成后，正在阅读该目录的窗口自动刷新，其他目录保持不变。

检查时读取 ModelScope 发布信息，按文件路径、大小和 SHA-256 估算增量。实际安装还要读取并校验本地文件，缺失和损坏的文件会重新下载。完整 v0.0.2 升至 v0.0.3 的数据差异为 39 个文件，共 11,697,158 字节，另有版本信息与文件清单的网络开销。原图和字体无变化。本地校验和首次生成检索索引可能花费较长时间。

新版文件、目录和检索索引先写入同卷暂存目录。校验完成后才替换，并以 `.kxzd-modelscope.json` 的原子写入作为完成标记。切换时若意外退出，重新启动会根据日志恢复旧文件或清理备份。请保留下载目录下的 `.kxzd-*` 文件和目录。旧版的 `modelscope/65d464d8/` 路径继续使用，实际版本以面板为准。

### 下载数据集

首次打开「下载分集」时会检查最新数据版本，无法联网时仍可选用内嵌清单。已有数据的目录按已安装版本补下载。默认只勾选首项「字体」，它是每批的必选项。选择任意正文集后点击「开始下载」，也可以「全选」或「仅选字体」。面板显示本批总量、进度、速度、活动文件和复用、续传、重下计数。总量含可复用的文件。开始前按目标磁盘核对剩余空间。

数据来自 [jiaowenjun/kxzd-ocr 的固定提交 65d464d8](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr/commit/65d464d801aa18b6dad066b70574be8d9b7ee1f4)。全选共 14,543 个文件，约 15.25 GiB。每批按以下顺序处理，最多同时传输三个文件。

1. `fonts/` 包含七款 TTF、说明和校验表，共 9 个文件，约 212.4 MiB。只下字体时到此结束，查看器保持当前页面。重新载入内置示例后可使用已下载的字体。
2. 有正文时下载一份 `data/catalog.json`，随后按书序完整下载每个 `data/<集名>/`，保留原图、标注、清单和元数据的原始路径。酉集第 5781 页上游仅提供标注。
3. 每集通过校验后即可打开。磁盘上的总目录保持原样，桌面服务只向查看器列出已完成的集。下载结束时示例窗口自动切换，已打开其他数据集时可点击「打开已下载分集」。

桌面默认目录为应用数据目录中的 `modelscope/65d464d8/`。可用「更改…」选择空目录或同版本下载目录。旧 Python 目录的 `.index.json` 与内嵌索引一致时也可继续使用。文件先写到同目录的 `<原文件名>.part`，长度和 SHA-256 都正确后再改名。Range 返回正确的 206 时追加，收到完整 200 时只重下该文件。已有成品也会校验。

#### 连接停滞时自动恢复

关闭下载面板后，后台仍逐个监测正在传输的文件。面板会在受影响的文件旁显示等待原因、重试次数和恢复状态。其他文件可以继续下载。

- 等待响应头或读取正文时，连续 30 秒没有收到数据就重新请求该文件。重试前完成本地写入，再按实际的 `.part` 长度续传。
- 如果连接仍零星传来数据，下载器按至少 10 秒的网络读取时间分段测速。一次请求中曾达到 16 KiB/s，随后连续至少 60 秒各段都不超过 3 KiB/s，也会重连。一直稳定在低速的连接可以继续下载。
- 网络中断、HTTP 408、429 和 5xx 会自动重试。每次等待以 1、2、4、8、16 秒为基准，随机增加最多 25%，并遵守服务器的 `Retry-After`。若服务器要求等待超过一天，面板提示稍后重试。
- 同一文件每累计向前推进至少 256 KiB，可重新获得 5 次重试机会。重下同一段不会增加机会。用尽后保留断点并显示失败原因，网络恢复后可点「重试」。手动暂停会停止等待和自动重连。

「暂停下载」保留文件和断点。退出时仍在运行的普通下载会在下次启动时自动恢复，暂停过的任务点「继续下载」即可。选择新的批次会保留已有文件。进度记录在 `.kxzd-modelscope.json`，桌面配置目录的 `modelscope-download.json` 记住下载位置。同一个目录同时只允许一个 Rust 下载任务写入。复用旧目录前请先停止 Python 下载器。

#### 独立浏览器入口

完成桌面可执行文件构建后，可直接用它运行下载服务。开发机先核对外置盘，确认两个卷均挂载且空间充足。

```sh
df -h /Volumes/GujiOCR-Work /Volumes/WD-2T
export WORK=/Volumes/GujiOCR-Work/kxzd-dataset-viewer
export TMPDIR="$WORK/tmp" TMP="$WORK/tmp" TEMP="$WORK/tmp"
export KXZD_DOWNLOAD_DIR="$WORK/var/modelscope/65d464d8"
"$WORK/var/dataset-desktop-target/release/kxzd-dataset-desktop" --download-ui
```

打开 [本地下载面板](http://127.0.0.1:8766/)。仅监听回环地址，端口可用 `KXZD_PORT` 更改。浏览器不能改变下载目录。关闭网页后任务继续，终端按 Ctrl+C 停止服务。

#### 正文分集容量

以下统计不含总目录和共享字体。

| 分集 | 原图 | 单页标注 | 文件数 | 大小（MiB） |
|---|---:|---:|---:|---:|
| 子集 | 774 | 471 | 1,249 | 1,420.8 |
| 丑集 | 510 | 466 | 980 | 1,040.7 |
| 寅集 | 480 | 430 | 914 | 967.6 |
| 卯集 | 532 | 491 | 1,027 | 1,114.1 |
| 辰集 | 544 | 498 | 1,046 | 1,125.3 |
| 巳集 | 576 | 535 | 1,115 | 1,214.4 |
| 午集 | 720 | 674 | 1,398 | 1,452.6 |
| 未集 | 674 | 628 | 1,306 | 1,375.1 |
| 申集 | 546 | 502 | 1,052 | 1,102.3 |
| 酉集 | 773 | 727 | 1,504 | 1,561.0 |
| 戌集 | 650 | 602 | 1,256 | 1,319.1 |
| 亥集 | 526 | 473 | 1,003 | 1,063.0 |
| 補遺 | 352 | 327 | 683 | 648.0 |

## 构建与运行

macOS 上需要 Rust 工具链、Xcode 命令行工具，以及查看器要求的 Node.js 24.2+ 和 pnpm。打包内置示例需要 Python 和 Pillow（默认使用查看器仓库 `var/venvs/dataset-web`，也可用 `FONT_PYTHON` 指定）。若数据快照提供完整字体，还需 fontTools、uharfbuzz 和 brotli 来裁剪并压缩字体；当前快照缺少字体时样例使用系统字体。示例使用第 312 页的标注和原图，构建脚本直接读取对应分集清单。样例原图在本机缺失时仍可从历史线上站点取，并按清单核对 SHA-256。先按仓库首页设置 `DATASET_DIR` 和指向移动工作卷的 `DATASET_GENERATED_DIR`，然后运行：

```sh
export DATASET_DIR=/path/to/kxzd-ocr-dataset
export CARGO_TARGET_DIR="$KXZD_WORK/var/dataset-desktop-target"
pnpm --dir apps/dataset-viewer install --frozen-lockfile
pnpm --dir apps/dataset-desktop install --frozen-lockfile
make app-dev   # 构建查看器、打包示例，再编译并运行开发版
make app       # 构建查看器、打包示例，再产出 .app 与 .dmg
```

- 原始产物在 `var/dataset-desktop-target/release/bundle/`：`macos/康熙字典.app` 与 `dmg/康熙字典_<版本>_aarch64.dmg`。对外发布时只保留 macOS Apple Silicon DMG，并统一命名为 `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`。不发布 App ZIP。`.cargo/config.toml` 把 `target/` 指到仓库的 `var/`，按[磁盘使用规范](../../docs/repository-boundary.md#磁盘和生成文件)落在外置工作卷。
- 内置示例打包要求数据根目录有 `fonts.css` 且七份 TTF 齐全。锁定快照 `cda87d18` 有 TTF 但缺少根样式表，因此示例跳过字体裁剪。完整 Web 站点可从 TTF 生成自己的样式表。
- 改了查看器源码要重新 `make app` 或 `make app-dev`；日常前端开发仍走 `make dev`，在浏览器里看。
- `make app` 构建的是当时工作副本里的查看器，包括尚未提交的改动；示例同样取当时工作副本里的标注、原图和字体。
- 测试用 `pnpm --dir apps/dataset-desktop test`。Rust 测试用本地 HTTP 服务模拟断线、无响应、持续低速、限流、暂停、Range 应答、错误长度、摘要损坏与重复下载。
- 启动检查：`node apps/dataset-desktop/scripts/smoke.mjs <可执行文件>` 把构建好的 App 启动三次——带着路径含中文和空格的数据集目录，确认本地数据集优先、本地服务应答、中文路径的文件读得到、带盘符的请求被拒绝；指向一个不是数据集的目录，确认打开的是内置示例，页目、预览、标注、原图读得到，首页带提示条；从本机的假来源下载数据集，下到一半让 App 退出，再启动时自己接着下，下完窗口直接换成下好的数据集。App 只能有一个实例在运行，跑它之前先退出已经开着的。
- 发布兼容格式的新数据时，在 ModelScope 的 `jiaowenjun/kxzd-ocr` 完成 `data/` 和 `fonts/` 发布，在同一提交或最后一次提交更新根目录 `README.md`。保留独立一行以 `数据版本 [v0.0.3](https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/v0.0.3)` 开头，两处版本号同步递增。App 只在检查时查询 master 上该文件的最后提交，以此固定卡片、文件树和下载地址，忽略尚未更新版本的中间提交。校验脚本可运行 `cargo test --locked official_release -- --ignored --nocapture`。无需修改 App 版本、重新打包或替换内嵌清单。
- `node apps/dataset-desktop/scripts/index-modelscope.mjs <40位提交号> <v主.次.补丁>` 仅用于重建兼容基线。替换基线前需保留旧下载记录的识别和默认目录迁移逻辑。Web 构建仍按 `dataset.lock.json` 固定输入。
- 最低系统版本 macOS 13.3（查看器用到 `DecompressionStream`）。`make app` 默认做 ad-hoc 签名（`codesign --verify` 可通过），本机可直接运行；设置环境变量 `APPLE_SIGNING_IDENTITY` 改用开发者证书。分发给他人的 dmg 还需要 Developer ID 签名与公证。

### Windows 版

Windows 的安装包（NSIS）只能在 Windows 上构建。开发机是 macOS 时走 GitHub Actions：`.github/workflows/app-windows.yml`（手动触发的 `app-windows`）在 `windows-latest` 上装好字体裁剪的 Python 依赖、跑桌面端测试、构建安装包、做启动检查，把安装包和 `SHA256SUMS` 留作 artifact。手边有 Windows 机器时（Rust 工具链、Visual Studio Build Tools、Node.js、pnpm）也可以直接构建：

```sh
make app-windows   # 等于 pnpm --dir apps/dataset-desktop tauri build --bundles nsis
```

- 原始产物是 `var/dataset-desktop-target/release/bundle/nsis/康熙字典_<版本>_x64-setup.exe`。发布包统一命名为 `kxzd-dataset-viewer_<版本>_x64-setup.exe`：64 位，装给当前用户，不需要管理员；安装界面随系统语言显示简体中文或英文。
- 运行依赖 WebView2：Windows 11 和保持更新的 Windows 10 自带；缺少时安装包联网下载安装。
- 没有代码签名，别人首次运行时 SmartScreen 会提示「Windows 已保护你的电脑」，点「更多信息 › 仍要运行」。
- 只做 x64，没有 ARM64 和 MSI，也没有自动更新。

### 发布附件

每个平台的 Release 只上传以下文件：

- `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`
- `kxzd-dataset-viewer_<版本>_x64-setup.exe`
- `SHA256SUMS`

推送之前想在 macOS 上先查一遍 Windows 分支的代码能否编译：`rustup target add x86_64-pc-windows-msvc` 之后运行 `cargo check --target x86_64-pc-windows-msvc --tests`（在 `apps/dataset-desktop/` 里）。它只做类型检查、不链接，但构建脚本要编资源文件，所以还要 `llvm-rc` 在 PATH 里（Homebrew 的 `llvm` 自带）。

### 图标

`app-icon.svg` 保留了 `1664-02-07196-5EB7.svg` 的「康」字路径，并定义纸色和墨色。生成脚本按固定种子模拟纸纤维、墨粒和笔画边缘的洇墨。16 像素图标单独对齐了横画，改动字形或位置后需复查这一档。

常规构建直接使用仓库中的图标。修改图稿后，在 macOS 上准备 `rsvg-convert`、系统自带的 `iconutil` 和装有 NumPy、Pillow 的 Python 环境。按仓库根目录说明设置外置临时目录，再从仓库根目录运行以下命令。末尾的 PNG 路径可省略。

```sh
python3 apps/dataset-desktop/scripts/generate-icons.py "$TMPDIR/kang-1024.png"
```

- `icons/` 包含 macOS ICNS、Tauri PNG、Windows 程序和安装器图标。`icon.ico` 内嵌 PNG，`icon-installer.ico` 将同一套图像转成未压缩的 BMP，兼容 NSIS 安装和卸载界面。
- `../dataset-viewer/src/assets/` 包含浏览器标签的多尺寸 `favicon.ico`、首页和高清标签共用的 `kang.png`，以及由系统裁切圆角的 `apple-touch-icon.png`。Vite 会将它们放入站点的 `assets/` 目录。

## 环境变量

从 Finder、Dock 或开始菜单启动均为默认值。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `KXZD_DATASET_DIR` | 无 | 启动时打开的数据集目录，优先于上次记住的目录；启动参数又优先于它 |
| `KXZD_PORT` | 39312 | 回环服务的首选端口 |
| `KXZD_CONFIG_DIR` | 系统给的应用配置目录 | 把配置目录（记住的目录、下载的记录）和下载的默认位置一并指到别处，联调用 |
| `KXZD_DOWNLOAD_DIR` | 见下载说明 | 指定默认的下载目录，使用绝对路径 |
| `KXZD_DOWNLOAD_MANIFEST` | 内嵌的清单 | 换一份下载清单（JSON），启动检查用它指向本机的假来源 |
| `RUST_LOG` | `kxzd_dataset_desktop=info` | 日志过滤。设为 `kxzd_dataset_desktop=debug` 可看到窗口发出的每个请求 |

## 工程结构

```text
apps/dataset-desktop/
├── Cargo.toml            # tauri 2、axum、rust-embed、tokio；下载器用 reqwest（native-tls）、sha2
├── build.rs
├── tauri.conf.json       # 窗口在 main.rs 里创建；frontendDist 填回环地址，资源由 rust-embed 单独内嵌
├── package.json          # @tauri-apps/cli；viewer 脚本把查看器构建到 dist-viewer/，sample 脚本把示例打包到 dist-sample/
├── .cargo/config.toml    # target/ 指到仓库的 var/
├── app-icon.svg          # 图标源文件
├── icons/                # 桌面与安装器图标
├── scripts/
│   ├── pack-sample.ts    # 打包第 312 页示例
│   ├── index-modelscope.mjs  # 从固定提交生成文件索引
│   ├── generate-icons.py     # 从 app-icon.svg 生成桌面和网页图标
│   ├── pack-installer-ico.py  # NSIS 安装器图标：未压缩 BMP 条目的 ico
│   └── smoke.mjs         # 启动检查，macOS 与 Windows 共用
└── src/
    ├── main.rs           # Tauri 装配：窗口、菜单、拖放、单实例、启动参数；启动时接着上次没下完的下载
    ├── server.rs         # 回环服务：路由、选目录、端口候选、页目摘要，没有可用数据集时回退到示例
    ├── site.rs           # 数据集目录的定位、校验与路径安全
    ├── download.rs       # 分批下载、进度记录与恢复
    ├── download/         # 解析索引、文件传输、校验与测试
    ├── settings.rs       # 记住上次打开的目录
    ├── modelscope.json   # 上游原始路径、大小、SHA-256
    ├── demo-notice.html  # 打开示例时注入首页的提示条
    └── download-ui.html  # 注入首页的下载面板与进度条
```

## 已知边界

- Linux 未支持。
- Windows 版的界面（窗口、菜单、目录选择框、拖放）只能在 Windows 上人工验证。自动化覆盖到的是服务层用例（`cargo test`，在 Windows 上由 `app-windows` 工作流重跑）和启动检查（`scripts/smoke.mjs`）；macOS 上另有 `cargo check --target x86_64-pc-windows-msvc` 能提前发现只在 Windows 分支里的编译错误。
- 桌面窗口关闭时应用退出。独立下载服务可在关闭浏览器后继续运行。
- 数据集和字体的使用与分发遵循[上游许可说明](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr)。
- 目录选择框、拖放和原生菜单只能在 App 里手动验证；自动化覆盖的是服务层（`cargo test`）。
