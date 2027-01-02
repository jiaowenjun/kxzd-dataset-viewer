# 数据集更新日志

康熙字典 OCR 数据集（kxzd-ocr-dataset）的版本历史。数据版本与查看器应用版本相互独立：数据集按版本号打 Git 标签发布，查看器通过 `dataset.lock.json` 锁定所用快照。版本标签见 [GitHub · kxzd-ocr-dataset](https://github.com/jiaowenjun/kxzd-ocr-dataset)，数据托管在 [Hugging Face](https://huggingface.co/datasets/jiaowenjun/kxzd-ocr)（国外访问）与 [ModelScope](https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr)（国内访问）。

## v0.1.0（2027-01-02）

源仓库提交 `2a45d1bd2743881e24d6b5afb519222341363760`，Hugging Face revision `2dafaf11e14b9f8379c2bfe14064d7369d4d492e`，ModelScope revision `89a3e847891b4c30d8aff3b2d19523bcd9b74250`。

- 全书新增 834 份单页标注，修订 18 份。7,658 张原扫描图均有标注，另 80 个无独立原图的页码保留在清单中。
- 卷首新增 216 页正文，单页 JSON 增加版面与页面内容扩展，保留列缝字、对角字和掌图等信息。
- 618 页无正文，细分空白叶、空栏、书衣、扉页和印记。更新武英殿大字与小字字形。
- ModelScope 已恢复酉集第 5781 页原图。两平台现均提供 7,658 张扫描图。

## v0.0.8（2026-12-31）

源仓库提交 `0b1d7c7e8b32df57dd44a9d1abe23ffee2ae7933`，Hugging Face revision `1c0b73e49c2bcdd1a7b3e01824b1736c648dbe52`，ModelScope revision `7bbc8d70acc8998a8be1e138901325941762418c`。

- 小字只发布合并版 `kxzd-wyd-small.ttf`，移除旧版三分面字体。两份正式字体、扫描图及标注沿用 v0.0.7。

## v0.0.7（2026-12-31）

源仓库提交 `4b55978daf104a353532ef2ce7b20b3617ef09f0`，Hugging Face revision `44ef78dc6493ac4e82415f994a4e2eed1bc6b319`，ModelScope revision `f1776123a43aa669d9188922e46d05b54da79f62`。

- 寅集第 1390 页「蓋關屮語」校为「蓋關中語」，寅集版本升至 1.0.5。
- 大字改名为 `kxzd-wyd-large.ttf`，小字合并为 `kxzd-wyd-small.ttf`，依未集第 4661 页原刻修订小字「⺝」（U+2E9D）。

## v0.0.6（2026-12-30）

源仓库提交 `d7ba21c941732234c5bc968fc603cbf8e7224669`，Hugging Face revision `d00e4c31b1b2a71efb464f339691e030f1cc2723`，ModelScope revision `22bfa801e8803ed52211b29144f1f3a7e43387d9`。

- U+E815 六处正文归并至 𠂆（U+20086），另同步两页校注摘要。
- 第 1692 页的指定 U+E816 改为屮（U+5C6E），第 766 页小字及第 2406 页大字保留原码。
- 修订武英殿小字的 U+E713、U+E816、屮、U+F78E0、U+FC50E 字形，并将原 U+E815 刻形移至 U+20086。
- 生僻字页共有 191 种码位、237 次出现。

## v0.0.5（2026-12-28）

源仓库提交 `d2d57bb4825c2bd0a80cc6f3b32b9899f1f0ad33`，Hugging Face revision `fbd66a16cbe77a5dfc6b900b91fef6dde1932439`，ModelScope revision `65cc36e1dbf1816e6461b45d113baa788dea309f`。

- 13 个分集共 6,824 页的鱼尾栏标注已标为人工复核，各分集版本同步更新。
- 配套字体精简为 1 份大字字体和 3 份武英殿小字刻体，小字宋体已移至 guji-ocr。

## v0.0.4（2026-12-26）

源仓库提交 `c935e53bfa268fbe0eec39cebe583cb978be89cf`，Hugging Face revision `1d694312d199c4168f25418f66d4baaa37089617`。

- 多个分集同步小字码位校订：子集第 348、349 页，寅集第 1355 页，戌集第 6385 页，午集第 3809 页（U+E7B5）等。
- 覆盖子、丑、寅、卯、辰、巳、午、未、申、酉、戌、亥、補遺共十三个分集。

## v0.0.3（2026-12-23）

- 第 312 页之后经人工确认的 655 张空白页标记为 `blank`。
- 补充面向数据集使用者的 README、标注说明和平台卡片，收录 KXZD v4 论文与 benchmark。

## v0.0.2（2026-12-21）

- 補遺第 7612 页「詔」校订为「韶」，戌集第 6583 页「白雪貌」校订为「白雲貌」，相关分集升至 1.0.1。
- 修复 plane0 字体校验和路径。
- 按 `.gj` 摘要暂存修订页，在线数据卡片引用 `VERSION` 对应的 Git 标签。

## v0.0.1（2026-12-21）

首个带标签的正式发布。

- 扫描原图、转写标注、分集清单与字体按同一版本来源固定。
- 早期发布档案托管于 `kxzd-dataset` 仓库的 `v0.0.1` 标签。
