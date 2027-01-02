# 《康熙字典》版面数据集查看器

[武英殿本《康熙字典》](https://www.shuge.org/view/kang_xi_zi_dian/)版面数据集的浏览入口。在线网站和 macOS、Windows 客户端把原始扫描图、按字格复刻的排版正文、OCR 文本和版面标注联动显示；客户端内置分集下载器，下载后可离线阅读。

**[在线浏览](https://weimo.ink/kxzd-dataset/?page=312)** · **[下载客户端](https://github.com/jiaowenjun/kxzd-dataset-viewer/releases/latest)**（[Gitee 镜像](https://gitee.com/jiaowenjun/kxzd-dataset-viewer/releases/latest)） · **[下载数据集](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr)**

## 数据集特点

数据集按[武英殿本《康熙字典》](https://www.shuge.org/view/kang_xi_zi_dian/)的刻版结构逐半叶标注。除了扫描图和转写文本，每个字在版面上的位置、字号和行款关系都有记录，可以从一个字回到原页，也可以按字格重排整页。

下图是第 312 页「一部」在查看器里的各层标注，点击图片可查看原尺寸。

<table>
  <tr>
    <td align="center"><a href="screenshots/大字.png"><img src="screenshots/大字.png" alt="第 312 页大字标注" width="260"></a><br>大字</td>
    <td align="center"><a href="screenshots/小字.png"><img src="screenshots/小字.png" alt="第 312 页小字标注" width="260"></a><br>小字</td>
    <td align="center"><a href="screenshots/书名.png"><img src="screenshots/书名.png" alt="第 312 页书名框标注" width="260"></a><br>书名</td>
  </tr>
  <tr>
    <td align="center"><a href="screenshots/大字行.png"><img src="screenshots/大字行.png" alt="第 312 页大字行标注" width="260"></a><br>大字行</td>
    <td align="center"><a href="screenshots/小字行.png"><img src="screenshots/小字行.png" alt="第 312 页小字行标注" width="260"></a><br>小字行</td>
  </tr>
</table>

- **逐字定位。** 每页转写按阅读顺序拆到字格，每个字格对应原图上的一块坐标。字头等大字（紫色）、双行小注（青色）、带圈大字和合字分别标记。
- **行款结构。** 版框、正文大列（蓝色）、小字行（绿色虚线）和书名框（玫红色）各有独立的几何标注。双行小注先读右行、再读左行的顺序记录在读序里。
- **书名框。** 引书名称外的墨线框按整组标注，跨列的框保留开口，一条引文和它的出处可以对应起来。
- **保留原刻用字。** 转写保留原有异体字和生僻字，正文不含标点，版心的卷名、部名单独存放。Unicode 没有收录的字用项目私用码位表示，由配套字体提供字形。
- **配套字体。** 大字和小字各有一套按武英殿原刻制作的字体，查看器据此按字格复刻原页排版，见[字体与排版复刻](#字体与排版复刻)。
- **可追溯。** 每页记录来源、图像 SHA-256 和标注状态，各分集有完整清单，缺图或缺标注的页都能准确识别。

新版查看器支持第 310 页以前的卷首篇目及《等韻》特殊版式。配合新版标注可浏览 7,658 张扫描图，全文检索覆盖 7,040 页正文。默认跳过 396 张空白叶。80 个无独立原图的页码保留在数据清单中，不参加阅读。详见[阅读范围与排版](apps/dataset-viewer/README.md#阅读范围)。

## 数据统计

除标注类别表和字体文件数外，以下按 v0.0.4 数据（ModelScope `jiaowenjun/kxzd-ocr`，提交 `24801129`）统计，口径与 [KXZD v7 论文](https://zenodo.org/records/25557155)一致。

### 规模

| 项目 | 数量 |
| --- | ---: |
| 页目 | 7,738 |
| 原始扫描图 | 7,657 |
| 单页标注 | 6,824 |
| 人工确认空白页 | 655 |
| 正文分集 | 13 |
| 字体（v0.0.8） | 2 份 TTF |

页目是各分集清单里的目录记录数。没有单页标注的 914 页中，655 页经人工确认为空白，255 页尚无标注，4 页待处理。扫描图按 ModelScope 的数据统计：ModelScope 撤回了酉集第 5781 页的原图，该平台只保留标注；GitHub 和 Hugging Face 上这一页的原图仍在，共 7,658 张。

6,824 页标注里 6,823 页为初校，1 页为草稿。版面几何都是机器提案，其中 411 页的版框经人工整理；版心的卷名、部名已全部人工复核。

### 文字与 Unicode 覆盖

| 指标 | 数量 | 口径 |
| --- | ---: | --- |
| 正文 Unicode 标量总数 | 2,248,370 | 去掉空白后按读序展开，合字的每个码位各计一个 |
| 不同 Unicode 标量 | 48,964 | 去重后的码位数 |
| 具有统一表意文字属性的码位 | 48,656 | 按 Unicode 18.0.0 `Unified_Ideograph` 属性 |
| Unicode 未收录字（私用区码位） | 192 种 | 共出现 245 次 |
| 其他字符 | 116 种 | 部首、兼容表意文字和「○」等 |

标量数不是字格数。按字格算，全书有 2,246,624 个有字的字格，其中大字 58,356 个（47,021 种），小字 2,188,268 个（31,236 种）。

| 范围 | Unicode 18.0.0 码位数 | 数据集收录 | 覆盖率 |
| --- | ---: | ---: | ---: |
| 全部统一表意文字 | 101,997 | 48,656 | 47.70% |
| 基本平面 | 27,596 | 22,936 | 83.11% |
| 第 2 平面 | 60,972 | 25,695 | 42.14% |
| 第 3 平面 | 13,429 | 25 | 0.19% |
| 其中：基本区 | 20,992 | 17,223 | 82.05% |
| 其中：扩展 A 区 | 6,592 | 5,712 | 86.65% |
| 其中：扩展 B 区 | 42,720 | 25,655 | 60.05% |

一个平面包含多个区块，最后三行列出其中三个主要区块。

192 种私用区字符是转写时找不到可用码位、由项目自行编码的字，需要配套字体才能显示。私用区编码本身不证明对应字没有 Unicode 正式编码；研究未编码字形时，请结合原图、页位和论文中的构形资料逐项核验。

### 各类标注总数

下表保留此前第 310 页起 6,774 份单页 JSON 的历史统计，不含本次新增的卷首页和无正文页。

| 标注类别 | 数量 | JSON 统计口径 |
| --- | ---: | --- |
| 内框线 | 6,774 | `frame_annotation` 有值的页面 |
| 大字行 | 53,343 | `columns` 中的 `body-column` |
| 小字行 | 186,585 | `regions` 中的 `small-text-run` |
| 大字格 | 57,694 | `glyphs.size_class = large` 对应的字格 |
| 小字格 | 2,187,685 | `glyphs.size_class = small` 对应的字格 |
| 书名框 | 238,049 | `marks` 中的 `book-title-box` |
| 带圈大字 | 5,348 | `glyphs.size_class = large` 且 `circled = true` 对应的字格 |
| 版心叶码文字 | 3,453 | `layout_detection.fish_tail_column.source_register` 有文字的页面 |

大字格和小字格在每页内按字格 ID 去重，仅统计有字的格子。带圈大字也计入大字格。跨列书名框按 JSON 中各自保存的框片段计数。版心叶码文字每页计一条。

### 分集

| 分集 | 页目 | 扫描图 | 单页标注 | 大小 |
| --- | ---: | ---: | ---: | ---: |
| 子集 | 783 | 774 | 471 | 1.39 GiB |
| 丑集 | 516 | 510 | 466 | 1.02 GiB |
| 寅集 | 486 | 480 | 430 | 0.94 GiB |
| 卯集 | 538 | 532 | 491 | 1.09 GiB |
| 辰集 | 550 | 544 | 498 | 1.10 GiB |
| 巳集 | 582 | 576 | 535 | 1.19 GiB |
| 午集 | 726 | 720 | 674 | 1.42 GiB |
| 未集 | 680 | 674 | 628 | 1.34 GiB |
| 申集 | 552 | 546 | 502 | 1.08 GiB |
| 酉集 | 780 | 773 | 727 | 1.52 GiB |
| 戌集 | 656 | 650 | 602 | 1.29 GiB |
| 亥集 | 532 | 526 | 473 | 1.04 GiB |
| 補遺 | 357 | 352 | 327 | 0.63 GiB |
| 合计 | 7,738 | 7,657 | 6,824 | 15.04 GiB |

表中大小为下载器显示的分集体积，含原图、标注、清单和元数据。

## 字体与排版复刻

数据集 v0.0.8 使用两份武英殿刻体。查看器也兼容 v0.0.6 快照，其中大字使用原文件名，小字分三个平面。小字宋体已移至 `guji-ocr` 仓库。

| 字体 | 文件 | 收录码位 | 用途 |
| --- | --- | ---: | --- |
| 大字字体 | `kxzd-wyd-large.ttf` | 49,457 | 字头、卷名、部名等大字 |
| 小字刻体 | `kxzd-wyd-small.ttf` | 56,824 | 排版视图里的小字和版心文字 |

<a href="screenshots/复刻.png"><img src="screenshots/复刻.png" alt="第 312 页扫描原图与字体复刻排版的对照"></a>

左为第 312 页扫描原图，右为查看器按字格复刻的排版：正文大列、双行小注、书名框和版心按标注排回原位，大字用大字字体，小字和版心用小字刻体，生僻字和私用区字同样由这套字体显示。

论文从 143 个测试页选取 1,421 对无框的单码位小字裁片，将武英殿小字刻体的渲染结果与扫描裁片二值化并缩放到 64×64，测得 Dice 相似度均值为 0.350。样本范围为 Unicode 基本区的小字。

字体解决的是系统字体缺字时能否显示的问题，字形与原刻是否一致仍要以扫描图为准。字体文件的公开再分发许可尚待核验。

## 在线浏览

打开 [weimo.ink/kxzd-dataset](https://weimo.ink/kxzd-dataset/) 即可阅读，无需安装。

- **原图与文本联动。** 原图、排版正文、纯文本并排显示，在任一侧点选文字，其他视图同步高亮；选中后可复制、全书搜索或提交勘误。
- **标注图层。** 「线框」菜单按版框、字格、行内格式三组陈列，可分别开关各类标注线框。
- **目录与检索。** 目录按集、卷、部三层展开；全书检索支持跨列、跨叶的字词，命中处直接跳回原页。
- **链接可分享。** 地址带页码，例如 [第 312 页](https://weimo.ink/kxzd-dataset/?page=312)。已提交的勘误在[勘误列表](https://weimo.ink/kxzd-dataset/?view=corrections)里公开可查。

## 客户端

| 平台 | 安装包 | 要求 |
| --- | --- | --- |
| macOS 原生版 | [网站首页下载](https://weimo.ink/kxzd-dataset/) | Apple Silicon，macOS 27.2 或更高版本 |
| macOS Tauri 版 | `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg` | Apple Silicon，macOS 13.3 或更高版本 |
| Windows | `kxzd-dataset-viewer_<版本>_x64-setup.exe` | 64 位；装给当前用户，不需要管理员权限 |

Windows 和 Tauri 安装包见 [GitHub Releases](https://github.com/jiaowenjun/kxzd-dataset-viewer/releases/latest) 或 [Gitee 发行版](https://gitee.com/jiaowenjun/kxzd-dataset-viewer/releases/latest)。已下载的分集离线可用，未下载的分集可在线读取。暂不支持 Linux。

Tauri Mac 版从 v0.2.4 起停止自动更新应用。切换到原生版前，请记下阅读页码和数据集目录。只移除旧应用，保留数据集目录。使用访达将原生版拖入「应用程序」，启动后选择原目录即可复用数据。

macOS 安装包使用 ad-hoc 签名，未经 Apple 公证。首次打开若被 Gatekeeper 拦截，请先核实下载来源和校验和，确认可信后到「系统设置 › 隐私与安全性」点「仍要打开」；Windows 首次运行时 SmartScreen 会提示「已保护你的电脑」，点「更多信息 › 仍要运行」。

### 数据集下载器

安装包不附带单页数据。在客户端首页点「下载数据集」，或从菜单「文件 › 下载数据集…」打开下载器。

<img src="screenshots/下载器.png" alt="客户端里的分集下载器" width="720">

- 当前源码锁定数据集 v0.0.8。已安装的客户端可通过「检查数据集更新」获取新版本。ModelScope 字体清单约为 132.1 MiB，包含内容相同的新旧两个大字路径。13 个正文分集共 15.04 GiB。
- 字体排在首位且必选，也可以单独下载；分集按需勾选，不必一次下全。
- 下载有进度显示，支持暂停续传和逐文件 SHA-256 校验，连接停滞时自动重连。
- 「检查数据集更新」按文件清单比对本地与线上版本，只下载缺失或有变化的文件。
- 数据集目录可以更改。手动下载或 `git clone` 得到的数据放进去同样能识别，已有的分集和字体自动标为「已下载」。

## 相关项目

| 项目 | 网址与作用 |
| --- | --- |
| 数据集维护仓库 | [GitHub · kxzd-ocr-dataset](https://github.com/jiaowenjun/kxzd-ocr-dataset)：扫描数据、标注、分集清单、字体、格式规范和版本历史 |
| 数据集托管与下载 | [Hugging Face · jiaowenjun/kxzd-ocr](https://huggingface.co/datasets/jiaowenjun/kxzd-ocr)（国外访问）、[ModelScope · jiaowenjun/kxzd-ocr](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr)（国内访问） |
| 在线浏览与客户端 | [在线查看器](https://weimo.ink/kxzd-dataset/)；[GitHub · kxzd-dataset-viewer](https://github.com/jiaowenjun/kxzd-dataset-viewer)（国外访问）、[Gitee · kxzd-dataset-viewer](https://gitee.com/jiaowenjun/kxzd-dataset-viewer)（国内访问）：Web 查看器和 macOS、Windows 桌面应用的源码 |

## 引用与使用条件

Jiao, Wenjun. [*KXZD v7: A Page-Linked Dataset for Hierarchical Reconstruction of the Kangxi Dictionary*](https://zenodo.org/records/25557155). Zenodo, 2026. 概念 DOI：[10.5281/zenodo.25557154](https://doi.org/10.5281/zenodo.25557154)；v7 版本 DOI：[10.5281/zenodo.25557155](https://doi.org/10.5281/zenodo.25557155)。

数据、扫描图和字体的公开再分发条件尚未完成核验，使用前请核对数据仓库记录的来源与许可说明。应用源码许可尚未单独选择。

<details>
<summary>开发者入口</summary>

- [Web 查看器说明](apps/dataset-viewer/README.md)、[桌面端说明](apps/dataset-desktop/README.md)、[Makefile](Makefile)
- [项目边界、迁移和维护规范](docs/repository-boundary.md)、[页面加载流程与时序规范](docs/page-load-sequence.md)
- [txy 快速部署流程](docs/deploy-txy.md)、[查看器版本发布流程](docs/release-process.md)
- 数据仓库的[分集清单与路径规范](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/docs/specs/collection-manifest.md)、[数据集目录与 Git 跟踪规范](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/docs/standards/dataset-layout-and-git.md)、[当前数据发布](https://github.com/jiaowenjun/kxzd-ocr-dataset/releases)

</details>
