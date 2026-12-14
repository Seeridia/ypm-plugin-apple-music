# Apple Music for YesPlayMusic

适用于 [YesPlayMusic](https://github.com/qier222/YesPlayMusic) **3.0.0 及更新版本**的 Apple Music 社区音乐源插件。插件由社区独立维护。

## 安装

- **公开 GitHub 仓库**：打开 **设置 → 插件 → 安装插件**，粘贴 `github.com/Seeridia/ypm-plugin-apple-music`。仓库公开时，YesPlayMusic 可直接从默认分支安装。
- **默认分支 ZIP**：若仓库地址遇到 GitHub API 访问限制，可在同一安装窗口粘贴 `https://github.com/Seeridia/ypm-plugin-apple-music/archive/refs/heads/main.zip`。
- **本地文件夹**：私有仓库通过 GitHub 下载源码后，选择含有 `plugin.json` 的 `plugin/` 目录。若拿到的是插件发行 ZIP，请先解压，再选择解压后的目录。

从同一安装来源更新会保留登录及设置。YesPlayMusic 3.1.1 将不同来源的安装视为替换，替换会清除插件登录、设置和授权。

## 登录与设置

1. 点击侧栏左下角的头像，将音乐来源切换到 **Apple Music 曲库**。
2. 选择 **登录**，在 Apple Music 网页窗口完成登录。YesPlayMusic 3.1.1 支持 macOS、配有 WebView2 的 Windows，以及配有 WebKitGTK 4.1 的 Linux。旧版宿主、缺少网页组件或使用通行密钥的账号，可在浏览器登录 Apple Music，再将 `media-user-token` 的 Cookie 值填入插件设置中的 **Media User Token**。
3. 开始播放前，在 **设置 → 插件 → Apple Music 曲库 → 设置** 打开 **运行本机程序**，保存后即可播放。

搜索和榜单默认跟随 Apple Music 账号地区，未登录时使用美国区。可在插件设置中手动选择。粘贴 Apple Music 链接时优先查询链接所在地区。支持测试连接的宿主可以在设置中校验当前输入。

## 功能

- 首页提供个性化推荐和最近播放，发现页提供编辑精选及按地区、流派浏览的排行榜。搜索框为空时会从当地歌曲榜提供搜索建议。
- 搜索歌曲、专辑、艺人和公开歌单，支持搜索联想和 Apple Music 链接。
- 浏览个人曲库和收藏。自己的可编辑歌单支持新建、重命名、删除、添加歌曲、移除和排序。艺人页显示相关艺人及作品，播放页可浏览相似歌曲。
- 播放 Apple Music 全曲和点播电台。歌曲菜单可以从该歌曲启动电台、打开个人电台或原始网页。
- 支持逐字或逐行同步歌词及可用翻译。列表使用约 600px 封面，专辑详情和直链查询使用最高 1600px 封面。
- YesPlayMusic 3.1 及更新版本可在设置中开启「同步收听记录」。默认关闭，只向 Apple 发送此音乐源中达到宿主计时门槛的歌曲收听事件。

## 播放与兼容性

全曲使用 **AAC 256 kbps**。实际可播放内容取决于 Apple Music 订阅、地区及曲目版权。插件自带播放助手，支持 Windows x64、macOS Apple Silicon、macOS Intel 和 Linux x64，无需安装 Go 或 FFmpeg。Apple Music 资料库中的个人上传 M4A 也由该助手播放。

每个插件实例共享一个助手。助手在启动时自动分配本机端口，播放器和预下载可以同时读取同一个音频地址。

YesPlayMusic 3.0.0 和 3.1.1 在应用内解压远程 ZIP 时可能丢失助手的 Unix 执行权限。允许插件运行本机程序后，插件会在助手因缺少执行权限而无法启动时调用系统的 `/bin/chmod`，为对应平台的助手补上所有者执行位，再尝试启动一次。从旧版本更新时，请确认新增的本机程序权限。

如果自动修复失败，可以按系统运行以下命令，再重新加载插件。

macOS Apple Silicon

```sh
chmod u+x "$HOME/Library/Application Support/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper"
```

macOS Intel

```sh
chmod u+x "$HOME/Library/Application Support/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper-macos-x64"
```

Linux x64

```sh
chmod u+x "${XDG_DATA_HOME:-$HOME/.local/share}/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper-linux-x64"
```

在 YesPlayMusic 3.0.0 上，如果播放报错后同一首歌仍无法重试，可先切到另一首歌。3.1 及以上宿主提供了更完整的播放重试和插件诊断。

个人曲库、推荐和播放使用 Apple Music 网页会话。插件会在本机保存登录状态，退出登录会清除插件会话。Apple 的网页接口发生变化时，部分功能可能需要更新插件。

## 开发与发布

插件由 YesPlayMusic 运行。打包、发布及维护验证见[发布指南](RELEASING.md)。

## 许可与来源

[AGPL-3.0-only](LICENSE)。MyGo 播放模块、随包二进制和 Apple Music 图标的来源见[第三方说明](THIRD_PARTY_NOTICES.md)。
