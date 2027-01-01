# 康熙字典 · macOS 原生客户端

**第 8 步已实现普通窗口下翻页胶囊自动展开和收缩，待 Xcode 构建、测试和实机验收。** 阅读区底部居中显示可编辑的页码，把鼠标移到页码附近即可展开左右翻页按钮。全屏时胶囊自动隐藏，将鼠标移到阅读区底边即可唤出。换机后先按[第 8 步验收清单](#实机验收清单)复测目录联动、原图切换和胶囊交互。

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

使用 Xcode 27.3 和 macOS 27.3 SDK，最低部署目标为 **macOS 27.2**。应用、单元测试和 UI 测试均继承工程级设置，Debug 和 Release 一致。选中 `KangxiDictionary` 和 `My Mac`。如遇签名错误，在目标的 Signing & Capabilities 中选择本机可用的团队。保留 App Sandbox 的用户所选文件只读权限。按[磁盘和生成文件规范](../../docs/repository-boundary.md#磁盘和生成文件)确认外置工作卷、剩余空间和 Xcode 的 Derived Data 位置后再构建。

### 2. 打开本地数据集

原图和标注需要单独准备。挂载存放 [kxzd-ocr-dataset](https://github.com/jiaowenjun/kxzd-ocr-dataset) 的移动盘，或使用另一份本地副本。版本参见 [dataset.lock.json](../../dataset.lock.json)。若沿用原工作盘，根目录为 `/Volumes/GujiOCR-Work/kxzd-ocr-dataset/repo`。换盘后检查符号链接和下列文件是否可读。

也可直接选择 Tauri 下载器使用的目录。当前换机时核对的是 `~/Library/Application Support/ink.weimo.kxzd-dataset/modelscope/65d464d8`，已安装 v0.0.8 的「子集」和「補遺」。其他机器以下载器显示的实际目录为准。原生客户端只读用户选择的目录，不会自动下载缺失的分集。

在 Xcode 按 ⌘R，随后按 ⌘O 或点击右上角的文件夹按钮，选择**包含 `data/catalog.json` 的根目录**。可在文件选择器按 ⇧⌘G 输入路径。目前每次启动都要重新选择目录，无需启动 Web 服务。以子集第 310 页为例。

```text
数据集根目录/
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

在 Xcode 按 ⌘U 即可运行测试。单元测试目标包括[目录、原图和布局测试](KangxiDictionary/KangxiDictionaryTests/KangxiDictionaryTests.swift)与[翻页、跳页和悬浮控件测试](KangxiDictionary/KangxiDictionaryTests/ReadingPositionTests.swift)，共 27 个测试，无需安装真实数据集。若只想运行单元测试，可在 Viewer 仓库根目录使用下列命令。它只为当前命令指定完整的 Xcode，适用于默认开发工具仍指向 Command Line Tools 的机器。

以下路径沿用原工作盘。先运行 `df -h /Volumes/GujiOCR-Work/kxzd-dataset-viewer/{tmp,var}`，确认两个目录均位于已挂载的外置卷。如果换了卷名，请同步调整检查路径和 `work`。

```sh
(
  set -e
  export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
  work=/Volumes/GujiOCR-Work/kxzd-dataset-viewer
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

**第 8 步的检查记录**　本机系统为 macOS 27.2，Xcode 和 SDK 为 27.3。移动翻页控件前，Xcode 已成功构建最低系统版本为 27.2 的应用。加入胶囊自动收缩后，分别对应用源码、合并了单元测试的应用源码做了 Swift 类型检查，两次均通过。检查复用了本机为 27.3 预编译的 Clang 模块。另用 Swift 解释器在内存中复核了 6 组断言，覆盖两种窗口模式的显隐与延迟、模式切换、焦点和辅助功能、鼠标感应范围，均通过。

**待验收**　检查时外置工作盘未接入，尚未在 Xcode 中构建新版、运行完整测试或验收界面。工作卷就绪后，在本机选择 `KangxiDictionary` 和 `My Mac`，按 ⌘R 重新构建并验收悬浮胶囊，按 ⌘U 运行测试。

**加入翻页控件前的记录**　原开发机已确认第 6 步的三级目录，核对了第 7 步中 290 个目录项对应的 276 张起始页原图路径，并抽查 8 张原图的摘要和尺寸。当时 Xcode 27.3 构建和原有 8 个单元测试通过，其中 3 个覆盖阅读区布局。

下表是原开发机第 310 页的实测基线。移到阅读区底部后，重点核对胶囊显隐前后的原图高度和位置。

| 窗口或屏幕大小 | 检查结果 |
| --- | --- |
| 1100 × 710 pt | 原图高度从 634 pt 增至 702 pt，上下各留 4 pt。 |
| 850 × 940、760 × 910 pt | 侧边栏展开时，原图避开右上角文件夹按钮。 |
| 780 × 960 pt | 收起侧边栏后，原图避开左上角系统按钮。 |
| 1920 × 1080 pt 全屏 | 已验证进入与退出全屏。侧边栏收起时，原图高 1072 pt。 |

用完整的 v0.0.8 数据检查以下行为。若只安装了部分分集，数量和首个可读页会随之变化。当前没有持久化目录索引，每次打开都会重新读取标注。移动硬盘上可能需要等待，已显示的分集可以先选，程序会优先整理选中的分集。

- [ ] 打开数据集后先显示第 310 页。后台整理目录时，进度占用侧边栏底部的独立区域。完成后应有 13 个分集包、6,774 个可读页。
- [ ] 展开「子集 → 子集上」，依次选择「一部」「丨部」「亠部」，原图和侧边栏底部的页码应同步切换到第 312、330、374 页。快速切换后只显示最后选中的页。
- [ ] 筛选「人部」，应能看到上级路径「子集 → 子集中」。清空筛选后恢复原来的展开状态。这里搜索的是目录名，正文检索尚未实现。
- [ ] 选择「備考總目」应显示第 7536 页。它和「補遺」共用一个分集包，因此 13 个包会生成 14 个顶层目录，共 62 卷、214 个部首。
- [ ] 拖动窗口边缘，确认扫描图等比完整显示。缺图时应有说明，读取失败时可重试。用 ⌘O 选错目录时，保留上次成功打开的数据集。
- [ ] 收起、展开侧边栏并缩窄窗口，检查顶部按钮是否避开书页。进入全屏，工具栏应自动隐藏，指针移到屏幕顶部时重新显示。
- [ ] 在新 Mac 上确认 27 个单元测试全部通过。UI 测试仍是模板，窗口交互需手动检查。

## 分步实现计划

下一步先完成第 7～9 步的换机验收，修复反馈并记录结果。随后进入第 10 步，加入缩放、平移和阅读位置恢复。

| 步骤 | 状态 | 目标 |
| --- | --- | --- |
| 1–2 | 已完成 | 创建 SwiftUI macOS App 工程，在 My Mac 运行模板窗口。 |
| 3–4 | 已完成 | 用 `NavigationSplitView` 搭建侧边栏和阅读区，完成分集选择及筛选。 |
| 5 | 已完成 | 用系统文件夹选择器、文件菜单和 ⌘O 打开数据集，从总目录读取真实分集。 |
| 6 | 已完成 | 读取各集清单和覆盖表，从鱼尾栏提取卷名与部首，后台逐集构建可筛选的目录树。 |
| 7 | 已实现，待验收 | 按起始页定位原图，校验 SHA-256 和尺寸，后台解码，处理快速切换、缺图和重试。 |
| 8 | 已实现，待验收 | 独立维护当前页，实现前后翻页、页码输入、快捷键和目录联动。底部胶囊在普通窗口自动收缩，全屏自动隐藏。 |
| 9 | 已实现，待复测 | 透明工具栏、原生悬浮按钮、全屏自动隐藏和扫描图避让。 |
| 10 | 计划 | 支持缩放、平移、适合整页与版框，恢复上次阅读位置和显示设置。 |
| 11 | 计划 | 解析单页标注，将原图坐标映射到显示区域，支持版框、行、字格和书名框等图层。 |
| 12 | 计划 | 接入配套字体，提供原图、复刻排版和纯文本模式，支持左右对照。 |
| 13 | 计划 | 按读序选字、跨列拖选、复制和定位。两侧选区联动，连续高亮选区内部的空格。 |
| 14 | 计划 | 实现正文索引、结果跳转、生僻字查询和勘误定位。按分集缓存索引并处理数据更新。 |
| 15 | 计划 | 对照桌面端补齐数据集下载与更新、应用更新、勘误提交和阅读链接。 |
| 16 | 计划 | 完成键盘与辅助功能、深浅色、离线和大数据集回归，验证签名、打包及分发。 |

## 第 8 步 翻页与跳页

阅读区底部的 Liquid Glass 胶囊展开后，从左到右依次是「下一页」、可编辑的原书页码和「上一页」。右上角保留「打开数据集」。点击扫描图可让阅读区获得键盘焦点。翻页方向与[桌面端](../dataset-viewer/src/page-turn.ts)一致。

| 窗口模式 | 鼠标移入 | 鼠标移出 |
| --- | --- | --- |
| 普通窗口 | 移到页码或左右箭头所在位置，胶囊立即开始向两侧展开 | 300 毫秒后收缩，只保留可编辑页码 |
| 全屏 | 移入阅读区底部 72 pt 内任意位置，直接显示完整胶囊 | 500 毫秒后整个胶囊淡出 |

在延迟期间移回鼠标会取消收起。胶囊内的控件有焦点、跳页错误提示打开或 VoiceOver 启用时，两个模式都保持展开。键盘翻页不会改变胶囊状态。

| 操作 | 预期行为 |
| --- | --- |
| 左箭头按钮、← 或 Page Down | 打开下一可读页 |
| 右箭头按钮、→ 或 Page Up | 打开上一可读页 |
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
- [ ] 普通窗口下默认只显示页码。鼠标移入后从页码向两侧展开，移到任一箭头可连续翻页，页码位置不变。移开约 300 毫秒后收缩，期间移回不应闪动。鼠标经过阅读区左下角、右下角时保持紧凑。
- [ ] 直接点击紧凑态的页码，输入时移开鼠标，确认焦点、光标和草稿保留。尝试无效页码、Return 和 Esc。回到阅读区用键盘翻页，紧凑态只更新页码。
- [ ] 展开、收起或拖宽侧边栏，确认胶囊及鼠标感应区随阅读区居中，原图不随胶囊伸缩而移位。复测上表尺寸，并在 760 × 500 pt 小窗口中打开第 7495 页，查看胶囊边缘、阴影与底部版框的间隔。
- [ ] 进入全屏后，鼠标靠近顶部只唤出系统工具栏，靠近阅读区底部任意位置唤出完整胶囊。移开约半秒后胶囊淡出，期间移回则保持显示。退出全屏后，鼠标远离胶囊时只显示页码。
- [ ] 全屏编辑页码时移开鼠标，确认输入框仍可用。试用错误提示、Return 和 Esc。胶囊隐藏时快捷键仍可翻页，点击底部空白处能让阅读区获得焦点。
- [ ] 已经全屏时用 ⌘O 打开数据集，确认不会闪现紧凑态，底部唤出正常。并排打开两个窗口，只让一个全屏，检查另一个窗口仍可独立展开、收缩。
- [ ] 开启「减弱动态效果」后，确认胶囊直接切换状态。启用 VoiceOver，确认两个模式下均能访问页码和翻页按钮。

## 第 9 步 阅读区与工具栏

保留系统窗口按钮、侧边栏开关和右上角的「打开数据集」按钮。工具栏背景透明，按钮沿用系统 Liquid Glass 样式，全屏时由系统管理显隐。目录筛选位于侧边栏顶部，当前目录和页码显示在侧边栏底部。

扫描图等比显示，上下各留 4 pt，左右至少各留 12 pt。顶部只避开系统控件和文件夹按钮。优先让书页在两侧控件之间居中，必要时横移。窄窗口下若放到按钮下方能显示更大的书页，就为工具栏留出高度。全屏隐藏工具栏后恢复整页可用高度。

底部胶囊使用 SwiftUI 的 `overlay(alignment: .bottom)` 和 `glassEffect(.regular, in: .capsule)`，高 36 pt、距底边 12 pt，不给扫描图增加底部边距。普通窗口下，胶囊用约 180 毫秒在 64 pt 和 136 pt 两种宽度之间过渡，始终保留同一个居中的页码框。开启「减弱动态效果」后取消过渡动画，保留移出延迟。

每个窗口用 AppKit 的 `NSTrackingArea` 独立跟踪鼠标。普通窗口的感应区固定为展开时的 136 × 36 pt，与胶囊宽度动画无关。全屏时覆盖阅读区底部整条 72 pt。跟踪视图不拦截书页点击。切换全屏或调整阅读区大小时会重新计算感应范围和鼠标位置。

已用独立脚本按本机 748 页的机器标注、6 种窗口尺寸和 4 种侧边栏宽度估算整页布局。760 × 500 pt 下第 7495 页的余量最小，版框底边到窗口底边约 51 pt，扣除胶囊及下方间距 48 pt 后约剩 3 pt。估算未计玻璃阴影。其他分集和第 10 步放大、平移后的页面需另行验证。

## 代码定位

| 要改的行为 | 从这里开始 |
| --- | --- |
| 窗口、文件菜单、⌘O | [KangxiDictionaryApp.swift](KangxiDictionary/KangxiDictionary/KangxiDictionaryApp.swift) |
| 当前窗口、目录联动、异步任务、阅读区焦点 | [ContentView.swift](KangxiDictionary/KangxiDictionary/ContentView.swift) |
| 翻页目标、显示页、输入校验和键位 | [ReadingPosition.swift](KangxiDictionary/KangxiDictionary/Models/ReadingPosition.swift) · [PageControls.swift](KangxiDictionary/KangxiDictionary/Views/PageControls.swift) |
| 底部胶囊、全屏显隐及鼠标跟踪 | [PageControls.swift](KangxiDictionary/KangxiDictionary/Views/PageControls.swift) · [PageControlsRegion.swift](KangxiDictionary/KangxiDictionary/Views/PageControlsRegion.swift) |
| 页码查找、清单解码、沙盒访问和目录提取 | [DatasetCatalog.swift](KangxiDictionary/KangxiDictionary/Models/DatasetCatalog.swift) · [DatasetService.swift](KangxiDictionary/KangxiDictionary/Services/DatasetService.swift) |
| 三级目录、筛选和展开状态 | [ContentsNode.swift](KangxiDictionary/KangxiDictionary/Models/ContentsNode.swift) · [ContentsSidebar.swift](KangxiDictionary/KangxiDictionary/Views/ContentsSidebar.swift) |
| 原图校验、后台解码和等比展示 | [ScanLoader.swift](KangxiDictionary/KangxiDictionary/Services/ScanLoader.swift) · [ScanPageView.swift](KangxiDictionary/KangxiDictionary/Views/ScanPageView.swift) |

目录数据来自 `layout_detection.fish_tail_column.source_register`。清单的 `manifest` 路径相对 `data/`，图片的 `image.path` 相对所属分集目录。定位原图时沿用 `LocalDataset.page(_:)`，通过实际页码确定所属分集，尤其要保留「備考」存放在「補遺」包内的情况。
