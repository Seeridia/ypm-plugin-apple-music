# 发布指南

## 插件清单

[plugin/plugin.json](plugin/plugin.json) 是 YesPlayMusic 读取的清单。它位于源码的 `plugin/` 目录和发行 ZIP 的根目录。

- `id` 和 `name` 是必填项。入口 `main` 指向同目录的 `index.mjs`，图标 `icon` 指向 `icon.png`。运行时能力由入口模块的导出函数声明，例如 `search`、`lyrics` 和 `stream`。
- `permissions.network` 列出插件访问的 Apple 服务。`permissions.process` 声明三个平台的 `amhelper` 与 `ffmpeg-motion` 文件，运行仍需用户在 YesPlayMusic 里授权。
- `settings` 提供备用登录令牌和搜索地区，`navigation` 声明首页和排行榜入口。`author` 可按需填写。

## 版本与发行包

- 以 [plugin/plugin.json](plugin/plugin.json) 的 `version` 为准，使用语义化版本号，Git 标签使用 `v<version>`。例如 `0.5.2` 对应 `v0.5.2`。
- 更新沿用插件 ID `apple-music-catalog`，让 YesPlayMusic 保留设置和账号状态。只有宿主接口确实需要更新时才提高 `minAppVersion`。
- 下载用户需要的附件名为 `ypm-plugin-apple-music-<version>.zip`。压缩包根目录是 `plugin.json`，包括入口模块、相关模块、图标、本地化、播放助手及许可文件。账号状态保存在 YesPlayMusic 的插件数据目录，由打包脚本的文件清单排除。

## 从默认分支分发

公开仓库可以通过仓库地址安装。没有 GitHub Release 时，YesPlayMusic 会下载默认分支的源码 ZIP，并找到 `plugin/plugin.json`。推送前检查 `plugin/` 包含图标、本地化及三个平台的助手。仓库处于私有状态时，使用有权限的 GitHub 账号下载源码，再从本地文件夹安装。

YesPlayMusic 3.0.0 的 ZIP 解压会丢失 Unix 执行权限，默认分支 ZIP 和 Release ZIP 都受影响，测试播放时按 [README 的兼容性说明](README.md#播放与兼容性)检查对应平台助手的执行权限。 [宿主解压实现](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/lib/plugin/installer.dart#L533-L558)

## 打包和验证

使用 Node.js 22 或以上，并安装 `zip` 和 `unzip`。普通发布使用仓库已有的播放组件。重建组件时按[第三方说明](THIRD_PARTY_NOTICES.md)固定上游版本。

```sh
node scripts/package-release.mjs
node scripts/verify-playback.mjs
node scripts/verify-live.mjs
```

脚本生成 `dist/` 中的 ZIP，检查三个助手的文件架构、进程权限及压缩包完整性。发布前解压该 ZIP，用 YesPlayMusic 的**从本地文件夹安装…**验证一次安装或更新。检查版本和图标，验证已有会话、搜索和全曲播放。

本机已有有效的 Apple Music 登录时，运行 `node scripts/verify-live-playback.mjs`，也可用第一个参数指定 `storage.json`。脚本默认识别 Windows/macOS/Linux 数据路径，仅在内存中使用已有会话，不修改会话文件。它验证四次并发取流、同一地址顺序及同时读取、取消一个读取后继续播放，以及助手清理和重启；网络请求需能访问 Apple 服务。

合并前还需在 Windows x64 的实际 YesPlayMusic 中验证：未命中音频缓存的歌曲正常播放；预下载过程中切到下一首；连续点击下一首至少 20 次后停留的歌曲能播放；返回同一首及拖动进度正常；重新加载和退出后没有遗留助手。仅 Node 测试通过不能替代宿主验收。macOS 的构建检查与实机播放结果分别记录，不把交叉编译成功称为实测通过。

### 本次播放重构验证

- macOS Apple Silicon 使用已有 Apple Music 登录，验证 AAC 冷启动、并发和取消读取、助手重启。另在应用了独立宿主补丁的 YesPlayMusic 3.0.0 运行时验证 ZIP 安装和更新、20 次取流共用端口，以及关闭插件后释放端口。
- Linux x64 在容器中运行打包的助手，验证启动、回环 HTTP 和关闭 stdin 后退出。交叉构建的 Go 测试覆盖 AAC 和个人上传处理。
- Windows x64 完成重建和架构检查，桌面播放重测待完成。Linux x64 的桌面宿主播放也待验证。

### PR #3 原始验证记录（2026-11-28）

- Windows x64：13 项隔离回归通过，覆盖并发取流、启动失败和超时重试、无效握手、助手退出重启，以及账号重置时拒绝旧请求和缓存写入。
- Windows 真实助手及 Apple Music 会话：四次并发取流共享一个进程；同一地址顺序和并行读取通过；取消一个连接时另一个连接仍完整返回音频；清理后可重新启动。完整音频每次为 6,643,036 字节。
- YesPlayMusic 3.0.0：用户确认正常播放、预下载切歌、连续下一首至少 20 次、返回同一首及拖动进度全部通过。用户从托盘退出后，进程检查确认没有遗留助手。
- 固定上游 Go 助手的现有测试、曲库 US/CN 搜索、全部 JavaScript 模块语法、发行 ZIP 完整性和两个助手架构检查通过。重新构建的播放模块及两个二进制哈希一致。
- macOS Apple Silicon 仅完成交叉编译、架构和打包检查；尚未进行 macOS 实机播放验收。

## 动态封面构建与验收

- 助手扩展遵循原固定上游及 Go 工具链，通过 `node scripts/build-mygo-playback.mjs <上游目录>` 重建；精简转码程序通过 `node scripts/build-motion-ffmpeg.mjs` 重建。源码、工具链校验和许可说明见 `THIRD_PARTY_NOTICES.md`。
- 打包前确认三个平台的转码程序与许可文件齐全。运行修改模块的语法检查及 `node scripts/verify-playback.mjs`，再运行 `node scripts/package-release.mjs`；记录 ZIP 字节数与变更前基线的差值。
- 验收预取完成后切到下一首、同专辑连续歌曲、未完成时静态回退、快速切歌不堆积任务，以及音频和拖动进度正常。当前已经显示静态的封面不要求播放中更新。
- 三个平台分别记录构建、真实转码及宿主显示结果。交叉编译成功不代表 macOS/Linux 的桌面显示已验收；没有实际检查的项目保持待测。

### 动态封面性能检查（2026-11-30）

- 列表仅等待已完成缓存查询，等待预算 200 毫秒；未命中时后台准备。按专辑合并并发查询、在内存复用完成路径；缺少动态视频的目录结果在实例内保留 6 小时，临时错误仍隔 30 秒重试。首次未缓存时通常显示静态封面，需后续重新加载歌曲数据才能使用动图。
- Windows x64、公开专辑 LIVING THINGS（518869932）、不使用账号：原封面处理约 10,069 毫秒返回；最终实现约 44 毫秒返回静态地址，后台 5,129 毫秒完成，再次加载直接命中。时间为封面附加处理，未包含页面其他目录请求，单样本不代表所有专辑。
- 同一 H.264 文件交错比较两轮：WebP 压缩等级 4 的编码耗时为 8,810 / 9,103 毫秒，等级 2 为 4,062 / 4,212 毫秒，平均减少约 54%；文件从 1,795,146 增至 1,930,814 字节（约 7.6%）。均为 512 像素、15 fps、画质参数 75、300 帧及无限循环。已有缓存无需重转。
- 9 项隔离场景通过，覆盖并发同专辑、慢助手、静态回退、缓存复用、重试、快速切歌优先级、重置和转码失败；现有 6 项播放回归通过。宿主界面、macOS/Linux 运行仍待实测；本次未同步已安装插件。

## 独立诊断日志构建与验收

- 日志默认关闭，通过插件自己的 `diagnostics` 布尔设置启用，使用现有本机程序授权。新增运行模块 `diagnostics.mjs` 必须包含在发行 ZIP 内；保持原插件 ID、最低宿主版本和网络权限。
- 修改诊断模块或日志助手后运行 `node scripts/verify-diagnostics.mjs`。脚本不使用账号、不联网：隔离场景验证开关、脱敏、延迟、错误和静态回退；当前支持的平台还会实际启动随包助手，检查文件写入、轮换、容量限制和 JS 到助手的连通。它只在 `dist/` 创建本次临时目录，结束时清理，不读取已安装插件数据。
- 修改助手源码后按现有固定上游与 Go 1.27.3 重建三个平台，运行 `node scripts/verify-playback.mjs` 和 `node scripts/package-release.mjs`。交叉编译不能代替对应系统上的运行验证。
- 宿主验收应覆盖开启日志后复现封面问题、歌曲菜单状态检查、复制路径、关闭开关，以及权限不足提示。核对日志与宿主 `app.log` 独立，单条不含凭据或完整媒体 URL；状态报告只说明插件可观察的过程，不证明宿主已显示动图。

### 本地验证记录（2026-12-01）

- 修改模块的 Node 语法检查、诊断检查脚本及现有 6 项播放回归通过。Windows x64 真实随包助手验证 UTF-8 写入确认、轮换、会话容量限制、存储失败、无效输入与关闭 stdin 后退出；另通过真实 JavaScript 日志模块到助手的连通及脱敏文件内容检查。
- 按固定上游和 Go 1.27.3 重建 Windows x64、macOS arm64、Linux x64 助手，发行 ZIP 架构和压缩完整性检查通过。未重建 FFmpeg，未使用真实账号联网取流，未同步已安装插件；YesPlayMusic/QuickJS 宿主界面、macOS/Linux 日志运行仍待实测。

## 按需上传 GitHub Release

给对应源码提交打 `v<version>` 标签，创建同名 GitHub Release 并上传打包脚本生成的 ZIP。发布说明写明更新内容、最低宿主版本、已验证的平台及本机程序权限。发行页保留对应的源码标签，便于从发行版本追溯构建来源。

发布后从新安装入口用 GitHub 仓库地址和 ZIP 下载链接各核对一次。宿主通过仓库地址安装时会选择最新 Release 的首个 ZIP 附件，建议每个版本只放一个插件 ZIP。直接提供裸 `plugin.json` 下载链接会走散装安装，宿主只下载入口、相对导入和图标，发行包里的 `bin/amhelper` 和 `locales/` 会缺失。希望出现在 YesPlayMusic 的「查找插件」搜索结果里时，可以给公开仓库添加 `yesplaymusic-plugin` topic。 [YesPlayMusic 插件安装协议](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/docs/plugins.md#安装插件) · [宿主安装器源码](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/lib/plugin/installer.dart)
