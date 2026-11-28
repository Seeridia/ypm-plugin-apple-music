import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { appendFile, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";

const source = resolve(process.argv[2] ?? "");
const root = resolve(import.meta.dirname, "..");
const plugin = join(root, "plugin");
const commit = execFileSync("git", ["-C", source, "rev-parse", "--short=7", "HEAD"], { encoding: "utf8" }).trim();
if (commit !== "b5e4f25") throw new Error(`Expected MyGo Apple Music b5e4f25, got ${commit}`);
if (process.platform !== "darwin" || process.arch !== "arm64") {
  throw new Error("This package currently ships a macOS arm64 amhelper");
}

const requireFromSource = createRequire(join(source, "package.json"));
const { build } = requireFromSource("esbuild");
await build({
  stdin: {
    contents: 'export { stream } from "./src/playback.ts";',
    resolveDir: source,
    sourcefile: "mygo-playback-entry.ts",
    loader: "ts",
  },
  outfile: join(plugin, "mygo-playback.mjs"),
  bundle: true,
  format: "esm",
  platform: "neutral",
  target: "es2022",
  minify: false,
  legalComments: "inline",
});

await appendFile(join(plugin, "mygo-playback.mjs"), `
// Adapter for YesPlayMusic account changes; the bundled MyGo module keeps these in memory.
export function resetPlayback() {
  if (helper) {
    void helper.then((current) => current.proc.kill()).catch(() => {});
    helper = null;
  }
  for (const process of serving) process.kill();
  serving.length = 0;
  keptSongs = null;
  resolving.clear();
}
`);

await mkdir(join(plugin, "bin"), { recursive: true });
execFileSync("go", ["build", "-trimpath", "-ldflags=-s -w -buildid=", "-o", join(plugin, "bin", "amhelper"), "."], {
  cwd: join(source, "helper"),
  stdio: "inherit",
  env: { ...process.env, CGO_ENABLED: "0" },
});
console.log(`Built MyGo playback from ${commit}`);
