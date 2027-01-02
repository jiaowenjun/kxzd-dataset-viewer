# 康熙字典 macOS 原生版 1.1.0（2027-01-02）

适用于 Apple Silicon 和 macOS 27.2 及以上。Swift 原生版 1.1.0（构建 2）支持《康熙字典》全书数据集 v0.1.0。

## 安装与更新

下载 **KangxiDictionary-1.1.0-2.dmg**。退出旧版，打开磁盘映像，把「康熙字典」拖入「应用程序」。原生版 1.0.0 用户本次请手动安装。请保留原数据集目录。

打开「数据集管理」检查数据集更新。卷首收录在「子集」中，请一并更新配套字体。已有完整 v0.1.0 数据集可直接打开。首次从 Tauri 版切换时，请先记下阅读页码，打开原生版后重新授权原目录。避免两款应用同时写入数据集。

## 新增功能

- 可从第 2 页书衣开始翻阅，目录增加御製序、上諭、職名、凡例、總目、檢字、辨似和等韻。全文检索覆盖 7,040 页正文。
- 支持列缝字、对角字、半行小注和混合列宽。第 195 页的「開」「口」和第 200 页的「韻」显示在对应列缝。
- 复刻《辨似》字形和《等韻》掌图、界栏。查看原图时可切换列缝字与非正文元素图层。

## 文件说明

应用采用 ad-hoc 签名，未经 Apple 公证。macOS 可能阻止首次打开，请核对 SHA256SUMS 并确认下载来源。DMG 的 SHA-256 为 `5b09eb4904608b61f07523e8693fdb29024e1cf682a2e218f5804d08c47a4f2a`。

.app.tar.gz、.sig 和 native.json 供 Tauri 0.2.3 的原生版迁移功能使用。Windows 和 Tauri macOS 版继续使用 v0.3.0。

## 版本与校验

- 应用源码提交 `d955837`，发布标签 `macos-v1.1.0`，数据集 v0.1.0 锁定提交 `2a45d1bd2743881e24d6b5afb519222341363760`。
- 275 项原生单元测试通过。卷首 279 个可读页的标注解析通过，核对 37 个列缝字。全书 7,040 页正文检索索引重建无遗漏。
- DMG 已挂载核验签名与内嵌资源。Tauri 迁移包已用内置公钥验证文件和版本签名。Sparkle 2.11.2 已验证两个更新源的手动下载提示，保留 1.0.0 的公钥和旧条目。未执行自动安装和重启。

## 双站发布与线上验收

- [GitHub](https://github.com/jiaowenjun/kxzd-dataset-viewer/releases/tag/macos-v1.1.0) 和 [Gitee](https://gitee.com/jiaowenjun/kxzd-dataset-viewer/releases/tag/macos-v1.1.0) 的 `macos-v1.1.0` 标签均指向 `d4ba740186f007a9d0f2fa408ee0f4912179857c`。两个站点各回下载 6 个附件，大小和 SHA-256 均与本地一致。
- 本次发布机没有 1.0.0 的 Sparkle 签名密钥。原生应用内本次提供手动安装提示，点击后打开对应发布页。两个线上 `appcast.xml` 均用 Sparkle 2.11.2 解析，构建 1 能识别构建 2 的信息条目。未在用户机器上覆盖安装或测试完整的更新弹窗。补签时需在原发布机核对 DMG 的 SHA-256 和应用内公钥，使用原密钥签署已发布的 DMG，验签后更新两个分支上的信息条目。
- [GitHub 更新源](https://raw.githubusercontent.com/jiaowenjun/kxzd-dataset-viewer/native-migration/appcast.xml) 对应提交 `e3604d4`，[Gitee 更新源](https://gitee.com/jiaowenjun/kxzd-dataset-viewer/raw/native-migration/appcast.xml) 对应 `1c814c7`。两个 `native-migration` 分支的 `native.json` 均指向本站 1.1.0 迁移包。两个 Release 中的同名附件统一保存 GitHub 地址。
- GitHub 通用最新版及两站 Tauri 更新清单保持 v0.3.0。Gitee 最新发行版为原生版。官网已更新 Mac 下载链接，Windows 入口在 Gitee 查询对应桌面版本。模拟中美两区实测，Mac 均直达新版 DMG，Windows 分别回退到 Gitee v0.3.0 发布页和 GitHub 通用最新版页。
- 官网使用发布标签在独立工作目录构建，类型检查和 28 项首页及更新日志测试通过。快速部署保留 Web v0.3.0、数据集 v0.1.0 和 7,658 页清单。线上抽查第 2、164、195、200、202、284、312、5781 页通过。当前路径为 `/var/www/guji-ocr/releases/20270102T080810Z-v0.3.0-d4ba740`，回滚目标为 `/var/www/guji-ocr/releases/20270102T065554Z-v0.3.0-620514e`。

## 附件 SHA-256

```text
5b09eb4904608b61f07523e8693fdb29024e1cf682a2e218f5804d08c47a4f2a  KangxiDictionary-1.1.0-2.dmg
e1bafaed83e82afcc8a8c61480bf337776cfc6ac3c67097835f5e32f156ce06e  KangxiDictionary-1.1.0-2.app.tar.gz
39ac5b099b52b95ce05dd5ae4fa6b8ed24f58401e4cc7e939bb314485fc92424  KangxiDictionary-1.1.0-2.app.tar.gz.sig
2c640a563579712092b6218329a162467381add95cee36b4fee1c07d54e37edf  native.json
99996a873effcb3fca506116758a5b87506b27ddf401f9aacd2d03935e3c097d  appcast.xml
07d0cea0c824ba4a285b3c633dcd12b7712cb4fd9c6646f3cbacf3cbcc54e3cf  SHA256SUMS
```
