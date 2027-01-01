# txy Web 查看器快速部署流程规范

**只改 Web 界面、样式、文案或交互，且兼容线上数据时，默认快速部署。** 验证改动、提交相关文件、运行 `scripts/deploy-txy.sh --fast`，再到线上复测改动。所有本地命令都在 `kxzd-dataset-viewer/` 根目录执行。

| 本次改动 | 发布方式 |
| --- | --- |
| 首页、阅读页、触控、快捷键、展示逻辑 | 快速部署。只跑相关用例，纯样式或文案可直接检查受影响页面 |
| 检索或目录索引的生成逻辑，数据版本和线上资源不变 | 快速部署，按下文说明主动刷新索引缓存 |
| 数据版本、正式标注、扫描图、预览、字体包或清单格式变化 | 按[完整站点发布流程](page-load-sequence.md#发布与回滚)处理，不能只替换前端 |
| 仅改文档、桌面端或本地工具 | 无需部署 Web。已安装的桌面端不会随站点更新 |

## 1. 确认环境和发布范围

先按 [Web 开发说明](../apps/dataset-viewer/README.md#启动)准备 Node.js、pnpm 和项目依赖。部署还需要 `curl`、`rg`、`rsync` 和可用的 SSH 别名 `txy`。按[磁盘使用规范](repository-boundary.md#磁盘和生成文件)核对实际挂载卷及剩余空间。

```sh
export KXZD_WORK=/Volumes/WD-2T/kxzd-workdir/kxzd-dataset-viewer
df -h /Volumes/WD-2T "$KXZD_WORK/var" "$KXZD_WORK/tmp"
```

确认路径均落在外置工作卷后再继续。卷未挂载、链接失效或空间不足时暂停写入。

```sh
export TMPDIR="$KXZD_WORK/tmp"
export TMP="$TMPDIR" TEMP="$TMPDIR"
git status --short --branch
git diff --stat
git diff --cached --stat
live=$(ssh txy 'readlink -f /var/www/guji-ocr/kxzd-dataset') &&
  printf '%s\n' "$live" &&
  git log --oneline "${live##*-}..HEAD"
```

[部署脚本](../scripts/deploy-txy.sh)从**当前工作区**构建，用 `HEAD` 的短提交号命名发布目录。上面的 `git log` 从线上目录名末尾提取提交号，列出会一并上线的本地提交。若无法识别线上提交，先查上次发布记录。若存在其他会进入构建的改动，先隔离发布范围，保留原有工作区改动。

## 2. 只验证改动并提交

有相关测试时直接用 `node --test` 指定文件。以下用触屏自动隐藏修复演示，执行前替换测试路径、文件列表和提交说明。只提交本次改动，同一文件混有其他改动时改用分块暂存和提交。

```bash
node --test apps/dataset-viewer/test/reading-controls.test.ts
files=(
  apps/dataset-viewer/src/dataset-app.tsx
  apps/dataset-viewer/src/reading-controls.ts
  apps/dataset-viewer/test/reading-controls.test.ts
  apps/dataset-viewer/README.md
)
git add -- "${files[@]}"
git diff --cached --check -- "${files[@]}"
git diff --cached --stat -- "${files[@]}"
```

测试和检查通过，确认提交范围后再执行。

```bash
git commit --only -m "fix(viewer): auto-hide reading controls on touchscreens" -- "${files[@]}"
git rev-parse --short HEAD
```

与数据无关的小改动跳过 `make test`、`pnpm test`、`make check-dataset` 和数据仓库的全量校验。无需预先运行 `pnpm build`、重打发布包、升版本号或推送 Git 远端。脚本会执行 TypeScript 检查和 Vite 构建。

## 3. 发布到 txy

```sh
env -u DATASET_GENERATED_DIR -u VIEWER_VERSION scripts/deploy-txy.sh --fast --remote txy
```

- **复用缓存。** 上述命令只对本次进程清除开发环境的生成目录和版本号。脚本默认复用 `$KXZD_WORK/var/generated/<数据提交前 8 位>/from-<阅读起始页>/` 下的 `search-data.json` 和 `toc-data.json`。任一文件缺失或为空时会重新生成。若改了索引生成逻辑，将 `DATASET_GENERATED_DIR` 显式设为该提交的缓存目录并去掉对应的 `-u`，让脚本刷新缓存。
- **保留版本检查。** 脚本核对外置数据工作副本的提交与 [dataset.lock.json](../dataset.lock.json)，并比对线上清单的 `datasetVersion` 与锁定的发行版。锁文件未指定发行版时，使用提交号前 12 位。默认优先使用 `/Volumes/WD-2T/kxzd-workdir/checkouts/kxzd-ocr-dataset-<前 8 位>`，也可用 `--data-dir` 指定匹配的工作副本。
- **切换入口。** 脚本从线上清单中选取阅读起始页及以后的页面生成页目分桶，在服务器上从上一版建立独立目录，同步 `index.html`、`assets/`、`catalog/`，并在切换前生成或复用 `list-assets/` 下的列表字体子集、详情字体包与无损裁片。清单、标注、预览、高清原图和逐页字体沿用线上资源。确认入口仍指向上一版后，原子切换 `/var/www/guji-ocr/kxzd-dataset`。两版可能共享硬链接，禁止直接覆盖发布目录中的文件。
- **页脚版本。** 查看器首页页脚在构建时写入应用版本号（`tauri.conf.json`）和数据集版本号（`dataset.lock.json`），各自点击可打开对应的更新日志，无需手工维护。

## 4. 验收并记录

1. 确认脚本成功退出，保存输出中的「当前发布」和「回滚目标」完整路径。脚本会检查线上清单版本、第 7431 页标注和预览的 HTTP 响应，以及新 JS 的固定标记。这些检查无法证明本次交互生效。
2. 重新打开[线上站点](https://weimo.ink/kxzd-dataset/)，确认页面加载的 `assets/index-*.js` 与本次构建输出一致，首页页脚的「更新于」日期为本次构建日期。快速部署沿用清单版本号，用发布目录末尾的提交号区分各次部署。
3. 在受影响的页面和设备上复测原问题。例如触屏打开[第 312 页](https://weimo.ink/kxzd-dataset/?page=312)，静置 2 秒后只留当前页码，轻触唤回控件，再静置 2 秒应重新收起。若使用浏览器模拟，记录为模拟验证。

交付时记录提交号、随同上线的其他改动、线上链接、验证结果和回滚目标。区分本地提交、Git 推送与 txy 部署。

## 5. 失败处理与回滚

切换前失败时保留原入口。切换后的脚本检查失败时，脚本会尝试自动回滚。先运行 `ssh txy 'readlink -f /var/www/guji-ocr/kxzd-dataset'` 确认实际指向。若入口已指向其他发布，停止操作，避免覆盖后续部署。

脚本成功退出后才发现页面故障时，可按以下步骤手动回滚。先确认没有其他部署正在切换，将本次日志的「当前发布」和「回滚目标」完整路径分别填入 `current` 和 `previous`。空值或入口不匹配时命令会退出。

```sh
ssh txy bash -s <<'REMOTE'
set -eu
current=''
previous=''
root=/var/www/guji-ocr
site="$root/kxzd-dataset"
[[ -n "$current" && -n "$previous" && "$previous" != "$current" ]] || exit 1
exec 9>"$root/.release-switch.lock"
flock -x 9
[[ -L "$site" && "$(dirname "$previous")" == "$root/releases" ]] || exit 1
[[ -f "$previous/index.html" && -f "$previous/manifest.json" ]] || exit 1
next="$root/.kxzd-dataset.rollback.$$"
ln -s "$previous" "$next"
trap 'rm -f -- "$next"' EXIT
[[ "$(readlink -f "$site")" == "$current" ]] || exit 1
mv -Tf "$next" "$site"
readlink -f "$site"
REMOTE
```

确认输出与回滚目标一致，重新访问受影响页面并验证恢复情况。保留两版目录供排查。

### 发布保留和日志容量

快速和完整发布通过线上检查后，[历史发布清理脚本](../scripts/prune-txy-releases.sh) 保留当前发布和本次部署的上一版回滚目标，清理更早的完整发布目录及其列表资源生成器。脚本跳过隐藏目录、符号链接、更新的版本，以及缺少非空首页、非空清单或原图目录的版本。共享扫描原图不参与清理。部署切换、回滚和清理共用服务器上的 `.release-switch.lock`，防止同时修改线上入口。

如果清理失败，脚本会以非零状态退出，已通过线上检查的版本仍然生效。先核对输出的当前发布和回滚目标，再排查清理失败的原因。

TXY 的 systemd 日志容量配置见 [journald-kxzd.conf](../apps/dataset-viewer/deploy/journald-kxzd.conf)，安装到 `/etc/systemd/journald.conf.d/90-kxzd-retention.conf`，将持久日志容量限制为 512 MiB。配置修改后重启 systemd-journald，并运行 `journalctl --rotate --vacuum-size=512M` 清理历史日志。

## 勘误和生僻字列表资源

快速和完整发布都使用服务器的原图、标注、Web 字体分片和本机勘误 API。列表资源生成失败会阻止切换。生成器按发布目录名放在 `/opt/kxzd-list-assets/workers/`，清理历史版本时保留所有可回滚版本的生成器。桌面端和没有资源标记的页面沿用原有加载方式。

在新服务器首次配置时，将 Node 24 可执行文件安装到 `/opt/kxzd-list-assets/runtime-v1/node`，将适用于服务器 Python 3.11 的 Pillow 13.0.0、fonttools 4.69.1、Brotli 1.2.1 安装到同级 `python/` 目录。运行时与生成器由 root 管理，www-data 只需读取并执行。安装勘误文件监视服务时在仓库根目录执行以下命令。

```bash
rsync -r apps/dataset-viewer/deploy/kxzd-list-assets.{service,path} txy:/opt/kxzd-list-assets/
ssh txy 'cd /opt/kxzd-list-assets && install -m644 kxzd-list-assets.{service,path} /etc/systemd/system/ && systemctl daemon-reload && systemctl enable --now kxzd-list-assets.path'
```

`kxzd-list-assets.path` 监听勘误快照变化。服务以 www-data 身份读取本机 API 的公开勘误，按原图摘要和选区坐标复用裁片，用字不变时复用字体，原子替换 CSS。缺少裁片时浏览器回退到整页扫描。切换后可用以下命令补齐发布期间的变更并核对日志，无需改写勘误。

```bash
ssh txy 'systemctl start kxzd-list-assets.service && systemctl is-active kxzd-list-assets.path && journalctl -u kxzd-list-assets.service -n 10 --no-pager'
```

### 详情选区、字体和原图裁片

每个生僻字或公开勘误对应一个 `list-assets/detail-<ID>.json` 文件。发布时从逐页字体中取出渲染字格、跨列上下文和位置文字所需的字形，勘误还会从列表字体补齐旧字形。源字体、字号、用字或生成规则变化时重新发布对应文件，调整生成规则要同步更新 `list_assets.py` 中的摘要版本。详情文件使用稳定的记录 ID 命名，服务器应允许浏览器重新验证缓存。

详情包还包含本页的目录项、正文、选区坐标及可见栏的完整排版。发布前生成器会用这些数据还原选区，与完整标注比对字格、排版和遮罩。浏览器核对数据版本、记录、选区和裁片后挂载字体，关闭面板时卸载。详情包缺失、版本不匹配、解码失败或请求超时时，会回退到目录、整页标注与逐页分组字体。

为缩小原图裁片，在服务器上安装 Debian 的 `libjpeg-turbo-progs`，也可以将该包的 `jpegtran` 安装到 `/opt/kxzd-list-assets/runtime-v1/jpegtran` 并确保依赖库可用。生成器直接复制原图 JPEG 系数，保留边缘插值所需的像素。只有可见区域 RGB 逐字节一致、且文件更小时才选用 JPEG。缺少工具或校验未通过时继续用无损 WebP。浏览器加载 JPEG 失败时依次尝试 WebP 和整页原图。

生僻字列表先下载字体 CSS，首帧后为打开详情留出 80 毫秒。若详情已开始加载，则等选区数据和原图就绪、关闭面板或等待约 2.5 秒后启用列表字体，已开始的字体下载不会被中断。勘误列表的字体较小，仍立即加载。

验收时查看发布日志中的 `pixel-matched JPEG crops` 数量。两个列表的首条详情通常只需一份 `detail-*.json` 和一张 `.jpg`，无需单独请求 `catalog/`、`annotations/` 或 `page-fonts/`。检查勘误旧字、大小字共用的私用区码位、原图裁片和标题边框。阅读器仍使用完整标注和逐页字体。

### 大裁片渐进预览

普通 JPEG 达到 100,000 字节时，生成器还会尝试用 `jpegtran -progressive` 调整扫描顺序，另存为 `*.progressive.jpg`。预览取前 56,000 字节内最后一个可独立解码的完整扫描边界，至少保留两个扫描段。只有预览能解码、完整 RGB 与旧 JPEG 相同且体积未增加时，详情包才包含 `slice.jpeg.progressive`，其中 `preview` 记录前缀长度，`size` 记录文件长度。原 JPEG 和 WebP 均保留。

浏览器只请求一张渐进 JPEG。前缀补结束标记后用于预览，全部字节到齐后在原位置更新画布。缓存命中、数据一次读完时可直接显示完整图。关闭面板会中止读取。若仅预览解码失败，继续等待完整数据。若流中断、完整图解码失败或浏览器不支持流式预览，则使用普通 JPEG。

验收时查看发布日志中的 `progressive JPEG crops` 数量。在生僻字第 1369 页测试慢速冷启动，检查主画布的 `data-quality` 从 `preview` 变为 `full`，最终画布与扫描原图对应区域逐像素一致。分开记录两次绘制后的可见时间，预览阶段不能计作原图完成。
