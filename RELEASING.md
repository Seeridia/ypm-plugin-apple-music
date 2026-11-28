# 发布指南

## 插件清单

[plugin/plugin.json](plugin/plugin.json) 是 YesPlayMusic 读取的清单。它位于源码的 `plugin/` 目录和发行 ZIP 的根目录。

- `id` 和 `name` 是必填项。入口 `main` 指向同目录的 `index.mjs`，图标 `icon` 指向 `icon.png`。运行时能力由入口模块的导出函数声明，例如 `search`、`lyrics` 和 `stream`。
- `permissions.network` 列出插件访问的 Apple 服务。`permissions.process` 列出播放所用的 `amhelper` 和 FFmpeg，运行仍需用户在 YesPlayMusic 里授权。
- `settings` 提供备用登录令牌和搜索地区，`navigation` 声明首页和排行榜入口。`author` 可按需填写。

## 版本与发行包

- 以 [plugin/plugin.json](plugin/plugin.json) 的 `version` 为准，使用语义化版本号，Git 标签使用 `v<version>`。例如 `0.5.1` 对应 `v0.5.1`。
- 更新沿用插件 ID `apple-music-catalog`，让 YesPlayMusic 保留设置和账号状态。只有宿主接口确实需要更新时才提高 `minAppVersion`。
- 下载用户需要的附件名为 `ypm-plugin-apple-music-<version>.zip`。压缩包根目录是 `plugin.json`，包括入口模块、相关模块、图标、本地化、播放助手及许可文件。账号状态保存在 YesPlayMusic 的插件数据目录，由打包脚本的文件清单排除。

## 从默认分支分发

公开仓库可以通过仓库地址安装。没有 GitHub Release 时，YesPlayMusic 会下载默认分支的源码 ZIP，并找到 `plugin/plugin.json`。推送前检查 `plugin/` 包含图标、本地化和 `bin/amhelper`。仓库处于私有状态时，使用有权限的 GitHub 账号下载源码，再从本地文件夹安装。

YesPlayMusic 3.0.0 的 ZIP 解压会丢失 Unix 执行权限，默认分支 ZIP 和 Release ZIP 都受影响，测试播放时按 [README 的兼容性说明](README.md#播放与兼容性)检查 `amhelper`。 [宿主解压实现](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/lib/plugin/installer.dart#L533-L558)

## 打包和验证

使用 Node.js 22 或以上，并安装 `zip` 和 `unzip`。普通发布使用仓库已有的播放组件。重建组件时按[第三方说明](THIRD_PARTY_NOTICES.md)固定上游版本。

```sh
node scripts/package-release.mjs
node scripts/verify-live.mjs
```

脚本生成 `dist/` 中的 ZIP 并检查压缩包完整性。发布前解压该 ZIP，用 YesPlayMusic 的**从本地文件夹安装…**验证一次安装或更新。检查版本和图标，验证已有会话、搜索和全曲播放。如本机已有有效的 Apple Music 登录，可运行 `node scripts/verify-live-playback.mjs` 验证取流。

## 按需上传 GitHub Release

给对应源码提交打 `v<version>` 标签，创建同名 GitHub Release 并上传打包脚本生成的 ZIP。发布说明写明更新内容、最低宿主版本、已验证的平台及本机程序权限。发行页保留对应的源码标签，便于从发行版本追溯构建来源。

发布后从新安装入口用 GitHub 仓库地址和 ZIP 下载链接各核对一次。宿主通过仓库地址安装时会选择最新 Release 的首个 ZIP 附件，建议每个版本只放一个插件 ZIP。直接提供裸 `plugin.json` 下载链接会走散装安装，宿主只下载入口、相对导入和图标，发行包里的 `bin/amhelper` 和 `locales/` 会缺失。希望出现在 YesPlayMusic 的「查找插件」搜索结果里时，可以给公开仓库添加 `yesplaymusic-plugin` topic。 [YesPlayMusic 插件安装协议](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/docs/plugins.md#安装插件) · [宿主安装器源码](https://github.com/qier222/YesPlayMusic/blob/v3.0.0/lib/plugin/installer.dart)
