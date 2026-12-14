import { execFileSync } from "node:child_process";
import { chmod, copyFile, mkdir, mkdtemp, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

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

const helpers = ["bin/amhelper", "bin/amhelper-macos-x64", "bin/amhelper.exe", "bin/amhelper-linux-x64"];
const files = [
  "plugin.json", "index.mjs", "account.mjs", "apple-api.mjs", "activity.mjs", "models.mjs", "pagination.mjs", "playlists.mjs", "browse.mjs", "catalog.mjs",
  "favorites.mjs", "library.mjs", "lyrics.mjs", "mygo-playback.mjs", "playback.mjs",
  "icon.png", "locales/zh-CN.json", ...helpers,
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
const macIntelHelper = await readFile(join(plugin, "bin/amhelper-macos-x64"));
if (macIntelHelper.length < 8 || macIntelHelper.readUInt32LE(0) !== 0xfeedfacf || macIntelHelper.readUInt32LE(4) !== 0x01000007) {
  throw new Error("Expected a macOS x64 amhelper-macos-x64");
}
const linuxHelper = await readFile(join(plugin, "bin/amhelper-linux-x64"));
if (linuxHelper.length < 20 || linuxHelper.readUInt32BE(0) !== 0x7f454c46 ||
    linuxHelper[4] !== 2 || linuxHelper[5] !== 1 || linuxHelper.readUInt16LE(18) !== 0x3e) {
  throw new Error("Expected a Linux x64 amhelper");
}
if (JSON.stringify(manifest.permissions.process) !== JSON.stringify([...helpers, "/bin/chmod"])) {
  throw new Error("Expected the bundled helpers and /bin/chmod in process permissions");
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
  await chmod(join(payload, "bin/amhelper-macos-x64"), 0o755);
  await chmod(join(payload, "bin/amhelper-linux-x64"), 0o755);
  const archive = join(work, name);
  execFileSync("zip", ["-q", "-X", "-r", archive, "."], { cwd: payload, stdio: "inherit" });
  execFileSync("unzip", ["-tq", archive], { stdio: "inherit" });
  await rename(archive, join(dist, name));
  console.log(`dist/${name}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
