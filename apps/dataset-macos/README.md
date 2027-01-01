# 康熙字典 · macOS 原生阅读器

SwiftUI 和 AppKit 负责窗口、菜单与侧边栏，Image I/O 解码原图，Core Graphics 和 Core Text 绘制扫描图和复刻页。直接读取本地数据集，无需安装前端依赖或启动 Web 服务。应用标识为 `ink.weimo.kxzd.reader`，可与 Tauri 版并存。

## 打开书页

1. 在 Xcode 打开 [KangxiReader.xcodeproj](KangxiReader.xcodeproj)，选中共享方案 **KangxiReader** 和 **My Mac**。在本工作区请先将 Xcode 的 Derived Data 位置设在外置工作盘，或使用下方脚本。
2. 按 ⌘R。开发方案首次启动时会尝试读取 Viewer 仓库同级的 `kxzd-ocr-dataset/`。应用优先使用手动选择过的目录。
3. 在独立应用里，用 ⌘O 选择包含 data 和 fonts 的数据集根目录。程序记住手动打开的目录、页码、阅读模式、版框范围和图层。可通过环境变量 KXZD_DATASET_DIR 临时指定其他路径，不会改写上次手动选择的目录。

首次优先打开第 312 页。阅读范围从第 310 页起，按覆盖表跳过已确认的空白页。没有子集时从已安装分集的首个可读页开始。翻页时保留旧页，等新页原图和标注准备好后一起切换。两者分别校验，缺失一侧时另一侧仍可用。移动盘重新挂载后可以按 ⌘R 重新读取。

| 操作 | 方式 |
| --- | --- |
| 翻页 | ← 下一页，→ 上一页 |
| 跳页或换集 | 在工具栏页码框输入页码并回车，或使用分集菜单和三级目录 |
| 搜索正文 | ⌘F 聚焦搜索框，回车打开首条。⌘E 搜索选字，⌘G 和 ⇧⌘G 切换结果 |
| 定位生僻字 | 在侧边栏按字形或码位筛选私用区字符，选择页码和出现次序 |
| 查看原图、排版或纯文本 | ⌘1、⌘2、⌘3 |
| 显示标注 | 在图层按钮或“阅读”菜单里切换内框线、大字行、小字行、版心、大字、小字、带圈大字和书名框 |
| 选字 | 点击、拖选或在同一栏按住 ⇧ 再点选尾字。纯文本中可选取合字的一部分 |
| 复制 | ⇧⌘C 复制选字，保留词条分隔。⇧⌘L 复制网页版阅读链接，选字时链接中包含原文及位置 |
| 缩放与平移 | ⌘↑、⌘↓、触控板捏合或 ⌘ 滚轮。放大后滚动或按住 ⌥ 拖动 |
| 适合版框、查看整张原图 | ⌘0、⌘9。点击底栏百分比可恢复当前范围 |
| 勘误 | 在选字操作栏核对原图裁片并标记字格。侧边栏可以浏览、筛选公开记录，点选后回到原文 |
| 下载管理 | ⇧⌘D 选择目标文件夹，勾选分集或清空选择后仅下载字体。支持暂停、继续和检查数据集更新 |

## 本地、在线和下载

- 本地阅读只读数据目录。支持分集清单、覆盖表、逐页标注和原始 JPEG。已下载的目录只开放下载记录中完成的分集。版本切换期间暂停打开，站点构建后的分桶目录不在支持范围。
- 目录、搜索和生僻字索引在后台按集建立。优先复用有效缓存，缺失时读取本地标注。文件标识、大小或纳秒修改时间变化会触发重建，也可用“文件 → 重建本地索引”。搜索忽略空白，保留异体字与私用区码位。连续页面间可跨页命中，缺页、换卷和换部时断开。按命中起始页计数，列出前 100 页。
- 启动页的“在线阅读”和分集菜单的“联网补缺”只在当前会话生效。优先使用本地文件，按需读取 [固定 ModelScope 清单](../dataset-desktop/src/modelscope.json) 中的标注和扫描图，校验长度与 SHA-256。可另行获取两份武英殿字体。字体只在应用内使用。在线缓存与原数据分开。
- 打开“勘误”侧栏会读取 weimo.ink 的公开记录。点“公开提交”会发送所选原文、页码、UTF-16 范围、位置及标记字格，不上传图片或本地路径。回跳时会校验文字，版本不一致时不会套用错误选区。
- 下载面板用标准输入输出和随应用签名的 kangxi-transfer 进程交换 JSON，复用 [Tauri 下载实现](../dataset-desktop/src/download.rs) 的断点续传、内容校验、分集索引和更新事务。下载需选择独立文件夹，源码仓库根目录仅供阅读。关闭面板可在后台下载，退出应用会请求暂停。重开面板可继续未完成批次，暂停的数据更新可再次检查并应用。校验、修复及更新可能替换与清单不符的文件。
- 缓存路径可用 KXZD_CACHE_DIR 指定。当前工作区使用外置工作卷下的 kxzd-dataset-viewer/var/macos-cache，其他机器默认使用用户的应用缓存目录。请保留下载目录中的 .kxzd-* 文件。

## 构建和测试

在 apps/dataset-macos 下运行。脚本核对挂载卷，将 DerivedData、Rust 构建目录和临时文件放在 /Volumes/GujiOCR-Work/kxzd-dataset-viewer 下。需要含 macOS 26 或更新 SDK 的 Xcode 和当前机器架构的 Rust / Cargo 工具链。首次构建可能需要下载 Cargo 依赖。最低系统目标为 macOS 13.3，本机验证环境为 Xcode 27.3 和 Apple Silicon。

```sh
./build.sh
./build.sh test
./build.sh engine-test
./build.sh release
```

默认构建不附带转写副本。在线模式仅检索已安装和已缓存的页面。需要未下载页面的全书搜索时，将 KXZD_ONLINE_INDEX_DIR 设为 [Viewer 导入脚本](../dataset-viewer/scripts/import-data.ts) 对同版数据生成的目录，内含 search-data.json 和 toc-data.json。也可在 Xcode 中用同名自定义构建设置。独立构建示例如下。

```sh
KXZD_ONLINE_INDEX_DIR=/Volumes/GujiOCR-Work/kxzd-dataset-viewer/var/generated/0b1d7c7e/from-310 ./build.sh release
```

XCTest 通过 KXZD_TEST_DATASET 读取 Viewer 同级的本地仓库，集成测试以 [锁定数据](../../dataset.lock.json) v0.0.8 为准。没有完整数据集时，请留意集成测试的跳过提示。可用第 312 页核对三视图联动，第 319–320 页搜索“又集韻其古作丌”，第 362 页核对合字，第 3466 页核对上抬字。

界面使用系统[侧边栏](https://developer.apple.com/design/human-interface-guidelines/sidebars)、[工具栏](https://developer.apple.com/design/human-interface-guidelines/toolbars)和搜索框。macOS 26 及以上为底部操作组使用 [Liquid Glass](https://developer.apple.com/documentation/swiftui/applying-liquid-glass-to-custom-views)，较早版本使用系统材质。保留原生浅色和深色外观，书页保持纸张底色。应用图标复用[桌面端图标](../dataset-desktop/icons/icon.icns)。

当前为本机签名版本，未接入应用自身的自动更新。首页 iframe 不在实现范围。
