# 康熙字典 · 数据集（桌面 App）

启动、目录选择、资源时序和缓存策略见[页面加载流程与时序规范](../../docs/page-load-sequence.md#桌面-app)。

用 Rust + Tauri 2 把 [Web 查看器](../dataset-viewer/README.md)做成 macOS 与 Windows 应用，离线查看本地数据集。查看器随 App 内嵌，清单、标注、扫描图和字体从所选的目录读取；数据集本身不随 App 打包，也不分发。本地还没有数据集时，App 先显示内置的第 312、313 页示例；也可以用内置的下载器把整个数据集（预览、标注、字体和高清原图，约 13 GB）从 GitHub Release 和 Hugging Face 下下来。

## 架构

做法与 [weimo-douban/app](https://github.com/jiaowenjun/weimo-douban) 的 `app/` 相同：**Tauri 壳 + 内嵌回环静态服务，单进程自足运行**。

```text
桌面 App（单进程）
├─ Tauri 2（系统 WebView 的窗口壳：macOS 用 WKWebView，Windows 用 WebView2；不用 Tauri IPC）
├─ axum 回环静态服务（仅监听 127.0.0.1，固定优先端口 39312–39314）
│   ├─ /、/index.html        内嵌的查看器首页，站点带 catalog/ 时注入页目摘要；打开示例时另注入示例提示条和下载界面
│   ├─ /assets/*             内嵌的查看器脚本与样式
│   ├─ /annotations/*        已组装查看器站点的压缩标注；数据仓库标注通过 /data/<集名>/labels/annotations/ 读取
│   ├─ 其余路径               数据仓库的分集清单、扫描图、标注和字体，或站点里的预览与原图；打开示例时取示例里的
│   └─ /__app/*              示例提示条与下载界面的接口：读状态、选目录、切到指定的目录，下载的状态、开始、暂停、取消、选保存位置
└─ 窗口加载 http://127.0.0.1:<端口>/
```

- **前后端同源，查看器源码零改动。** 查看器的资源都是相对路径，窗口直接开回环地址即可；高清原图的摘要校验（`crypto.subtle`）只在安全上下文可用，回环地址正好算。
- **查看器是编译期依赖。** `pnpm viewer` 把 `apps/dataset-viewer` 构建到本目录的 `dist-viewer/`，由 rust-embed 编进二进制，不碰查看器自己的 `dist-viewer/`。App 自带查看器，数据集目录里不必装过查看器。
- **没有可用的数据集时显示内置示例。** `pnpm sample`（`scripts/pack-sample.ts`）照十页示例的打包流程只取第 312、313 页，生成站点形态的 `dist-sample/`（预览、原图、标注、裁剪的字体、逐页字体，约 4.6MB），由 rust-embed 编进二进制。没选过目录，或记住的目录接不上时由它顶上，首页里注入示例提示条。查看器本来就按页目过滤搜索和目录，示例不需要另打一版查看器。
- **固定优先端口。** 线框勾选、缩放方式等设置存在 localStorage，按源隔离且端口属于源。端口 39312–39314 依次尝试，全被占才回退随机端口。39312 取全书的起始页第 312 页。
- **符号链接原样跟随**，与 Nginx 的 `root`、`python3 -m http.server` 一致，`pnpm build:local` 生成的 `local/` 可以直接打开。请求路径拒绝绝对路径、`..`、空段和反斜杠，另外拒绝带盘符、备用数据流和设备名（`CON`、`NUL` 这类）的段——它们在 Windows 上会指向根目录之外，只能落在数据集根目录之内。
- **一律 `no-store`。** 本机磁盘够快，换了数据集目录之后同一路径不会读到上一个目录的旧缓存。
- **`/__app/*` 只应答 App 自己的页面。** 请求要带 `x-kxzd-app: 1` 头（跨站页面发不出带自定义头的请求），`Host` 还必须是 `127.0.0.1:<端口>`：别的网站把域名解析到回环地址（DNS 重绑定）也过不了这一关，替用户弹不了目录选择框，也开不了下载。
- **内置下载器。** `src/downloads.json` 记着 85 个包的名字、大小、解压后的大小和 SHA-256：GitHub Release v0.0.1 的 10 个（预览图、标注、字体与站点清单）和 Hugging Face `jiaowenjun/kxzd` 钉在固定 revision 上的 75 个高清原图包，由 `scripts/fetch-downloads.ts` 生成后编进二进制。三路并行，先预览与标注、后高清原图，带站点清单的包压轴，免得半成品被当成数据集打开。每个包下完先核对 SHA-256 再解开，并照 `viewer/prepare.ts` 的 `viewerCatalog` 生成 `catalog/`——Hugging Face 的包里没有它，查看器靠它才把下到原图的页换成高清。断了按 Range 接着下，服务端不按区间应答就整包重下；进度记在目录里的 `.kxzd-download.json`，下载到哪个目录记在应用配置目录的 `download.json`。

## 使用

第一次启动、本地还没有数据集时，App 打开内置示例（第 312、313 页），顶部、两条工具栏之间有一条提示「内置示例：第 312、313 页 ［下载数据集…］［打开数据集目录…］」，和工具栏一起在阅读态收起。打开自己的数据集后提示条消失，之后启动直接进入本地数据集。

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

### 下载数据集

打开着示例时，提示条上的「下载数据集…」打开下载面板：第 312–7731 页共 6,772 页的预览、标注、字体和高清原图，下载约 13 GB，解压后约 15 GB，开始前要留出约 16 GB。默认存到应用数据目录下的 `dataset-0.0.1`（macOS 是 `~/Library/Application Support/ink.weimo.kxzd-dataset/dataset-0.0.1`，Windows 是 `%LOCALAPPDATA%\ink.weimo.kxzd-dataset\data\dataset-0.0.1`），面板里可以「更改…」另选一个空目录。剩余空间按「保存到」那个目录所在的盘检查，换到哪里就查哪里，提示里带着盘名（Windows 上是盘符，如「C: 只剩 6.7 GB」）；空间不够时「开始下载」是灰的。

- 先下预览与标注（约 1 GB），再下高清原图（约 12 GB）。预览与标注齐了，面板里出现「先浏览预览」：窗口先换成这个数据集，原图在后台接着下，下到哪一页哪一页变清晰。顶部、两条工具栏之间的进度条显示进度，点它回到面板。
- 「暂停」随时可停，已经下载的部分不丢。下载只在窗口开着时进行，关窗即停：没暂停就关掉的，下次启动自动接着下；自己暂停的，点「继续下载」再下。网络不通会自己重试，试够次数（约四分钟）才停下来并说明原因，之后点「重试」从断点接着下。
- 「取消下载」要点两下确认，随后删掉已经下载的文件。
- 下完之后：打开着的是示例时直接换成下好的数据集，并记住这个目录；打开着的是别的数据集时，进度条变成「数据集已下好」。以后回到示例，提示条上给的是「打开数据集」；目录被挪走或删掉则提示「下载目录不可用…」，面板里说明原因，可以接回磁盘、「重新下载」，或者「取消下载」忘掉它。
- 下好的目录就是一个普通的数据集目录，可以挪到别处，用「打开数据集目录…」打开。

## 构建与运行

macOS 上需要 Rust 工具链、Xcode 命令行工具，以及查看器要求的 Node.js 24.2+ 和 pnpm。打包内置示例需要 Python 和 Pillow（默认使用查看器仓库 `var/venvs/dataset-web`，也可用 `FONT_PYTHON` 指定）。若数据快照提供完整字体，还需 fontTools、uharfbuzz 和 brotli 来裁剪并压缩字体；当前快照缺少字体时样例使用系统字体。示例使用第 312、313 页的标注和原图，构建脚本直接读取对应分集清单。样例原图在本机缺失时仍可从历史线上站点取，并按清单核对 SHA-256。先按仓库首页设置 `DATASET_DIR` 和指向移动工作卷的 `DATASET_GENERATED_DIR`，然后运行：

```sh
export DATASET_DIR=/path/to/kxzd-ocr-dataset
pnpm --dir apps/dataset-viewer install --frozen-lockfile
pnpm --dir apps/dataset-desktop install --frozen-lockfile
make app-dev   # 构建查看器、打包示例，再编译并运行开发版
make app       # 构建查看器、打包示例，再产出 .app 与 .dmg
```

- 原始产物在 `var/dataset-desktop-target/release/bundle/`：`macos/康熙字典.app` 与 `dmg/康熙字典_0.1.0_aarch64.dmg`。对外发布时只保留 macOS Apple Silicon DMG，并统一命名为 `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`。不发布 App ZIP。`.cargo/config.toml` 把 `target/` 指到仓库的 `var/`，按[磁盘使用规范](../../docs/repository-boundary.md#磁盘和生成文件)落在外置工作卷。
- 内置示例打包要求数据根目录有 `fonts.css` 且七份 TTF 齐全。锁定快照 `cda87d18` 有 TTF 但缺少根样式表，因此示例跳过字体裁剪。完整 Web 站点可从 TTF 生成自己的样式表。
- 改了查看器源码要重新 `make app` 或 `make app-dev`；日常前端开发仍走 `make dev`，在浏览器里看。
- `make app` 构建的是当时工作副本里的查看器，包括尚未提交的改动；示例同样取当时工作副本里的标注、原图和字体。
- 测试：`pnpm --dir apps/dataset-desktop test` 先构建查看器再运行 `cargo test`。测试用的是替身资源和替身示例，本身不依赖构建产物。下载器的用例连的是测试里现起的假来源（本机的原始 TCP 服务，能掐断线、拖住不应答、回错状态码、发错内容），不联网；对着真实来源完整下一遍（13.3 GB）的用例平时跳过，给出一个剩余空间够的目录才跑：`KXZD_REAL_DOWNLOAD_DIR=/Volumes/外置盘/kxzd cargo test real_sources -- --ignored --nocapture`。
- 启动检查：`node apps/dataset-desktop/scripts/smoke.mjs <可执行文件>` 把构建好的 App 启动三次——带着路径含中文和空格的数据集目录，确认本地数据集优先、本地服务应答、中文路径的文件读得到、带盘符的请求被拒绝；指向一个不是数据集的目录，确认打开的是内置示例，页目、预览、标注、原图读得到，首页带提示条；从本机的假来源下载数据集，下到一半让 App 退出，再启动时自己接着下，下完窗口直接换成下好的数据集。App 只能有一个实例在运行，跑它之前先退出已经开着的。
- 下载清单 `src/downloads.json` 由 `node apps/dataset-desktop/scripts/fetch-downloads.ts` 生成（要联网；GitHub 的附件整包下下来算摘要，不到 1 GB）。发行的附件一变就要重新生成并提交，否则 App 下完核对不过。
- 最低系统版本 macOS 13.3（查看器用到 `DecompressionStream`）。`make app` 默认做 ad-hoc 签名（`codesign --verify` 可通过），本机可直接运行；设置环境变量 `APPLE_SIGNING_IDENTITY` 改用开发者证书。分发给他人的 dmg 还需要 Developer ID 签名与公证。

### Windows 版

Windows 的安装包（NSIS）只能在 Windows 上构建。开发机是 macOS 时走 GitHub Actions：`.github/workflows/app-windows.yml`（手动触发的 `app-windows`）在 `windows-latest` 上装好字体裁剪的 Python 依赖、跑桌面端测试、构建安装包（示例的两张原图由打包脚本从线上全量站取）、做启动检查，把安装包和 `SHA256SUMS` 留作 artifact。手边有 Windows 机器时（Rust 工具链、Visual Studio Build Tools、Node.js、pnpm）也可以直接构建：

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

`app-icon.svg` 是源文件：纸色圆角方块、朱红双边栏、墨色鱼尾。修改后重新生成整套图标：

```sh
rsvg-convert -w 1024 -h 1024 app-icon.svg -o app-icon.png
pnpm --dir apps/dataset-desktop tauri icon app-icon.png
python3 apps/dataset-desktop/scripts/pack-installer-ico.py
```

`tauri icon` 生成的 `icons/icon.ico` 条目是 PNG 压缩的，供 exe 资源嵌入。NSIS 安装器要另用 `icons/icon-installer.ico`（最后一步生成，需要 Pillow）：它的条目一律是未压缩的 BMP，makensis 解析 PNG 条目会显示异常；tauri-bundler 也只有显式配置 `installerIcon` 才给安装器换图标，否则是 NSIS 内置的默认图标。两个 ico 不要互相覆盖。

## 环境变量

从 Finder、Dock 或开始菜单启动均为默认值。

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `KXZD_DATASET_DIR` | 无 | 启动时打开的数据集目录，优先于上次记住的目录；启动参数又优先于它 |
| `KXZD_PORT` | 39312 | 回环服务的首选端口 |
| `KXZD_CONFIG_DIR` | 系统给的应用配置目录 | 把配置目录（记住的目录、下载的记录）和下载的默认位置一并指到别处，联调用 |
| `KXZD_DOWNLOAD_MANIFEST` | 内嵌的清单 | 换一份下载清单（JSON），启动检查用它指向本机的假来源 |
| `RUST_LOG` | `kxzd_dataset_desktop=info` | 日志过滤。设为 `kxzd_dataset_desktop=debug` 可看到窗口发出的每个请求 |

## 工程结构

```text
apps/dataset-desktop/
├── Cargo.toml            # tauri 2、axum、rust-embed、tokio；下载器用 reqwest（native-tls）、zip、sha2
├── build.rs
├── tauri.conf.json       # 窗口在 main.rs 里创建；frontendDist 填回环地址，资源由 rust-embed 单独内嵌
├── package.json          # @tauri-apps/cli；viewer 脚本把查看器构建到 dist-viewer/，sample 脚本把示例打包到 dist-sample/
├── .cargo/config.toml    # target/ 指到仓库的 var/
├── app-icon.svg          # 图标源文件
├── icons/                # 由 tauri icon 生成；icon-installer.ico 由 scripts/pack-installer-ico.py 生成
├── scripts/
│   ├── pack-sample.ts    # 打包内置的两页示例（站点形态，不带查看器）
│   ├── fetch-downloads.ts  # 生成下载清单 src/downloads.json：85 个包的大小、解压后的大小与 SHA-256
│   ├── pack-installer-ico.py  # NSIS 安装器图标：未压缩 BMP 条目的 ico
│   └── smoke.mjs         # 启动检查，macOS 与 Windows 共用
└── src/
    ├── main.rs           # Tauri 装配：窗口、菜单、拖放、单实例、启动参数；启动时接着上次没下完的下载
    ├── server.rs         # 回环服务：路由、选目录、端口候选、页目摘要，没有可用数据集时回退到示例
    ├── site.rs           # 数据集目录的定位、校验与路径安全
    ├── download.rs       # 下载器：清单、进度记录、续传、核对摘要、解包、生成 catalog/，以及测试用的假来源
    ├── settings.rs       # 记住上次打开的目录
    ├── downloads.json    # 下载清单，由 scripts/fetch-downloads.ts 生成
    ├── demo-notice.html  # 打开示例时注入首页的提示条
    └── download-ui.html  # 注入首页的下载面板与进度条
```

## 已知边界

- Linux 未支持。
- Windows 版的界面（窗口、菜单、目录选择框、拖放）只能在 Windows 上人工验证。自动化覆盖到的是服务层用例（`cargo test`，在 Windows 上由 `app-windows` 工作流重跑）和启动检查（`scripts/smoke.mjs`）；macOS 上另有 `cargo check --target x86_64-pc-windows-msvc` 能提前发现只在 Windows 分支里的编译错误。
- 没有托盘、后台任务和自动更新；下载因此只在窗口开着时进行。
- 下载器取包的两处来源（GitHub Release、Hugging Face）在国内网络下能否连上没有验证过，App 里也没有镜像或换源的设置；连不上时面板里会说明原因。
- 数据集与字体的许可以仓库的说明为准。下载器只是把历史 GitHub Release 与 Hugging Face 来源拼成一个可用的数据集目录，不带授权检查；新数据仓库的[字体来源与许可记录](https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/main/fonts)仍需迁移和核验，对外分发安装包前要先确认。
- 目录选择框、拖放和原生菜单只能在 App 里手动验证；自动化覆盖的是服务层（`cargo test`）。
