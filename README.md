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

## 播放与兼容性

全曲使用 **AAC 256 kbps**。实际可播放内容取决于 Apple Music 订阅、地区及曲目版权。插件自带 `amhelper`，支持 Windows x64、macOS Apple Silicon 和 Linux x64，无需安装 Go 或 FFmpeg。Apple Music 资料库中的个人上传 M4A 也由该助手播放。

每个插件实例共享一个助手。助手在启动时自动分配本机端口，播放器和预下载可以同时读取同一个音频地址。

YesPlayMusic 3.0.0 在应用内解压远程 ZIP 时会丢失 Unix 执行权限。遇到助手无法启动时，先检查是否已开启「运行本机程序」。从链接安装后，还可以按系统运行以下命令，再重新加载插件。

macOS Apple Silicon

```sh
chmod u+x "$HOME/Library/Application Support/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper"
```

Linux x64

```sh
chmod u+x "${XDG_DATA_HOME:-$HOME/.local/share}/YesPlayMusic/plugins/apple-music-catalog/bin/amhelper-linux-x64"
```

YesPlayMusic 3.0.0 的异步播放错误回调存在未完整重置加载状态的问题；本插件不能修改主程序的状态。如果其他网络或播放器错误发生后同一首歌仍无法重试，可先切到另一首歌。本次修复不代表该主程序问题已经解决。

个人曲库、推荐和播放使用 Apple Music 网页会话。插件会在本机保存登录状态，退出登录会清除插件会话。Apple 的网页接口发生变化时，部分功能可能需要更新插件。

## 开发与发布

插件由 YesPlayMusic 运行。打包、发布及维护验证见[发布指南](RELEASING.md)。

## 许可与来源

[AGPL-3.0-only](LICENSE)。MyGo 播放模块、随包二进制和 Apple Music 图标的来源见[第三方说明](THIRD_PARTY_NOTICES.md)。
