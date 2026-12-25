# 《康熙字典》OCR 数据集查看器

本仓库维护 Web 查看器和 macOS、Windows 桌面端。正式扫描、标注、分集清单与字体由 [`kxzd-ocr-dataset`](https://github.com/jiaowenjun/kxzd-ocr-dataset) 维护。查看器通过固定的数据仓库提交和清单摘要读取数据。

## 项目入口

| 项目 | 网址与作用 |
| --- | --- |
| 数据集维护仓库 | [GitHub · kxzd-ocr-dataset](https://github.com/jiaowenjun/kxzd-ocr-dataset)：维护扫描数据、标注、清单、字体及数据发布 |
| 数据集托管 | [Hugging Face · jiaowenjun/kxzd](https://huggingface.co/datasets/jiaowenjun/kxzd)（国外访问）；[ModelScope · jiaowenjun/kxzd-ocr](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr)（国内访问）：托管可下载的数据集版本 |
| 在线浏览与客户端 | [GitHub · kxzd-dataset-viewer](https://github.com/jiaowenjun/kxzd-dataset-viewer)（国外访问）；[Gitee · kxzd-dataset-viewer](https://gitee.com/jiaowenjun/kxzd-dataset-viewer)（国内访问）：维护 Web 在线查看器及 macOS、Windows 桌面应用 |

## 论文引用

Jiao, Wenjun. [*KXZD v7: A Page-Linked Dataset for Hierarchical Reconstruction of the Kangxi Dictionary*](https://zenodo.org/records/25557155). Zenodo, 2026. 概念 DOI：[10.5281/zenodo.25557154](https://doi.org/10.5281/zenodo.25557154)；v7 版本 DOI：[10.5281/zenodo.25557155](https://doi.org/10.5281/zenodo.25557155)。

应用源码已从数据仓库导入。本次导入基于数据仓库提交 `dedeb2e23aaff1f5c2a2cf45edbc8705f5c07dfc`。Web 与桌面端共用 `apps/dataset-viewer/`，桌面端在构建时将其嵌入 Tauri 应用。

## 目录

```text
kxzd-dataset-viewer/
├── apps/dataset-viewer/       # React + Vite Web 查看器、测试和站点构建
├── apps/dataset-desktop/      # Tauri 桌面端与下载器
├── .github/workflows/         # 平台构建
├── dataset.lock.json          # 固定的数据仓库提交、标注格式和清单摘要
├── Makefile                   # Web 与桌面常用命令
└── docs/repository-boundary.md # 两个项目的边界与维护规范
```

## 开发

[Rust 分集下载器](apps/dataset-desktop/README.md#下载数据集)可从桌面端或本地网页使用。字体排在首位且必选，可单独下载。13 个正文分集可分批勾选，支持进度跟踪、暂停续传和逐文件校验。

从工作区中的数据仓库读取本地清单、标注、原图和字体。默认路径为 `../kxzd-ocr-dataset`，也可以设置 `DATASET_DIR`。查看器直接读取 `data/catalog.json` 和各集的 `data/<集名>/manifest.json`，并按数据清单中的路径访问原图与标注。本地联调可使用当前数据 checkout，正式构建则需准备锁文件指定的提交。

```sh
export KXZD_WORK=/Volumes/GujiOCR-Work/kxzd-dataset-viewer
df -h /Volumes/GujiOCR-Work
mkdir -p "$KXZD_WORK/var/generated" "$KXZD_WORK/tmp/viewer"
export DATASET_GENERATED_DIR="$KXZD_WORK/var/generated"
export CARGO_TARGET_DIR="$KXZD_WORK/var/dataset-desktop-target"
export TMPDIR="$KXZD_WORK/tmp/viewer"
export TMP="$TMPDIR" TEMP="$TMPDIR"
pnpm --dir apps/dataset-viewer install --frozen-lockfile
make dev
```

`make dev` 会同时启动 Rust 勘误 API 和 Web 查看器。API 默认监听 `127.0.0.1:39315`，勘误 JSON 默认写入 `var/corrections/corrections.json`。可通过 `KXZD_CORRECTIONS_DATA`、`KXZD_CORRECTIONS_BIND` 和 `KXZD_CORRECTIONS_API` 覆盖路径或地址。设置 `KXZD_CORRECTIONS_ADMIN_TOKEN` 后，后端也会启用管理员状态更新接口。

桌面端还需安装自己的依赖，并准备 Rust、Tauri 和字体处理用 Python 环境。具体步骤见 [Web 查看器说明](apps/dataset-viewer/README.md) 和 [桌面端说明](apps/dataset-desktop/README.md)。

正式构建使用 [dataset.lock.json](dataset.lock.json) 固定的数据仓库提交，并核对 `data/catalog.json` 和各分集 `manifest.json` 摘要。全书检索与目录索引生成到 `DATASET_GENERATED_DIR`。数据仓库 `var/`、`tmp/`、缓存、预览和构建产物按工作区的[磁盘使用规范](docs/repository-boundary.md#磁盘和生成文件)写入移动硬盘。

## 分工

- [项目边界、迁移和维护规范](docs/repository-boundary.md)
- [txy Web 查看器快速部署流程规范](docs/deploy-txy.md)
- [页面加载流程与时序规范](docs/page-load-sequence.md)
- [查看器版本发布流程](docs/release-process.md)
- [分集清单与路径规范](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/docs/specs/collection-manifest.md)
- [数据集目录与 Git 跟踪规范](https://github.com/jiaowenjun/kxzd-ocr-dataset/blob/main/docs/standards/dataset-layout-and-git.md)
- [当前数据发布](https://github.com/jiaowenjun/kxzd-ocr-dataset/releases)

应用源码许可尚未单独选择。数据、扫描图和字体沿用数据仓库记录的来源与许可说明。
