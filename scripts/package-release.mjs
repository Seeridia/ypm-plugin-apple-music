import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const plugin = join(root, "plugin");
const dist = join(root, "dist");
const manifest = JSON.parse(await readFile(join(plugin, "plugin.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(manifest.version) || manifest.id !== "apple-music-catalog") {
  throw new Error("Expected a release version and the existing Apple Music plugin ID.");
}
if (manifest.main !== "index.mjs" || manifest.icon !== "icon.png") {
  throw new Error("Update the release file list to match the plugin manifest.");
}

const helpers = ["bin/amhelper", "bin/amhelper.exe", "bin/amhelper-linux-x64"];
const encoders = ["bin/ffmpeg-motion", "bin/ffmpeg-motion.exe", "bin/ffmpeg-motion-linux-x64"];
const licenses = ["licenses/FFmpeg-LGPL-2.1.txt", "licenses/libwebp-COPYING.txt", "licenses/libwebp-PATENTS.txt",
  "licenses/Zig-MIT.txt", "licenses/musl-COPYRIGHT.txt", "licenses/MinGW-w64-COPYING.txt", "licenses/LLVM-runtime-LICENSE.txt"];
const files = [
  "plugin.json", "index.mjs", "account.mjs", "browse.mjs", "catalog.mjs",
  "favorites.mjs", "library.mjs", "lyrics.mjs", "mygo-playback.mjs", "playback.mjs", "motion-artwork.mjs", "diagnostics.mjs",
  "icon.png", "locales/zh-CN.json", ...helpers, ...encoders, ...licenses,
];
const name = `ypm-plugin-apple-music-${manifest.version}.zip`;
const windowsHelper = await readFile(join(plugin, "bin/amhelper.exe"));
const peOffset = windowsHelper.length >= 64 ? windowsHelper.readUInt32LE(0x3c) : -1;
if (windowsHelper.toString("ascii", 0, 2) !== "MZ" || peOffset < 0 ||
    peOffset + 6 > windowsHelper.length || windowsHelper.readUInt32LE(peOffset) !== 0x4550 ||
    windowsHelper.readUInt16LE(peOffset + 4) !== 0x8664) {
  throw new Error("Expected a Windows x64 amhelper.exe");
}
const macHelper = await readFile(join(plugin, "bin/amhelper"));
if (macHelper.length < 8 || macHelper.readUInt32LE(0) !== 0xfeedfacf || macHelper.readUInt32LE(4) !== 0x0100000c) {
  throw new Error("Expected a macOS arm64 amhelper");
}
const linuxHelper = await readFile(join(plugin, "bin/amhelper-linux-x64"));
if (linuxHelper.length < 20 || linuxHelper.readUInt32BE(0) !== 0x7f454c46 ||
    linuxHelper[4] !== 2 || linuxHelper[5] !== 1 || linuxHelper.readUInt16LE(18) !== 0x3e) {
  throw new Error("Expected a Linux x64 amhelper");
}
for (const file of encoders) {
  const bytes = await readFile(join(plugin, file));
  if (file.endsWith(".exe")) {
    const offset = bytes.length >= 64 ? bytes.readUInt32LE(0x3c) : -1;
    if (offset < 0 || offset + 6 > bytes.length || bytes.readUInt32LE(offset) !== 0x4550 || bytes.readUInt16LE(offset + 4) !== 0x8664) throw new Error(`Expected Windows x64 ${file}`);
  } else if (file.endsWith("linux-x64")) {
    if (bytes.length < 20 || bytes.readUInt32BE(0) !== 0x7f454c46 || bytes[4] !== 2 || bytes.readUInt16LE(18) !== 0x3e) throw new Error(`Expected Linux x64 ${file}`);
  } else if (bytes.length < 8 || bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(4) !== 0x0100000c) throw new Error(`Expected macOS arm64 ${file}`);
}
if (JSON.stringify(manifest.permissions.process) !== JSON.stringify([...helpers, ...encoders])) {
  throw new Error("Expected only the bundled playback helpers and motion encoders in process permissions");
}
await mkdir(dist, { recursive: true });
const work = await mkdtemp(join(dist, ".package-"));
try {
  const payload = join(work, "payload");
  for (const file of files) {
    const target = join(payload, file);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(join(plugin, file), target);
  }
  for (const file of ["LICENSE", "THIRD_PARTY_NOTICES.md"]) {
    await copyFile(join(root, file), join(payload, file));
  }
  await chmod(join(payload, "bin/amhelper"), 0o755);
  await chmod(join(payload, "bin/amhelper-linux-x64"), 0o755);
  await chmod(join(payload, "bin/ffmpeg-motion"), 0o755);
  await chmod(join(payload, "bin/ffmpeg-motion-linux-x64"), 0o755);
  const archive = join(work, name);
  execFileSync("zip", ["-q", "-9", "-X", "-r", archive, "."], { cwd: payload, stdio: "inherit" });
  execFileSync("unzip", ["-tq", archive], { stdio: "inherit" });
  await rename(archive, join(dist, name));
  console.log(`dist/${name}`);
} finally {
  if (dirname(work) !== dist || !basename(work).startsWith(".package-")) throw new Error("Unexpected package work directory");
  await rm(work, { recursive: true, force: true });
}
