# Apple Music for YesPlayMusic

适用于 [YesPlayMusic](https://github.com/qier222/YesPlayMusic) **3.0.0 及更新版本**的 Apple Music 社区音乐源插件。插件由社区独立维护。

## 安装

- **GitHub Releases 或 ZIP**：打开 **设置 → 插件 → 安装插件**，粘贴发布仓库地址或发行包的 ZIP 下载链接。也可以先解压 ZIP，再从本地文件夹安装。
- **本地源码**：下载源码后，在应用里选择 **从本地文件夹安装…**，选中含有 `plugin.json` 的 `plugin/` 目录。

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

全曲播放目前为 **AAC 256 kbps**，实际可播放内容取决于 Apple Music 订阅、地区与曲目版权。macOS Apple Silicon 发行包随附 `amhelper`。其他平台由插件尝试调用本机 FFmpeg，尚未做完整兼容性验证。

个人曲库、推荐和播放使用 Apple Music 网页会话。插件会在本机保存登录状态，退出登录会清除插件会话。Apple 的网页接口发生变化时，部分功能可能需要更新插件。

## 开发与发布

插件由 YesPlayMusic 运行。打包、发布及维护验证见[发布指南](RELEASING.md)。

## 许可与来源

[AGPL-3.0-only](LICENSE)。MyGo 播放模块、随包二进制和 Apple Music 图标的来源见[第三方说明](THIRD_PARTY_NOTICES.md)。
