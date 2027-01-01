# 康熙字典 · macOS 原生客户端

**第 15 步六个阶段已实现，待 Xcode 构建、完整测试和实机验收。** 先用 ⌘O 验证离线阅读，再按 ⇧⌘D 选择测试目录。参见[下载更新勘误与阅读链接验收清单](#下载更新勘误与阅读链接验收清单)。应用更新还需原生发布源与公钥。随后复测[全文检索](#全文检索验收清单)、[选区](#选区验收清单)、[深色阅读](#深色阅读)、[阅读模式](#阅读模式验收清单)、[图层](#线框验收清单)、[缩放](#缩放与恢复验收清单)和[翻页](#实机验收清单)。

本目录是从 Xcode 的 macOS App 模板开始搭建的 **KangxiDictionary**。用 SwiftUI 实现原生窗口、菜单和阅读界面，交互参考 macOS 的 Liquid Glass 风格与 Apple 人机交互规范。阅读功能对标 [Tauri 桌面端](../dataset-desktop/README.md)，首页 iframe 不在计划内。[KangxiReader](../dataset-macos/README.md) 是另一套可参考的实现，两套工程独立构建。

## 在另一台 Mac 上继续

### 1. 同步代码并打开工程

先在原 Mac 的 Viewer 仓库根目录执行 `git log -1 --oneline -- apps/macos-native`，记下客户端最近一次提交。确认提交已推送至 `origin/main` 后，在另一台 Mac 的 Viewer 仓库根目录检查 `git status --short --branch`。工作区干净时执行下列命令，核对两台机器的客户端提交。离线换机可用包含这次提交的 Git bundle 传递代码。

```sh
git switch main
git pull --ff-only origin main
git log -1 --oneline -- apps/macos-native
open apps/macos-native/KangxiDictionary/KangxiDictionary.xcodeproj
```

使用 Xcode 27.3 和 macOS 27.3 SDK，最低部署目标为 **macOS 27.2**。应用、单元测试和 UI 测试均继承工程级设置，Debug 和 Release 一致。选中 `KangxiDictionary` 和 `My Mac`。如遇签名错误，在目标的 Signing & Capabilities 中选择本机可用的团队。保留 App Sandbox 的 User Selected File 读写权限、Outgoing Connections 和应用作用域书签权限。首次构建需要解析 Sparkle 包。按[磁盘和生成文件规范](../../docs/repository-boundary.md#磁盘和生成文件)确认外置工作卷、剩余空间和 Xcode 的 Derived Data 位置后再构建。

### 2. 打开本地数据集

原图和标注需要单独准备。挂载存放 [kxzd-ocr-dataset](https://github.com/jiaowenjun/kxzd-ocr-dataset) 的移动盘，或使用另一份本地副本。版本参见 [dataset.lock.json](../../dataset.lock.json)。若沿用原工作盘，根目录为 `/Volumes/GujiOCR-Work/kxzd-ocr-dataset/repo`。换盘后检查符号链接和下列文件是否可读。

也可直接选择 Tauri 下载器使用的目录。当前换机时核对的是 `~/Library/Application Support/ink.weimo.kxzd-dataset/modelscope/65d464d8`，已安装 v0.0.8 的「子集」和「補遺」。其他机器以下载器显示的实际目录为准。⌘O 只读打开，不自动下载。写入前请在 ⇧⌘D 下载管理器中单独选择目录。没有本地数据时也可在空白窗口点击「在线阅读」。

在 Xcode 按 ⌘R，首次运行、从旧版升级或换机后按 ⌘O 或点击右上角的文件夹按钮，选择**包含 `data/catalog.json` 的根目录**。可在文件选择器按 ⇧⌘G 输入路径。旧版只保存了目录路径的摘要和阅读进度，需要重新授权一次。之后每次启动时，首个窗口自动打开上次成功选择的数据集并恢复阅读进度。⌘N 新窗口保留独立的选择入口。无需启动 Web 服务。

应用将[只读安全作用域书签](https://developer.apple.com/documentation/security/accessing-files-from-the-macos-app-sandbox#Persist-file-access-with-security-scoped-URL-bookmarks)保存在本机 `UserDefaults`，与阅读进度分开存储。保留应用目标的 [app-scope 权限](https://developer.apple.com/documentation/professional-video-applications/enabling-security-scoped-bookmark-and-url-access)。下载管理器另存读写书签，两种授权互不覆盖。启动时在后台解析书签并重新校验清单，不自动挂载磁盘。书签过期但仍能解析时会尝试更新。磁盘离线或目录不可读时保留记录，可接回后点「重试」，或用 ⌘O 重新授权。选择错误或取消选择不会覆盖已记住的目录。

以下目录结构以子集第 310 页为例。

```text
数据集根目录/
├── fonts/
│   ├── SHA256SUMS
│   ├── kxzd-wyd-large.ttf
│   └── kxzd-wyd-small.ttf
└── data/
    ├── catalog.json
    └── 子集/
        ├── manifest.json
        ├── images/01_0005_L.jpg
        └── labels/
            ├── coverage.json
            └── annotations/kwyd-00310.json
```

### 3. 复跑单元测试

在 Xcode 按 ⌘U 即可运行测试。单元测试目标共 177 个测试，包含[下载清单与重试](KangxiDictionary/KangxiDictionaryTests/DownloadTests.swift)、[下载事务、续传与在线缓存](KangxiDictionary/KangxiDictionaryTests/DatasetTransactionTests.swift)、[阅读链接与应用更新](KangxiDictionary/KangxiDictionaryTests/ReaderLinkTests.swift)、[分集索引与全文检索](KangxiDictionary/KangxiDictionaryTests/BookSearchTests.swift)、[读序选字、定位与勘误](KangxiDictionary/KangxiDictionaryTests/ReaderSelectionTests.swift)、[复制规则](KangxiDictionary/KangxiDictionaryTests/SelectionTextTests.swift)、[复刻、纯文本及对照](KangxiDictionary/KangxiDictionaryTests/ReaderTests.swift)、[标注图层与坐标映射](KangxiDictionary/KangxiDictionaryTests/AnnotationTests.swift)、[目录授权与恢复](KangxiDictionary/KangxiDictionaryTests/DatasetSourceTests.swift)、[目录、原图和布局](KangxiDictionary/KangxiDictionaryTests/KangxiDictionaryTests.swift)、[翻页、跳页和悬浮控件](KangxiDictionary/KangxiDictionaryTests/ReadingPositionTests.swift)以及[缩放、版框与恢复](KangxiDictionary/KangxiDictionaryTests/ScanViewportTests.swift)，无需安装真实数据集。若只想运行单元测试，可在 Viewer 仓库根目录使用下列命令。它只为当前命令指定完整的 Xcode，适用于默认开发工具仍指向 Command Line Tools 的机器。

以下路径遵循仓库的外置工作卷规范。先运行 `df -h /Volumes/WD-2T/kxzd-workdir/kxzd-dataset-viewer/{tmp,var}`，确认两个目录均位于已挂载的外置卷。如果换了卷名，请同步调整检查路径和 `work`。

```sh
(
  set -e
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
  work=/Volumes/WD-2T/kxzd-workdir/kxzd-dataset-viewer
  df -h "$work/tmp" "$work/var"
  export TMPDIR="$work/tmp" TMP="$work/tmp" TEMP="$work/tmp"
  xcodebuild -version
  xcodebuild -project apps/macos-native/KangxiDictionary/KangxiDictionary.xcodeproj \
    -scheme KangxiDictionary -configuration Debug -destination 'platform=macOS' \
    -derivedDataPath "$work/var/KangxiDictionary-DerivedData" \
    -only-testing:KangxiDictionaryTests test
)
```

## 当前进度与换机验收

**第 15 步的检查记录**　Xcode 27.3 工具链以 macOS 27.2 为目标，应用及合并测试源码通过 Swift 类型检查，Sparkle 部分使用 2.11.2 的实际头文件。新增 58 个单元测试。Swift 解释器运行 95 组内存检查，其中 43 组为本步新增，均通过。另用模拟响应验证 206 数据回调。读取远端发布卡片和内置 v0.0.8 清单，核对 14,539 个条目并解码三份旧版清单。只读校验本机「子集」「補遺」及配套资源共 1,938 个文件，无需替换。内存重建两集的正文和鱼尾索引，与桌面端四份索引逐项一致。离屏检查下载窗口和第 316 页勘误预览。未修改现有数据集、公开提交勘误或安装应用更新。以上不代替 ⌘U、签名构建及真实写盘测试。

**第 15 步编译修复**　Xcode 27.3 在为 `CorrectionService.NoRedirect` 的异步重定向委托生成 Objective-C 桥接代码时崩溃。同批次的 `CorrectionService.dia` 和 `DownloadManifest.dia` 因此未生成。改用 `completionHandler(nil)` 拒绝重定向。复用失败构建的 Debug 参数和预编译依赖，在内存中重跑原三文件批次，再逐一编译 52 个应用源文件和 1 个生成文件，均成功生成 arm64 目标代码。离线模拟 GET、POST 的 301、302、303、307、308 重定向，10 组均仅回调一次并拒绝跳转。完整链接、签名、运行与 ⌘U 仍待 Xcode 验收。

**勘误裁片高亮**　按桌面版的单列与跨列规则调整勘误预览。新增 4 个测试，覆盖单列和合字边界、同起点的大小字、书名框开口及深浅色像素。应用的 53 个编译单元均生成 arm64 目标代码，Swift 解释器运行 99 组内存检查均通过。使用本机第 312 页离屏检查单列选文和跨列标记，在独立的透明测试窗口模拟点击原图与复刻图的「韻」，两侧均命中同一字格。未向服务器提交勘误。完整构建、键盘操作及界面体验待实机验收。

**勘误位置竖排**　应用与合并测试源码通过类型检查，改动的两个 Swift 文件均生成 arm64 目标代码。新增位置字段顺序和缺项测试，100 组内存检查通过。用第 400 页在深浅色模式下离屏检查竖排位置和对比图，完整构建与实机验收待完成。

**第 14 步的检查记录**　Xcode 27.3 工具链以 macOS 27.2 为目标，应用和合并测试源码的 Swift 类型检查通过。新增 13 个测试，用 Swift 解释器在内存中执行了 52 组断言，其中含 12 组新增断言。需要写入临时目录的缓存替换与损坏恢复测试留待 ⌘U。离屏验证了输入法、键盘导航、清除按钮、右键选文、多处高亮切换、原图缩放平移后的高亮像素和工具栏避让。未在 Xcode 构建或运行完整测试。

本机 748 个可读页共 195,965 个去空白后的 Unicode 码点。使用桌面端索引和逐页标注重建的索引对照 12 组查询，总数、列出页码、标题与摘要一致。另按 Tauri 结果核对 9 组查询的计数和起始页，检查 433 条结果在 157 个不同页面的选文与两种纸面映射。实机复核用例见[全文检索验收清单](#全文检索验收清单)。

**第 13 步的检查记录**　使用 Xcode 27.3 工具链，以 macOS 27.2 为目标，应用及合并测试源码的 Swift 类型检查通过。用 Swift 解释器在内存中执行了 20 组新增测试断言，在未显示的 AppKit 窗口中核对了图像拖选与平移、原生文本选区通知、反向扩选及右键菜单项。另复测了第 11、12 步图层、正文、翻页、17,952 种原图布局和 22,440 种双栏布局。对本机 748 页的核对结果见[第 13 步](#第-13-步-读序选字复制与定位)。未通过 Xcode 运行完整测试目标，也未改写系统剪贴板。

**选区配色复核**　应用和合并测试源码的类型检查通过。用 Swift 解释器复核了 23 组选区断言，含 3 组新增样式测试。离屏核对了复刻合字的底色与字色，并在隐藏的 AppKit 窗口确认纯文本选区失焦后保持黄底、取消选区后恢复原色。完整 Xcode 测试和实机外观仍待验收。

**深色外观复核**　应用和合并测试源码的类型检查通过。用 Swift 解释器复核了 36 组阅读、选区和定位断言。使用本机配套字体离屏绘制子集和補遺的 11 页，逐页核对深色纸墨与选区颜色，切回浅色后图像与切换前逐像素一致。在隐藏的窗口中核对纯文本面板、聚焦边框和光标，在第 316 页验证切换外观后选区和滚动位置保持不变。完整 Xcode 测试及实机外观仍待验收。

**第 12 步的检查记录**　使用 Xcode 27.3 工具链，以 macOS 27.2 为目标，应用及合并测试源码的类型检查通过。用 Swift 解释器在内存中执行了新增的 13 组断言，复测了图层、翻页、缩放和 17,952 种原图布局。偏好存储使用内存替身。另用本机两包数据核对了 748 页正文和字格、22,440 种双栏布局，并抽查 16 页的原图解码和复刻页离屏绘制。详见[第 12 步](#第-12-步-复刻排版纯文本与对照阅读)。这些检查未运行签名应用或 Xcode 测试目标。

**第 11 步的检查记录**　应用源码和合并测试源码的 Swift 类型检查均通过。用 Swift 解释器在内存中复核了 11 组新增断言，偏好存储使用内存替身。另复测了翻页请求、悬浮控件、缩放和 17,952 种布局。对本机两个分集的 748 页逐页解析，七层共 250,219 个标注，各层数量与按桌面端规则独立统计的结果一致。抽查 16 页的原图及标注并行加载，模拟缺标注和错页时均能保留原图。以上未覆盖实际窗口绘制、悬停手感或完整的 Xcode 测试。

**目录恢复和缩放菜单**　应用及合并测试源码的 Swift 类型检查通过。用 Swift 解释器在同一进程中创建并解析本机数据集的只读书签，重开后核对了 748 个可读页的页序、进度键和第 313 页原图、版框。错误目录和损坏书签均被拒绝。另用内存中的偏好设置复核书签刷新与多窗口更新，复测缩放档位、比例显示和下文的 17,952 次布局计算。以上检查未覆盖签名应用跨进程授权和系统工具栏的实际渲染。

**独立翻页按钮**　应用源码和合并测试源码的 Swift 类型检查通过。用 Swift 解释器在内存中复核了 9 组翻页控件断言，覆盖两侧按钮尺寸、跨间隙移动、连续翻页时的禁用状态、显隐延迟及焦点保持。另复测了下文的 17,952 种原图布局。玻璃融合、按压反馈和实际点击范围仍需实机验证。

**第 10 步的检查记录**　应用源码和合并测试源码的 Swift 类型检查均通过。使用 Swift 解释器在内存中复核了本步新增的 16 组断言，其中 5 组覆盖全屏版框、普通窗口预留和其他缩放模式。已从本机数据集抽查第 310、312、313、328、330、776、7390、7495、7536、7731 页，均完成原图校验、解码和版框读取。完整的 Xcode 测试和全屏交互仍待验收。

**第 8 步的检查记录**　本机系统为 macOS 27.2，Xcode 和 SDK 为 27.3。移动翻页控件前，Xcode 已成功构建最低系统版本为 27.2 的应用。加入胶囊自动收缩后，分别对应用源码、合并了单元测试的应用源码做了 Swift 类型检查，两次均通过。检查复用了本机为 27.3 预编译的 Clang 模块。另用 Swift 解释器在内存中复核了 6 组断言，覆盖两种窗口模式的显隐与延迟、模式切换、焦点和辅助功能、鼠标感应范围，均通过。

**待验收**　检查时外置工作盘未接入，尚未在 Xcode 中构建新版、运行完整测试或验收界面。工作卷就绪后，在本机选择 `KangxiDictionary` 和 `My Mac`，按 ⌘R 重新构建并验收第 15 步的各项功能，再复测全文检索、结果导航、多处高亮、深浅色切换、选字、复制、定位、阅读模式、线框、目录恢复、缩放菜单和悬浮控件，按 ⌘U 运行测试。

**加入翻页控件前的记录**　原开发机已确认第 6 步的三级目录，核对了第 7 步中 290 个目录项对应的 276 张起始页原图路径，并抽查 8 张原图的摘要和尺寸。当时 Xcode 27.3 构建和原有 8 个单元测试通过，其中 3 个覆盖阅读区布局。

下表是原开发机第 310 页的实测基线。移到阅读区底部后，重点核对胶囊显隐前后的原图高度和位置。

| 窗口或屏幕大小 | 检查结果 |
| --- | --- |
| 1100 × 710 pt | 原图高度从 634 pt 增至 702 pt，上下各留 4 pt。 |
| 850 × 940、760 × 910 pt | 侧边栏展开时，原图避开右上角文件夹按钮。 |
| 780 × 960 pt | 收起侧边栏后，原图避开左上角系统按钮。 |
| 1920 × 1080 pt 全屏 | 已验证进入与退出全屏。侧边栏收起时，原图高 1072 pt。 |

用完整的 v0.0.8 数据检查以下行为。若只安装了部分分集，数量和首个可读页会随之变化。原生下载器生成兼容桌面版的目录索引。当前原生侧栏打开时仍按标注整理目录。移动硬盘上可能需要等待，已显示的分集可以先选，程序会优先整理选中的分集。

- [ ] 首次打开数据集后显示第 310 页。已有记录时恢复上次阅读页。后台整理目录时，进度占用侧边栏底部的独立区域。完成后应有 13 个分集包、6,774 个可读页。
- [ ] 展开「子集 → 子集上」，依次选择「一部」「丨部」「亠部」，原图和侧边栏底部的页码应同步切换到第 312、330、374 页。快速切换后只显示最后选中的页。
- [ ] 筛选「人部」，应能看到上级路径「子集 → 子集中」。清空筛选后恢复原来的展开状态。目录名筛选与 ⇧⌘F 正文检索互不影响。
- [ ] 选择「備考總目」应显示第 7536 页。它和「補遺」共用一个分集包，因此 13 个包会生成 14 个顶层目录，共 62 卷、214 个部首。
- [ ] 拖动窗口边缘，确认扫描图等比完整显示。缺图时应有说明，读取失败时可重试。用 ⌘O 选错目录时，保留上次成功打开的数据集。
- [ ] 收起、展开侧边栏并缩窄窗口，检查顶部按钮是否避开书页。进入全屏，工具栏应自动隐藏，指针移到屏幕顶部时重新显示。
- [ ] 在新 Mac 上确认 177 个单元测试全部通过。UI 测试仍是模板，窗口交互需手动检查。

### 目录恢复验收清单

- [ ] 用 ⌘O 成功打开目录后按 ⌘Q 退出。重新运行，首个窗口应自动显示原图并整理目录，无需再次选择。用 ⌘N 新建窗口时，原窗口不受影响。
- [ ] 取消选择或误选根目录下的 `data` 文件夹，退出重开后仍应打开原目录。成功选择另一份数据集后重启，应改为打开新目录。
- [ ] 使用外置盘数据集时，退出后先在 Finder 中推出磁盘。启动应用应看到「重试」和「选择文件夹…」。接回磁盘后重试，应能继续阅读。若授权失效，重新选择目录后再次退出重开。

## 分步实现计划

下一步先完成第 15 步实机验收，记录 Xcode 测试、授权、续传、目录切换、勘误和链接定位结果。随后进入第 16 步，验证辅助功能、离线与大数据量表现、签名公证、更新源和分发。

| 步骤 | 状态 | 目标 |
| --- | --- | --- |
| 1–2 | 已完成 | 创建 SwiftUI macOS App 工程，在 My Mac 运行模板窗口。 |
| 3–4 | 已完成 | 用 `NavigationSplitView` 搭建侧边栏和阅读区，完成分集选择及筛选。 |
| 5 | 手动打开已完成，自动恢复待验收 | 用系统文件夹选择器和 ⌘O 打开数据集，启动时自动恢复上次成功选择的目录。 |
| 6 | 已完成 | 读取各集清单和覆盖表，从鱼尾栏提取卷名与部首，后台逐集构建可筛选的目录树。 |
| 7 | 已实现，待验收 | 按起始页定位原图，校验 SHA-256 和尺寸，后台解码，处理快速切换、缺图和重试。 |
| 8 | 已实现，待验收 | 独立维护当前页，实现前后翻页、页码输入、快捷键和目录联动。普通窗口自动收起两侧的圆形按钮，全屏自动隐藏整组控件。 |
| 9 | 已实现，待复测 | 透明工具栏、原生悬浮按钮、全屏自动隐藏和扫描图避让。 |
| 10 | 已实现，待验收 | 支持顶部缩放比例菜单、手势缩放、平移、适合整页与版框、实际尺寸，打开同一目录时恢复阅读位置和显示设置。 |
| 11 | 已实现，待验收 | 七个标注图层随原图缩放和平移，支持总开关、分组勾选、悬停预览和记忆勾选项。 |
| 12 | 已实现，待验收 | 加载配套字体，支持复刻排版、纯文本、两种左右对照、联动缩放平移、共用七层标注和阅读偏好恢复。 |
| 13 | 已实现，待验收 | 按读序选字、跨列拖选、两种复制及选区定位。原图、复刻排版、纯文本联动，连续高亮选区内部的空格。 |
| 14 | 已实现，待验收 | 按分集加载和缓存正文，支持跨列跨页检索、原生搜索浮层、结果定位与导航、三种视图多处高亮和右键搜索。 |
| 15 | 已实现，待验收与发布配置 | 数据目录授权、原生下载和续传、在线补缺、差量更新与回滚、Sparkle 2、勘误和阅读链接。 |
| 16 | 计划 | 完成键盘与辅助功能、深浅色、离线和大数据集回归，验证签名、打包及分发。 |

## 第 8 步 翻页与跳页

阅读区底部居中显示可编辑的原书页码。展开后，左侧圆形按钮打开下一页，右侧圆形按钮打开上一页。两个按钮有各自的按压反馈和禁用状态。右上角保留「打开数据集」。点击扫描图可让阅读区获得键盘焦点。翻页方向与[桌面端](../dataset-viewer/src/page-turn.ts)一致。

| 窗口模式 | 鼠标移入 | 鼠标移出 |
| --- | --- | --- |
| 普通窗口 | 移到页码或左右按钮所在位置，两个按钮从页码胶囊向两侧分离 | 300 毫秒后按钮融回中央，只保留可编辑的页码胶囊 |
| 全屏 | 移入阅读区底部 72 pt 内任意位置，直接显示两个按钮和页码胶囊 | 500 毫秒后整组淡出 |

在延迟期间移回鼠标会取消收起。任一翻页按钮或页码框有焦点、跳页错误提示打开或 VoiceOver 启用时，两个模式都保持展开。键盘翻页不会改变控件显隐状态。

| 操作 | 预期行为 |
| --- | --- |
| 左箭头按钮、纸面焦点下的 ← 或 Page Down | 打开下一可读页 |
| 右箭头按钮、纸面焦点下的 → 或 Page Up | 打开上一可读页 |
| 编辑页码后按 Return | 按原书页码跳转。无效、空白或未安装的页码会提示原因，保持原页 |
| 编辑时按 Esc 或移开焦点 | 放弃未提交的输入 |
| 点击目录项 | 打开该项起始页。目录行尾始终显示起始页，侧边栏底部显示实际阅读页 |

每个窗口独立维护 `ReadingPosition`。从已安装的分集清单一次性建立页码索引，排除 310 以前和覆盖表中标为 `blank` 的页。缺图页仍可停留和继续翻阅。

连续翻页从最新目标页累进，加载期间保留旧图。读取超过 500 毫秒时，侧边栏底部会提示正在读取的目标页。只有当前请求可以同时更新原图、页码和目录。后台补齐目录时根据显示页重新推导路径，不会跳回起始页。

### 实机验收清单

本机两包数据共 748 个可读页，子集 421 页，補遺 327 页。已核对总目录和两个分集清单的摘要、页序、关键页鱼尾题名及抽样原图摘要。以下各项仍需在应用内验证。

- [ ] 310 禁用上一页，7731 禁用下一页。只安装其他分集时按实际首末页禁用。
- [ ] 312 ↔ 313 保持「一部」。在 313 再点「一部」回到 312。328 ↔ 330 跳过 329，并在「一部」和「丨部」之间切换。
- [ ] 383 ↔ 398 跨到「子集中」卷首，7521 ↔ 7536 从「亥集補遺」切到「備考總目」。
- [ ] 已安装丑集时 776 ↔ 792。当前两包数据应为 776 ↔ 7390，直接输入 792 应提示该页不可读。
- [ ] 输入空串、非数字、329 和越界页码，查看提示。试用 Return、Esc 和四个翻页键。焦点在页码框、目录筛选框或侧边栏时，保留各自按键行为。
- [ ] 整理目录时跳到 313，等待目录补齐。连续翻页后立即反向，检查旧结果不会覆盖新页。用 ⌘N 打开第二个窗口，分别跳页，确认互不影响。
- [ ] 普通窗口默认只显示页码胶囊。鼠标移入时两个圆形按钮向两侧分离，停稳后有清晰间隔，页码位置不变。缓慢移过两侧间隙时保持展开。移开约 300 毫秒后按钮融回中央，期间移回不应闪动。
- [ ] 在第 312 页分别按住、松开左右按钮，确认只有按下的按钮出现反馈。连续点击后反向翻页，确认每次点击只翻一页。第 310 页的右侧按钮和第 7731 页的左侧按钮应禁用，另一侧仍可操作。点击两段间隙不翻页。
- [ ] 直接点击紧凑态的页码，输入时移开鼠标，确认焦点、光标和草稿保留。尝试无效页码、Return 和 Esc。回到阅读区用键盘翻页，紧凑态只更新页码。
- [ ] 展开、收起或拖宽侧边栏，确认控件及鼠标感应区随阅读区居中，原图不随按钮显隐而移位。复测上表尺寸，并在 760 × 500 pt 小窗口中打开第 7495 页，查看控件边缘、阴影与底部版框的间隔。
- [ ] 进入全屏后，鼠标靠近顶部只唤出系统工具栏，靠近阅读区底部任意位置同时唤出两侧按钮与页码胶囊。移开约半秒后整组淡出，期间移回则保持显示。退出全屏后，鼠标远离控件时只显示页码。
- [ ] 全屏编辑页码时移开鼠标，确认输入框仍可用。试用错误提示、Return 和 Esc。胶囊隐藏时快捷键仍可翻页，点击底部空白处能让阅读区获得焦点。
- [ ] 已经全屏时用 ⌘O 打开数据集，确认不会闪现紧凑态，底部唤出正常。并排打开两个窗口，只让一个全屏，检查另一个窗口仍可独立展开、收缩。
- [ ] 开启「减弱动态效果」后，确认控件直接切换状态。启用 VoiceOver，确认两个模式下均能访问页码和翻页按钮。

## 第 9 步 阅读区与工具栏

保留系统窗口按钮、侧边栏开关和右上角的「打开数据集」按钮。工具栏背景透明，按钮沿用系统 Liquid Glass 样式，全屏时由系统管理显隐。目录筛选位于侧边栏顶部，当前目录和页码显示在侧边栏底部。

适合整页时扫描图等比显示，基础边距为上下各 4 pt，左右至少各 12 pt。普通窗口左侧避开系统按钮，右侧按 264 pt 估算阅读模式、线框控件、缩放菜单和文件夹按钮的总宽度。优先让书页居中，必要时横移。窄窗口下若放到按钮下方能显示更大的书页，就为工具栏留出高度。全屏隐藏工具栏后恢复整页可用高度。

底部控件使用 SwiftUI 的 `overlay(alignment: .bottom)`，高 36 pt，距底边 12 pt。页码胶囊固定为 64 × 36 pt，展开时两侧各增加一个直径 36 pt 的圆形按钮，间距各 8 pt。按钮使用 `.buttonStyle(.glass)` 和 `.buttonBorderShape(.circle)` 提供原生按压反馈。居中的输入框在展开和收缩时始终保留。

三个控件共用一个 `GlassEffectContainer`，布局间距和容器融合距离均为 8 pt。使用各自的 `glassEffectID` 和 `.matchedGeometry` 实现约 180 毫秒的[原生玻璃融合过渡](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views#Morph-Liquid-Glass-effects-during-transitions)。开启「减弱动态效果」后取消展开和收起动画，保留移出延迟。

每个窗口用 AppKit 的 `NSTrackingArea` 独立跟踪鼠标。普通窗口的感应区固定为展开时的 152 × 36 pt，包含按钮和页码之间的空隙。全屏时覆盖阅读区底部整条 72 pt。跟踪视图不拦截书页点击。切换全屏或调整阅读区大小时会重新计算感应范围和鼠标位置。

已用独立脚本按本机 748 页的机器标注、6 种窗口尺寸和 4 种侧边栏宽度估算整页布局。760 × 500 pt 下第 7495 页的余量最小，版框底边到窗口底边约 51 pt，扣除胶囊及下方间距 48 pt 后约剩 3 pt。估算未计玻璃阴影。其他分集和手动放大、平移后的页面需另行验证。

## 第 10 步 缩放、平移和阅读位置恢复

原图加载后，顶部工具栏通过 SwiftUI 的 [ToolbarItem](https://developer.apple.com/documentation/swiftui/toolbaritem) 和 [Menu](https://developer.apple.com/documentation/swiftui/menu) 显示当前比例。点击可选常用比例、放大、缩小、适合整页、适合版框和实际尺寸。比例随手势和窗口尺寸更新，与系统「显示」菜单、原图右键菜单共用同一窗口的缩放状态。手动缩放沿用[桌面端的档位](../dataset-viewer/src/use-scan-view.ts)，以适合整页为 100%，范围为 50%～800%。

| 操作 | 行为 |
| --- | --- |
| ⌘+、⌘− | 以阅读区中心为基准放大、缩小，跳过相差不到 5% 的档位 |
| 触控板捏合、⌘ 加滚轮 | 以手势位置或鼠标指向的内容为中心连续缩放 |
| 按住鼠标拖动、触控板双指滚动、滚轮 | 在超出阅读区的方向平移，抵达边缘后停止 |
| ⌘0 适合整页 | 恢复完整原图和原有工具栏避让，清除平移 |
| ⌘9 适合版框 | 逐页对齐标注内框。普通窗口为翻页控件预留 48 pt，全屏时上下等距，控件悬浮显示 |
| ⌘1 实际尺寸 | 每个原图像素对应 1 pt，百分比随窗口大小变化 |

**版框**　后台从当前页的 `frame_annotation.bbox_xyxy` 读取左上原点的像素坐标，核对页标识、图像尺寸和摘要。缺标注、坐标异常或匹配失败时禁用本页的「适合版框」。已选择版框模式时暂用整页，翻到有有效标注的页面后重新适配。适合版框和手动缩放都沿用已解码的原图。

**全屏阅读**　⌘9 在全屏下使用整个阅读区，保留上下各 4 pt 基础边距和版框外侧的对称保护空间。鼠标移到底部时胶囊可暂时覆盖书页，显隐过程中版框位置和比例保持不变。进入或退出全屏时，版框模式重新居中，退出后恢复普通窗口底部预留。⌘0、⌘1 和手动缩放沿用原有布局。

**进度**　每个窗口保留自己的显示状态。手动放大后翻页，按可滚动距离的比例保留页内位置。版框模式翻页时按新页标注对齐。原图、排版或转写至少一项可用后记录页码，连续调整停止约 250 毫秒后保存缩放和平移。进度保存在本机应用的 `UserDefaults`，按标准化目录路径的摘要区分，不在数据集内写文件。同一目录有多个窗口时，下次打开使用最近保存的记录。换路径、记录损坏、上次页已变成空白或分集已移除时，回到首个可读页和整页模式。

**布局复核**　对本机 748 个可读页进行了 17,952 次布局计算，使用 760 × 500、1100 × 710、850 × 940、760 × 910、780 × 960 pt 和 1920 × 1080 pt 全屏，分别搭配 0、190、250、360 pt 侧栏。整页均在阅读区内。按顶部控件预估宽度计算，普通窗口的整页和适合版框时的标注内框均避开控件，内框底边距胶囊顶边最少约 15.1 pt。2,992 次全屏计算中，标注内框均上下等距。第 316 页在 1920 × 1080 pt 全屏下内框高约 1,011.3 pt，上下各留约 34.3 pt。该结果不包括玻璃阴影、框外文字或手动平移。

### 缩放与恢复验收清单

- [ ] 点击顶部比例菜单，依次选择 50%、125%、800%、100%。回到 100% 应恢复整页并清除平移。用触控板连续缩放，核对按钮与「显示」菜单的比例。无原图时不应显示上一页的比例。
- [ ] 将窗口调到 850 × 940、760 × 910 pt 并展开侧边栏，再用 780 × 960 pt 收起侧边栏。确认比例菜单与文件夹按钮均未覆盖整页和版框内正文。全屏时移到顶部唤出比例菜单并操作。
- [ ] 在第 312、313 页交替按 ⌘0、⌘9、⌘1，核对左右页对齐、粗线、鱼尾和菜单中的比例。切换侧栏并拖动窗口，检查整页完整性和版框位置。
- [ ] 在第 316 页按 ⌘9 后进入全屏，确认版框上下等距。反复唤出底部胶囊和顶部工具栏，确认原图不缩放、不跳动。退出全屏应恢复 48 pt 预留。再在已全屏的窗口内打开数据集复测。
- [ ] 将指针停在一个字上捏合或用 ⌘ 加滚轮缩放，再拖动、双指滚动到四角。检查边缘可达、缩放上下限和 ⌘0 复位。
- [ ] 在 760 × 500 pt 窗口打开第 7495 页，对比整页、版框和放大后的胶囊位置。全屏时复测底部唤出、自动隐藏、跳页和翻页键。
- [ ] 放大后快速跨页、反向翻页，再切换版框模式。检查页码与原图对应，旧页的标注和位置不会覆盖当前页。
- [ ] 放大第 313 页并移到一角，等待一秒后按 ⌘Q 退出应用。重开后无需按 ⌘O，核对页码、目录、比例和位置。再试一次版框模式。
- [ ] 用 ⌘N 打开第二个窗口，分别调整比例和页码，确认菜单操作只影响当前窗口。切换到另一份数据集，检查进度隔离。

## 第 11 步 原图标注图层

### 11.1 单页标注和校验

翻页时在后台并行读取原图与 `labels/annotations/<page_id>.json`。阅读任务每次只读一次该页标注，目录索引仍独立运行。核对单页版本 `kangxi-page-annotation/2.0`、视图 `original-scan`、页标识、原书页码、图像尺寸、SHA-256 和像素坐标约定。只有当前请求可以同时更新原图、标注和页码。标注缺失或不匹配时保留原图，禁用线框。单个坏框跳过，不根据网格补画。

分组与[桌面端线框](../dataset-viewer/src/scan-layers.tsx)一致。下表的数量来自本机「子集」和「補遺」共 748 个可读页，其他版本或分集组合的数量会不同。

| 分组 | 图层 | 取值规则 | 首次勾选 | 本机标注数 |
| --- | --- | --- | --- | ---: |
| 版框 | 内框线 | `frame_annotation` 的多边形或矩形 | 否 | 748 |
| 版框 | 大字行 | `columns` 中的 `body-column`，跳过鱼尾栏 | 否 | 5,857 |
| 版框 | 小字行 | `regions` 中的 `small-text-run` | 否 | 25,251 |
| 字格 | 大字 | 普通大字所在的非空字格 | 是 | 11,085 |
| 字格 | 小字 | 小字所在的非空字格 | 否 | 184,054 |
| 行内格式 | 书名框 | `marks` 中的 `book-title-box`，按 `open_edges` 留出开口 | 是 | 22,559 |
| 行内格式 | 带圈大字 | 大字带有 `circled` 标记或被 `circle` 引用，按字格只画一次 | 是 | 665 |

字格核对 `glyphs` 与 `cells` 的双向引用和列标识，跳过空格与未标注区域。内框线中有 199 个人工八点框和 549 个算法框。⌘9 继续用经过尺寸检查的包围框适配版面，绘制内框时保留真实顶点。

### 11.2 绘制和坐标

按层合并原图像素路径，在阅读区的一个 SwiftUI `Canvas` 上绘制。原图与路径复用 `ScanViewport.rect(for:)` 的显示矩形，原点在左上。平移、缩放和切换图层不会重新读盘。画布不接收点击，原图手势、右键菜单与底部翻页控件保持可用。

沿用[桌面端配色](../dataset-viewer/src/layer-highlight.css)，从底至顶绘制小字、大字行、小字行、大字、带圈大字、书名框、内框线。大字行描边 2 pt、底色不透明度 12%，其他层描边 1 pt、底色不透明度 18%，内框线无底色。书名框的封闭端使用圆角，双开口仅画两侧竖线，底色独立绘制。

### 11.3 工具栏与悬停预览

顶部图层图标控制线框显隐，旁边的箭头打开选项面板。分组复选框支持全选、部分选择和未选择，只修改本页可用的分项。每行显示颜色和数量，人工内框线显示「人工标注」。本页缺少的分项显示「—」并禁用，原有勾选保留到下一张适用的页面。

鼠标停在某一行时只预览该层或该组，即使总开关关闭也能预览。移开、关闭面板、按 Esc 或切换页面时结束预览。全屏下移动到顶部唤出工具栏。

### 11.4 偏好与验收

各窗口独立维护显隐和勾选。更改勾选后写入本机 `UserDefaults` 的 `annotation.layers.v1`，新窗口读取最近保存的组合，也允许全部取消。翻页时保留总开关，重启或新建窗口时总开关关闭，悬停预览不会写入偏好。

#### 线框验收清单

- [ ] 第 316 页打开线框选项。应有人工内框线、8 个大字行、22 个小字行、5 个大字、347 个小字、30 个书名框和 2 个带圈大字。单选内框线时核对倾斜的边线，再按 ⌘9 确认适配范围稳定。
- [ ] 关闭总开关后悬停「字格」和「小字」，只应临时显示对应范围。移开、按 Esc 和点击面板外部都应恢复原状。连续勾选时面板保持打开，分组显示正确的部分选择状态。
- [ ] 第 310 页确认小字行、小字、书名框和带圈大字禁用，翻回第 316 页后恢复原来的勾选。第 314 页核对人工版框和 375 个小字格。
- [ ] 第 312 页核对跨列书名的上下开口。第 7431 页核对 3 个双开口片段，两侧竖线之间有底色，开口处没有横线。
- [ ] 第 610 页开启所有可用图层，检查 450 个标注随缩放、捏合、平移和窗口调整同步移动。核对 ⌘0、⌘9、⌘1、50% 和 800%，线宽应稳定。窄窗口确认顶部按钮避开正文，全屏 ⌘9 仍上下等距。
- [ ] 从第 7437 页快速翻三页并立即回翻，检查页码、原图和线框同步切换。复测 328 ↔ 330 以及跨集翻页，检查没有残留上一页的线框。
- [ ] 用 ⌘N 打开第二个窗口，分别设置不同线框并切换焦点，确认互不影响。修改勾选后按 ⌘Q 退出重开，确认记住最后一次勾选、总开关关闭，再复测全部取消。

## 第 12 步 复刻排版、纯文本与对照阅读

从顶部「阅读模式」菜单或系统「显示 → 阅读模式」切换。首次使用默认显示原图。切换模式不会翻页或重新读取已打开的原图。

| 快捷键 | 模式 | 操作 |
| --- | --- | --- |
| ⌘2 | 扫描原图 | 查看扫描图与原始标注 |
| ⌘3 | 复刻排版 | 按武英殿本逻辑网格绘制书页，支持缩放与线框 |
| ⌘4 | 纯文本 | 选取、复制本页正文，用阅读模式菜单调整字号 |
| ⌘5 | 原图与复刻排版 | 原图在左，排版在右，可从任意一侧缩放、拖动和滚动 |
| ⌘6 | 原图与纯文本 | 原图在左，右侧正文可独立选取、换行和滚动 |

### 12.1 单页与配套字体

原图、标注、转写、字格使用同一翻页请求。原图和标注并行读取，标注只解析一次。缺图时只要标注有效，仍可切换至排版或纯文本。标注缺失或与清单不符时保留原图。网格异常时可读转写。切换模式后异步生成的排版只交给同一个页面实例，避免旧任务覆盖刚重试的同一页。

首次需要文字时，从所选目录的 `fonts/` 读取上方两份 TTF。有 `SHA256SUMS` 对应条目时核对摘要。兼容旧版 `guji-large.ttf` 及 `guji-wuyingdian-plane0.ttf`、`guji-wuyingdian-plane2.ttf`、`guji-wuyingdian-planef.ttf`。通过 Core Text 直接使用本地字体，多窗口按目录和文件修改时间复用，不安装系统字体，不联网。先尝试对应大小字字体，再尝试另一种和系统字体。字库不齐时侧栏显示提示，系统字体可能缺少私用区字形。

### 12.2 复刻排版

按[桌面端版式](../dataset-viewer/src/renderer/page-layout.ts)读取 `kangxi-wuyingdian-v1` 和 `grid_bbox`，校验列、字格、字形的引用与范围。16 × 24 个小格从右向左组成八个大列，支持双行小注、半格居中、空位、抬头、合字、圈字和跨列书名框。按左右页安排鱼尾和版心，保留卷名、部首、余画及叶号。正文位置取逻辑网格，原图的倾斜和纸张变形不带入复刻页。

后台按字格计算字形和基线，SwiftUI Canvas 只绘制视口内的纸面，放大重新绘制矢量字形。复刻纸面采用桌面端第 312 页的 1891 × 3284 基准。实际尺寸按基准坐标显示。

### 12.3 纯文本

根据 `transcription` 和 `reading_order` 校对读序。正常页面去掉标点和鱼尾栏，大列之间空一行，同列大小字切换时换行，空位输出普通空格。字格标识对应 UTF-16 范围，保留合字、辅助平面字和私用区字符。读序不匹配时原样保留转写内容，统一换行符，停用不可靠的字格映射。

AppKit 只读 `NSTextView` 支持原生拖选、⇧ 加方向键扩选、⌘A 和 ⌘C。字号范围为 14～40 pt，默认 20 pt。纯文本单栏隐藏图像比例和线框控件，翻页后从正文顶部开始。纯文本获得焦点时，← 和 → 移动光标，Page Down 和 Page Up 翻页。选区联动见第 13 步。

### 12.4 左右对照

两侧共享当前窗口的页码、目录和底部翻页胶囊。用 SwiftUI 分隔线和拖动手势调整宽度。双击分隔线或选择「等宽对照」复位。左栏占可用宽度的 25%～75%，每栏至少 320 pt。阅读区宽度小于 641 pt 时临时只显示右侧内容，拉宽后自动恢复对照。此时仍可按 ⌘2 查看原图。

### 12.5 缩放、平移和七层标注

原图与复刻页共享缩放模式和各轴滚动进度。手动比例相对于各自的整页大小，⌘9 分别适配真实版框和复刻版框，⌘1 按各自的原始坐标显示。工具栏百分比优先反映原图。两侧纸张尺寸和边距可不同，同步移动不保证逐像素重合。原图与纯文本对照时，缩放命令只操作原图，文字使用独立字号和滚动位置。

两种纸面复用第 11 步的七层开关、颜色和悬停预览。原图按像素路径显示，复刻页按逻辑字格重建路径。对照面板优先列出原图数量，补入仅在复刻页可用的图层。全屏 ⌘9 保持上下等距，普通窗口保留底部胶囊的安全空间。

#### 深色阅读

跟随 macOS 系统外观，参考 [Tauri 桌面端阅读样式](../dataset-viewer/src/dataset.css)。浅色保留原生版原有纸色。切换外观时复用当前页、字形和选区，不写入阅读偏好。

- 深色阅读区底色为 `#050505`。扫描图保留原色。侧边栏、工具栏和悬浮翻页控件沿用系统材质。
- 复刻纸色为 `#171717`，正文、版心、鱼尾、版框、书名框和圈线使用暖白墨色 `#ddd5c3`。纸张外缘有 1 pt 细线。
- 纯文本在 78% 不透明度的 `#232323` 底色上使用 `#f4f4f4` 字色，获得焦点时边线转为金棕色。底色和边线不改变换行宽度。
- 七个标注图层沿用原色。两种外观共用[选区配色](KangxiDictionary/KangxiDictionary/Models/ReaderPalette.swift)，复刻页的圈字选中后圈线也转为深棕色。

### 12.6 偏好与验收

各窗口独立维护阅读模式、字号和分栏比例。修改后写入本机 `reader.preferences.v1`，分栏比例在拖动结束时保存。新窗口和重新启动时使用最近保存的一组偏好，数据损坏时恢复默认。第 10 步的按目录阅读进度和第 11 步的图层勾选继续有效。临时窄屏布局、悬停、文本选区与纯文本页内滚动位置不写入偏好。

**数据复核**　子集和補遺的 748 页共 200,658 个字格，195,804 个有字，4,854 个为空位，均有对应文本范围。涵盖 144 个合字和 42 个私用区字符。逐页对比原图与复刻页，七层标注数量一致，合计各 250,219 个。含版心在内的 202,428 个绘制字形均能解析。抽查 16 页时，离屏绘制后所有非空字格内均检测到墨迹。另模拟了缺图、缺标注及错页。当前两包未遇到抬头，抬头和旧版分平面字体的选择逻辑使用测试样例覆盖。

**布局复核**　对 748 页分别用 641、850、1150、1440、1920 pt 阅读区宽度，搭配 25%、50%、75% 分栏设置，检查普通窗口和全屏。22,440 组双栏计算中，两侧整页与适配后的内框均在可用区域内。工具栏宽度为估算值，仍需检查实际按钮、阴影及全屏显隐。

#### 阅读模式验收清单

- [ ] 第 316 页按 ⌘5，选中带圈大字并开启线框。在系统设置中来回切换深浅色，确认原图颜色不变、右侧纸墨与版框同步换色、圈线和文字在黄底上清晰可见。检查全屏 ⌘9 下的位置和翻页控件。
- [ ] 按 ⌘6，滚动右侧正文并拖选，点击侧栏搜索框转移焦点。切换系统外观，检查选区和滚动位置不变。用右键菜单清除选区后检查正文恢复对应外观的字色。

- [ ] 第 316 页按 ⌘2～⌘6 切换，确认页码和目录不变。⌘5 打开全部图层并悬停预览，左右都应有 8 个大字行、22 个小字行、5 个普通大字、347 个小字、30 个书名框、2 个圈字及 1 个内框。
- [ ] 第 312、313 页核对鱼尾左右方向和书名开口。第 328 页核对合字，第 348、349 页核对私用区字符，第 7431 页查看双开口书名框。
- [ ] ⌘4 选取并复制正文，改变字号，确认换行、空格、辅助平面字和选区。⌘6 右侧滚动、左侧放大，两边独立。检查翻页键及页码框的键盘焦点。
- [ ] ⌘5 分别在左右捏合、拖动、滚动并复测 ⌘0、⌘9、⌘1 和全屏。拖动分隔线、双击等宽、收窄窗口再拉宽。确认两侧没有越界绘制，底部只有一组翻页按钮。
- [ ] 快速翻页及反向回翻，检查 328 ↔ 330、776 ↔ 7390（仅安装上述两包时），同时切换模式，确认页码、原图、排版和正文一致。
- [ ] 用 ⌘N 打开另一窗口，分别调整模式、比例和字号，确认相互独立。退出重开，检查最近保存的阅读偏好、页码、图层勾选和缩放位置。
- [ ] 使用缺少字体或个别资源的测试副本，核对备用字体提示、缺图重试、异常标注提示和可用模式。不要修改正式数据集。

## 第 13 步 读序选字、复制与定位

五种阅读模式可共用同一页的选区。普通拖动在原图上平移，在复刻文字上选字。使用系统右键菜单，顶部工具栏和底部翻页胶囊的布局不变。

| 操作 | 扫描原图 | 复刻排版 | 纯文本 |
| --- | --- | --- | --- |
| 单击 | 定位字格 | 定位字格 | 定位插入点 |
| 双击 | 选中整格 | 选中整格 | 系统文本选取 |
| 按下文字拖动 | 平移，保留选区 | 按读序拖选 | 系统拖选 |
| 双击，第二次按住拖动 | 按读序拖选 | 按读序拖选 | 系统文本选取 |
| 空白处拖动、⌥ 拖动 | 平移 | 平移 | 沿用系统文本行为 |
| ⇧ 单击 | 从原锚点扩选 | 从原锚点扩选 | 系统扩选 |
| ⌘A、⌘C | 全选本页、复制 | 全选本页、复制 | 全选本页、复制 |
| Esc | 清除选区和定位 | 清除选区和定位 | 清除选区和定位 |

### 13.1 字格和读序

在单页标注解码过程中生成 `PageSelectionIndex`。按校验过的正文 UTF-16 范围排序，关联字格 ID、字形 ID、原图多边形和复刻页矩形。沿用第 12 步的读序校验和空位映射，避免拖选时重读标注。缺少原图坐标时保留可用的排版和转写。如果正文无法对齐，纯文本仍可原样选择、复制，不推测图像选区。

### 13.2 命中和高亮

把鼠标位置逆变换到当前纸面。原图先筛选外接矩形，再用多边形判断实际落点。复刻页使用投影后的逻辑字格。单击有字的格子显示定位框，双击选中整格。显式空格不能作为纸面选字的起点，拖选经过时保留高亮。单击留白或空格清除选区。

选区颜色与桌面端的[扫描图和纯文本](../dataset-viewer/src/dataset.css)、[复刻排版](../dataset-viewer/src/renderer/matrix.css)一致。原图在七层标注上方叠加亮黄色 `#ffed27`，不透明度 45%，每个字格用棕色 `#713605` 描边。线宽固定为 1.8 pt，缩放时保持不变。

复刻页与纯文本选区均为淡黄底 `#ffdf78`、深棕字 `#261900`。复刻页先铺选区底色，再绘制圈线、书名框和字形。标注图层在选区内保留轮廓，底色不叠加。纯文本使用 TextKit 临时绘制属性，左右切换焦点时保留黄底，不修改正文。单击定位时，原图保持黄底棕框，复刻页和纯文本显示静态反色方块。

### 13.3 跨列拖选

锚点固定，活动端点可越过锚点反向选择。首尾字格都包含在选区内，大小字、双行小注、列间空位按正文顺序连接。拖到视口边缘时自动滚动，经过列缝或空格时保留最后一个有效端点。已开始的平移不会因经过文字而转成拖选。两侧都能用 ⌥ 强制平移，触控板滚动、捏合和 ⌘ 加滚轮保持可用。

### 13.4 三种视图联动

`ReaderSelection` 保存正文范围和方向。图像上的合字按整格选择，纯文本可以选取其中一部分，此时纸面仍高亮整个合字，复制仅取实际选文。插入点通常对应前一个完整字符，行首跟随首字，分隔空行不映射字格。定位前检查范围与字符边界，防止截断辅助平面字符。

纯文本沿用只读 `NSTextView`。系统拖选时在鼠标跟踪循环内采样，松手后核对最终选区。程序回写时屏蔽自身通知。页码和侧栏搜索框保留各自的快捷键。选区随模式、字号、分栏、缩放和全屏切换保留。每个窗口独立维护选区，交付新的页面实例或切换数据集时清除，退出时不保存。

### 13.5 复制与定位

- **复制** 使用 ⌘C 或系统右键菜单，保留所选正文的空格、排版换行和空行。单击定位不产生可复制的选文。
- **复制连续正文** 合并同一字头的排版换行，保留所选空格，换字头时保留一个换行。带圈的笔画数或「增」与后面的字头连读，居中「古文」后的跨列异体字也保留在同一条内。读序不可靠时禁用此项。
- **定位选区** 保持缩放比例，尽量将选区居中。选区超过可用区域时优先显示活动端。普通选取只在需要时滚动，拖选期间避免反复自动居中。两侧纸面的可滚动范围不同，优先使用同时可见的滚动位置，无交集时优先操作侧。
- **全选、清除选区** 操作当前窗口的本页正文。原图和复刻页的右键菜单继续提供缩放操作。

第 14 步复用 `ReadingPosition.locate(_:on:ifVisible:)`。同页直接交给 `SelectionController.locate(_:)`，跨页将目标附在翻页请求中。支持字格 ID、唯一字形 ID 和带预期选文的 UTF-16 范围以及正文检索目标。请求被替换后，迟到结果不能覆盖新页。搜索可跨页匹配，选区与复制仍限于单页。

### 13.6 验证与回归

本机「子集」和「補遺」共 748 个可读页。检查 195,804 个非空字格和 4,854 个空位在两种纸面上的中心点。另在第 310、312、313、316、328、348、610、7431、7731 页进行 4,652 次完整落点查找，空位不作为命中目标。第 313、339 页的连续复制结果与[桌面端测试](../dataset-viewer/test/ocr-selection.test.ts)样例一致。尚需实机核对实际拖动手感、系统焦点、剪贴板和菜单呈现。

#### 选区验收清单

- [ ] 第 316 页按 ⌘5，单击、双击原图字格。普通拖动只平移，双击并按住第二次开始跨列拖选。右侧从文字开始拖选，按住 ⌥ 或从留白开始拖动时平移。
- [ ] 第 316 页跨列选字，核对原图的半透明黄底和棕色边框。复刻页与纯文本应为淡黄底、深棕字。切换 ⌘5 和 ⌘6、改变字号、开启七层线框并缩放，确认文字清晰，选区不会变蓝或变灰。按 Esc 后应恢复原色。
- [ ] 先从右向左跨三列，再反向拖选并用 ⇧ 单击延长或缩短选区。检查首尾整格、双行小注与内部空位，单击空白或按 Esc 清除。
- [ ] 打开、关闭七个线框并悬停预览，再按 ⌘6、⌘4、⌘3、⌘2、⌘5 切换。核对选区内容与方向，调整字号、窗口宽度、分隔线、侧栏及全屏时不应错位。
- [ ] 第 312 页检查「𠀤」，第 348、349 页检查私用区文字。第 328 页双击「十五」合字应复制两个字，在纯文本中只选「五」时，原图仍高亮一格，复制仅有「五」。
- [ ] 在第 313 页选择从「其數名一」到「唐韻」的一段。⌘C 保留原有排版换行，右键「复制连续正文」应得到两行「其數名一」和「丁古文𠆤唐韻」。第 339 页复查圈字、异体字和换字头。
- [ ] 第 610 页放大至 300% 和 800%，拖到边缘并短暂停留，检查自动滚动和松手停止。手动平移离开选区，右键「定位选区」应恢复可见且比例不变。复测 ⌘9 和全屏。
- [ ] 在纯文本中用 ←、→ 和 ⇧ 加方向键移动、扩选，再用 Page Up、Page Down 翻页。复测页码框和目录搜索框中的 ⌘A、⌘C、Esc，不应改变书页选区。
- [ ] 快速翻页并回翻，检查无旧页高亮。⌘N 新开窗口后分别选取不同段落，切换焦点确认复制和定位仅操作当前窗口。重启后不恢复临时选区。

## 第 14 步 全文检索、定位与高亮

### 14.1 分集正文索引

第一次打开「搜索全书」时按本窗口的可读页目加载正文。后台只读取转写和鱼尾册记，保留压紧后的正文、页界和目录，不解码整本书的图像或字格。已安装的分集按清单顺序连接。未安装分集、第 310 页之前的页面、空白页和明确无标注的页不参加搜索。

- 重新打开浮层时检查数据集根目录、分集、版本、页目和源文件元数据。相同签名可复用内存索引或按分集保存的原生缓存。不同窗口独立维护查询和选区。
- Tauri 下载目录有完成标记、版本和对应分集时，可以读取 `.kxzd-reader/<集名>.json`。先核对文件时间、条目顺序和可读页覆盖范围。没有可用缓存时，从 `labels/annotations` 逐页校验并读取标注。
- 只有完整重建的分集才原子写入应用沙盒的 `Caches/KangxiDictionary/Search`。缓存损坏或不可写仍可检索，检索过程不写入数据集。缺页时显示跳过数量，可点「重试」从标注重建。用其他客户端安装新分集、页目变化或当前已打开的页面被替换后，用 ⌘O 重新打开根目录，刷新目录和正文。

### 14.2 全文检索

对齐[桌面端检索规则](../dataset-viewer/src/search.ts)。关键词和正文忽略空白，按 UTF-16 精确匹配，保留繁简、异体、扩展区和私用区的区别。输入为空或全是空白时清空结果。后台线性扫描，输入变化时取消旧查询，迟到结果不会覆盖新词。

每个起始页只列一条，取该页按读序出现的第一处。总数统计所有命中页，列表和导航只使用前 100 页。摘要标明卷部、页码和匹配文字，前后各取最多 22 和 34 个 UTF-16 码元作为上下文，裁切时避开代理对。优先使用配套小字字体。

### 14.3 跨列与跨页

列间换行、空行和字格空位不打断匹配。只有同一分集中页码连续且下一页不另起卷、部时，才能连读。遇到缺页、空白页或新分集即断开。跨页结果显示起止页码，在摘要内标出换页位置。打开时只选中**起始页末尾**的对应部分，不会选到本页更早出现的相同词头，也不创建跨页复制选区。

### 14.4 原生搜索浮层

点击工具栏的放大镜、选择「编辑 → 搜索全书…」或按 ⇧⌘F。SwiftUI 浮层内使用 AppKit `NSSearchField`，打开时聚焦并选中已有搜索词。侧边栏的目录筛选保持独立。全屏时，打开浮层会暂时显示工具栏，收起后恢复自动隐藏。

| 操作 | 行为 |
| --- | --- |
| 输入或粘贴 | 即时搜索。中文输入法组字期间不提交拼音，方向键、回车和 Esc 交给输入法。 |
| ↑、↓ | 循环移动列表选中行并滚动到可见位置，阅读页不变。 |
| 回车或点击结果 | 打开选中行。没有选中行时回车打开第一条。 |
| Tab、⇧Tab | 有内容时在输入框和清除按钮之间切换。按钮聚焦时回车或空格清空并返回输入框。 |
| Esc 或点击浮层外 | 收起浮层，保留当前窗口的词和结果。重开时优先定位目标页，其次恢复上次选择。 |

### 14.5 结果定位与导航

工具栏中央的左箭头跳到下一条，右箭头跳到上一条。以最新请求的目标页为准，不在同一页的多个命中之间循环，首尾无相邻结果时相应按钮禁用。普通窗口中的整页和版框适配会避让中央按钮。全屏沿用悬浮工具栏，⌘9 仍保持版框上下对称。

同页复用已加载的页面，跨页复用翻页请求并更新目录、页码和阅读进度。保持阅读模式和缩放比例，必要时滚动至首字。改词、连续跳转或手动翻页后，旧请求不能覆盖新位置。目标页转写与索引不符时提示「无法定位搜索结果」，可选「重建索引」。

### 14.6 三种视图多处高亮与右键搜索

原图、复刻排版和纯文本共享同一组选区。页内按读序高亮不重叠的匹配，第一处为主选区，其他位置用较浅的黄底。点击另一处命中即可切换主选区，复制只取当前选中的文字。合字共用字格，纸面上主选区优先，纯文本保留实际范围。原图普通拖动仍平移。

在三种视图选字后，右键选择「搜索所选文字」即可用选文检索。清空搜索框移除列表和导航，当前书页的选区仍可复制。在阅读区按 Esc、重新选取其他文字或换页可清除临时高亮。关闭窗口或更换数据集后不恢复查询。

#### 全文检索验收清单

以下数字以 v0.0.8 只安装「子集」421 页和「補遺」327 页为准。其他安装组合以同一目录下的 Tauri 结果为准。

- [ ] ⇧⌘F 输入「萬物 廣韻」，应只命中第 312 页。回车后在 ⌘5 和 ⌘6 核对跨列选文。检查输入法组字、↑、↓、Tab、清除按钮与 Esc。
- [ ] 搜索「誠也中庸所以行之者一也」，显示 312–313，打开后仅选中第 312 页末「誠也中庸」。查询「又集韻其古作丌」，应在 319–320 命中，选中第 319 页末的「又集韻」。
- [ ] 搜索「韻」，共 585 页，列出第 312 至 435 页之间的前 100 条结果。打开第 316 页，核对 1 处主选区和 13 处浅色高亮。分别在原图、复刻、纯文本点击其他命中，再右键搜索、复制、缩放和平移。切换深浅色、双栏和七层标注，确认无错位。
- [ ] 搜索「唐韻」，共 341 页，前 100 条止于第 480 页。连续点击工具栏中央两箭头，再手动翻页并重开浮层，核对方向、边界、目录和选中行。收起侧栏、缩窄窗口、切换全屏及 ⌘9，检查正文和工具栏。
- [ ] 搜索「𠀤」应有 399 页，「十五」应有 29 页。检查第 328 页合字和第 348 页私用区字。搜索纯空白、无匹配词，再快速更换关键词。⌘N 打开另一窗口，验证焦点与查询相互独立。
- [ ] 用测试副本验证缺失标注、缓存损坏、重试和数据集更新。原数据目录不应出现原生索引或被修改。

## 第 15 步 下载、更新、勘误与阅读链接

### 15.1 数据目录与授权

| 入口 | 使用的目录与授权 |
| --- | --- |
| ⌘O 打开数据集 | 只读书签 `dataset.lastFolder.v1`。可以打开本地数据仓库，离线阅读不需要下载授权。 |
| ⇧⌘D 下载数据集 | 另选空文件夹或现有桌面版数据目录。仅下载管理器恢复读写书签 `download.directory.v1`，磁盘离线时保留原记录。 |
| 文件 → 打开已下载的数据集 | 当前窗口切换到安装目录。安装过程中，空白窗口和正在阅读该目录的窗口可自动载入已完成分集。其他目录保持原状，勘误弹窗关闭后再刷新。 |
| 文件 → 联网补缺 | 仅影响当前窗口。在线文件进入应用缓存，不修改用户选择的本地目录。 |

下载管理器检查目录、文件类型、链接和剩余空间。拒绝写入 Git 仓库根目录、无关的非空目录和不可写目录。写入前使用 `.kxzd.lock` 互斥。更新时可能替换同名文件，有个人修改的目录请先备份。

### 15.2 原生分集下载与续传

- 工程直接引用桌面端的 [ModelScope 清单](../dataset-desktop/src/modelscope.json)和[三份旧版清单](../dataset-desktop/src/download/legacy)，换机时请保留 Viewer 仓库的相对目录结构。首次选择空目录时检查远端发布信息。查询失败时可使用内置清单。已有安装按记录的提交号补齐，避免混用版本。
- 可以只装字体、勾选多个分集或全选剩余分集。先装字体，再装总目录和所选分集。每完成一集即可阅读。窗口显示分集大小、可用空间、文件状态、速度、复用数量和预计剩余时间。关闭下载窗口后任务继续。
- `URLSession` 最多并发传输三个文件。使用 `.part` 和 HTTP Range，核对 206 的 `Content-Range`，收到 200 时从头写。网络中断、限流和临时服务错误按退避规则重试，遵守 `Retry-After`。完成后核对大小与 SHA-256。
- 手动暂停需点击「继续下载」。本应用正在执行的普通下载若意外退出，重新启动后尝试继续。差量更新中断后重新检查并确认，可复用暂存文件。支持识别桌面端的下载记录、旧索引和普通下载断点。

### 15.3 在线阅读与补缺

空白窗口点「在线阅读」，或在已有本地数据的窗口选择「文件 → 联网补缺」。先加载相同版本的目录、分集清单和覆盖表，缺字体时补取字体。优先读本地文件，缺失的原图和标注按页获取。多个窗口复用同一请求。缓存按提交号隔离在沙盒 `Caches/KangxiDictionary/Online` 下，系统可回收。

未安装的分集先显示集名。全文检索只覆盖本地正文和已通过校验的缓存标注，打开搜索不会下载整部字典。关闭联网后恢复本地页目，纯在线窗口回到打开界面。需要完整目录、全文检索或稳定离线阅读时请下载相应分集。

### 15.4 差量更新与回滚

「文件 → 检查数据集更新…」读取 ModelScope 发布卡片并核验大小与摘要。远端版本变化时按同一提交分页获取文件清单。仅对安装目录中已有的分集和配套资源计算差量，拒绝降级。即使版本号相同，也会检查缺失或损坏的资源。先显示下载大小、变更和移除数量，经确认后重新核对文件。

新文件先写到同卷 `.kxzd-update-<提交号>/files`。切换前重建与桌面端兼容的 `.kxzd-reader/<集名>.json` 和 `<集名>.registers.json`。移除旧文件前核对该文件仍匹配旧清单。用 `.kxzd-switch.json` 记录切换清单，旧文件移入 `backup`，最后原子写入 `.kxzd-modelscope.json`。切换失败时恢复旧文件。异常退出后由下载管理器按事务号恢复或清理，日志尚在时阅读器会阻止新读取。回滚用于恢复未提交的切换，不提供任意版本降级。

### 15.5 Sparkle 2 应用更新

应用菜单的「检查应用更新…」与数据集检查相互独立。Swift Package Manager 已接入 [Sparkle 2](https://sparkle-project.org/documentation/)，当前锁定 2.11.2。目标保留 App Sandbox、出站网络和 [Sparkle 安装辅助服务权限](https://sparkle-project.org/documentation/sandboxing/)。首次构建需让 Xcode 解析 Swift 包。

**当前工程未填写正式更新源和签名公钥。** 本地构建跳过后台检查，手动检查会显示配置提示。直接分发前在应用目标的 Build Settings 设置下列值，生成的 Info.plist 使用 [NativeInfo.plist](KangxiDictionary/NativeInfo.plist) 中的映射。

| 构建设置 | 发布端提供的值 |
| --- | --- |
| `KXZD_SPARKLE_FEED` | 原生应用专用 HTTPS appcast XML 地址。 |
| `KXZD_SPARKLE_MIRROR` | 可选的 HTTPS XML 备用源，仅在网络错误时尝试。 |
| `KXZD_SPARKLE_PUBLIC_KEY` | Sparkle EdDSA 公钥，Base64 解码后应为 32 字节。 |

发布机用 Sparkle 的 `generate_keys` 管理密钥，私钥不入库。使用递增的 `CFBundleVersion`、Developer ID 签名和公证的原生构建，用 `generate_appcast` 生成更新摘要和签名。桌面端的 `latest.json` 和 Tauri 安装包不能直接复用。配置生效后启动约 5 秒检查更新，遵循 Sparkle 的自动检查偏好。重启后仅在目标构建号匹配时提示一次成功。本次没有生成密钥、发布安装包或部署更新源。

### 15.6 勘误记录、阅读链接与外部定位

- 在原图、复刻排版或纯文本选中正文，右键「提交勘误…」。提交面板与勘误详情在原图左侧竖排显示「集名·部名·字头」，字形直立，与对比图垂直居中。优先使用配套大字字体，缺项时省略对应分隔点。提交时点击任一侧字格可同步标记。提交面板省去图下的选文和常驻提示，将高度留给对比图。勘误详情仍显示选文和修订前原文。卷、部和字头由当前文档及可用的前页标注推算。缺少对应资源或原文不符时禁止提交。
- 裁片沿用桌面版的[选区判断](../dataset-viewer/src/proofread.ts)和[高亮样式](../dataset-viewer/src/selection-crops.css)。同列时紧贴选中文字裁切。跨列时四周各留 0.1 格，原图压暗选区外的部分，复刻图的未选字、圈线及对应书名框使用 24% 不透明度。保留选中文字的原墨色，不加阅读器黄底。重点字只描 3 pt 浅红边（`#f09696`），原图按字格实际轮廓描边。勘误详情共用裁片。
- 仅点击「公开提交」才向 `https://weimo.ink/kxzd-dataset/__app/corrections` 发送选文、页码、UTF-16 半开区间、字格标识、相对范围和位置。请求上限 64 KiB，不发送图片或本地路径，不自动重发。网络错误时先核对记录，避免重复提交。
- 侧边栏切到「勘误」或使用「文件 → 查看勘误记录」。按状态和关键词筛选，按页码或时间排序，打开详情查看原图、标记及可复原的修订前后排版。点「查看原文」定位，再从阅读区返回详情。详情可用系统分享。⌘L 支持网页端的 `?view=corrections` 链接，恢复 `correction`、`status`、`q`、`sort` 和 `order`。接口使用 `kxzd-correction-record/v7` 和 `utf-16-half-open`。
- ⇧⌘L 复制当前页或选区的网页链接。文件菜单还支持系统分享和在浏览器打开。⌘L 粘贴链接，例如 `https://weimo.ink/kxzd-dataset/?page=316`。外部应用可通过 `kxzd://reader?page=316` 唤起原生客户端。支持方向、选文、勘误 ID 及生僻字 `pua` 定位。指向卷首第 1～309 页的旧页码链接按桌面端规则进入当前第一张可读页。原文不符时拒绝错误高亮，缺页时提示选择目录或联网补缺。
- 普通 HTTPS 链接沿用网站入口。若要从浏览器直接跳转到原生应用，仍需配置 Associated Domains 与网站的 `apple-app-site-association`，本次未修改网站。生僻字详情返回网站。

### 下载更新勘误与阅读链接验收清单

建议先用外置工作盘上的空目录或可丢弃副本验收写入和异常恢复。用 ⌘O 打开唯一的原始数据即可验证只读路径。

- [ ] ⌘O 打开本地「子集」「補遺」，断网重启仍能阅读。⇧⌘D 另选下载目录，验证错误目录拒绝、重启授权、离线磁盘重选和多窗口隔离。
- [ ] 试下载字体和一个分集，暂停后继续，关闭下载窗口再打开。验证中断恢复、剩余空间提示、进度、下载后自动刷新及「打开已下载的数据集」。
- [ ] 本地仅有「子集」时开启联网补缺，检查 776 → 792、远端单页、复刻字体及缓存正文搜索。关闭联网，确认回到本地页序。空白窗口单独检查在线阅读。
- [ ] 在测试副本中移走一个受管文件，检查更新应只补所需资源。复查更新结果。用 `DatasetTransactionTests` 验证 206 续传、200 重传、切换失败、断电恢复和回滚，不在正式数据上制造故障。
- [ ] 默认构建手动检查应用更新应提示缺少配置。具备签名测试源后，用两个不同构建号检查主备源、签名、安装重启和一次性提示。
- [ ] 第 312 页选「廣韻同也禮樂記禮樂」，确认两侧只显示这一列的九个字。再选「切集韻正韻益悉切𠀤漪入聲說文惟初」，确认跨列时选文清晰、周围字变淡。点击「集」检查两侧浅红空心描边，再点另一侧取消。切换深浅色复测，关闭面板后普通阅读高亮应保持原样。
- [ ] 第 400 页跨列选中「之交鬼神之會五行之秀氣也 又一人君也書呂𠛬一人有慶兆民」。在提交面板中标记「鬼」，核对「子集中·人部·人」在左侧自上而下显示，原图与复刻图等高、两侧描边一致，图下直接显示操作按钮。580 × 550 pt 面板离屏实测，位置文字改为竖排后，对比图高度由 379.5 pt 增至 409.5 pt。
- [ ] 第 316 页选「韻」，在三种视图进入勘误预览，核对字头「七」和标记联动，点击取消。检查记录筛选、详情、定位和返回。公开提交只用于确有必要的勘误。
- [ ] 用 ⇧⌘L 和 ⌘L 往返页码、反向选区和扩展区汉字。再用 `open 'kxzd://reader?page=316'` 检查冷启动和运行中定位，测试空白页、缺失分集、正文不符和非法链接。

## 代码定位

| 要改的行为 | 从这里开始 |
| --- | --- |
| 窗口、文件菜单、⌘O | [KangxiDictionaryApp.swift](KangxiDictionary/KangxiDictionary/KangxiDictionaryApp.swift) |
| 自动打开上次目录、刷新只读书签 | [DatasetSource.swift](KangxiDictionary/KangxiDictionary/Services/DatasetSource.swift) · [KangxiDictionary.entitlements](KangxiDictionary/KangxiDictionary/KangxiDictionary.entitlements) |
| 当前窗口、目录联动、异步任务、阅读区焦点 | [ContentView.swift](KangxiDictionary/KangxiDictionary/ContentView.swift) |
| 翻页目标、显示页、输入校验和键位 | [ReadingPosition.swift](KangxiDictionary/KangxiDictionary/Models/ReadingPosition.swift) · [PageControls.swift](KangxiDictionary/KangxiDictionary/Views/PageControls.swift) |
| 圆形翻页按钮、页码胶囊、全屏显隐及鼠标跟踪 | [PageControls.swift](KangxiDictionary/KangxiDictionary/Views/PageControls.swift) · [PageControlsRegion.swift](KangxiDictionary/KangxiDictionary/Views/PageControlsRegion.swift) |
| 页码查找、清单解码、沙盒访问和目录提取 | [DatasetCatalog.swift](KangxiDictionary/KangxiDictionary/Models/DatasetCatalog.swift) · [DatasetService.swift](KangxiDictionary/KangxiDictionary/Services/DatasetService.swift) |
| 三级目录、筛选和展开状态 | [ContentsNode.swift](KangxiDictionary/KangxiDictionary/Models/ContentsNode.swift) · [ContentsSidebar.swift](KangxiDictionary/KangxiDictionary/Views/ContentsSidebar.swift) |
| 原图校验、后台解码和等比展示 | [ScanLoader.swift](KangxiDictionary/KangxiDictionary/Services/ScanLoader.swift) · [ScanPageView.swift](KangxiDictionary/KangxiDictionary/Views/ScanPageView.swift) |
| 缩放、平移、手势和菜单 | [ScanViewport.swift](KangxiDictionary/KangxiDictionary/Models/ScanViewport.swift) · [ScanInteraction.swift](KangxiDictionary/KangxiDictionary/Views/ScanInteraction.swift) · [ScanZoomMenu.swift](KangxiDictionary/KangxiDictionary/Views/ScanZoomMenu.swift) |
| 按目录保存和恢复阅读进度 | [ReadingBookmark.swift](KangxiDictionary/KangxiDictionary/Models/ReadingBookmark.swift) · [ContentView.swift](KangxiDictionary/KangxiDictionary/ContentView.swift) |
| 单页标注、图形路径和书名开口 | [AnnotationDecoder.swift](KangxiDictionary/KangxiDictionary/Services/AnnotationDecoder.swift) · [ScanAnnotations.swift](KangxiDictionary/KangxiDictionary/Models/ScanAnnotations.swift) |
| 线框分组、偏好、工具栏和绘制 | [AnnotationLayer.swift](KangxiDictionary/KangxiDictionary/Models/AnnotationLayer.swift) · [AnnotationControls.swift](KangxiDictionary/KangxiDictionary/Views/AnnotationControls.swift) · [ScanAnnotationOverlay.swift](KangxiDictionary/KangxiDictionary/Views/ScanAnnotationOverlay.swift) |
| 字体读取与单页准备 | [BookFonts.swift](KangxiDictionary/KangxiDictionary/Services/BookFonts.swift) · [PreparedPage.swift](KangxiDictionary/KangxiDictionary/Models/PreparedPage.swift) |
| 网格、读序与正文 | [PageDocument.swift](KangxiDictionary/KangxiDictionary/Models/PageDocument.swift) · [PageLayoutBuilder.swift](KangxiDictionary/KangxiDictionary/Services/PageLayoutBuilder.swift) · [Transcript.swift](KangxiDictionary/KangxiDictionary/Models/Transcript.swift) |
| 复刻纸面和文字绘制 | [ReplicaPaper.swift](KangxiDictionary/KangxiDictionary/Models/ReplicaPaper.swift) · [ReplicaRenderer.swift](KangxiDictionary/KangxiDictionary/Views/ReplicaRenderer.swift) · [TranscriptView.swift](KangxiDictionary/KangxiDictionary/Views/TranscriptView.swift) |
| 阅读模式、双栏和偏好 | [ReaderPreferences.swift](KangxiDictionary/KangxiDictionary/Models/ReaderPreferences.swift) · [ReaderModeButton.swift](KangxiDictionary/KangxiDictionary/Views/ReaderModeButton.swift) · [ScanPageView.swift](KangxiDictionary/KangxiDictionary/Views/ScanPageView.swift) |
| 字格命中、读序和复制规则 | [PageSelectionIndex.swift](KangxiDictionary/KangxiDictionary/Models/PageSelectionIndex.swift) · [ReaderSelection.swift](KangxiDictionary/KangxiDictionary/Models/ReaderSelection.swift) · [Transcript.swift](KangxiDictionary/KangxiDictionary/Models/Transcript.swift) |
| 选区高亮、拖选和平移手势 | [SelectionProjection.swift](KangxiDictionary/KangxiDictionary/Models/SelectionProjection.swift) · [ScanInteraction.swift](KangxiDictionary/KangxiDictionary/Views/ScanInteraction.swift) |
| 窗口选区、右键菜单与文本联动 | [SelectionController.swift](KangxiDictionary/KangxiDictionary/Views/SelectionController.swift) · [TranscriptView.swift](KangxiDictionary/KangxiDictionary/Views/TranscriptView.swift) |
| 双栏定位和跨页定位请求 | [SelectionLocation.swift](KangxiDictionary/KangxiDictionary/Models/SelectionLocation.swift) · [ScanViewport.swift](KangxiDictionary/KangxiDictionary/Models/ScanViewport.swift) · [ReadingPosition.swift](KangxiDictionary/KangxiDictionary/Models/ReadingPosition.swift) |
| 分集索引、缓存、匹配与摘要 | [BookSearchStore.swift](KangxiDictionary/KangxiDictionary/Services/BookSearchStore.swift) · [BookSearch.swift](KangxiDictionary/KangxiDictionary/Models/BookSearch.swift) |
| 搜索浮层、窗口会话和结果导航 | [BookSearchPanel.swift](KangxiDictionary/KangxiDictionary/Views/BookSearchPanel.swift) · [BookSearchSession.swift](KangxiDictionary/KangxiDictionary/Views/BookSearchSession.swift) · [ContentView.swift](KangxiDictionary/KangxiDictionary/ContentView.swift) |
| 数据目录、下载管理与进度 | [DownloadManagerView.swift](KangxiDictionary/KangxiDictionary/Views/DownloadManagerView.swift) · [DownloadManifest.swift](KangxiDictionary/KangxiDictionary/Models/DownloadManifest.swift) |
| 发布清单、传输、差量与回滚 | [ModelScopeService.swift](KangxiDictionary/KangxiDictionary/Services/ModelScopeService.swift) · [DatasetDownloadService.swift](KangxiDictionary/KangxiDictionary/Services/DatasetDownloadService.swift) · [DatasetTransaction.swift](KangxiDictionary/KangxiDictionary/Services/DatasetTransaction.swift) |
| 联网补缺与应用更新 | [OnlineResources.swift](KangxiDictionary/KangxiDictionary/Services/OnlineResources.swift) · [AppUpdateService.swift](KangxiDictionary/KangxiDictionary/Services/AppUpdateService.swift) · [NativeInfo.plist](KangxiDictionary/NativeInfo.plist) |
| 勘误、标记与外部链接 | [CorrectionRecord.swift](KangxiDictionary/KangxiDictionary/Models/CorrectionRecord.swift) · [CorrectionService.swift](KangxiDictionary/KangxiDictionary/Services/CorrectionService.swift) · [CorrectionViews.swift](KangxiDictionary/KangxiDictionary/Views/CorrectionViews.swift) · [ReaderLink.swift](KangxiDictionary/KangxiDictionary/Models/ReaderLink.swift) |

目录数据来自 `layout_detection.fish_tail_column.source_register`。清单的 `manifest` 路径相对 `data/`，图片的 `image.path` 相对所属分集目录。定位原图时沿用 `LocalDataset.page(_:)`，通过实际页码确定所属分集，尤其要保留「備考」存放在「補遺」包内的情况。
