// Local smoke test. Reads the existing YesPlayMusic session without printing credentials.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const plugin = resolve(import.meta.dirname, "../plugin");
const storageFile = process.argv[2] ?? join(process.env.HOME, "Library/Application Support/YesPlayMusic/plugin-data/apple-music-catalog/storage.json");
const saved = JSON.parse(await readFile(storageFile, "utf8"));
assert.ok(saved.appleMusicAccount?.userToken, "Sign in to Apple Music in YesPlayMusic first");
const storage = new Map(Object.entries(saved));
const temp = await mkdtemp(join(tmpdir(), "ypm-apple-playback-"));
const children = new Set();

function runProgram(command, args) {
  const executable = command.includes("/") && !command.startsWith("/") ? join(plugin, command) : command;
  const child = spawn(executable, args, { stdio: ["pipe", "pipe", "pipe"] });
  children.add(child);
  let stderr = "";
  let pending = "";
  const lines = [];
  const readers = [];
  let ended = false;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (part) => { stderr += part; });
  child.stdout.on("data", (part) => {
    pending += part;
    let at;
    while ((at = pending.indexOf("\n")) >= 0) {
      const line = pending.slice(0, at).replace(/\r$/, "");
      pending = pending.slice(at + 1);
      if (readers.length) readers.shift()(line);
      else lines.push(line);
    }
  });
  const finished = new Promise((accept) => child.on("close", (code) => {
    ended = true;
    children.delete(child);
    while (readers.length) readers.shift()(null);
    accept(code);
  }));
  return {
    write: (text) => child.stdin.write(text),
    closeStdin: () => child.stdin.end(),
    readLine: () => lines.length ? Promise.resolve(lines.shift()) : ended ? Promise.resolve(null) : new Promise((accept) => readers.push(accept)),
    wait: () => finished,
    errorOutput: () => stderr,
    kill: () => child.kill(),
  };
}

globalThis.host = {
  platform: process.platform === "darwin" ? "darwin" : process.platform,
  arch: process.arch,
  dataDir: temp,
  t: (text) => text,
  setting: (key) => key === "storefront" ? (saved.appleMusicAccount?.storefront ?? "US").toUpperCase() : "",
  storage: {
    get: (key) => storage.get(key),
    set: (key, value) => storage.set(key, value),
    remove: (key) => storage.delete(key),
  },
  crypto: { md5: (value) => createHash("md5").update(value).digest("hex") },
  spawn: runProgram,
};

try {
  const api = await import(new URL("../plugin/index.mjs", import.meta.url));
  const result = await api.search({ query: "One More Time", kind: "tracks" });
  const song = result.tracks.find((track) => !track.unavailable);
  assert.ok(song, "Search returned no playable song");
  const audio = await api.stream({ id: song.id, quality: "high" });
  assert.match(audio.url, /^http:\/\/127\.0\.0\.1:\d+\//);
  const response = await fetch(audio.url, { signal: AbortSignal.timeout(30000) });
  assert.ok(response.ok, `Local audio returned HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  assert.ok(bytes.byteLength > 65536, "Local audio was too short");
  console.log(`PASS: ${song.name}, ${audio.type}, HTTP ${response.status}, ${bytes.byteLength} bytes`);
} finally {
  for (const child of children) child.kill();
  await rm(temp, { recursive: true, force: true });
}
