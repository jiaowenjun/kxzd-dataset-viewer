# 查看器版本发布流程

本流程用于发布 `kxzd-dataset-viewer` 的 Web 查看器、TXY 站点和桌面安装包。数据版本由 `dataset.lock.json` 单独锁定。应用版本与数据版本可以不同，发布说明必须同时写明两者。

## 发布前提

- 发布仓库是 `kxzd-dataset-viewer`，数据输入必须是 `dataset.lock.json` 指定的外置数据 checkout。
- `var/`、`tmp/`、站点构建目录、Rust target 和安装包必须位于 `/Volumes/WD-2T/kxzd-workdir`。
- 当前提交、版本变更和发布文档先提交到 `main`，再创建同一提交的 `v<版本>` tag。
- 一个版本只创建一次。已发布的 Release 附件不覆盖，修复问题递增补丁版本。

## 1. 建立发布分支状态

```sh
cd /Users/jwj/workspace/kxzd/kxzd-dataset-viewer
export KXZD_WORK=/Volumes/WD-2T/kxzd-workdir/kxzd-dataset-viewer
export DATASET_DIR=/Volumes/WD-2T/kxzd-workdir/checkouts/kxzd-ocr-dataset-<锁定提交前8位>
export DATASET_GENERATED_DIR="$KXZD_WORK/var/generated"
export CARGO_TARGET_DIR="$KXZD_WORK/var/dataset-desktop-target"
export TMPDIR="$KXZD_WORK/tmp/release"
export TMP="$TMPDIR" TEMP="$TMPDIR"
mkdir -p "$DATASET_GENERATED_DIR" "$TMPDIR" "$KXZD_WORK/var/releases"
df -h /Volumes/WD-2T
git status --short --branch
```

工作区必须没有不属于本次发布的修改。数据 checkout 的提交必须等于 `dataset.lock.json` 的 `sourceCommit`。

如果本次修改了数据仓库、`dataset.lock.json` 或数据读取格式，运行 `make check-dataset`。仅修改查看器代码、样式、文案或应用版本时，不重复执行全量数据校验。

## 2. 更新应用版本

同一个应用版本同时更新以下文件：

- `apps/dataset-viewer/package.json`
- `apps/dataset-desktop/package.json`
- `apps/dataset-desktop/Cargo.toml`
- `apps/dataset-desktop/Cargo.lock` 中本地 `kxzd-dataset-desktop` 包的版本
- `apps/dataset-desktop/tauri.conf.json`

桌面端配置是 Web 页脚版本的来源。更新后运行相关查看器测试、桌面端测试和 TypeScript 检查。版本提交应包含发布说明或本流程需要的文档更新。

```sh
pnpm --dir apps/dataset-viewer exec tsc -b
node --test apps/dataset-viewer/test/scan-view.test.ts
pnpm --dir apps/dataset-desktop test
git diff --check
git add <本次发布文件>
git commit -m "chore(release): prepare v<版本>"
git tag -a "v<版本>" -m "kxzd-dataset-viewer v<版本>"
git push origin main "v<版本>"
git push gitee main "v<版本>"
```

## 3. 构建并部署 TXY

如果本次没有修改数据集、锁文件或数据接口，使用快速部署。快速部署只构建前端资源，复用线上清单、预览、标注、原图和字体，不处理全量页面标注，也不重新生成预览或字体包。`--version` 会在复用的线上清单中更新查看器版本，使首页、清单和 Release 使用同一版本。

```sh
scripts/deploy-txy.sh --fast --version <版本> --data-dir "$DATASET_DIR" --remote txy
```

脚本仍会做数据提交和线上清单版本的轻量一致性保护，但不会运行 `make check-dataset`、全量标注检查或完整站点构建。记录脚本输出的当前发布路径和回滚目标。部署后打开 `https://weimo.ink/kxzd-dataset/?page=312`，确认页脚版本、窄屏 OCR 排版和首页资源都来自新构建。

只有修改了数据集、`dataset.lock.json`、正式标注、扫描图、预览、字体包或数据接口时，才使用完整发布。完整发布会从锁定数据重建预览、标注、目录、检索索引和字体资源。

```sh
scripts/deploy-txy.sh --full --version <版本> --data-dir "$DATASET_DIR" --remote txy
```

记录脚本输出的当前发布路径和回滚目标。脚本失败时保持旧入口不变，切换后检查失败会自动恢复旧入口。部署后打开 `https://weimo.ink/kxzd-dataset/?page=312`，确认页脚版本、窄屏 OCR 排版和首页资源都来自新构建。

## 4. 构建 macOS 安装包

macOS Apple Silicon 安装包在 macOS 本机生成，产物和缓存仍放外置卷。默认是 ad-hoc 签名，分发给他人前需要 Developer ID 签名与公证。打包需要更新签名私钥（`TAURI_SIGNING_PRIVATE_KEY`，密钥生成与备份要求见 `apps/dataset-desktop/scripts/release.sh` 头部注释；私钥在 `~/.tauri-keys/kxzd-dataset-updater.key`）。

```sh
export TAURI_SIGNING_PRIVATE_KEY=~/.tauri-keys/kxzd-dataset-updater.key
APPLE_SIGNING_IDENTITY=- make app
mkdir -p "$KXZD_WORK/var/releases/v<版本>"
cp "$CARGO_TARGET_DIR/release/bundle/dmg/康熙字典_<版本>_aarch64.dmg" \
  "$KXZD_WORK/var/releases/v<版本>/kxzd-dataset-viewer_<版本>_macos-aarch64.dmg"
```

不发布 App ZIP。`createUpdaterArtifacts` 同时在 `bundle/macos/` 产出 `康熙字典.app.tar.gz` 与 `.sig`（macOS 应用内更新包）。构建后检查 DMG 的架构、签名状态和可挂载性。

### 原生版迁移包

普通应用清单 `latest.json` 中的 `darwin-aarch64` 始终指向兼容原系统的 Tauri 包。保留 GitHub 原有 latest 别名和 Gitee 的 `app-latest` 分支，避免久未启动的旧客户端跳过过渡版。原生版发布不能占用这个 latest 别名。不能把原生版 DMG 或迁移包填入普通更新清单。

通过[原生版归档流程](../apps/macos-native/README.md#166-签名打包及分发)准备三段版本号（如 `1.0.0`）、递增构建号、Sparkle 更新源与公钥。Developer ID 渠道的原生版应用需要 Developer ID 签名、公证，并将票据装订到 `export/KangxiDictionary.app` 本身。仅装订 DMG 无法满足独立迁移包的验收要求。

以下命令只生成本地产物。将 `NATIVE_ROOT` 指向含 `export/` 的外置盘单版本归档目录，将 `NATIVE_PREFIX` 指向以斜杠结尾的 HTTPS 下载前缀。使用过渡版内置公钥对应的私钥，沿用桌面端锁定版本的 Tauri CLI。

```sh
(
  unset TAURI_SIGNING_PRIVATE_KEY
  export TAURI_SIGNING_PRIVATE_KEY_PATH="$HOME/.tauri-keys/kxzd-dataset-updater.key"
  python3 -B apps/macos-native/scripts/release.py migration \
    --work "$NATIVE_ROOT" --prefix "$NATIVE_PREFIX"
)
```

`migration/` 下生成带版本的 `.app.tar.gz`、带版本签名的 `.sig`、`native.json` 和 `SHA256SUMS`。签名绑定三段版本号。清单唯一平台键为 `darwin-aarch64-native`。默认读取 Gitee 和 GitHub 的 `native-migration` 分支根目录 `native.json`，先 Gitee 后 GitHub。每个清单的下载地址指向对应的签名包。新通道不经过 `release.sh`，原生后续更新使用 Sparkle appcast。

在独立可写目录中用测试副本、测试数据和私有 HTTPS 源验证。设置 `KXZD_NATIVE_UPDATER_URL` 指向迁移清单，可另设 `KXZD_UPDATER_URL` 隔离普通自检。验证旧系统隐藏菜单、选择「稍后」、错误签名与版本被拒、断开外置盘、重新授权、跨分集恢复页码和缩放，以及原生版的下一次 Sparkle 更新。系统拒绝启动时，原始 Tauri 应用和配置应保持可用。

#### 无公证的 ad-hoc 渠道

本次原生版 1.0.0（构建 1）与 Tauri 0.2.3 并排安装。使用 Release 配置，指定 `CODE_SIGN_IDENTITY=- CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO KXZD_DISTRIBUTION=adhoc CODE_SIGN_ENTITLEMENTS=AdHoc.entitlements`。设置原生 Sparkle 公钥、GitHub 与 Gitee 的 `native-migration/appcast.xml` 源。运行 `python3 apps/macos-native/scripts/release.py check --adhoc <应用路径>` 核对签名、嵌套代码、资源、沙箱和更新配置。ad-hoc 的主程序和 Sparkle 均无 Team ID，仅此构建通过专用权限文件关闭同团队动态库验证。Developer ID 构建必须保持库验证开启。检查后通过系统实际启动，确认动态库能加载。用 `migration_archive` 打包同一应用，保留符号链接。单独对 DMG 运行 Sparkle `generate_appcast --account com.jwj.KangxiDictionary` 并验证签名。Developer ID 流程仍独立要求公证和装订。

若更新私钥仅保存在 GitHub Actions 中，在同一 main 提交创建两个草稿，分别附上 Tauri 与原生版的 .app.tar.gz。手动触发 `sign-macos`，传入两个归档各自的 SHA-256、原生版本和构建号。下载签名后用内置公钥核验版本和内容。验证安装与数据保留后，先发布 `macos-v1.0.0`（禁用 latest），再更新专用清单和发布 `v0.2.3`。对两个镜像分别检查清单、签名和附件。

Tauri 会标记网络下载的原生应用，保留系统首次运行检查。用户可选择继续使用 Tauri。同名应用仅在签名有效且代码摘要匹配时可重试，不覆盖其他应用。

## 5. 构建 Windows 安装包

Windows NSIS 安装包使用 GitHub Actions 的 `app-windows` 手动工作流构建。先把版本提交和 tag 推送到 GitHub，再在 Actions 页面选择该 tag 运行工作流。工作流会使用锁定数据，跑桌面端测试，用 `TAURI_SIGNING_PRIVATE_KEY` Secret 生成 x64 安装包和更新签名，做启动检查，并把以下文件作为 artifact（`kxzd-dataset-windows-x64`）保存：

- `kxzd-dataset-viewer_<版本>_x64-setup.exe`
- `kxzd-dataset-viewer_<版本>_x64-setup.exe.sig`
- `version.txt`（发布脚本按它核对 CI 版本与本地一致）
- `SHA256SUMS`

运行启动检查并核对摘要。Windows 包没有 Authenticode 代码签名，发布说明中保留 SmartScreen 提示。

## 6. 发布 GitHub 和 Gitee Release

两个平台使用同一组附件和同一份发布说明。Release tag 必须是 `v<版本>`，标题使用 `kxzd-dataset-viewer v<版本>`。附件包含：

- `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`
- `kxzd-dataset-viewer_<版本>_x64-setup.exe`（及 `.sig` 更新签名）
- `kxzd-dataset-viewer.app.tar.gz` 与 `.sig`（macOS 更新包）
- `latest.json`（updater 清单，`darwin-aarch64`/`windows-x86_64` 平台键）
- `SHA256SUMS`

常规路径用发布脚本一站完成（构建并签名 → 核对五处版本 → 拉取并核对 Windows artifact → 生成 `latest.json` 与 `SHA256SUMS` → `gh release create` → 同步 Gitee 附件 → 强推 `app-latest` 清单分支 → 打印资产清单和两个更新端点的可达版本）：

```sh
cd apps/dataset-desktop
TAURI_SIGNING_PRIVATE_KEY=~/.tauri-keys/kxzd-dataset-updater.key ./scripts/release.sh
```

详细发布说明用文件时加 `NOTES_FILE=…/RELEASE_NOTES.md`。之后 `gh release edit` 换上详细日志，再补跑 `./scripts/release.sh --gitee-only v<版本>` 刷新 Gitee 版面与更新清单（幂等，不重新构建）。

Gitee 同步需要个人访问令牌（`~/.gitee/token` 或 `GITEE_TOKEN`，gitee.com/profile/personal_access_tokens 勾 projects）。令牌不得写入仓库、命令历史或文档。缺令牌或缺 `gitee` remote 时脚本自动跳过镜像步骤，不影响 GitHub 发布，之后随时可补跑 `--gitee-only`。

发布完成后，在 GitHub 和 Gitee 分别打开 Release 下载链接，核对文件名、大小和 `SHA256SUMS`。再确认脚本输出的两个更新清单端点（Gitee `app-latest` raw 链接与 GitHub `latest/download`）都返回本次版本，从首页的 macOS/Windows 下载入口检查最新 Release API 返回的资产名称。

## 7. 发布记录

发布记录必须包含：

- 应用版本、数据锁定提交和源仓库 commit
- GitHub tag、Gitee tag、TXY 当前发布路径和回滚目标
- 各发布附件的 SHA-256（`SHA256SUMS`）
- 更新清单两个端点（Gitee `app-latest` 与 GitHub `latest/download`）的可达版本
- macOS 签名、公证状态和 Windows 未签名说明
- 已执行的测试、启动检查、站点验收和未完成的验证

如果 TXY 或任一 Release 发布失败，保留构建目录和日志，明确说明已成功的步骤。TXY 入口按部署脚本记录的回滚目标恢复，Release 附件不覆盖，下一次发布使用新的补丁版本。
