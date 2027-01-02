# 康熙字典 · 数据集（桌面 App）

启动、目录选择、资源时序和缓存策略见[页面加载流程与时序规范](../../docs/page-load-sequence.md#桌面-app)。

用 Rust 和 Tauri 2 把 [Web 查看器](../dataset-viewer/README.md)做成 macOS 与 Windows 应用。桌面端直接使用 Web 首页、在线预览和勘误界面。已下载数据可离线查看，未下载分集从固定的 ModelScope 数据版本在线读取。

## 架构

做法与 [weimo-douban/app](https://github.com/jiaowenjun/weimo-douban) 的 `app/` 相同：**Tauri 壳 + 内嵌回环静态服务，单进程自足运行**。

```text
桌面 App（单进程）
├─ Tauri 2（系统 WebView 的窗口壳：macOS 用 WKWebView，Windows 用 WebView2；不用 Tauri IPC）
├─ axum 回环静态服务（仅监听 127.0.0.1，固定优先端口 39312–39314）
│   ├─ /、/index.html        与 Web 相同的首页、预览、阅读和勘误页面
│   ├─ /assets/*             内嵌的查看器脚本与样式
│   ├─ /annotations/*        已组装查看器站点的压缩标注；数据仓库标注通过 /data/<集名>/labels/annotations/ 读取
│   ├─ 其余路径               优先读已下载或选择的数据目录，缺失文件按清单从固定线上版本读取
│   └─ /__app/*              Web 勘误 API 的线上代理、数据目录操作与下载接口
└─ 窗口加载 http://127.0.0.1:<端口>/
```

- **前后端同源，共用 Web 查看器。** 桌面窗口直接开回环地址，使用 `apps/dataset-viewer/` 的首页、预览、阅读和勘误代码。
- **查看器是编译期依赖。** `pnpm viewer` 把 `apps/dataset-viewer` 构建到本目录的 `dist-viewer/`，由 rust-embed 编进二进制，不碰查看器自己的 `dist-viewer/`。App 自带查看器，数据集目录里不必装过查看器。
- **本地优先，在线补缺。** 已下载分集、字体、清单和标注从磁盘读取，其余资源按打包内的清单从固定 HTTPS 数据版本读取。没有可用本地数据时，Web 首页和线上阅读仍可用。
- **固定优先端口。** 线框勾选、缩放方式等设置存在 localStorage，按源隔离且端口属于源。端口 39312–39314 依次尝试，全被占才回退随机端口。
- **符号链接原样跟随**，与 Nginx 的 `root`、`python3 -m http.server` 一致，`pnpm build:local` 生成的 `local/` 可以直接打开。请求路径拒绝绝对路径、`..`、空段和反斜杠，另外拒绝带盘符、备用数据流和设备名（`CON`、`NUL` 这类）的段——它们在 Windows 上会指向根目录之外，只能落在数据集根目录之内。
- **分级缓存。** 入口、页目、清单和覆盖表保持 `no-store`。每次打开数据目录都分配新标识，按目录标识和内容摘要验证过的首图可在本机长期复用。固定线上版本的资源按清单校验；标注和字体支持重新验证。翻页先保留旧页，待目标页首图和标注就绪后整体切换。
- **`/__app/*` 的写操作只应答本地页面。** 请求要带 `x-kxzd-app: 1` 头（跨站页面发不出带自定义头的请求），`Host` 还必须是 `127.0.0.1:<端口>`：别的网站把域名解析到回环地址（DNS 重绑定）也过不了这一关，替用户弹不了目录选择框，也开不了下载。
- 桌面端使用独立的数据版本。[内嵌索引](src/modelscope.json)用于线上读取和下载。下载器在用户的数据目录保存已安装版本的文件清单，已下载资源离线可读。
- **勘误集中保存在 Web 服务端。** 桌面端使用与 Web 完全相同的勘误页面和提交界面，回环服务将 `/__app/corrections` 的列表读取和提交代理到 `https://weimo.ink/kxzd-dataset/__app/corrections`。两端读写同一份线上记录，桌面端不再维护本地勘误库。

## 使用

启动时显示与 Web 相同的营销首页。点「开始预览」进入第 312 页，点旁边的「下载数据集」或「文件 › 下载数据集…」打开下载器，安装包不附带单页数据。数据目录和阅读范围与 Web 一致，从第 310 页开始，默认跳过已确认的空白页。

数据集目录统一在下载器页面显示和更改。点击「更改…」选择目录后，路径会记在应用配置目录，下次启动直接使用。阅读、下载和检查更新都使用这个目录。只有下载器中的「更改…」会改写目录配置。启动时仍可把目录作为参数传入，适合联调：`/path/to/康熙字典.app/Contents/MacOS/kxzd-dataset-desktop /path/to/dataset`，Windows 上是 `kxzd-dataset-desktop.exe C:\path\to\dataset`。此类启动参数不会改写已记住的配置。App 已在运行时再次启动只会聚焦既有窗口。

可以打开的数据仓库根目录或已组装查看器站点：

| 目录形态 | 例子 | 表现 |
| --- | --- | --- |
| 数据仓库的根目录 | 通过 `DATASET_DIR` 指向的 `kxzd-ocr-dataset` checkout | 读取 `data/catalog.json` 和各集清单，按清单路径直接读原图和标注 |
| 组装好的站点 | 锁定数据版本生成的 `site/`，离线包解开并装好查看器的 `public/`，`pnpm build` 的 `dist/` | 与线上相同：按百页读 `catalog/`，先出预览再换高清原图，逐页字体可用 |
| 只解开附件的离线目录 | v0.0.1 附件解开、没装查看器 | 显示预览和标注；清单里没有原图路径时停在预览 |

更改后的目录即使暂时不可用也会被记住，页面会说明原因并改用线上资源。外置盘接回后按 ⌘R（Ctrl+R）重新载入。通过启动参数或 `KXZD_DATASET_DIR` 打开的目录不会改写已记住的配置。

常规的窗口应用，关窗即退出。原生菜单保留标准的编辑菜单，正文里的 ⌘C、⌘A 照常可用；另有「显示 › 重新载入」（⌘R、Ctrl+R）。菜单按各平台的惯例组织：macOS 有应用、文件、编辑、显示、窗口五个菜单；Windows 是文件、编辑、显示、帮助，「退出」在文件里，「关于」在帮助里，最小化与关闭交给标题栏。「文件」菜单里「检查应用更新…」与「检查数据集更新…」并列而相互独立（见下文两节）。数据集目录的显示和更改只在下载器页面完成。

记住的目录写在应用配置目录的 `settings.json`：macOS 是 `~/Library/Application Support/ink.weimo.kxzd-dataset/`，Windows 是 `%APPDATA%\ink.weimo.kxzd-dataset\`。

### 识别已有数据

在下载器中点击「更改…」，选择包含 `data/` 或 `fonts/` 的根目录。手动下载、App 下载和 Git 仓库使用相同规则。首次打开或更换目录时自动扫描，结果缓存在应用配置目录，后续启动直接读取。扫描不写数据集目录，也不需要下载记录。已有分集和字体会自动勾选并标记「已下载」。

- 按 `data/catalog.json`、各集的 `manifest.json` 和 `labels/coverage.json` 核对页码、原图和标注是否齐全。覆盖表内未标注的页可缺标注，清单中明确无图的页可缺图。Git 仓库无需包含 ModelScope 发布时生成的 `images/metadata.jsonl`。
- 字体按 `fonts/SHA256SUMS` 校验，未提供摘要时采用已安装或内嵌清单。离线扫描不对全书原图和标注逐个计算摘要，逐文件内容校验在检查更新和安装时执行。
- 阅读时，若数据集没有自带 `fonts.css`，优先加载 `fonts/kxzd-wyd-large.ttf` 和 `fonts/kxzd-wyd-small.ttf`。两份文件尚未配齐时，仍可使用旧版大字和三份分平面小字。本地缺少字体时，查看器按内嵌清单选择能在线补齐的那一套。
- 空目录可直接开始新下载。与数据集无关的非空目录不会被当作下载目录。外置盘断开时保留路径，重新挂载后再打开面板。

### 更新已下载的数据集

1. 点击「检查数据集更新」，或从「文件 › 检查数据集更新…」进入同一面板。App 先读取 ModelScope 发布卡片。若本地 `VERSION` 或已安装版本更高，面板提示「本地版本更新」，不下载远程数据。对于 Git 仓库，还会使用本机 Git 验证同名发布标签是否为 HEAD 的祖先。标签之后已提交且仍存在的 `data/` 或 `fonts/` 差异也算本地领先。仅修改文档或尚未提交的修改不算领先。
2. 其余情况按固定发布提交的文件清单，比对已有分集、总目录和字体的路径、大小、SHA-256。同版本也可检查差异。核对全书时会读取约 15 GiB 的本地文件，请耐心等待。网络不可用时保留本地数据。
3. 确认面板显示的差异后点击「下载更新」。只传输缺失或摘要不同的文件，不加选其他分集。更新可能替换同路径的本地文件，包括 Git 工作区中的修改。更新前请保存需要保留的改动。更新可暂停或重试，暂存文件和断点可复用。

新版文件和检索索引先写入同卷暂存目录。校验完成后才替换，并以 `.kxzd-modelscope.json` 的原子写入作为完成标记。若切换时意外退出，启动后按事务编号恢复旧文件或清理备份。请保留下载目录下的 `.kxzd-*` 文件和目录。

下载与更新在提交记录前都会把清单保存为 `.kxzd-manifest-<完整提交号>.json`，包括与应用内嵌版本相同的清单。旧客户端可能没有保存随应用分发的 v0.0.2、v0.0.5 或 v0.0.6 清单。遇到这些目录时，应用按下载记录中的完整提交号离线读取对应的内嵌清单。打开下载器不会补写数据目录或重新下载。若本地清单损坏、提交号不匹配或无法识别，下载器会保留原文件并报错。

### 应用自身的自动更新

「文件 › 检查应用更新…」和启动约 5 秒后的静默自检检查 App 自身的版本（`src/updater.rs`，tauri-plugin-updater）。它与数据集更新是两套互不相干的机制：应用更新只替换桌面程序和内嵌的查看器资源，不改动用户选择的数据集目录、下载记录和 ModelScope 数据文件。

- 更新清单默认按序回退：Gitee 国内源 `https://gitee.com/jiaowenjun/kxzd-dataset-viewer/raw/app-latest/latest.json`（发布脚本把下载直链改写成 Gitee 附件后推 `app-latest` 孤儿分支）优先，GitHub Release 的 `latest/download/latest.json` 兜底。联调可用 `KXZD_UPDATER_URL` 覆盖为单端点。
- 发现新版本后自动后台下载，minisign 签名校验（`updater.pubkey` 编入二进制；私钥在 `~/.tauri-keys/kxzd-dataset-updater.key`，丢失即无法再推送更新，务必备份）通过后弹窗提示。选择「立即重启更新」后安装并重启；选择「稍后」可继续使用当前版本，本次运行中从菜单检查应用更新可直接安装已下载的更新包。自动检查或下载失败仅记录日志，手动操作失败会弹窗提示。
- 确认安装时，应用在配置目录的 `pending-app-update` 中记录目标版本。重启后，主窗口创建完成且实际运行版本与记录一致时，弹窗提示「更新成功」，显示「已更新到最新版 v0.x.x」。记录只在下次启动时核对一次。首次安装、普通启动和数据集更新不会触发提示。
- macOS 更新下载 `.app.tar.gz` 替换应用，Windows 静默重放 NSIS 安装包（对 `x64-setup.exe` 本体做 minisign 签名）。DMG 只用于首次安装，不进更新清单。

### 在 macOS 上切换到原生版

从过渡版 v0.2.3 开始，Apple Silicon、macOS 27.2 及以上的「文件」菜单提供「升级到 macOS 原生版…」。普通自检和「检查应用更新…」只获取 Tauri 包。Windows 与旧版 macOS 沿用原有更新方式。

1. 将应用放到可写的应用程序目录，确认下载器中的数据集路径。先暂停下载，等数据集更新完成。
2. 点击「升级到 macOS 原生版…」检查专用清单并下载。通过校验后可选「安装并打开」或「稍后」。原生版并排安装为 `KangxiDictionary.app`，保留 Tauri 版、数据集和配置。两端共用文件，请避免同时更新数据集。
   - 1.0.0 使用 ad-hoc 签名，未经 Apple 公证。若 macOS 阻止首次打开，请核实来源并自行决定是否在系统设置的「隐私与安全性」中允许该应用。完成确认后，退出原生版并从 Tauri 菜单重试即可再次传送阅读进度。仅复用校验通过且与本次安装包完全匹配的原生版。
3. 原生版直接使用同一份数据集，恢复上次阅读页和缩放，无需复制或重新下载。已有有效的原目录阅读授权时会自动打开，否则请点「授权并打开原目录…」。如果系统没有定位到原目录，可按 ⇧⌘G 输入提示中的路径。取消授权、目录离线或页面暂不可读时，应用会保留待恢复的进度。
   - 默认只读。首次授权时，如果原生版尚未设置下载目录，可勾选「同时用作下载和更新目录（读写）」。选一次目录即可分别记住阅读和下载授权，不会自动开始下载。
   - 也可以稍后在 ⇧⌘D「数据集管理」选择同一目录。原生版已有的下载目录不会被升级覆盖。
4. 只在线读过书的用户可选「在线继续阅读」。本地缺少目标分集时可选择「联网补缺」。组装后的查看器站点无法直接迁移，请先在 Tauri 下载器选择含 `data/catalog.json` 的数据集目录。

原生版后续应用更新由 Sparkle 管理。参见[专用迁移包与本地验证](../../docs/release-process.md#原生版迁移包)。

### 下载数据集

新目录首次打开面板时检查最新版本，无法联网时可使用内嵌清单。勾选尚未下载的分集后点击「开始下载」，共享字体会自动加入。也可以单独下载字体或全选剩余分集。所有分集齐全后，面板只保留检查更新和更改目录等操作。

内嵌基线数据来自 [jiaowenjun/kxzd-ocr 的固定提交 65cc36e1](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr/commit/65cc36e1dbf1816e6461b45d113baa788dea309f)。全选共 14,540 个文件，约 15.17 GiB。每批按以下顺序处理，最多同时传输三个文件。

1. `fonts/` 包含4 份 TTF、说明和校验表，共 6 个文件，约 132.9 MiB。只下字体时到此结束，查看器保持当前页面。
2. 有正文时下载一份 `data/catalog.json`，随后按书序完整下载每个 `data/<集名>/`，保留原图、标注、清单和元数据的原始路径。酉集第 5781 页上游仅提供标注。
3. 每集通过校验后即可打开。磁盘上的总目录保持原样，查看器为每个分集优先读取本地资源。下载器页面中已选的数据集目录完成下载后，页面会自动刷新并读取本地数据。

桌面默认下载目录为应用数据目录中的 `modelscope/65cc36e1/`。另选目录后，后续下载直接写入选定位置。旧 Python 目录的 `.index.json` 与内嵌索引一致时也可继续作为下载目录使用。文件先写到下载目录的 `<原文件名>.part`，长度和 SHA-256 都正确后再改名。Range 返回正确的 206 时追加，收到完整 200 时只重下该文件。已有成品也会校验。

#### 连接停滞时自动恢复

关闭下载面板后，后台仍逐个监测正在传输的文件。面板会在受影响的文件旁显示等待原因、重试次数和恢复状态。其他文件可以继续下载。

- 等待响应头或读取正文时，连续 30 秒没有收到数据就重新请求该文件。重试前完成本地写入，再按实际的 `.part` 长度续传。
- 如果连接仍零星传来数据，下载器按至少 10 秒的网络读取时间分段测速。一次请求中曾达到 16 KiB/s，随后连续至少 60 秒各段都不超过 3 KiB/s，也会重连。一直稳定在低速的连接可以继续下载。
- 网络中断、HTTP 408、429 和 5xx 会自动重试。每次等待以 1、2、4、8、16 秒为基准，随机增加最多 25%，并遵守服务器的 `Retry-After`。若服务器要求等待超过一天，面板提示稍后重试。
- 同一文件每累计向前推进至少 256 KiB，可重新获得 5 次重试机会。重下同一段不会增加机会。用尽后保留断点并显示失败原因，网络恢复后可点「重试」。手动暂停会停止等待和自动重连。

「暂停下载」保留文件和断点。退出时仍在运行的普通下载会在下次启动时自动恢复，暂停过的任务点「继续下载」即可。选择新的批次会保留已有文件。进度记录在 `.kxzd-modelscope.json`，目录保存在 `settings.json`。旧版 `modelscope-download.json` 仅用于兼容读取。同一个目录同时只允许一个 Rust 下载任务写入。复用旧目录前请先停止 Python 下载器。

#### 独立浏览器入口

完成桌面可执行文件构建后，可直接用它运行下载服务。开发机先核对外置盘，确认卷已挂载且空间充足。

```sh
df -h /Volumes/WD-2T
export WORK=/Volumes/WD-2T/kxzd-workdir/kxzd-dataset-viewer
export TMPDIR="$WORK/tmp" TMP="$WORK/tmp" TEMP="$WORK/tmp"
export KXZD_DOWNLOAD_DIR="$WORK/var/modelscope/65cc36e1"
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

macOS 上需要 Rust 工具链、Xcode 命令行工具，以及查看器要求的 Node.js 24.2+ 和 pnpm。再按仓库首页设置 `DATASET_DIR` 和指向移动工作卷的 `DATASET_GENERATED_DIR`，然后运行：

```sh
export DATASET_DIR=/path/to/kxzd-ocr-dataset
export CARGO_TARGET_DIR="$KXZD_WORK/var/dataset-desktop-target"
pnpm --dir apps/dataset-viewer install --frozen-lockfile
pnpm --dir apps/dataset-desktop install --frozen-lockfile
make app-dev   # 构建共享查看器，再编译并运行开发版
make app       # 构建共享查看器，再产出 .app 与 .dmg
```

- 原始产物在 `var/dataset-desktop-target/release/bundle/`：`macos/康熙字典.app` 与 `dmg/康熙字典_<版本>_aarch64.dmg`。对外发布时只保留 macOS Apple Silicon DMG，并统一命名为 `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`。不发布 App ZIP。`.cargo/config.toml` 把 `target/` 指到仓库的 `var/`，按[磁盘使用规范](../../docs/repository-boundary.md#磁盘和生成文件)落在外置工作卷。
- `bundle.createUpdaterArtifacts` 已开启：打包（含 `make app`）需要 `TAURI_SIGNING_PRIVATE_KEY`（如 `~/.tauri-keys/kxzd-dataset-updater.key`）对更新产物做 minisign 签名，`macos/` 下会多出 `康熙字典.app.tar.gz` 与 `.sig`（应用内更新包）。正式发布走 `scripts/release.sh`。
- 改了查看器源码要重新 `make app` 或 `make app-dev`；日常前端开发仍走 `make dev`，在浏览器里看。
- `make app` 构建的是当时工作副本里的查看器，包括尚未提交的改动。
- 测试用 `pnpm --dir apps/dataset-desktop test`。Rust 测试用本地 HTTP 服务模拟断线、无响应、持续低速、限流、暂停、Range 应答、错误长度、摘要损坏与重复下载。
- 启动检查：`node apps/dataset-desktop/scripts/smoke.mjs <可执行文件>` 验证 Web 首页、在线资源、本地优先读取、下载续传，以及未下载分集继续在线读取。App 只能有一个实例在运行，跑它之前先退出已经开着的。
- 发布兼容格式的新数据时，在 ModelScope 的 `jiaowenjun/kxzd-ocr` 完成 `data/` 和 `fonts/` 发布，在同一提交或最后一次提交更新根目录 `README.md`。保留独立一行以 `数据版本 [v0.0.3](https://github.com/jiaowenjun/kxzd-ocr-dataset/tree/v0.0.3)` 开头，两处版本号同步递增。App 只在检查时查询 master 上该文件的最后提交，以此固定卡片、文件树和下载地址，忽略尚未更新版本的中间提交。校验脚本可运行 `cargo test --locked official_release -- --ignored --nocapture`。无需修改 App 版本、重新打包或替换内嵌清单。
- `node apps/dataset-desktop/scripts/index-modelscope.mjs <40位提交号> <v主.次.补丁>` 仅用于重建兼容基线。脚本会在替换上述旧基线前将原始 JSON 压缩到 [src/download/legacy](src/download/legacy)，需要与基线一同提交。目录中的 v0.0.2 和 v0.0.5 清单分别来自本仓库 `eeb93f1` 和 `73b1553` 中的 `src/modelscope.json`。运行 `cargo test --locked old_bundled_revisions` 检查历版文件路径、大小和摘要。Web 构建仍按 `dataset.lock.json` 固定输入。
- 最低系统版本 macOS 13.3（查看器用到 `DecompressionStream`）。`make app` 默认做 ad-hoc 签名（`codesign --verify` 可通过），本机可直接运行；设置环境变量 `APPLE_SIGNING_IDENTITY` 改用开发者证书。分发给他人的 dmg 还需要 Developer ID 签名与公证。

### Windows 版

Windows 的安装包（NSIS）只能在 Windows 上构建。开发机是 macOS 时走 GitHub Actions：`.github/workflows/app-windows.yml`（手动触发的 `app-windows`）在 `windows-latest` 上装好字体裁剪的 Python 依赖、跑桌面端测试、构建安装包（用 `TAURI_SIGNING_PRIVATE_KEY` Secret 顺带产出更新签名 `.exe.sig`）、做启动检查，把安装包、签名和 `version.txt` 留作 artifact。手边有 Windows 机器时（Rust 工具链、Visual Studio Build Tools、Node.js、pnpm）也可以直接构建：

```sh
make app-windows   # 等于 pnpm --dir apps/dataset-desktop tauri build --bundles nsis
```

- 原始产物是 `var/dataset-desktop-target/release/bundle/nsis/康熙字典_<版本>_x64-setup.exe`。发布包统一命名为 `kxzd-dataset-viewer_<版本>_x64-setup.exe`：64 位，装给当前用户，不需要管理员；安装界面随系统语言显示简体中文或英文。
- 运行依赖 WebView2：Windows 11 和保持更新的 Windows 10 自带；缺少时安装包联网下载安装。
- 没有代码签名，别人首次运行时 SmartScreen 会提示「Windows 已保护你的电脑」，点「更多信息 › 仍要运行」。
- 只做 x64，没有 ARM64 和 MSI。Windows 自动更新重放 NSIS 安装包本体（minisign 更新签名，非 Authenticode 代码签名），SmartScreen 提示不变。

### 发布附件

发布脚本 [`scripts/release.sh`](scripts/release.sh) 汇总并上传以下文件（前两类用于首次安装，其余供自动更新与校验）：

- `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`
- `kxzd-dataset-viewer_<版本>_x64-setup.exe`
- `kxzd-dataset-viewer.app.tar.gz` 与 `.sig`（macOS 更新包及其 minisign 签名）
- `kxzd-dataset-viewer_<版本>_x64-setup.exe.sig`（Windows 更新签名）
- `latest.json`（updater 清单：版本、发布时间与按平台 `darwin-aarch64`/`windows-x86_64` 的下载直链和签名）
- `SHA256SUMS`

脚本同时把附件同步到 Gitee 发行版，并把下载直链改写成 Gitee 后以孤儿提交强推 `app-latest` 分支——它是 Gitee 端更新清单的数据源。用法和前置条件见脚本头部注释，完整发布流程见[发布流程](../../docs/release-process.md)。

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
| `KXZD_UPDATER_URL` | 无 | 覆盖应用更新清单端点（单端点，联调用；release 构建仅接受 https） |
| `KXZD_NATIVE_UPDATER_URL` | 无 | 仅覆盖用户主动选择的 macOS 原生迁移清单（HTTPS），不影响普通应用更新 |
| `RUST_LOG` | `kxzd_dataset_desktop=info` | 日志过滤。设为 `kxzd_dataset_desktop=debug` 可看到窗口发出的每个请求 |

## 工程结构

```text
apps/dataset-desktop/
├── Cargo.toml            # tauri 2、axum、rust-embed、tokio；下载器用 reqwest（native-tls）、sha2；应用更新用 tauri-plugin-updater
├── build.rs
├── tauri.conf.json       # 窗口在 main.rs 里创建；frontendDist 填回环地址，资源由 rust-embed 单独内嵌；updater 公钥与更新产物开关
├── updater.pubkey        # 更新 minisign 公钥（编译期内嵌，与 tauri.conf.json 一致）
├── package.json          # @tauri-apps/cli；viewer 脚本把共享查看器构建到 dist-viewer/
├── .cargo/config.toml    # target/ 指到仓库的 var/
├── app-icon.svg          # 图标源文件
├── icons/                # 桌面与安装器图标
├── scripts/
│   ├── index-modelscope.mjs  # 从固定提交生成文件索引
│   ├── generate-icons.py     # 从 app-icon.svg 生成桌面和网页图标
│   ├── pack-installer-ico.py # NSIS 安装器图标：未压缩 BMP 条目的 ico
│   ├── release.sh            # 发布：构建签名 → 拉取 Windows CI 产物 → latest.json → gh release → Gitee 镜像与 app-latest
│   └── smoke.mjs         # 启动检查，macOS 与 Windows 共用
└── src/
    ├── main.rs           # Tauri 装配：窗口、菜单、单实例、启动参数；启动时接着上次没下完的下载
    ├── updater.rs        # 应用自动更新：端点回退、后台下载校验、确认安装与重启（与数据集更新分离）
    ├── server.rs         # 回环服务：路由、选目录、端口候选、页目摘要和线上资源回退
    ├── site.rs           # 数据集目录的定位、校验与路径安全
    ├── download.rs       # 分批下载、进度记录与恢复
    ├── download/         # 解析索引、文件传输、校验与测试
    ├── settings.rs       # 记住上次打开的目录
    ├── modelscope.json   # 上游原始路径、大小、SHA-256
    └── download-ui.html  # 注入首页的下载面板与进度条
```

## 已知边界

- Linux 未支持。
- Windows 版的界面（窗口、菜单、目录选择框）只能在 Windows 上人工验证。自动化覆盖到的是服务层用例（`cargo test`，在 Windows 上由 `app-windows` 工作流重跑）和启动检查（`scripts/smoke.mjs`）；macOS 上另有 `cargo check --target x86_64-pc-windows-msvc` 能提前发现只在 Windows 分支里的编译错误。
- 桌面窗口关闭时应用退出。独立下载服务可在关闭浏览器后继续运行。
- 数据集和字体的使用与分发遵循[上游许可说明](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr)。
- 目录选择框和原生菜单只能在 App 里手动验证；自动化覆盖的是服务层（`cargo test`）。
