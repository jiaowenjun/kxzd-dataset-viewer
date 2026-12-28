# 项目边界、迁移方案与维护规范

## 结论

将数据集和查看器拆成两个 Git 仓库是合理的。数据标注、原图和字体体积较大且更新较慢，查看器代码较小并持续快速迭代。独立仓库可以让 Web、桌面端的代码评审、构建和发布不再经过数据仓库的日常开发流程。

拆仓后仍需保留一个清楚的数据接口。查看器必须针对一个不可变的数据集版本构建，并记录数据版本、格式版本、Hugging Face revision 和校验摘要。单纯移动源码目录不会消除查看器对清单、单页标注、图片和字体的依赖。

旧版 `kxzd-dataset` 的 v0.0.1 GitHub Release 提供压缩标注和预览资源，Hugging Face 数据集 commit `f83e183c8ee1360be79618ed5f54e80218adfb8c` 提供配套高清数据。它们是历史下载来源。当前数据维护仓库为 [`kxzd-ocr-dataset`](https://github.com/jiaowenjun/kxzd-ocr-dataset)，使用总目录和分集清单管理源数据。

## 两个仓库的职责

| 范围 | `kxzd-ocr-dataset` | `kxzd-dataset-viewer` |
| --- | --- | --- |
| 正式内容 | 原始扫描、单页标注、页面清单、覆盖范围、字体及其来源和许可记录 | Web 与桌面应用源码、应用测试、图目录和检索功能 |
| 规范 | 页面 ID、分集清单、标注格式、数据校验规则和数据版本变更记录 | 当前分集数据接口、查看器构建和发布记录 |
| 工具 | 原图导入、标注校验、数据集打包和数据发布 | Web 构建、桌面打包、数据下载目录生成、站点组装和部署 |
| 发布 | 数据 GitHub Releases、Hugging Face 快照及数据镜像 | Web 站点包、macOS 与 Windows 安装包，并将同一发布包同步到 Gitee Releases |
| 不负责 | Web/Tauri 源码、桌面安装包和查看器站点发布 | 正式标注、原始扫描收藏、数据集版本命名和数据内容更正 |

### `kxzd-ocr-dataset` 保留内容

- `data/catalog.json`、`data/<集名>/manifest.json`、`images/`、`labels/` 和 `fonts/` 中的正式数据及来源说明。
- 单页标注格式、页面身份规则、数据覆盖统计、数据变更日志。
- 数据检查、打包和校验脚本，包括面向 GitHub Releases 与 Hugging Face 的数据包生成。
- 数据发布中的原图包、标注包、清单、摘要和数据集卡。
- v0.0.1 等历史数据发布记录。旧 GitHub Pages 站点应标注为历史查看器快照，并在替代站点验收前保留可访问性。

### `kxzd-dataset-viewer` 负责内容

- `apps/dataset-viewer/` 的 React、TypeScript、Vite 源码和 Web 查看器测试。
- `apps/dataset-desktop/` 的 Tauri、Rust 源码、下载器、桌面配置和平台构建工作流。
- 从指定数据集版本生成目录、检索索引、网页预览和站点目录的应用侧代码。
- txy 的站点配置、部署与回滚，以及 Web 和桌面应用发布。页面加载时序见[页面加载流程与时序规范](page-load-sequence.md)。
- `dataset.lock.json` 一类的数据输入锁定文件，记录每个正式查看器版本使用的数据快照。

查看器可以生成适合展示和搜索的派生文件。派生文件要能从指定数据集快照重复生成，不能作为正式标注的另一个编辑入口。全量扫描图、正式标注和字体源文件不复制到查看器仓库。

## 仓库间的数据接口

### 输入必须可追溯

当前 `dataset.lock.json` 记录数据仓库地址、固定提交、标注格式、总目录摘要、逐集清单摘要、GitHub Release 地址和 Hugging Face revision。正式完整站点构建读取该提交的 checkout，并要求其中没有未提交或未跟踪文件。Windows 工作流也按锁定提交检出数据。

锁文件的当前字段如下。

| 字段 | 用途 |
| --- | --- |
| `sourceCommit` | 数据仓库中不可变的 Git 提交 |
| `releaseVersion` | 对应的数据 Release 版本，尚未指定时为 `null` |
| `annotationFormat` | 当前单页标注格式版本 |
| `catalogSha256` | 确认分集总目录来自预期提交 |
| `collections[].manifestSha256` | 确认每集页目、图片摘要和路径来自预期清单 |
| `published.legacyRelease` | 旧数据仓库 v0.0.1 的历史 GitHub Release 地址 |
| `published.huggingFaceRevision` | Hugging Face 数据集不可变 commit SHA |

正式构建不得读取 `kxzd-ocr-dataset/main`、HF `main` 或 `latest` 等可变引用。查看器直接通过 `data/catalog.json` 和每个 `data/<集名>/manifest.json` 读取分集格式。`DATASET_GENERATED_DIR` 只存放检索与目录索引等构建生成内容。正式完整站点构建从锁定 Git 提交读取清单、标注、原图和字体，并检查总目录及逐集清单摘要。锁文件尚未逐个记录 GitHub Release 附件摘要，后续若改为直接读取发布附件，应先补上附件级 SHA-256 校验。开发者可以通过 `DATASET_DIR` 指向当前数据 checkout 做联调，但正式构建需提供锁定提交的干净 checkout。

### 输入格式规则

1. 查看器读取 `kxzd-collection-catalog/1.0`、`kxzd-collection-manifest/1.0` 和 `kangxi-page-annotation/2.0`，不读取旧版根级清单布局或单页标注格式。
2. 数据仓库先定义并发布格式变更。分集清单或标注格式变化时，两边各自更新，并锁定新的数据提交。
3. 兼容格式的数据更新可独立发布到 ModelScope。桌面用户通过「文件 › 检查数据集更新…」升级已下载分集，App 在本机生成目录和检索索引。Web 站点的构建快照仍由查看器维护者更新锁文件并生成派生数据。
4. 查看器需求需要修改正式标注或清单时，在 `kxzd-ocr-dataset` 单独提交数据变更。应用仓库不回写数据仓库。
5. 不用 Git submodule 或长期浮动分支读取数据。正式构建使用带摘要的固定数据提交。

### 测试数据和生成内容

- 当前 Web 单元测试读取 `DATASET_DIR` 中的全量标注、清单和字体，因此本地执行需要完整的数据仓库 checkout。轻量合成 fixture 尚未迁移。不要把正式数据复制进查看器仓库来填补这一依赖。
- Windows 构建工作流以 sparse checkout 取得锁定版本中的 `data/` 和 `fonts/`。完整源数据检查仍在数据仓库进行。
- 需要视觉验收时只放经许可、可再分发的样例。未核实来源和许可的真实扫描图、字体不进入新仓库。
- 全书检索文本和目录从指定数据 checkout 生成到 `DATASET_GENERATED_DIR`，作为本机或 CI 的构建输入，不提交在应用源码中。
- Windows 手动构建工作流运行查看器和桌面端测试，并构建安装包。独立 PR CI 尚未配置。未来如增加轻量 PR CI，应先将全量数据测试分层，再使用合成 fixture 运行快速用例。
- `apps/dataset-desktop/src/modelscope.json` 是旧安装兼容基线。桌面端在运行时按[数据集发布约定](../apps/dataset-desktop/README.md#构建与运行)获取独立数据版本，将 ModelScope 提交、下载地址、文件路径、长度与 SHA-256 固定在下载目录。

## 迁移记录

新公开仓库 [`jiaowenjun/kxzd-dataset-viewer`](https://github.com/jiaowenjun/kxzd-dataset-viewer) 已建立。Web、桌面源码、Windows 工作流和应用构建脚本已从旧数据仓库导入。数据仓库迁移到 [`kxzd-ocr-dataset`](https://github.com/jiaowenjun/kxzd-ocr-dataset)，按分集保存页目、扫描图和标注。旧 v0.0.1 Release 与 Pages 仅作为历史数据发布和站点保留。

源码以一次基线导入复制，来源为数据仓库提交 `dedeb2e23aaff1f5c2a2cf45edbc8705f5c07dfc`。文件此前的逐次提交历史没有重写到新仓库。README 记录源码导入点，`dataset.lock.json` 固定当前正式构建所用的数据提交。

Web、桌面端和完整站点构建通过 `DATASET_DIR` 使用独立数据 checkout。Web 和桌面构建直接读取分集目录，运行时按清单路径访问原图与标注。完整发布构建要求 checkout commit、`data/catalog.json` 和各集 `manifest.json` 摘要与 `dataset.lock.json` 一致。应用版本、数据版本分别记录。应用 Release 的构建、TXY 部署和 GitHub/Gitee 附件发布见[查看器版本发布流程](release-process.md)。

当前平台工作流包含 Windows 桌面构建。macOS 在 macOS 主机上构建，TXY 由部署脚本切换，GitHub/Gitee Release 使用同一份核验产物。v0.0.1 Pages 保持作为历史入口，清理数据仓库源码后仍应确认其部署状态。

## 版本和发布规范

数据版本和应用版本分别递增。

| 版本 | 例子 | 何时更新 |
| --- | --- | --- |
| 数据集版本 | `kxzd-ocr-dataset v0.0.2` | 清单、正式标注、扫描图或随数据发布的字体内容改变 |
| 查看器版本 | `kxzd-dataset-viewer v0.2.0` | Web 或桌面代码、展示功能、打包或读取的数据接口改变 |

数据版本的补丁号用于不改变格式的内容更正，次版本用于增加页面或字段，主版本用于格式或语义变化。查看器补丁号用于缺陷修复，次版本用于新功能，主版本用于使用方式或数据接口变化。查看器只支持当前约定的数据接口，升级数据接口时同步更新查看器。每个 tag 只发布一次，已发布附件不覆盖。

查看器每次发布说明包含查看器 Git commit、`dataset.lock.json`、数据集版本、当前数据接口、发布附件摘要和已知限制。桌面端 macOS 与 Windows 包同属一个查看器版本。热修复提高补丁版本，不修改已有发布附件。

数据集 Release 只包含数据类资产。查看器 Release 包含 Web 站点、桌面安装包、摘要和发布说明。两边的文件名包含各自版本，避免应用包和数据包混在一个 Release。

## 日常维护

### 任务放置

| 工作内容 | 仓库 | 验收重点 |
| --- | --- | --- |
| 更正转写或几何标注 | `kxzd-ocr-dataset` | 原图对照、单页格式校验、覆盖统计和数据变更记录 |
| 换图或修订清单 | `kxzd-ocr-dataset` | 图像尺寸、SHA-256、页码路径和标注坐标复核 |
| 调整页面排版、交互或性能 | `kxzd-dataset-viewer` | 合成 fixture 单测、Web 构建、不同尺寸页面的人工验收 |
| 调整桌面下载、目录选择或安装包 | `kxzd-dataset-viewer` | Rust 测试、下载器故障分支、macOS/Windows 构建和启动检查 |
| 改标注格式或资源路径约定 | 两边分开提交 | 先更新数据规范，再更新查看器解析和契约测试，最后更新锁定的数据版本 |

PR 应聚焦一个仓库职责。跨仓库变更在两边互相链接 PR，并在合并前确认提交顺序和数据接口版本。数据内容 PR 不混入 UI 重构，查看器 PR 不直接携带新一版全量标注。

### 持续集成

- 当前只配置手动触发的 Windows 桌面构建工作流，独立 PR CI、Web Release、macOS 自动构建和部署工作流尚未配置。
- 后续 PR CI 应运行查看器类型检查、合成数据单元测试、桌面 Rust 测试及锁文件格式校验。普通 PR 不下载全量扫描和全部标注。
- 完整数据集集成构建以手动触发或正式 release tag 为入口。tag 发布前校验锁定数据、Web 构建、桌面构建和平台启动检查。
- Release 生成后检查每个附件的摘要，记录应用源 commit 和对应数据集版本。部署凭据只给发布任务使用，PR 构建不接触服务器凭据。

### 磁盘和生成文件

在开发机将查看器的 `var/`、`tmp/`、临时下载、站点组装、预览和桌面构建目录放到 `/Volumes/WD-2T/kxzd-workdir`。开始任务前检查卷和实际剩余空间，并将 `TMPDIR`、`TMP`、`TEMP` 指向外置临时目录。卷未挂载或空间不足时暂停相关写入。

仓库中的 `var/` 与 `tmp/` 可以是指向外置工作卷的本地链接，链接不要提交。包管理缓存、Rust target、解压副本和生成站点也写到外置工作卷。自动化 runner 使用其临时 runner 磁盘，并在任务结束后清理生成文件。

### 许可和来源

数据许可、扫描来源和字体许可由 `kxzd-ocr-dataset` 记录。查看器只分发构建运行所需且已确认可再分发的资源。当前新数据仓库的 `fonts/` 尚无字体文件或根级 `fonts.css`。桌面示例会回退到系统字体，完整 Web 字体构建和逐页字体子集仍需等待字体迁移与许可核验。

查看器源码仓库目前没有选择代码许可证。公开仓库不自动授予复制和再发布源码的许可。选定代码许可后，在本仓库添加 `LICENSE` 并在 Release 中保持说明一致。不得用应用代码许可替代扫描、标注或字体许可。
