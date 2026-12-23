# 康熙字典 OCR 数据集查看器（Web）

`apps/dataset-viewer` 是 React + Vite 查看器。页面清单、单页标注、原图和字体由独立的 [`kxzd-ocr-dataset`](https://github.com/jiaowenjun/kxzd-ocr-dataset) 仓库提供。Web 与桌面端共用本目录的查看器源码。

Web 本地、线上和桌面端的页面加载顺序、资源优先级及发布校验见[页面加载流程与时序规范](../../docs/page-load-sequence.md)。

## 启动

使用 Node.js 24.2+ 和 pnpm。先准备与 `dataset.lock.json` 一致的数据仓库 checkout，默认位置是本仓库旁边的 `../kxzd-ocr-dataset`。其他位置通过 `DATASET_DIR` 指定。

```sh
export DATASET_DIR=/path/to/kxzd-ocr-dataset
pnpm install --frozen-lockfile
pnpm dev
```

默认地址为 <http://127.0.0.1:5176>。数据仓库使用 `data/catalog.json` 登记分集，再由 `data/<集名>/manifest.json`、`images/`、`labels/coverage.json` 和 `labels/annotations/` 描述分集内容。查看器直接读取这些分集清单与资源路径。

开发和本地预览默认从数据仓库的 `fonts/` 读取 TTF。没有逐页字体时，查看器用[内置样式表](scripts/viewer/fonts.css)加载大字和宋体，武英殿小字按需加载。如果数据仓库根目录已有 `fonts.css`，则优先使用该文件。

- `DATASET_FONT_DIR` 可覆盖字体目录。
- `DATASET_RELEASE_DIR` 可指定已有站点数据，供本地预览和逐页字体复用。
- `DATASET_GENERATED_DIR` 指向查看器生成的检索和目录 JSON 目录。开发机应放到移动工作卷，CI runner 可使用工作区临时目录。
- 正式 Web 发布构建校验 [dataset.lock.json](../../dataset.lock.json) 中的数据仓库提交、总目录摘要和逐集清单 SHA-256。更新输入时先在数据仓库完成数据变更，再在本仓库更新锁文件。
- 正文检索索引与目录树由 `scripts/import-search.ts` 和 `scripts/import-toc.ts` 从 `DATASET_DIR` 生成到 `DATASET_GENERATED_DIR`。本地联调读取当前 checkout，正式完整站点构建先核对锁文件。派生内容不提交到 Git，构建和测试入口会自动生成。

## 开发命令

```sh
pnpm test
pnpm build:viewer
pnpm build:demo
```

`pnpm test` 和 `build:demo` 会读取 `DATASET_DIR` 中的正式标注。完整数据检查由数据仓库负责，在该仓库根目录运行 `make check`。本仓库只维护查看器和桌面端行为。

## 完整站点构建

发布版 Web 站点包含预览、压缩标注和可用的字体子集。完整重建还需要清单对应的全部原始扫描图，以及 Node.js、Python 3.13、uv 和 Pillow。若数据仓库提供完整字体文件，则额外需要 fonttools、uharfbuzz 和 brotli，用于生成 WOFF2 字体。开发机将依赖、预览和构建产物放在移动工作卷，见本仓库的[磁盘使用规范](../../docs/repository-boundary.md#磁盘和生成文件)。

```sh
export DATASET_DIR=/path/to/kxzd-ocr-dataset
export KXZD_WORK=/Volumes/GujiOCR-Work/kxzd-dataset-viewer
df -h /Volumes/GujiOCR-Work
mkdir -p "$KXZD_WORK/var/generated" "$KXZD_WORK/tmp/viewer-build" "$KXZD_WORK/var/releases"
export TMPDIR="$KXZD_WORK/tmp/viewer-build"
export TMP="$TMPDIR" TEMP="$TMPDIR"
export DATASET_GENERATED_DIR="$KXZD_WORK/var/generated"
export FONT_PYTHON="$KXZD_WORK/var/venvs/dataset-web/bin/python"
export VIEWER_VERSION=0.1.3
make check-dataset
make release-web OUT="$KXZD_WORK/var/releases/$VIEWER_VERSION"
```

发布输出目录必须是新目录。构建过程先核对锁定提交和清单摘要，再执行数据检查、站点构建和附件打包。页面时序、txy 部署和回滚步骤见[页面加载流程与时序规范](../../docs/page-load-sequence.md)。

完整 Web 发布默认按同一版心的上、下半叶配对（`PAGE_FONT_GROUP_SIZE=2`）。例如第 312、313 页共用一份 CSS，大字、宋体、武英殿体最多各一份 WOFF2。缺少另一半时单独成组。设置 `PAGE_FONT_GROUP_SIZE=3` 可切换到每集按阅读顺序每三页一组，`PAGE_FONT_GROUP_SIZE=1` 则逐页生成。三种规模都会合并小字平面。设置 `WITH_PAGE_FONTS=0` 可只使用全书分块。生成规则和实测数据见[分组实验](../../docs/page-font-groups.md)。

[分组脚本](scripts/viewer/page_fonts.py)读取七份源 TTF，将相对路径写入输出站点的 `manifest.json`。安装时生成分桶并加上资源前缀。字体和样式表单独放入 `kxzd-<版本>-page-fonts.zip`，解压后 `page-fonts/` 与 `catalog/` 同级。用本地开发站验证时，将 `DATASET_RELEASE_DIR` 指向包含 `site/` 和 `page-fonts/` 的构建目录。

在本目录执行 `node --test test/page-fonts.test.ts test/viewer.test.ts` 验证目录与预热逻辑。使用上述环境执行 `"$FONT_PYTHON" -B -m unittest test.test_page_fonts` 验证分组边界、真实字体合并后的码位、轮廓、字宽及生成结果的稳定性。

## 已发布数据快照

数据集 v0.0.1 的[GitHub Release](https://github.com/jiaowenjun/kxzd-dataset/releases/tag/v0.0.1) 和 [GitHub Pages 历史站点](https://jiaowenjun.github.io/kxzd-dataset/)继续保留。桌面端下载器使用[固定的 ModelScope 数据版本](../dataset-desktop/README.md#下载数据集)。此数据版本与查看器版本分别记录。

## 阅读范围

Web 和桌面端的正式阅读从第 310 页「子集上」开始，保留原书页码。第 1–309 页尚未经过系统人工校对，暂不进入目录、检索、跳页和翻页。原始清单、标注和覆盖状态保留。旧链接指向卷首时打开当前可读的第一页。首页内嵌预览和桌面内置示例仍使用第 312 页展示标注，不写入正式阅读进度。

默认跳过已确认的空白页。向 `DatasetApp` 或 `loadDirectory` 传入 `{ skipBlankPages: false }` 可保留数据包中已有的空白页，阅读起点仍为第 310 页。旧版分集的兼容范围由 [3b89a89 确认的空白页](src/legacy-coverage.ts) 限定。

卷首完成校对后，在 [catalog.ts](src/catalog.ts) 调整 `FIRST_READING_PAGE`，重新生成目录和检索索引，并用含相应标注和扫描图的数据重建 Web 站点与桌面查看器。

## 目录与静态示例

查看器目录生成器位于 [scripts/viewer/prepare.ts](scripts/viewer/prepare.ts)。它从已组装的数据目录生成百页目录并安装相对路径资源。

十页静态示例使用 `pnpm build:demo` 生成 `dist-demo/kxzd/`。它读取数据仓库的原图、标签和字体，验证页面资源后再输出；样例数据只放构建目录，不复制进此仓库。

## txy 发布与回滚

与数据无关的界面和交互修复默认走 [txy 快速部署流程](../../docs/deploy-txy.md)。只验证受影响的功能，跳过全量测试和数据集校验。按规范确认外置工作卷与提交范围后，在仓库根目录执行以下命令，复用线上资源和本地索引缓存。

```sh
env -u DATASET_GENERATED_DIR -u VIEWER_VERSION scripts/deploy-txy.sh --fast --remote txy
```

重建预览或字体包时，按[完整站点发布与回滚流程](../../docs/page-load-sequence.md#发布与回滚)准备新版本号。线上数据与锁定提交一致时，可在仓库根目录执行完整发布。以下版本号仅为示例。

```sh
scripts/deploy-txy.sh --full --version 0.1.4
```

部署配置见 [deploy/kxzd.conf](deploy/kxzd.conf)。运行 `scripts/deploy-txy.sh --help` 查看路径、主机和环境变量选项。两种模式都会在切换前比对线上数据版本与锁定提交。若需升级数据版本，先安排数据迁移。发布后保留上一版供回滚。GitHub Releases 和 Gitee Releases 应从同一套已核验产物上传，完整步骤见[查看器版本发布流程](../../docs/release-process.md)。

## 排版数据

- [页面解析器](src/page-document.ts) 读取 `kangxi-page-annotation/2.0` 标注，校验页码和视图，拒绝其他版本。网页将 JSON 中的图像尺寸和 SHA-256 与本地清单核对，并检查已加载图片的实际尺寸。
- [排版逻辑](src/renderer/page-layout.ts) 使用 `kangxi-wuyingdian-v1` 的 16 × 24 小格网格。大列、字格和书名框按 `grid_bbox` 排放。按字格引用放入字形，保留空位、半格居中、圈注、合字与书名框开口。鱼尾栏文字读取 `layout_detection.fish_tail_column.source_register`。缺少必要的逻辑坐标时，排版提示不可用，独立有效的文字和标注仍可查看。
- [纸张尺寸、版框尺寸和上沿位置](src/ocr-paper.ts) 固定采用第 312 页的测量值。鱼尾栏在奇数页靠右、偶数页靠左。扫描图上的像素几何只用于原图标注和 OCR 选区高亮。

## 操作

- 控件是悬浮在阅读区上方的两条工具栏，不占用纵向空间：顶栏贴在视口左上角，放「目录」「搜索」；标注栏贴在视口右上角，与顶栏分开，放「线框」「文本」两个分裂按钮（shadcn 的 `ButtonGroup` + `DropdownMenu`），四个按钮都只有图标，名称在悬停提示里。两条各占一端，窗口放不下时各自收窄、组内换行，不会重叠；标注状态（载入中、此页暂无标注等）作为一行小字排在标注栏按钮下方。分裂按钮的左段图标是显示开关，点亮表示组内容正在显示，点击切换；右段箭头展开下拉菜单，按 `Escape` 或点击菜单外收起。目录、搜索、线框、文本、缩放五个下拉菜单同一时刻只开一个：点开一个，原先开着的自动收起。「线框」的下拉菜单按「版框」「字格」「行内格式」三组陈列：每组的组名一行是该组的整组勾选，全勾选时打勾、部分勾选时画横线；缩进跟在后面的是该组各分项线框的勾选项。「文本」里是「排版／纯文本」单选项。
- 顶栏最左的「目录」按钮展开全书目录（同为 `DropdownMenu`）：按集、卷、部三层列出，没展开过的只列第一层（十二集、補遺、備考）。每次打开都定位到当前页：当前页所在的集、卷自动展开，当前页所在的条目以强调色高亮，键盘焦点落在它上面，并滚进菜单的可视范围（已在可视范围内不动，否则滚到正中）；当前页在卷首页时高亮到卷，把它上面一层收起时由收起的那一行顶着高亮。手动展开的其余分支在再次打开时保留。点行首箭头或按 `→` 展开下一层，最多到部；按 `←` 收起，已收起的行回到上一级。点行内文字或按回车跳到该页并收起菜单：集、卷进卷首页，部进该部首叶，右侧灰字是起始页。上下方向键逐行移动，直接打字跳到同首字的行。菜单高度至多为视口的七成，放不下时在菜单内滚动。目录由各叶鱼尾栏的卷名和部名汇总而来。翻页时跳过的空白页不在目录中显示。如果集或卷的首页被跳过，目录会指向保留的第一个子项。未下载分集的条目仍会置灰。
- 「目录」右侧的搜索按钮展开搜索框：输入字词后，下面列出全书正文里的命中，按页码在前。每条是所在的卷、部（右侧灰字是页码）和命中处前后的两行正文，命中的字词衬高亮底色。焦点始终留在搜索框里：上下方向键在结果间移动高亮，回车打开高亮的那条（没有高亮时是第一条），点一条同样跳页并收起。查找是去掉空白的逐字匹配，跨列的字词也查得到；正文接着排下去的两叶算连读，跨叶的字词同样查得到，记在起始叶的名下，页码写作「312–313」，摘要分成两段、中间以灰底小块标出接下去的那一叶（部的首页另起正文，不与前一叶连读）。一叶多处命中只列第一处，至多列出一百叶，并注明命中的总页数。只在当前页目里有的页中查找，输入过的字词在再次打开时保留并全选。全书正文在第一次打开搜索菜单时才载入，载入失败可在菜单里重试。点一条跳到目标页后，这一页正文里的命中处被选中：原图、排版图、纯文本面板一起高亮，与手动选取是同一条路；放大后命中处不在面板内时自动滚到可见处。跨叶的字词选中的是落在这一叶上的那一截，在页尾；其余部分在下一叶上接着。
- 翻页键是悬浮在视口左右两侧正中的圆形磨砂按钮，点击即可前后翻页，不占用版面空间，沉浸浏览时也会保留。页码显示在视口底部中间的玻璃药丸里（当前页 / 总页数，悬停显示数据集版本与总页数），点击页码变成输入框，输入页码后按回车或点击「前往」跳转，按 `Escape` 收回。缩放按钮组（缩小、当前比例、放大，右端箭头向上展开适配方式菜单）跟在页码右侧，与页码同一套玻璃胶囊，两者作为一组居中；窗口宽度不足 391px 时改排在页码上方。
- 打开阅读页时先显示两条工具栏、翻页键、缩放按钮组和「当前页 / 总页数」。进入阅读态后，工具栏和翻页键淡出，缩放按钮组收起，底部只保留居中的当前页码。
  - 触屏上，打开阅读页 2 秒后自动进入阅读态。轻触页面可唤回控件，每次松手后重新计时。
  - 使用鼠标时，移到视口边缘（四周 60px 以内）或悬停在控件上可显示控件，离开 2 秒后进入阅读态。
  - 输入页码或打开下拉菜单时，控件保持显示。触屏上关闭菜单或结束跳页输入后重新计时。按 `Tab` 或 `Escape` 可显示控件。菜单打开期间，方向键在菜单内移动，回车勾选，翻页和沉浸浏览的快捷键暂停。
- 窗口宽度不超过 720px 时，打开右上角的「文本」，OCR 面板会占满阅读区；翻页时先保留面板位置，正文就绪后替换占位，避免扫描图闪现。关闭「文本」或本页没有正文时只显示扫描图。宽屏打开「文本」时，原图和 OCR 面板并排显示，两栏向中间收窄，内容之间的水平间隙不超过 100px，纸面大小不变。关闭后原图独占阅读区。
- 在菜单里选「按版框缩放」，原图和排版图按第 312 页的比例缩放并上下居中，粗版框约占阅读区高度的 98%。翻页和调整窗口时自动适配，无标注页也可用。窄栏可横向拖动查看。
- 点击当前比例，选择「按纸张缩放」可恢复到 100%，整张原图或排版图都会适配到面板内。缩小、放大在档位间跳换，范围 50% 到 800%，相邻档相差一到两成半。菜单里还可选「实际尺寸」（原图一个像素占一个屏幕像素）。手动缩放后菜单里没有选中项。浏览器会记住适配方式或手动比例。
- 放大后可横向、纵向滚动，或拖动扫描图、排版纸面留白来平移。在排版正文上按住 `Option` / `Alt` 拖动也能平移。在「排版」模式下，扫描图和渲染图同步缩放，在任一侧移动都会带动另一侧。
- 翻页沿用古籍自右向左的读法：左侧翻页键与 `←`、`PageDown` 去下一页，右侧翻页键与 `→`、`PageUp` 去上一页。在文本框外使用方向键翻页，按 `I` 进入或退出沉浸浏览，按 `Escape` 显示控件。
- 主题始终跟随系统亮暗设置。

## 原图标注

| 图层 | 单页 JSON 中的来源 |
| --- | --- |
| 红色内框线 | `frame_annotation.bbox_xyxy` 或多边形 `frame_annotation.geometry`，来源标签读取 `annotation_source` |
| 蓝色大字行 | `columns` 中的 `body-column` |
| 绿色虚线小字行 | `regions` 中的 `small-text-run` |
| 紫色大字 | `glyphs.size_class = large` 中未带圈的字形，按 `cell_id` 取对应字格 |
| 紫红色虚线带圈大字 | 大字中 `circled = true` 或被 `marks` 的 `circle` 引用的字形，按 `cell_id` 取对应字格 |
| 青色小字 | `glyphs.size_class = small`，按 `cell_id` 取对应字格 |
| 玫红色书名 | `marks` 中的 `book-title-box`，按 `open_edges` 保留跨列开口 |
| OCR 文本 | 按 `reading_order` 读取 `glyphs`，依据 `columns` 和 `size_class` 分行，从 `transcription` 保留显式空格，按 `cell_id` 定位字格 |

字框只显示 `cells` 中有字且引用匹配的格子。普通大字与带圈大字分开计数。书名按片段计数，例如第 312 页的 18 处书名标记显示为 21 个框片段。

默认仅开启「文本」，线框隐藏；「线框」菜单里默认勾选「大字」「书名」「带圈大字」。左段「线框」按钮只管线框的显隐：点亮时显示勾选的几类线框，再点全部隐藏，勾选原样保留。点开右侧箭头的下拉菜单，勾选或取消其中各行是配置显示线框时画哪几类：线框显示着就立刻生效，隐藏着只改勾选；菜单里的组名一行是整组勾选，只作用于当前页可用的线框，OCR 面板保持原来的显示状态。鼠标悬停菜单里的某一行时预览这一行的线框：原图和排版图上只画这一类线框，其余线框暂时隐藏，不论这一行勾没勾、线框显示着没有；悬停组名一行时预览整组，移开或收起菜单即恢复。缺少几何的图层会置灰。没有单页 JSON，或文档与原图的页码、视图、尺寸或 SHA-256 不匹配时，原图不叠加标注，线框开关全部置灰。浏览器会记住勾选，翻页和刷新后都沿用；显隐每次打开从隐藏开始。

## 核对 OCR 文本

右侧 OCR 面板默认显示「排版」渲染图，在标注栏「文本」右侧箭头的下拉菜单里用「排版／纯文本」单选项可切回纯文本，显示模式跨页保留。文本可选择、复制，不能修改。正文不含标点和鱼尾栏文字，大列之间空一行，同一大列内大小字切换时换行，空位显示为普通空格。正文固定使用宋体，「排版」渲染图的小字与鱼尾栏固定使用武英殿体。

- **排版**默认隐藏光标。鼠标单击正文里的字，字上显示与纯文本相同的闪烁反色方块，原图同步高亮该字，浮动菜单保持关闭。双击选中单字并打开浮动菜单。点击纸面留白、空格或按 `Escape` 清除光标和选区。
- 按住鼠标拖动可按正文读序跨列、反向选取，原图实时高亮，松手后显示浮动菜单。按住 `Shift` 点击终点可从光标或已有选区扩选。触控屏长按选中一个字格，短按和移动保留给渲染图平移，暂不支持触控拖选范围。
- **纯文本**下点击正文或用方向键移动闪烁的反色方块，原图同步高亮方块所在字格。方块覆盖插入点前一个字，行首覆盖本行首字，分隔空行只显示方块。选中文字或失焦时方块隐藏。系统开启「减少动态效果」时方块常亮。
- 纯文本支持原生拖选与 `Shift` 加方向键扩选。两种模式切换时保留选区和方向。正文获得焦点时，`⌘A` / `Ctrl+A` 全选，`⌘C` / `Ctrl+C` 按纯文本读序复制，含正文的空格与换行。
- 选中文字后，排版图在选区旁竖排显示浮动菜单，纯文本在选区上方或下方横排显示。浮动菜单与下拉菜单沿用顶栏的磨砂效果，箭头指向选区。
- 在**原图**上双击一个字格即可选中：原图高亮该格；此时 OCR 面板显示「排版」则渲染图同时高亮对应字格（可继续 `Shift` 点击扩选、复制），显示「纯文本」则方块光标移到对应的字上，OCR 面板关闭时只有原图高亮。双击纸面空白（含空格的格子）清除选区，纯文本下方块光标保持不动。
- 合字只高亮一格，已定位的显式空格也会高亮。换行符没有字格，缺少扫描坐标的格子仍可在排版上选择和复制。
- 关闭常规字框图层后仍可联动。关闭 OCR 面板后选区留在原图上，翻页时清除。正文与字形读序无法对应时，OCR 开关置灰，其他可用图层仍可查看。

### 选区如何在视图间同步

[单页解析器](src/page-document.ts) 按正文读序构建 `ocr.cells`。每个 `cell_id` 对应一段 UTF-16 文本区间和可选的原图多边形。排版沿用同一 ID，居中、缩放、字体和 DOM 顺序都不参与推断读序。

[ScanView](src/scan-layers.tsx) 只保存当前页的 `OcrRange`。起止偏移采用左闭右开区间，方向单独记录。`null` 表示无选区，起止相等表示光标。切换模式只更换[视图组件](src/ocr-selection-views.tsx)，不重建选区。

| 操作 | 数据流 |
| --- | --- |
| 在纯文本里选取 | 原生选区直接写入 `OcrRange`，保留合字内的局部选取 |
| 在排版上单击或双击 | [cellRange](src/ocr-selection.ts) 单击时取格尾的插入点，双击时取整格正文范围 |
| 在排版上拖选或扩选 | 首尾格 ID 经 [rangeFromCells](src/ocr-selection.ts) 换算成包含两个端点的正文范围 |
| 在原图上双击 | 屏幕坐标按纸面比例换算回原图坐标，经 [cellAt](src/ocr-selection.ts) 命中有坐标的字格，再把命中的格交给 `rangeFromCells`；显示纯文本时改取格尾的插入点作为光标（[cellRange](src/ocr-selection.ts)），方块光标跟随插入点前一个字，正好落在本格 |
| 显示选区 | [projectSelection](src/ocr-selection.ts) 一次生成排版字格集合和原图多边形。纯文本按原始偏移和方向恢复选区 |

原图选字同样只经手 `ocr.cells`：`cellAt` 对有坐标的多边形做命中测试，显式空格与排版里一样不算选区目标，纸面空白返回空。原图无需调用纯文本或排版组件，双击不占用按住拖动的平移手势。目前原图只支持双击选中单格，尚不支持拖选。

## 验证单页标注

更新 `data/<集名>/labels/annotations/` 下的 JSON 后，先按数据仓库的[分集清单与路径规范](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/docs/specs/collection-manifest.md)核对图像路径、页码和覆盖记录。在数据仓库根目录运行 `make check` 校验数据，运行 `make test` 检查页面解析、选区和排版。用 `make dev` 启动查看器，输入页码核对图层。发布时重新构建站点，让预览、压缩标注和站点清单使用同一版数据。

[312 页](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/data/子集/labels/annotations/kwyd-00312.json)展示算法矩形版框、8 个大列、11 个小列和左侧鱼尾栏。[314 页](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/data/子集/labels/annotations/kwyd-00314.json)展示人工八点版框、8 个大列、16 个小列和左侧鱼尾栏。两页的鱼尾栏均为待复核候选。[349 页](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/data/子集/labels/annotations/kwyd-00349.json)展示带圈大字和右侧鱼尾栏。
