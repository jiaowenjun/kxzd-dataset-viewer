# 康熙字典 · macOS 原生阅读器

第一阶段提供本地阅读。界面使用 SwiftUI 和 AppKit，原图由 Image I/O 解码，复刻使用 Core Graphics 和 Core Text。程序只读数据目录，无需运行 Web 服务、安装前端依赖或导入数据副本。应用标识为 `ink.weimo.kxzd.reader`，可与 Tauri 版并存。

## 打开书页

1. 在 Xcode 打开 [KangxiReader.xcodeproj](KangxiReader.xcodeproj)，选中共享方案 **KangxiReader** 和 **My Mac**。在此工作区请先将 Xcode 的 Derived Data 位置设在外置工作盘，或使用下方脚本。
2. 按 ⌘R。开发方案首次启动时会尝试读取 Viewer 仓库同级的 `kxzd-ocr-dataset/`。应用优先使用手动选择过的目录。
3. 单独打开应用时，用 ⌘O 选择包含 `data/` 和 `fonts/` 的本地数据集根目录。手动选择成功后，程序会在自己的 UserDefaults 中记住路径与页码。支持用环境变量 `KXZD_DATASET_DIR` 临时指定路径，此时不会改写上次手动选择的目录。

首次优先打开第 312 页。目录从第 310 页起，按覆盖表跳过已确认的空白页。没有子集时从已安装分集的首个可读页开始。打开其他页时保留当前页，待新页准备好后一起切换。原图和标注分别校验，缺失一侧时另一侧仍可用。移动盘重新挂载后可按 ⌘R 重新读取。

| 操作 | 方式 |
| --- | --- |
| 翻页 | ← 下一页，→ 上一页 |
| 跳页或换集 | 在工具栏页码框输入页码并回车，或从分集菜单选择分集 |
| 查看原图、排版或纯文本 | ⌘1、⌘2、⌘3 |
| 显示原图标注 | 用工具栏图层按钮分别切换内框线、大字行、小字行、版心、大字、小字、带圈大字和书名框 |
| 选字 | 在原图或复刻页点击、拖选，或在同一栏按住 ⇧ 再点选尾字。在纯文本中可选取合字的一部分 |
| 复制 | 选字后点击底栏「复制」或按 ⇧⌘C。文本栏还支持系统原生选区复制 |
| 缩放与平移 | ⌘↑、⌘↓、触控板捏合或 ⌘ 滚轮。放大后滚动或按住 ⌥ 拖动 |
| 适合版框、查看整张原图 | ⌘0、⌘9。点击底栏百分比可恢复当前范围 |

## 本工作区的构建与测试

在 `apps/dataset-macos/` 执行以下命令。脚本检查移动工作卷，将 DerivedData、模块缓存和临时文件放到 `/Volumes/GujiOCR-Work/kxzd-dataset-viewer/`，无需切换系统开发工具路径。最低运行目标为 macOS 13.3，使用 Xcode 16 或更新版本的工程格式，本机验证环境为 Xcode 27.3 和 Apple Silicon。

```sh
./build.sh            # Debug
./build.sh test       # XCTest，测试宿主使用 macOS 14 或更新版本的测试框架
./build.sh release    # 本地 Release 应用，末行输出 .app 路径
```

测试方案的 `KXZD_TEST_DATASET` 默认指向与 Viewer 同级的数据仓库。集成测试按 [锁定数据](../../dataset.lock.json) v0.0.8 的完整目录编写，未放置数据集时会跳过依赖真实页面的测试。可用第 312 页验证三视图选字，第 362 页验证圈字和合字，第 3466 页验证上抬字，另可从第 328 页向后翻页确认跳过第 329 页。

## 数据与边界

- 读取 `data/catalog.json`、各分集的 `manifest.json`、`labels/coverage.json`、`labels/annotations/kwyd-XXXXX.json` 及清单指定的 JPEG。兼容只装有部分完整分集的目录。目录须含源数据结构，站点构建后的分桶目录不在本阶段范围内。
- 使用 `fonts/kxzd-wyd-large.ttf` 和 `fonts/kxzd-wyd-small.ttf`。两套字形互补，仅在进程内加载。缺少字体时生僻字可能无法正确显示。
- 对照 [Web 端字格解析](../dataset-viewer/src/page-document.ts) 和 [复刻网格](../dataset-viewer/src/renderer/page-layout.ts)，按列和读序映射原图多边形、16 × 24 网格和 UTF-16 选区。标注的 `text_span_cp` 不能直接作为展示文本偏移。
- 复用现有桌面端的 [应用图标](../dataset-desktop/icons/icon.icns)。没有随应用分发扫描图、标注或字体。
- 第一阶段未实现首页 iframe、在线补缺、下载和更新、全书检索、勘误及生僻字专题页。
