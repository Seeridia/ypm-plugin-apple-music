# 第三方说明

## Apple Music 图标

`plugin/icon.png` 来自 [Apple Music 的 App Store 页面](https://apps.apple.com/us/app/apple-music/id1108187390)对应的 [Apple 图标资源](https://is1-ssl.mzstatic.com/image/thumb/Purple211/v4/d5/45/38/d5453893-7719-0067-ed45-1de44d0d8eb9/musicValkyrie-0-0-1x_U007epad-0-1-0-85-220.png/512x512bb.jpg)，转换为 256×256 PNG 用于标识音乐来源。图标和 Apple Music 商标归 Apple Inc. 所有，图标不在插件的 AGPL 许可范围内。

## MyGo Apple Music

播放模块 `plugin/mygo-playback.mjs`、播放助手 `plugin/bin/amhelper*` 基于 [MyGo Apple Music b5e4f25](https://github.com/LYJW131/mygo-music-apple-music/tree/b5e4f25f21fba4ff1c93ec9c5df0e2f8d5d3f7ac)，采用 AGPL-3.0-only。对应源码为该版本的 `src/playback.ts`、其依赖及 `helper/`。本仓库的 `patches/mygo-helper-only.patch` 保留 TypeScript 的 AAC 和个人上传解析，并将播放 Go 助手的入口限定为 AAC 和上传路由。

原生 Apple ID 登录助手 `plugin/bin/amhelper-native*` 基于 [MyGo Apple Music 9b0532b](https://github.com/LYJW131/mygo-music-apple-music/tree/9b0532bcc32af356a32859ca3685641fc82d9980)，采用 AGPL-3.0-only。它使用该版本 helper 的 JSONL remote RPC、账号管理、二次验证窗口和 Token 刷新实现。YesPlayMusic 的账号接入与播放生命周期由 `plugin/account.mjs`、`plugin/native-helper.mjs` 和 `plugin/playback.mjs` 管理。

重建时，检出上述播放源码和原生登录源码的完整提交并保持上游已跟踪文件无修改，在原生登录源码目录运行 `npm ci`，再在本仓库运行 `node scripts/build-mygo-playback.mjs /path/to/mygo-music-apple-music-playback /path/to/mygo-music-apple-music-native`。可用环境变量 `GO_BINARY` 指定 Go 可执行文件路径。构建脚本在系统临时目录的播放源码副本应用补丁，校验两个固定提交，然后以 `CGO_ENABLED=0`、`-trimpath`、`-ldflags=-s -w -buildid=` 构建 Windows x64、macOS Apple Silicon、macOS Intel 和 Linux x64 的播放 helper，同时从原生登录源码构建同平台的登录 helper。全部目标均成功后才更新仓库中的产物。构建期间只修改临时源码副本。运行插件不需要安装 Go。

本插件的目录搜索、收藏、推荐、电台和歌词也参考了同一版本的 MyGo Apple Music 实现。
听歌回传的请求字段参考同一版本的 `src/activity.ts`。歌单编辑参考 [MyGo Apple Music 106aa86 的实现](https://github.com/LYJW131/mygo-music-apple-music/blob/106aa86/src/library.ts)。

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

### Go 1.27.3 and newer Go toolchain components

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
