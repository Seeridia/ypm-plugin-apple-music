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

const files = [
  "plugin.json", "index.mjs", "account.mjs", "browse.mjs", "catalog.mjs",
  "favorites.mjs", "library.mjs", "lyrics.mjs", "mygo-playback.mjs",
  "icon.png", "locales/zh-CN.json", "bin/amhelper",
];
const name = `ypm-plugin-apple-music-${manifest.version}.zip`;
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
  const archive = join(work, name);
  execFileSync("zip", ["-q", "-X", "-r", archive, "."], { cwd: payload, stdio: "inherit" });
  execFileSync("unzip", ["-tq", archive], { stdio: "inherit" });
  await rename(archive, join(dist, name));
  console.log(`dist/${name}`);
} finally {
  await rm(work, { recursive: true, force: true });
}
