# 第三方说明

## Apple Music 图标

`plugin/icon.png` 来自 [Apple Music 的 App Store 页面](https://apps.apple.com/us/app/apple-music/id1108187390)对应的 [Apple 图标资源](https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/d5/45/38/d5453893-7719-0067-ed45-1de44d0d8eb9/musicValkyrie-0-0-1x_U007epad-0-1-0-85-220.png/512x512bb.jpg)，转换为 256×256 PNG 用于标识音乐来源。图标和 Apple Music 商标归 Apple Inc. 所有，图标不在插件的 AGPL 许可范围内。

## MyGo Apple Music

播放模块 `plugin/mygo-playback.mjs`、macOS Apple Silicon 播放助手 `plugin/bin/amhelper`、Windows x64 播放助手 `plugin/bin/amhelper.exe` 和 Linux x64 播放助手 `plugin/bin/amhelper-linux-x64` 基于 [MyGo Apple Music b5e4f25](https://github.com/LYJW131/mygo-music-apple-music/tree/b5e4f25f21fba4ff1c93ec9c5df0e2f8d5d3f7ac)，采用 AGPL-3.0-only。对应源码为该版本的 `src/playback.ts`、其依赖及 `helper/`。本仓库的 `patches/mygo-helper-only.patch` 保留 TypeScript 的 AAC 和个人上传解析，并保留 Go 助手的 AAC 和上传播放路由；本地扩展另外提供独立封面模式。YesPlayMusic 的账号接入与播放生命周期由 `plugin/account.mjs` 和 `plugin/playback.mjs` 管理。

重建时，检出上述完整提交并保持上游已跟踪文件无修改，在上游目录运行 `npm ci`，安装 Go **1.27.3**，再在本仓库运行 `node scripts/build-mygo-playback.mjs /path/to/mygo-music-apple-music`。可用环境变量 `GO_BINARY` 指定 Go 可执行文件路径。构建脚本在系统临时目录的源码副本应用补丁，校验固定提交与工具链，然后以 `CGO_ENABLED=0`、`-trimpath`、`-ldflags=-s -w -buildid=` 构建 `windows/amd64`、`darwin/arm64` 和 `linux/amd64`。全部目标均成功后才更新仓库中的产物。构建期间只修改临时源码副本。运行插件不需要安装 Go。

本插件的目录搜索、收藏、推荐、电台和歌词也参考了同一版本的 MyGo Apple Music 实现。

## 动态封面扩展与精简 FFmpeg

助手的封面模式由本仓库 `patches/motion-helper.go` 实现，构建时复制到固定上游源码的临时副本；`patches/mygo-helper-only.patch` 增加该模式的启动分支。原有 AAC 和上传播放继续使用独立实例，封面模式不接收账号令牌。

可选诊断文件由本仓库 `patches/diagnostics-helper.go` 实现，通过同一补丁增加独立的 `diagnostics` 启动模式。构建脚本将该文件一并复制到临时源码副本，再重建三个平台的 `amhelper`；不增加第三方依赖或重建 FFmpeg。诊断实例只接收脱敏后的逐行 JSON，不接收账号令牌、不提供网络服务。构建脚本隔离临时目录的 Git 父仓库发现，并在替换产物前校验播放模块的必需导出，避免使用项目内临时目录时跳过补丁。

`plugin/bin/ffmpeg-motion.exe`（Windows x64）、`plugin/bin/ffmpeg-motion`（macOS arm64）及 `plugin/bin/ffmpeg-motion-linux-x64`（Linux x64）由 [FFmpeg 9.1](https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz) 和 [libwebp 1.6.0](https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.6.0.tar.gz) 构建。FFmpeg 使用 LGPL-2.1-or-later 配置，未启用 GPL 或 nonfree 组件；libwebp 使用其上游 BSD 许可及专利授权。原文随包保存在 `plugin/licenses/`。

重建命令为 `node scripts/build-motion-ffmpeg.mjs`，使用 Windows、Git Bash、MinGW make，以及脚本自动下载并校验的 Zig **0.17.0**、CMake **4.2.0** 和 Ninja **1.13.2**。全部源码归档和工具链的 SHA-256 固定在脚本中。可通过 `BASH_BINARY`、`MAKE_BINARY`、`ZIG_BINARY`、`CMAKE_BINARY` 和 `NINJA_BINARY` 指定已安装工具。默认构建目录为被忽略的 `dist/build/motion/`，全部目标成功后才更新随包文件；`--target=windows|macos|linux` 仅生成单目标诊断产物。

构建从 `--disable-everything`、`--disable-autodetect` 和 `--enable-small` 开始，只保留 H.264 解码、本地 MP4 输入、必要图像滤镜、动态 WebP 编码及其必需组件。特意排除 HEVC、网络支持、音频编解码器、ffprobe、ffplay 与设备模块，以减少插件下载体积；无法使用 H.264 的动态资源回退静态封面。Windows/Linux 使用自包含构建，macOS 使用系统库；构建工具和源码不进入插件安装包。

构建还使用 Zig 归档附带的运行时源码。`plugin/licenses/` 同时保留 Zig 的 MIT 许可、musl 的完整版权声明、MinGW-w64 的 `COPYING`，以及 LLVM 运行时的 Apache-2.0 WITH LLVM-exception 许可文本。对应源码随上述固定 Zig 归档提供。Windows 链接 MinGW 启动代码并使用系统 UCRT，Linux 静态链接 musl，macOS 使用系统 libSystem。

已有单目标配置可用 `--target=<平台> --resume-make` 继续构建；三份诊断产物均完成后可用 `--publish-only` 校验哈希并一起写入 `plugin/bin/`。macOS 的符号前缀探测由 `scripts/macho-nm.mjs` 读取真实 Mach-O 符号表，避免依赖无法读取该格式的 Windows nm。该工具只在构建时使用。

## 播放助手的依赖许可

### mp4ff v0.61.0

````text
MIT License

Copyright (c) 2019-2022 Edgeware AB, 2023- Eyevinn Technology AB

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
````

### mp4ff bits 包的上游声明

````text
# Copyright

`Copyright (c) 2019-2022 Edgeware AB, 2023- Eyevinn Technology AB`.

Some code in this directory comes from or is based on https://github.com/tcnksm/go-casper/tree/master/internal/bits
`Copyright (c) 2017 Taichi Nakashima`.

All code has the same MIT License.

# License

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
````

### mp4ff mp4 包的上游声明

````text
# Copyright

Most code is `Copyright (c) 2019-2022 Edgeware AB, 2023- Eyevinn Technology AB`.

Some code in this directory comes from or is based on https://github.com/jfbus/mp4 which has
`Copyright (c) 2015 Jean-François Bustarret`.

All code has the same MIT License.


# License

MIT License

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
````

### Go 1.27.3

````text
Copyright 2009 The Go Authors.

Redistribution and use in source and binary forms, with or without
modification, are permitted provided that the following conditions are
met:

   * Redistributions of source code must retain the above copyright
notice, this list of conditions and the following disclaimer.
   * Redistributions in binary form must reproduce the above
copyright notice, this list of conditions and the following disclaimer
in the documentation and/or other materials provided with the
distribution.
   * Neither the name of Google LLC nor the names of its
contributors may be used to endorse or promote products derived from
this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
"AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
(INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
````
