# 康熙字典 · macOS 原生客户端

**已实现前 7 步，并提前完成第 9 步的阅读区布局。** 现在可以打开本地数据集，按「集 → 卷 → 部」选择目录项，查看对应起始页的扫描原图。换机后先验证原图和工具栏，再做[第 8 步的翻页与跳页](#第-8-步-翻页与跳页)。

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

建议沿用 Xcode 27.3，工程的 macOS 部署目标为 27.3。选中 `KangxiDictionary` 和 `My Mac`。如遇签名错误，在目标的 Signing & Capabilities 中选择本机可用的团队。保留 App Sandbox 的用户所选文件只读权限。沿用外置盘工作区时，先确认卷已挂载并检查 Xcode 的 Derived Data 位置。

### 2. 打开本地数据集

原图和标注需要单独准备。挂载存放 [kxzd-ocr-dataset](https://github.com/jiaowenjun/kxzd-ocr-dataset) 的移动盘，或使用另一份本地副本。版本参见 [dataset.lock.json](../../dataset.lock.json)。若沿用原工作盘，根目录为 `/Volumes/GujiOCR-Work/kxzd-ocr-dataset/repo`。换盘后检查符号链接和下列文件是否可读。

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

在 Xcode 按 ⌘U 即可运行测试。若只想运行 [KangxiDictionaryTests](KangxiDictionary/KangxiDictionaryTests/KangxiDictionaryTests.swift)，可在 Viewer 仓库根目录使用下列命令。它只为当前命令指定完整的 Xcode，适用于默认开发工具仍指向 Command Line Tools 的机器。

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

第 6 步的三级目录已在本机运行确认。第 7 步已核对 290 个目录项对应的 276 张起始页原图路径，并抽查 8 张原图的摘要和尺寸。Xcode 27.3 构建和 8 个单元测试通过，其中 3 个覆盖阅读区布局。

第 310 页的本机实测结果如下。换机后优先检查**全屏时指针移到顶部能否唤出工具栏，移开后能否再次隐藏**。这项交互还没有手动验证。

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
- [ ] 在新 Mac 上确认 8 个单元测试全部通过。UI 测试仍是模板，窗口交互需手动检查。

## 分步实现计划

下一步做第 8 步。加入翻页控件后，复测第 9 步的窄窗口和全屏布局。

| 步骤 | 状态 | 目标 |
| --- | --- | --- |
| 1–2 | 已完成 | 创建 SwiftUI macOS App 工程，在 My Mac 运行模板窗口。 |
| 3–4 | 已完成 | 用 `NavigationSplitView` 搭建侧边栏和阅读区，完成分集选择及筛选。 |
| 5 | 已完成 | 用系统文件夹选择器、文件菜单和 ⌘O 打开数据集，从总目录读取真实分集。 |
| 6 | 已完成 | 读取各集清单和覆盖表，从鱼尾栏提取卷名与部首，后台逐集构建可筛选的目录树。 |
| 7 | 已实现，待验收 | 按起始页定位原图，校验 SHA-256 和尺寸，后台解码，处理快速切换、缺图和重试。 |
| 8 | 下一步 | 独立维护当前页，实现前后翻页、页码输入、快捷键和目录联动。 |
| 9 | 已提前实现 | 透明工具栏、原生悬浮按钮、全屏自动隐藏和扫描图避让。 |
| 10 | 计划 | 支持缩放、平移、适合整页与版框，恢复上次阅读位置和显示设置。 |
| 11 | 计划 | 解析单页标注，将原图坐标映射到显示区域，支持版框、行、字格和书名框等图层。 |
| 12 | 计划 | 接入配套字体，提供原图、复刻排版和纯文本模式，支持左右对照。 |
| 13 | 计划 | 按读序选字、跨列拖选、复制和定位。两侧选区联动，连续高亮选区内部的空格。 |
| 14 | 计划 | 实现正文索引、结果跳转、生僻字查询和勘误定位。按分集缓存索引并处理数据更新。 |
| 15 | 计划 | 对照桌面端补齐数据集下载与更新、应用更新、勘误提交和阅读链接。 |
| 16 | 计划 | 完成键盘与辅助功能、深浅色、离线和大数据集回归，验证签名、打包及分发。 |

## 第 8 步 翻页与跳页

目前 [ContentView.swift](KangxiDictionary/KangxiDictionary/ContentView.swift) 用 `selectedPath.last?.page` 驱动原图和侧边栏页码。这个值始终是目录项的起始页。例如第 312、313 页都属于「一部」，只改变目录选择无法翻到第 313 页。

1. **建立可读页序列。** 按 `LocalDataset.collections` 的顺序合并各集 `pages`。现有加载逻辑已排除第 310 页以前的页目和覆盖表中标为 `blank` 的页。按序列下标翻页，保留缺图页的提示。
2. **让每个窗口独立保存当前页。** 选目录时跳到起始页。翻页或输入页码时，原图、侧边栏页码和页码框都读取当前页。按每层起始页不超过当前页的最后一个节点推导目录路径。后台补齐子树时只更新路径，避免把读者送回卷首。
3. **加入原生工具栏和键盘操作。** 在阅读区按 ← 或 Page Down 到下一页，按 → 或 Page Up 到上一页，方向与[桌面端](../dataset-viewer/src/page-turn.ts)一致。页码框按回车确认。搜索框、页码框或侧边栏获得焦点时保留各自的按键行为。
4. **先测边界。** 完整数据下，312 → 313 应保留「一部」，328 → 330 应跳过空白页并切到「丨部」，776 → 792 应跨到丑集。第 310 页禁用上一页，第 7731 页禁用下一页。输入无效、空白或未安装的页码时给出提示并保留当前页。

## 第 9 步 阅读区与工具栏

保留系统窗口按钮、侧边栏开关和右上角的「打开数据集」按钮。工具栏背景透明，按钮沿用系统 Liquid Glass 样式，全屏时由系统管理显隐。目录筛选位于侧边栏顶部，当前目录和页码显示在侧边栏底部。

扫描图等比显示，上下各留 4 pt，左右至少各留 12 pt。优先让书页在两侧控件之间居中，必要时横移。窄窗口下若放到按钮下方能显示更大的书页，就为工具栏留出高度。第 8 步加入翻页控件时，需要重新核对按钮所占宽度和书页避让范围。

## 代码定位

| 要改的行为 | 从这里开始 |
| --- | --- |
| 窗口、文件菜单、⌘O | [KangxiDictionaryApp.swift](KangxiDictionary/KangxiDictionary/KangxiDictionaryApp.swift) |
| 当前页、选中项、异步目录任务、工具栏 | [ContentView.swift](KangxiDictionary/KangxiDictionary/ContentView.swift) |
| 页码查找、清单解码、沙盒访问和目录提取 | [DatasetCatalog.swift](KangxiDictionary/KangxiDictionary/Models/DatasetCatalog.swift) · [DatasetService.swift](KangxiDictionary/KangxiDictionary/Services/DatasetService.swift) |
| 三级目录、筛选和展开状态 | [ContentsNode.swift](KangxiDictionary/KangxiDictionary/Models/ContentsNode.swift) · [ContentsSidebar.swift](KangxiDictionary/KangxiDictionary/Views/ContentsSidebar.swift) |
| 原图校验、后台解码和等比展示 | [ScanLoader.swift](KangxiDictionary/KangxiDictionary/Services/ScanLoader.swift) · [ScanPageView.swift](KangxiDictionary/KangxiDictionary/Views/ScanPageView.swift) |

目录数据来自 `layout_detection.fish_tail_column.source_register`。清单的 `manifest` 路径相对 `data/`，图片的 `image.path` 相对所属分集目录。定位原图时沿用 `LocalDataset.page(_:)`，通过实际页码确定所属分集，尤其要保留「備考」存放在「補遺」包内的情况。
