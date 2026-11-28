import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";

if (!process.argv[2]) throw new Error("Usage: node scripts/build-mygo-playback.mjs /path/to/mygo-music-apple-music");
const source = resolve(process.argv[2]);
const root = resolve(import.meta.dirname, "..");
const plugin = join(root, "plugin");
const pinned = "b5e4f25f21fba4ff1c93ec9c5df0e2f8d5d3f7ac";
const commit = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (commit !== pinned) throw new Error(`Expected MyGo Apple Music ${pinned}, got ${commit}`);
if (execFileSync("git", ["-C", source, "status", "--porcelain", "--untracked-files=no"], { encoding: "utf8" }).trim()) {
  throw new Error("Expected an unmodified upstream checkout");
}
const go = process.env.GO_BINARY || "go";
const goEnv = { ...process.env, GOTOOLCHAIN: "local", CGO_ENABLED: "0" };
const goVersion = execFileSync(go, ["version"], { encoding: "utf8", env: goEnv }).trim();
if (!/^go version go1\.27\.3 /.test(goVersion)) throw new Error(`Expected Go 1.27.3, got ${goVersion}`);

const requireFromSource = createRequire(join(source, "package.json"));
const { build } = requireFromSource("esbuild");
const work = await mkdtemp(join(tmpdir(), "ypm-mygo-build-"));
try {
  // Patch a disposable copy, never the upstream checkout. Import dependencies
  // still come from its locked npm installation, through nodePaths.
  await cp(join(source, "src"), join(work, "src"), { recursive: true });
  await cp(join(source, "helper"), join(work, "helper"), { recursive: true });
  for (const file of ["src/amhelper.ts", "src/playback.ts"]) {
    const path = join(work, file);
    await writeFile(path, (await readFile(path, "utf8")).replaceAll("\r\n", "\n"));
  }
  execFileSync("git", ["apply", "--check", join(root, "patches/mygo-helper-only.patch")], { cwd: work });
  execFileSync("git", ["apply", join(root, "patches/mygo-helper-only.patch")], { cwd: work });
  await build({
    stdin: {
      contents: 'export { stream, resetPlayback } from "./src/playback.ts";',
      resolveDir: work,
      sourcefile: "mygo-playback-entry.ts",
      loader: "ts",
    },
    outfile: join(work, "mygo-playback.mjs"),
    absWorkingDir: work,
    nodePaths: [join(source, "node_modules")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    minify: false,
    legalComments: "inline",
  });
  const bundled = await readFile(join(work, "mygo-playback.mjs"), "utf8");
  if (bundled.includes('"-listen"') || bundled.includes("async function serve(")) {
    throw new Error("The single-connection ffmpeg fallback must not be bundled");
  }
  const targets = [["windows", "amd64", "amhelper.exe"], ["darwin", "arm64", "amhelper"]];
  for (const [GOOS, GOARCH, name] of targets) {
    execFileSync(go, ["build", "-trimpath", "-ldflags=-s -w -buildid=", "-o", join(work, name), "."], {
      cwd: join(work, "helper"), stdio: "inherit", env: { ...goEnv, GOOS, GOARCH },
    });
  }
  // Publish build outputs only after both targets succeed.
  await mkdir(join(plugin, "bin"), { recursive: true });
  await writeFile(join(plugin, "mygo-playback.mjs"), bundled);
  for (const [, , name] of targets) await cp(join(work, name), join(plugin, "bin", name));
  console.log(`Built MyGo playback and Windows x64/macOS arm64 helpers from ${commit}; ${goVersion}`);
} finally {
  if (dirname(work) !== resolve(tmpdir()) || !basename(work).startsWith("ypm-mygo-build-")) {
    throw new Error("Refusing to remove an unexpected build directory");
  }
  await rm(work, { recursive: true, force: true });
}
