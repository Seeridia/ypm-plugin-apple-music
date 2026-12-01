import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { chmod, copyFile, mkdir, readFile, stat, unlink, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// This reproducible Windows-host build cross-compiles all three runtime targets.
// H.264 ONLY is intentional: omitting HEVC reduces the plugin download size.
// Runtime rendition selection must reject HEVC-only artwork and use its static cover.
if (process.platform !== "win32") throw new Error("Run this cross-build on Windows with Git Bash and MinGW make.");
const root = resolve(import.meta.dirname, "..");
const work = join(root, "dist/build/motion");
const tools = join(work, "tools");
const sources = [
  ["ffmpeg-9.1.tar.xz", "https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz", "1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433", "src/ffmpeg", true],
  ["libwebp-1.6.0.tar.gz", "https://storage.googleapis.com/downloads.webmproject.org/releases/webp/libwebp-1.6.0.tar.gz", "e4ab7009bf0629fd11982d4c2aa83964cf244cffba7347ecd39019a9e38c4564", "src/libwebp", true],
  ["zig-0.17.0.zip", "https://ziglang.org/download/0.17.0/zig-x86_64-windows-0.17.0.zip", "b5663f69581dcf391293fbf16c06cb80d81d806545ce618b4d0bab7f0eb8c428", "tools", false],
  ["cmake-4.2.0.zip", "https://github.com/Kitware/CMake/releases/download/v4.2.0/cmake-4.2.0-windows-x86_64.zip", "cf35a516c4f5f4646b301e51c8e24b168cc012c3b1453b8f675303b54eb0ef45", "tools", false],
  ["ninja-1.13.2.zip", "https://github.com/ninja-build/ninja/releases/download/v1.13.2/ninja-win.zip", "07fc8261b42b20e71d1720b39068c2e14ffcee6396b76fb7a795fb460b78dc65", "tools/ninja", false],
];
const slash = value => value.replaceAll("\\", "/");
const quote = value => `'${slash(value).replaceAll("'", "'\\''")}'`;
async function hash(path) {
  const digest = createHash("sha256");
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return digest.digest("hex");
}
for (const [name, url, checksum, directory, strip] of sources) {
  const archive = join(work, "downloads", name);
  await mkdir(dirname(archive), { recursive: true });
  if (!(await stat(archive).catch(() => null))) {
    const response = await fetch(url, { signal: AbortSignal.timeout(240000) });
    if (!response.ok) throw new Error(`Download failed: ${name} HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(archive));
  }
  if (await hash(archive) !== checksum) throw new Error(`Checksum mismatch: ${name}`);
  const target = join(work, directory);
  await mkdir(target, { recursive: true });
  const marker = join(target, `.unpacked-${name}`);
  if (!(await stat(marker).catch(() => null))) {
    execFileSync("tar", ["-xf", archive, "-C", target, ...(strip ? ["--strip-components", "1"] : [])]);
    await writeFile(marker, checksum);
  }
}
const zig = process.env.ZIG_BINARY || join(tools, "zig-x86_64-windows-0.17.0/zig.exe");
const cmake = process.env.CMAKE_BINARY || join(tools, "cmake-4.2.0-windows-x86_64/bin/cmake.exe");
const ninja = process.env.NINJA_BINARY || join(tools, "ninja/ninja.exe");
const bash = process.env.BASH_BINARY || "D:/Git/usr/bin/bash.exe";
const make = process.env.MAKE_BINARY || "C:/mingw64/bin/mingw32-make.exe";
// Native Zig must receive Windows paths for configure's /tmp probes; keep
// Git Bash's normal POSIX-to-Windows argument conversion enabled.
const env = { ...process.env, MSYS2_ARG_CONV_EXCL: "", ZIG_GLOBAL_CACHE_DIR: join(work, "zig-cache"), PATH: `${dirname(bash)};${dirname(make)};${process.env.PATH}` };
async function run(command, args, cwd, logName) {
  const logPath = join(cwd, logName);
  const output = createWriteStream(logPath, { flags: "w" });
  let code;
  try {
    code = await new Promise((resolveCode, reject) => {
      const child = spawn(command, args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
      child.stdout.pipe(output, { end: false }); child.stderr.pipe(output, { end: false });
      child.once("error", reject); child.once("close", resolveCode);
    });
  } finally { await new Promise(resolveClose => output.end(resolveClose)); }
  if (code !== 0) throw new Error(`${command} failed (${code})\n${(await readFile(logPath, "utf8")).slice(-9000)}`);
}
const targets = [
  { name: "windows", triple: "x86_64-windows-gnu", system: "Windows", os: "mingw32", arch: "x86_64", file: "ffmpeg-motion.exe" },
  { name: "macos", triple: "aarch64-macos.11.0", system: "Darwin", os: "darwin", arch: "aarch64", file: "ffmpeg-motion" },
  { name: "linux", triple: "x86_64-linux-musl", system: "Linux", os: "linux", arch: "x86_64", file: "ffmpeg-motion-linux-x64" },
];
const only = process.argv.find(arg => arg.startsWith("--target="))?.slice(9);
const publishOnly = process.argv.includes("--publish-only");
const resumeMake = process.argv.includes("--resume-make");
if (only && !targets.some(t => t.name === only)) throw new Error("Expected --target=windows, macos or linux");
const results = [];
for (const target of targets.filter(t => !publishOnly && (!only || t.name === only))) {
  const build = join(work, target.name);
  const ff = join(build, "ffmpeg");
  const prefix = join(build, "prefix");
  await mkdir(build, { recursive: true });
  for (const tool of ["cc", "c++", "ar", "ranlib"]) {
    const args = tool === "cc" || tool === "c++" ? `${tool === "cc" ? "cc" : "c++"} -target ${target.triple} -fno-sanitize=undefined` : tool;
    const filteredArgs = tool === "cc" && target.arch === "x86_64"
      ? `setlocal\r\nset "motionArgs=%*"\r\nset "motionArgs=%motionArgs:-mno-sse2=%"\r\n"${zig}" ${args} %motionArgs%\r\n`
      : `"${zig}" ${args} %*\r\n`;
    await writeFile(join(build, `${tool}.cmd`), `@echo off\r\n${filteredArgs}`);
    const executable = target.name === "macos" && (tool === "cc" || tool === "c++")
      ? `${quote(process.execPath)} ${quote(join(build, "darwin-cc.mjs"))} ${tool}`
      : `${quote(zig)} ${args}`;
    await writeFile(join(build, `${tool}.sh`), `#!/bin/sh\nexec ${executable} "$@"\n`);
  }
  if (target.name === "macos") {
    await writeFile(join(build, "darwin-cc.mjs"), `import {spawnSync} from 'node:child_process';
const [tool,...input]=process.argv.slice(2);const args=input.map(x=>x==='-Wl,-dynamic,-search_paths_first'?'-Wl,-search_paths_first':x);
const r=spawnSync(${JSON.stringify(zig)},[tool,'-target',${JSON.stringify(target.triple)},'-fno-sanitize=undefined',...args],{stdio:'inherit',windowsHide:true});process.exit(r.status??1);\n`);
    await writeFile(join(build, "nm.sh"), `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(join(root, "scripts/macho-nm.mjs"))} "$@"\n`);
  }
  const cflags = "-Oz -ffunction-sections -fdata-sections";
  if (!resumeMake) {
  console.log(`${target.name}: building static libwebp 1.6.0`);
  const cmakeArgs = ["-S", join(work, "src/libwebp"), "-B", join(build, "webp"), "-G", "Ninja",
    `-DCMAKE_MAKE_PROGRAM=${slash(ninja)}`, `-DCMAKE_SYSTEM_NAME=${target.system}`,
    `-DCMAKE_SYSTEM_PROCESSOR=${target.arch === "aarch64" ? "arm64" : target.arch}`,
    `-DCMAKE_C_COMPILER=${slash(join(build, "cc.cmd"))}`, "-DCMAKE_TRY_COMPILE_TARGET_TYPE=STATIC_LIBRARY",
    `-DCMAKE_AR=${slash(join(build, "ar.cmd"))}`, `-DCMAKE_RANLIB=${slash(join(build, "ranlib.cmd"))}`,
    `-DCMAKE_C_FLAGS=${cflags}`, "-DCMAKE_BUILD_TYPE=MinSizeRel", `-DCMAKE_INSTALL_PREFIX=${slash(prefix)}`,
    // libwebp's SIMD=OFF adds -mno-sse2, but the x64 floating-point ABI still
    // requires SSE2 registers. Keep its SIMD implementations disabled while
    // restoring that mandatory ABI setting after CMAKE_C_FLAGS.
    `-DCMAKE_C_FLAGS_MINSIZEREL=-Oz -DNDEBUG${target.arch === "x86_64" ? " -msse2" : ""}`,
    "-DBUILD_SHARED_LIBS=OFF", "-DWEBP_ENABLE_SIMD=OFF", "-DWEBP_USE_THREAD=OFF", "-DWEBP_NEAR_LOSSLESS=OFF",
    "-DWEBP_BUILD_LIBWEBPMUX=ON", ...["ANIM_UTILS", "CWEBP", "DWEBP", "GIF2WEBP", "IMG2WEBP", "VWEBP", "WEBPINFO", "WEBPMUX", "EXTRAS", "WEBP_JS", "FUZZTEST"].map(x => `-DWEBP_BUILD_${x}=OFF`),
  ];
  if (target.name === "macos") cmakeArgs.push("-DCMAKE_OSX_SYSROOT=", "-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0");
  await run(cmake, cmakeArgs, build, "cmake.log");
  await run(cmake, ["--build", join(build, "webp"), "--target", "install", "--parallel", "2"], build, "webp.log");
  // A deliberately narrow pkg-config adapter for these two pinned static libs.
  // Configure still compiles and links the WebP API probes with the target CC.
  const pkg = join(build, "pkg-config.mjs");
  await writeFile(pkg, `const a=process.argv.slice(2);const p=${JSON.stringify(slash(prefix))};
if(a.includes('--version')) console.log('0.29.2');
else if(a.some(x=>x.includes('libwebp'))){
 if(a.includes('--modversion'))console.log('1.6.0');
 else if(a.some(x=>x.startsWith('--variable=')))console.log(p+'/lib');
 else {const flags=[];if(a.includes('--cflags'))flags.push('-I'+p+'/include');if(a.includes('--libs'))flags.push('-L'+p+'/lib -lwebpmux -lwebp -lsharpyuv -lm');console.log(flags.join(' '));}
}else process.exit(1);
`);
  const pkgShell = join(build, "pkg-config.sh");
  await writeFile(pkgShell, `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(pkg)} "$@"\n`);
  await mkdir(ff, { recursive: true });
  const config = [slash(join(work, "src/ffmpeg/configure")), "--enable-cross-compile", `--target-os=${target.os}`, `--arch=${target.arch}`,
    `--cc=${slash(join(build, "cc.sh"))}`, `--ar=${slash(join(build, "ar.sh"))}`, `--ranlib=${slash(join(build, "ranlib.sh"))}`,
    `--pkg-config=${slash(pkgShell)}`, "--pkg-config-flags=--static", "--enable-static", "--disable-shared",
    "--disable-everything", "--disable-autodetect", "--disable-network", "--disable-doc", target.name === "windows" ? "--enable-debug=0" : "--disable-debug", "--disable-stripping",
    "--enable-small", "--disable-asm", "--disable-inline-asm", "--disable-x86asm", "--disable-programs", "--enable-ffmpeg", "--disable-avdevice", "--disable-swresample",
    "--disable-gpl", "--disable-nonfree", "--enable-libwebp", "--enable-encoder=libwebp_anim", "--enable-decoder=h264",
    "--enable-parser=h264", "--enable-demuxer=mov", "--enable-muxer=webp", "--enable-protocol=file", "--enable-filter=scale,fps,format,buffer,buffersink,null",
    `--extra-cflags=${cflags}`, `--extra-ldflags=${target.name === "macos" ? "-Wl,-dead_strip -Wl,-S -Wl,-x" : `-static -Wl,--gc-sections${target.name === "linux" ? " -Wl,-s" : ""}`}`,
  ];
  // FFmpeg's non-debug MinGW path adds GNU ld's --pic-executable, unsupported
  // by Zig's PE linker. Debug level zero avoids that binutils-only workaround;
  // the final PE is stripped below and contains no debug payload.
  if (target.name === "macos") config.push(`--nm=${slash(join(build, "nm.sh"))}`);
  console.log(`${target.name}: configuring H.264-only FFmpeg 9.1`);
  await run(bash, config, ff, "configure.log");
  }
  const components = await readFile(join(ff, "config_components.h"), "utf8");
  for (const name of ["H264_DECODER", "MOV_DEMUXER", "LIBWEBP_ANIM_ENCODER", "WEBP_MUXER"]) {
    if (!components.includes(`#define CONFIG_${name} 1`)) throw new Error(`Missing required ${name} in ${target.name}`);
  }
  if (components.includes("#define CONFIG_HEVC_DECODER 1")) throw new Error("HEVC must remain disabled");
  // A native Windows make cannot resolve Git Bash's /c/... includes when the
  // runtime target is Unix. Normalize only generated makefiles, not sources.
  const unixRoot = `/${root[0].toLowerCase()}${slash(root.slice(2))}`;
  for (const file of ["Makefile", "ffbuild/config.mak"]) {
    const path = join(ff, file);
    let text = (await readFile(path, "utf8")).replaceAll(unixRoot, slash(root));
    if (target.name === "linux" && file.endsWith("config.mak") && !/^LDFLAGS=.*-Wl,-s(?:\s|$)/m.test(text)) {
      text = text.replace(/^LDFLAGS=(.*)$/m, "LDFLAGS=$1 -Wl,-s");
      // Resume an already linked diagnostic build with symbol stripping in the
      // ELF linker. Zig 0.17's standalone objcopy does not implement strip-all.
      for (const name of ["ffmpeg", "ffmpeg_g"]) await unlink(join(ff, name)).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    await writeFile(path, text);
  }
  console.log(`${target.name}: compiling FFmpeg`);
  await run(make, ["-j2", `SHELL=${slash(bash)}`], ff, "make.log");
  const binary = join(ff, target.name === "windows" ? "ffmpeg.exe" : "ffmpeg");
  const staged = join(build, target.file);
  await copyFile(binary, staged);
  if (target.name === "windows") execFileSync(process.env.WINDOWS_STRIP_BINARY || join(dirname(make), "strip.exe"), ["--strip-all", staged], { env, windowsHide: true });
  results.push({ target: target.name, file: target.file, path: staged, bytes: (await stat(staged)).size, sha256: await hash(staged) });
  console.log(`${target.name}: ready (${(await stat(staged)).size} bytes)`);
}
if (publishOnly) for (const target of targets) {
  const manifest = JSON.parse(await readFile(join(work, `build-${target.name}.json`), "utf8"));
  const result = manifest.results?.[0];
  const expectedPath = join(work, target.name, target.file);
  if (manifest.ffmpeg !== "9.1" || manifest.libwebp !== "1.6.0" || JSON.stringify(manifest.decoders) !== '["h264"]' ||
      result?.target !== target.name || result?.file !== target.file || resolve(result.path) !== expectedPath || await hash(expectedPath) !== result.sha256) {
    throw new Error(`Invalid staged ${target.name} motion encoder`);
  }
  results.push(result);
}
await writeFile(join(work, only ? `build-${only}.json` : "build.json"), JSON.stringify({ ffmpeg: "9.1", libwebp: "1.6.0", zig: "0.17.0", decoders: ["h264"], results }, null, 2));
// A partial target build is diagnostic only; publish runtime files together.
if (!only) for (const result of results) {
  const destination = join(root, "plugin/bin", result.file);
  await copyFile(result.path, destination); await chmod(destination, result.file.endsWith(".exe") ? 0o644 : 0o755);
}
if (!only) {
  const licenseDir = join(root, "plugin/licenses"); await mkdir(licenseDir, { recursive: true });
  for (const [source, name] of [
    [join(work, "src/ffmpeg/COPYING.LGPLv2.1"), "FFmpeg-LGPL-2.1.txt"],
    [join(work, "src/libwebp/COPYING"), "libwebp-COPYING.txt"],
    [join(work, "src/libwebp/PATENTS"), "libwebp-PATENTS.txt"],
    [join(dirname(zig), "LICENSE"), "Zig-MIT.txt"],
    [join(dirname(zig), "lib/libc/musl/COPYRIGHT"), "musl-COPYRIGHT.txt"],
    [join(dirname(zig), "lib/libc/mingw/COPYING"), "MinGW-w64-COPYING.txt"],
    [join(dirname(zig), "lib/libunwind/LICENSE.TXT"), "LLVM-runtime-LICENSE.txt"],
  ]) await copyFile(source, join(licenseDir, name));
}
