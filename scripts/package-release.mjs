import { execFileSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const plugin = join(root, "plugin");
const dist = join(root, "dist");
const manifest = JSON.parse(
  await readFile(join(plugin, "plugin.json"), "utf8"),
);
if (
  !/^\d+\.\d+\.\d+$/.test(manifest.version) ||
  manifest.id !== "apple-music-catalog"
) {
  throw new Error(
    "Expected a release version and the existing Apple Music plugin ID.",
  );
}
if (manifest.main !== "index.mjs" || manifest.icon !== "icon.png") {
  throw new Error("Update the release file list to match the plugin manifest.");
}

const helpers = [
  "bin/amhelper",
  "bin/amhelper-macos-x64",
  "bin/amhelper.exe",
  "bin/amhelper-linux-x64",
  "bin/amhelper-native",
  "bin/amhelper-native-macos-x64",
  "bin/amhelper-native.exe",
  "bin/amhelper-native-linux-x64",
];
const processPermissions = [...helpers, "/bin/chmod"];
const files = [
  "plugin.json",
  "index.mjs",
  "account.mjs",
  "apple-api.mjs",
  "activity.mjs",
  "models.mjs",
  "pagination.mjs",
  "playlists.mjs",
  "native-helper.mjs",
  "browse.mjs",
  "catalog.mjs",
  "favorites.mjs",
  "library.mjs",
  "lyrics.mjs",
  "mygo-playback.mjs",
  "playback.mjs",
  "icon.png",
  "locales/zh-CN.json",
  ...helpers,
];
const name = `ypm-plugin-apple-music-${manifest.version}.zip`;
async function readHelper(name) {
  return readFile(join(plugin, name));
}
function assertMachO(name, helper, architecture, label) {
  if (
    helper.length < 8 ||
    helper.readUInt32LE(0) !== 0xfeedfacf ||
    helper.readUInt32LE(4) !== architecture
  )
    throw new Error(`Expected ${label} ${name}`);
}
function assertPE(name, helper, label) {
  const offset = helper.length >= 64 ? helper.readUInt32LE(0x3c) : -1;
  if (
    helper.toString("ascii", 0, 2) !== "MZ" ||
    offset < 0 ||
    offset + 6 > helper.length ||
    helper.readUInt32LE(offset) !== 0x4550 ||
    helper.readUInt16LE(offset + 4) !== 0x8664
  )
    throw new Error(`Expected ${label} ${name}`);
}
function assertELF(name, helper, label) {
  if (
    helper.length < 20 ||
    helper.readUInt32BE(0) !== 0x7f454c46 ||
    helper[4] !== 2 ||
    helper[5] !== 1 ||
    helper.readUInt16LE(18) !== 0x3e
  )
    throw new Error(`Expected ${label} ${name}`);
}
assertPE(
  "bin/amhelper.exe",
  await readHelper("bin/amhelper.exe"),
  "a Windows x64 helper",
);
assertPE(
  "bin/amhelper-native.exe",
  await readHelper("bin/amhelper-native.exe"),
  "a Windows x64 native helper",
);
assertMachO(
  "bin/amhelper",
  await readHelper("bin/amhelper"),
  0x0100000c,
  "a macOS arm64 helper",
);
assertMachO(
  "bin/amhelper-native",
  await readHelper("bin/amhelper-native"),
  0x0100000c,
  "a macOS arm64 native helper",
);
assertMachO(
  "bin/amhelper-macos-x64",
  await readHelper("bin/amhelper-macos-x64"),
  0x01000007,
  "a macOS Intel helper",
);
assertMachO(
  "bin/amhelper-native-macos-x64",
  await readHelper("bin/amhelper-native-macos-x64"),
  0x01000007,
  "a macOS Intel native helper",
);
assertELF(
  "bin/amhelper-linux-x64",
  await readHelper("bin/amhelper-linux-x64"),
  "a Linux x64 helper",
);
assertELF(
  "bin/amhelper-native-linux-x64",
  await readHelper("bin/amhelper-native-linux-x64"),
  "a Linux x64 native helper",
);
if (
  JSON.stringify(manifest.permissions.process) !==
  JSON.stringify(processPermissions)
) {
  throw new Error(
    "Expected only the bundled playback helpers in process permissions",
  );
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
  await chmod(join(payload, "bin/amhelper-macos-x64"), 0o755);
  await chmod(join(payload, "bin/amhelper-native"), 0o755);
  await chmod(join(payload, "bin/amhelper-native-macos-x64"), 0o755);
  await chmod(join(payload, "bin/amhelper-native-linux-x64"), 0o755);
  const archive = join(work, name);
  execFileSync("zip", ["-q", "-X", "-r", archive, "."], {
    cwd: payload,
    stdio: "inherit",
  });
  execFileSync("unzip", ["-tq", archive], { stdio: "inherit" });
  await rename(archive, join(dist, name));
  console.log(`dist/${name}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
