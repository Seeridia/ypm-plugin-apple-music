# Apple Music for YesPlayMusic

适用于 [YesPlayMusic](https://github.com/qier222/YesPlayMusic) **3.0.0 及更新版本**的 Apple Music 社区音乐源插件。插件由社区独立维护。

## 安装

- **公开 GitHub 仓库**：打开 **设置 → 插件 → 安装插件**，粘贴 `github.com/Seeridia/ypm-plugin-apple-music`。仓库公开时，YesPlayMusic 可直接从默认分支安装。
- **默认分支 ZIP**：若仓库地址遇到 GitHub API 访问限制，可在同一安装窗口粘贴 `https://github.com/Seeridia/ypm-plugin-apple-music/archive/refs/heads/main.zip`。
- **本地文件夹**：私有仓库通过 GitHub 下载源码后，选择含有 `plugin.json` 的 `plugin/` 目录。若拿到的是插件发行 ZIP，请先解压，再选择解压后的目录。

更新时安装同一个插件即可，原有登录和插件设置会保留。

## 登录与设置

1. 点击侧栏左下角的头像，将音乐来源切换到 **Apple Music 曲库**。
2. 选择 **登录**，在 macOS 弹出的 Apple Music 网页窗口完成登录。使用通行密钥或安全密钥的账号，可以在浏览器登录 Apple Music，再将 `media-user-token` 的 Cookie 值填入插件设置中的 **Media User Token**。其他系统也可使用这个方式。
3. 开始播放前，在 **设置 → 插件 → Apple Music 曲库 → 设置** 打开 **运行本机程序**，保存后即可播放。

目录搜索默认使用美国区，可在插件设置更改。粘贴 Apple Music 链接时优先查询链接所在地区。

## 功能

- 首页提供个性化推荐和最近播放，发现页提供编辑精选和地区排行榜。
- 搜索歌曲、专辑、艺人和公开歌单，支持搜索联想和 Apple Music 链接。
- 浏览个人曲库、新建私人歌单和添加歌曲，支持歌曲红心和专辑收藏。
- 播放 Apple Music 全曲和个人及近期点播电台。发现页有电台入口，歌曲菜单可打开个人电台或原始网页。
- 支持逐字或逐行同步歌词及可用翻译。歌曲和专辑优先请求 1600×1600 封面。
- 加载歌曲列表时在后台准备最多两张待处理专辑的方形动态封面，收到播放或预加载请求时优先准备对应歌曲；未准备好或资源不可用时使用静态封面。

### 动态封面

动态封面来自 Apple 提供的视频，由随包的精简 FFmpeg 转成循环 WebP，默认最长边 512 像素、15 fps。无需另外安装 FFmpeg，也没有功能开关；需要和音频播放一样允许插件运行本机程序。

加载歌曲列表时，插件优先使用已完成的动态封面缓存，本地缓存查询的总等待预算为 200 毫秒；查询未及时完成时继续在后台处理，本次先使用原静态图片地址。缓存查询按专辑合并，每批最多 200 项、串行处理；超过 200 首的歌曲也可使用已完成的缓存，不受新资源预取数量限制。排除已完成、正在处理和处于冷却期的候选后，最多选两个待处理专辑在后台下载、转码，不阻塞列表返回。同专辑和并发加载共用缓存查询，缓存命中后复用稳定的 `.webp` 文件路径，不逐首下载静态封面或创建展示副本。WebP 使用 512 像素、15 fps、画质参数 75 和压缩计算等级 2；已有动态缓存继续复用。

歌曲缺少公开专辑 ID、只有歌曲链接或私人曲库专辑 ID 时，插件在后台按歌曲 ID 和对应地区查询公开专辑，不改变曲库导航 ID。公开映射最多保存 500 条、有效期 7 天，供插件重载后复用；不保存账号凭据或媒体地址。收到未登记歌曲的播放或歌词请求时，也能按需恢复获取。只有歌曲 ID 时优先使用已记录的地区，其次使用账号地区，再回退到搜索设置的地区（默认美国）；不会自动跨区查找替代资源。查找暂时失败后 30 秒再试，确认没有公开歌曲或专辑关系时在当前实例内冷却 6 小时。

播放和歌词请求可来自播放或宿主预加载，协议没有区分标记；列表中的相邻歌曲只作为下一首的有限预测。最多同时处理一个后台任务，另保留两个待处理候选，实际请求优先于浏览预测。网络或转码失败后的重试间隔为 30 秒；Apple 明确未提供方形动态视频的专辑在当前插件实例内 6 小时后再查，重新加载插件可提前重新查询。首次遇到未缓存的专辑通常先显示静态封面；已经显示为静态的本次歌曲不会主动换图，宿主后续实际调用插件加载歌曲数据时才可取得准备好的缓存。宿主可能直接使用页面、音频或歌词缓存，不调用插件；单曲播放也可能复用旧队列对象。因此重新打开页面或再次播放同一首不保证换图，验收时需确认新列表已有动态路径，再用该列表替换队列。插件不修改宿主，也不主动刷新播放中的封面。播放页与其他使用同一图片的地方都可能显示动画，歌曲暂停时动画继续循环。

为控制三个平台的插件下载体积，随包 FFmpeg **只保留 H.264 视频解码**；只有 HEVC 等不支持格式、没有方形动态资源或获取失败时，自动使用静态封面。原始视频临时文件会在任务结束后清理，展示文件保存在插件数据目录的 `motion-artwork/` 下，供宿主恢复播放队列时继续读取。

### 按需诊断动态封面

在 **设置 → 插件 → Apple Music 曲库 → 设置** 开启 **启用诊断日志**。此开关默认关闭；开启后从下一次动态封面处理或手动状态检查开始记录，需要允许该插件运行本机程序。日志由插件自己的独立助手实例写入，不依赖 YesPlayMusic 的 `app.log`，也不上传。

1. 开启日志后，重新进入有问题的歌曲列表或专辑，复现封面一直静止的情况。
2. 右键点击歌曲，选择 **检查动态封面状态**，将当前任务、队列、缓存、冷却信息和最近错误写入日志。此检查不会额外请求 Apple 服务或执行转码。
3. 在同一菜单选择 **复制诊断日志路径**，用文件管理器或文本编辑器打开该路径。路径只会被复制，不会自动创建文件；可先执行状态检查确认写入成功。
4. 排查结束后关闭开关，插件检测到设置变化后停止写入并关闭日志实例，已有文件保留。

日志位于本插件数据目录的 `diagnostics/motion-artwork.log`。Windows 正式插件的路径为 `%APPDATA%\YesPlayMusic\plugin-data\apple-music-catalog\diagnostics\motion-artwork.log`；测试插件在 `apple-music-catalog-test` 下，互不混用。

每行是一个 JSON 事件，记录时间、阶段、专辑、任务、耗时和结果。常见记录含义：

| 事件 | 用途 |
| --- | --- |
| `motion.list` | 本次返回动态缓存或静态图片的数量，以及是否耗尽 200 毫秒缓存等待预算；预算用尽不等于后台任务失败。 |
| `motion.cooldown` / `motion.scheduled` | 是否因冷却、去重、已有缓存或队列容量而没有立即准备封面。 |
| `motion.mapping_resolved` / `motion.mapping_unavailable` | 缺少专辑信息的歌曲是否找到公开专辑；`motion.failed` 的 `resolve_album` 阶段区分暂时失败与歌曲不可用。 |
| `motion.metadata` / `motion.resource_unavailable` | 元数据是否包含可用的方形动态视频，以及资源缺失后的冷却时间。 |
| `motion.helper_response` / `motion.failed` / `motion.encode` | 助手返回状态、现有错误说明、转码耗时与退出码；可与任务编号对应。 |
| `motion.cache_committed` / `motion.snapshot` | 缓存提交结果（`awaiting_metadata_reload` 表示等待后续元数据加载），以及手动采集的插件运行状态；缓存完成不代表队列已采用新路径或宿主当前页面已经换图。 |

`plugin/diagnostics.mjs` 负责开关、脱敏、排队和写入状态，`plugin/motion-artwork.mjs` 提供封面事件与状态快照；独立文件由随包助手的诊断模式写入。每条最多 4 KiB，待写队列最多 100 条，超出时丢弃旧记录并在状态中累计数量。单文件超过 1 MiB 前轮换为 `motion-artwork.1.log`，只保留一份旧日志；每次加载插件最多使用 5 MiB 的诊断预算，达到上限后记录一次 `diagnostics.capped`，需重新加载插件继续记录。

日志会过滤凭据、完整媒体 URL、助手密钥和本机用户路径，不记录账号存储文件。未授权运行程序、助手缺失或数据目录无法写入时，手动状态检查会提示原因；写入失败不会阻止歌曲或页面返回。首次写入失败后会在后续日志事件中间隔至少 60 秒重试，关闭再开启开关可提前重试。

这一版记录 JavaScript 层可观察的过程，保持现有等待时间、格式限制和转码参数。底层助手仍可能只返回笼统的拒绝说明，日志不会据此推断具体哪项 H.264、长度或分段校验失败。

## 播放与兼容性

全曲使用 **AAC 256 kbps**。实际可播放内容取决于 Apple Music 订阅、地区及曲目版权。插件自带 `amhelper` 和封面专用精简 FFmpeg，支持 Windows x64、macOS Apple Silicon 和 Linux x64，无需另外安装 Go 或 FFmpeg。Apple Music 资料库中的个人上传 M4A 也由 `amhelper` 播放。

每个插件实例的音频播放共享一个助手。助手在启动时自动分配本机端口，播放器和预下载可以同时读取同一个音频地址。封面任务使用同一随包助手程序的独立模式及单个转码进程。

YesPlayMusic 3.0.0 在应用内解压远程 ZIP 时会丢失 Unix 执行权限。遇到助手无法启动时，先检查是否已开启「运行本机程序」。从链接安装后，还可以按系统运行以下命令，再重新加载插件。

macOS Apple Silicon

```sh
chmod u+x "$HOME/Library/Application Support/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper" "$HOME/Library/Application Support/YesPlayMusic/plugins/apple-music-catalog/bin/ffmpeg-motion"
```

Linux x64

```sh
chmod u+x "${XDG_DATA_HOME:-$HOME/.local/share}/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper-linux-x64" "${XDG_DATA_HOME:-$HOME/.local/share}/YesPlayMusic/plugins/apple-music-catalog/bin/ffmpeg-motion-linux-x64"
```

YesPlayMusic 3.0.0 的异步播放错误回调存在未完整重置加载状态的问题；本插件不能修改主程序的状态。如果其他网络或播放器错误发生后同一首歌仍无法重试，可先切到另一首歌。本次修复不代表该主程序问题已经解决。

个人曲库、推荐和播放使用 Apple Music 网页会话。插件会在本机保存登录状态，退出登录会清除插件会话。Apple 的网页接口发生变化时，部分功能可能需要更新插件。

## 开发与发布

插件由 YesPlayMusic 运行。打包、发布及维护验证见[发布指南](RELEASING.md)。

## 许可与来源

[AGPL-3.0-only](LICENSE)。MyGo 播放模块、随包二进制和 Apple Music 图标的来源见[第三方说明](THIRD_PARTY_NOTICES.md)。
