# 《康熙字典》OCR 数据集查看器

本仓库用于维护 Web 查看器和 macOS、Windows 桌面端。数据集的原始扫描、正式标注、清单、字体和数据版本由 [`kxzd-dataset`](https://github.com/jiaowenjun/kxzd-dataset) 维护。

两个项目通过有版本号和校验摘要的数据发布包协作。查看器构建必须固定数据集版本，不读取数据仓库的浮动分支作为正式发布输入。

## 项目状态

仓库已创建，应用源码尚未从 `kxzd-dataset` 迁入。迁移期间，现有查看器源码仍以 `kxzd-dataset/apps/` 中的版本为准。不要在两个仓库同时开发同一份应用代码。

## 目标目录

```text
kxzd-dataset-viewer/
├── apps/
│   ├── dataset-viewer/       # React + Vite Web 查看器
│   └── dataset-desktop/      # Tauri 桌面端，共用 Web 查看器
├── fixtures/                 # 合成或经许可的轻量测试数据
├── docs/                     # 仓库边界、开发、构建和发布规范
├── .github/workflows/        # 查看器 CI、桌面构建和发布
├── dataset.lock.json         # 发布使用的数据集版本与摘要
└── Makefile                  # 面向开发者的常用命令
```

目录是迁移目标。迁移完成前，除本说明和规范文档外，应用源码仍位于 `kxzd-dataset`。

## 规范

- [项目边界、迁移方案与维护规范](docs/repository-boundary.md)
- [数据集 v0.0.1 发布页](https://github.com/jiaowenjun/kxzd-dataset/releases/tag/v0.0.1)
- [数据格式说明](https://github.com/jiaowenjun/kxzd-dataset/tree/main/docs/specs)

本仓库不存放全量扫描图、正式标注或未核实可再分发许可的字体。数据和应用代码的许可分别核对并说明。
