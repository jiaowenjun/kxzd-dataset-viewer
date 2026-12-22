# 查看器版本发布流程

本流程用于发布 `kxzd-dataset-viewer` 的 Web 查看器、TXY 站点和桌面安装包。数据版本由 `dataset.lock.json` 单独锁定。应用版本与数据版本可以不同，发布说明必须同时写明两者。

## 发布前提

- 发布仓库是 `kxzd-dataset-viewer`，数据输入必须是 `dataset.lock.json` 指定的外置数据 checkout。
- `var/`、`tmp/`、站点构建目录、Rust target 和安装包必须位于 `/Volumes/GujiOCR-Work`。
- 当前提交、版本变更和发布文档先提交到 `main`，再创建同一提交的 `v<版本>` tag。
- 一个版本只创建一次。已发布的 Release 附件不覆盖，修复问题递增补丁版本。

## 1. 建立发布分支状态

```sh
cd /Users/jwj/workspace/kxzd/kxzd-dataset-viewer
export KXZD_WORK=/Volumes/GujiOCR-Work/kxzd-dataset-viewer
export DATASET_DIR=/Volumes/GujiOCR-Work/checkouts/kxzd-ocr-dataset-<锁定提交前8位>
export DATASET_GENERATED_DIR="$KXZD_WORK/var/generated"
export CARGO_TARGET_DIR="$KXZD_WORK/var/dataset-desktop-target"
export TMPDIR="$KXZD_WORK/tmp/release"
export TMP="$TMPDIR" TEMP="$TMPDIR"
mkdir -p "$DATASET_GENERATED_DIR" "$TMPDIR" "$KXZD_WORK/var/releases"
df -h /Volumes/GujiOCR-Work /Volumes/WD-2T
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

macOS Apple Silicon 安装包在 macOS 本机生成，产物和缓存仍放外置卷。默认是 ad-hoc 签名，分发给他人前需要 Developer ID 签名与公证。

```sh
APPLE_SIGNING_IDENTITY=- make app
mkdir -p "$KXZD_WORK/var/releases/v<版本>"
cp "$CARGO_TARGET_DIR/release/bundle/dmg/康熙字典_<版本>_aarch64.dmg" \
  "$KXZD_WORK/var/releases/v<版本>/kxzd-dataset-viewer_<版本>_macos-aarch64.dmg"
```

不发布 App ZIP。构建后检查 DMG 的架构、签名状态和可挂载性。

## 5. 构建 Windows 安装包

Windows NSIS 安装包使用 GitHub Actions 的 `app-windows` 手动工作流构建。先把版本提交和 tag 推送到 GitHub，再在 Actions 页面选择该 tag 运行工作流。工作流会使用锁定数据，生成 x64 安装包和 `SHA256SUMS`，并把它们作为 artifact 保存。

下载 artifact 后统一命名为：

- `kxzd-dataset-viewer_<版本>_x64-setup.exe`
- `SHA256SUMS`

运行启动检查并核对摘要。Windows 包没有代码签名，发布说明中保留 SmartScreen 提示。

## 6. 发布 GitHub 和 Gitee Release

两个平台使用同一组附件和同一份发布说明。Release tag 必须是 `v<版本>`，标题使用 `kxzd-dataset-viewer v<版本>`。附件只包含：

- `kxzd-dataset-viewer_<版本>_macos-aarch64.dmg`
- `kxzd-dataset-viewer_<版本>_x64-setup.exe`
- `SHA256SUMS`

GitHub 优先使用 `gh release create`：

```sh
gh release create "v<版本>" \
  "$KXZD_WORK/var/releases/v<版本>/kxzd-dataset-viewer_<版本>_macos-aarch64.dmg" \
  "$KXZD_WORK/var/releases/v<版本>/kxzd-dataset-viewer_<版本>_x64-setup.exe" \
  "$KXZD_WORK/var/releases/v<版本>/SHA256SUMS" \
  --title "kxzd-dataset-viewer v<版本>" \
  --notes-file "$KXZD_WORK/var/releases/v<版本>/RELEASE_NOTES.md"
```

Gitee API 创建 Release 需要个人访问令牌，上传附件还需要对 Release 的附件接口调用权限。令牌不得写入仓库、命令历史或文档。命令行有令牌时可使用 Gitee v5 API 的 Release 创建接口和 `attach_files` 上传接口。没有安全可用的令牌时，使用已登录的 Safari，在仓库的 Releases 页面创建 `v<版本>` 并上传同一组附件。不要通过浏览器下载或重新打包附件。

发布完成后，在 GitHub 和 Gitee 分别打开 Release 下载链接，核对文件名、大小和 `SHA256SUMS`。再从首页的 macOS/Windows 下载入口检查最新 Release API 返回的资产名称。

## 7. 发布记录

发布记录必须包含：

- 应用版本、数据锁定提交和源仓库 commit
- GitHub tag、Gitee tag、TXY 当前发布路径和回滚目标
- 三个发布附件的 SHA-256
- macOS 签名、公证状态和 Windows 未签名说明
- 已执行的测试、启动检查、站点验收和未完成的验证

如果 TXY 或任一 Release 发布失败，保留构建目录和日志，明确说明已成功的步骤。TXY 入口按部署脚本记录的回滚目标恢复，Release 附件不覆盖，下一次发布使用新的补丁版本。
