# 发布指南

## 插件清单

[plugin/plugin.json](plugin/plugin.json) 是 YesPlayMusic 读取的清单。它位于源码的 `plugin/` 目录和发行 ZIP 的根目录。

- `id` 和 `name` 是必填项。入口 `main` 指向同目录的 `index.mjs`，图标 `icon` 指向 `icon.png`。运行时能力由入口模块的导出函数声明，例如 `search`、`lyrics` 和 `stream`。
- `permissions.network` 列出插件访问的 Apple 服务。`permissions.process` 声明 `bin/amhelper`、`bin/amhelper-macos-x64`、`bin/amhelper.exe`、`bin/amhelper-linux-x64` 和 `/bin/chmod`。Unix 助手无法启动时，插件可用 `/bin/chmod` 为助手恢复执行权限。运行本机程序需要用户授权。
- `settings` 提供备用登录令牌、搜索地区和收听记录开关，`navigation` 声明首页、收藏歌曲和排行榜入口。`author` 可按需填写。

## 版本与发行包

- 以 [plugin/plugin.json](plugin/plugin.json) 的 `version` 为准，使用语义化版本号，Git 标签使用 `v<version>`。例如 `0.6.0` 对应 `v0.6.0`。
- 更新沿用插件 ID `apple-music-catalog`，让 YesPlayMusic 保留设置和账号状态。只有宿主接口确实需要更新时才提高 `minAppVersion`。
- 下载用户需要的附件名为 `ypm-plugin-apple-music-<version>.zip`。压缩包根目录是 `plugin.json`，包括入口模块、相关模块、图标、本地化、播放助手及许可文件。账号状态保存在 YesPlayMusic 的插件数据目录，由打包脚本的文件清单排除。

## 从默认分支分发

公开仓库可以通过仓库地址安装。没有 GitHub Release 时，YesPlayMusic 会下载默认分支的源码 ZIP，并找到 `plugin/plugin.json`。推送前检查 `plugin/` 包含图标、本地化及四个目标的助手。仓库处于私有状态时，使用有权限的 GitHub 账号下载源码，再从本地文件夹安装。

YesPlayMusic 3.0.0 和 3.1.1 的 ZIP 解压会丢失 Unix 执行权限，默认分支 ZIP 和 Release ZIP 都受影响。用链接全新安装或更新后，授权运行本机程序，播放一首未缓存的歌曲，验证插件能恢复助手的执行位。 [兼容性说明](README.md#播放与兼容性) · [3.1.1 宿主解压实现](https://github.com/qier222/YesPlayMusic/blob/v3.1.1/lib/plugin/installer.dart#L726-L752)

## 打包和验证

使用 Node.js 22 或以上，并安装 `zip` 和 `unzip`。普通发布使用仓库已有的播放组件。重建组件时按[第三方说明](THIRD_PARTY_NOTICES.md)固定上游版本。

```sh
node scripts/package-release.mjs
node --test scripts/verify-plugin.mjs scripts/verify-playback.mjs
node scripts/verify-live.mjs
```

脚本生成 `dist/` 中的 ZIP，检查四个助手的文件架构、进程权限及压缩包完整性。发布前解压该 ZIP，用 YesPlayMusic 的**从本地文件夹安装…**验证一次安装或更新。检查版本和图标，验证已有会话、搜索和全曲播放。

本机已有有效的 Apple Music 登录时，运行 `node scripts/verify-live-playback.mjs`，也可用第一个参数指定 `storage.json`。脚本默认识别 Windows/macOS/Linux 数据路径，仅在内存中使用已有会话，不修改会话文件。它验证四次并发取流、同一地址顺序及同时读取、取消一个读取后继续播放，以及助手清理和重启；网络请求需能访问 Apple 服务。

合并前还需在 Windows x64 的实际 YesPlayMusic 中验证：未命中音频缓存的歌曲正常播放；预下载过程中切到下一首；连续点击下一首至少 20 次后停留的歌曲能播放；返回同一首及拖动进度正常；重新加载和退出后没有遗留助手。仅 Node 测试通过不能替代宿主验收。macOS 的构建检查与实机播放结果分别记录，不把交叉编译成功称为实测通过。

### 0.5.3 播放重构验证

- macOS Apple Silicon 使用已有 Apple Music 登录，验证 AAC 冷启动、并发和取消读取、助手重启。Intel Mac 已加入相同的构建和打包流程，实机播放仍待验证。另在应用了独立宿主补丁的 YesPlayMusic 3.0.0 运行时验证 ZIP 安装和更新、20 次取流共用端口，以及关闭插件后释放端口。
- Linux x64 在容器中运行打包的助手，验证启动、回环 HTTP 和关闭 stdin 后退出。交叉构建的 Go 测试覆盖 AAC 和个人上传处理。
- Windows x64 完成重建和架构检查，桌面播放重测待完成。Linux x64 的桌面宿主播放也待验证。

### PR #3 原始验证记录（2026-11-28）

- Windows x64：13 项隔离回归通过，覆盖并发取流、启动失败和超时重试、无效握手、助手退出重启，以及账号重置时拒绝旧请求和缓存写入。
- Windows 真实助手及 Apple Music 会话：四次并发取流共享一个进程；同一地址顺序和并行读取通过；取消一个连接时另一个连接仍完整返回音频；清理后可重新启动。完整音频每次为 6,643,036 字节。
- YesPlayMusic 3.0.0：用户确认正常播放、预下载切歌、连续下一首至少 20 次、返回同一首及拖动进度全部通过。用户从托盘退出后，进程检查确认没有遗留助手。
- 固定上游 Go 助手的现有测试、曲库 US/CN 搜索、全部 JavaScript 模块语法、发行 ZIP 完整性和两个助手架构检查通过。重新构建的播放模块及两个二进制哈希一致。
- macOS Apple Silicon 仅完成交叉编译、架构和打包检查；Intel Mac 尚未进行 macOS 实机播放验收。

### 0.6.0 验收清单

- 核对账号地区、测试连接、登录与退出竞态及旧账号缓存隔离。
- 检查专辑与艺人关联、长歌单分页、收藏定位、榜单流派、歌曲电台和逐字歌词。
- 用专门创建的临时歌单验证新建、添加、重命名、排序、移除和删除。
- 在 macOS 和 Linux 核对 ZIP 安装后播放助手恢复执行位。启用收听记录前先确认账号与来源过滤，并用专门的测试账号验证远端记录。

### 0.6.0 验证记录

- JavaScript 回归 23 项通过，覆盖账号切换、数据映射和分页、歌单操作、收听记录筛选及助手的权限修复和重启。发行 ZIP 检查通过。
- macOS Apple Silicon 使用原版 YesPlayMusic 3.0.0 和 3.1.1 的安装器及插件运行时验证 ZIP 安装、更新、助手执行位修复和真实取流。Intel Mac 已加入交叉构建、架构和发行包检查，实机播放仍待验收。3.1.1 安装器和插件集成测试共 27 项通过。
- Linux x64 容器验证打包助手的真实 AAC 取流、并发和取消读取、退出和重启。原版 3.1.1 客户端在隔离配置和 PipeWire 环境下验证了令牌登录和实际解码播放。测试从无执行位的助手开始，确认自动修复后连续切歌 20 次和拖动进度都正常，期间共用一个助手，退出后进程随之清理。WebKitGTK 网页登录组件通过本地 Cookie 测试。
- 临时歌单的新建、添加、重命名、排序、移除及删除均经 Apple Music 的真实账号读回确认。
- Windows x64 完成二进制架构和发行包检查。原生 Windows 桌面、Windows 和 Linux 的 Apple 网页交互登录，以及 Apple 收听记录的远端持久化仍待验收。

## 按需上传 GitHub Release

给对应源码提交打 `v<version>` 标签，创建同名 GitHub Release 并上传打包脚本生成的 ZIP。发布说明写明更新内容、最低宿主版本、已验证的平台及本机程序权限。发行页保留对应的源码标签，便于从发行版本追溯构建来源。

发布后从新安装入口用 GitHub 仓库地址和 ZIP 下载链接各核对一次。宿主通过仓库地址安装时会选择最新 Release 的首个 ZIP 附件，建议每个版本只放一个插件 ZIP。直接提供裸 `plugin.json` 下载链接会走散装安装，宿主只下载入口、相对导入和图标，发行包里的 `bin/amhelper` 和 `locales/` 会缺失。希望出现在 YesPlayMusic 的「查找插件」搜索结果里时，可以给公开仓库添加 `yesplaymusic-plugin` topic。 [YesPlayMusic 插件安装协议](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/docs/plugins.md#安装插件) · [宿主安装器源码](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/lib/plugin/installer.dart)
