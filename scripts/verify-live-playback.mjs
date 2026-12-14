// Local smoke test. Reads the existing YesPlayMusic session without printing credentials.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

const plugin = resolve(import.meta.dirname, "../plugin");
const appData = process.platform === "win32" ? (process.env.APPDATA ?? join(homedir(), "AppData/Roaming"))
  : process.platform === "darwin" ? join(homedir(), "Library/Application Support")
  : (process.env.XDG_DATA_HOME ?? join(homedir(), ".local/share"));
const storageFile = process.argv[2] ?? join(appData, "YesPlayMusic/plugin-data/apple-music-catalog/storage.json");
const saved = JSON.parse(await readFile(storageFile, "utf8"));
assert.ok(saved.appleMusicAccount?.userToken, "Sign in to Apple Music in YesPlayMusic first");
const storage = new Map(Object.entries(saved));
const temp = await mkdtemp(join(tmpdir(), "ypm-apple-playback-"));
const children = new Set();
let helpersStarted = 0;
let playbackWrites = 0;

function runProgram(command, args) {
  assert.match(command, /^bin\/amhelper(?:-macos-x64|\.exe|-linux-x64)?$/, "Playback must use the bundled helper");
  helpersStarted++;
  const child = spawn(join(plugin, command), args, { stdio: ["pipe", "pipe", "ignore"] });
  children.add(child);
  let pending = "";
  const lines = [];
  const readers = [];
  let ended = false;
  child.on("error", () => {}); // The close event completes pending reads after spawn failure.
  child.stdin.on("error", () => {});
  child.stdout.setEncoding("utf8");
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
    readLine: () => lines.length ? Promise.resolve(lines.shift()) : ended ? Promise.resolve(null) : new Promise((accept) => readers.push(accept)),
    wait: () => finished,
    kill: () => child.kill(),
  };
}

globalThis.host = {
  platform: process.platform === "win32" ? "windows" : process.platform,
  arch: process.arch === "x64" ? "amd64" : process.arch,
  dataDir: temp,
  t: (text) => text,
  setting: (key) => key === "storefront" ? (saved.appleMusicAccount?.storefront ?? "US").toUpperCase() : "",
  storage: {
    get: (key) => storage.get(key),
    set(key, value) {
      if (key === "appleMusicPlaybackCache") playbackWrites++;
      storage.set(key, value);
    },
    remove: (key) => storage.delete(key),
  },
  crypto: { md5: (value) => createHash("md5").update(value).digest("hex") },
  spawn: runProgram,
};

async function readAudio(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
  return readResponse(response);
}

async function readResponse(response) {
  assert.equal(response.status, 200, `Local audio returned HTTP ${response.status}`);
  assert.match(response.headers.get("content-type"), /^audio\/mp4/);
  const bytes = Buffer.from(await response.arrayBuffer());
  assert.ok(bytes.byteLength > 65536, "Local audio was too short");
  assert.equal(bytes.toString("ascii", 4, 8), "ftyp", "Expected an MP4 audio stream");
  return bytes.byteLength;
}

let resetPlayback;
try {
  // Resolve a fresh song through the same account used by the host.
  storage.delete("appleMusicPlaybackCache");
  ({ resetPlayback } = await import(new URL("../plugin/playback.mjs", import.meta.url)));
  const api = await import(new URL("../plugin/index.mjs", import.meta.url));
  assert.ok(await api.account(), "Expected the existing Apple Music account to stay signed in");
  const result = await api.search({ query: "One More Time", kind: "tracks" });
  const song = result.tracks.find((track) => !track.unavailable);
  assert.ok(song, "Search returned no playable song");
  const streams = await Promise.all(Array.from({ length: 4 }, () => api.stream({ id: song.id, quality: "high" })));
  const audio = streams[0];
  assert.equal(helpersStarted, 1, "Concurrent streams must share one helper");
  assert.ok(streams.every(({ url }) => url === audio.url), "Concurrent streams must share the audio URL");
  assert.equal(audio.type, "m4a");
  assert.ok(/^http:\/\/127\.0\.0\.1:\d+\//.test(audio.url), "Expected a loopback audio URL");
  const first = await readAudio(audio.url);
  const second = await readAudio(audio.url);
  const parallel = await Promise.all([readAudio(audio.url), readAudio(audio.url)]);
  const cancelled = new AbortController();
  const [partial, survivor] = await Promise.all([
    fetch(audio.url, { signal: AbortSignal.any([cancelled.signal, AbortSignal.timeout(60000)]) }),
    fetch(audio.url, { signal: AbortSignal.timeout(60000) }),
  ]);
  assert.equal(partial.status, 200);
  const reader = partial.body.getReader();
  await reader.read();
  cancelled.abort();
  await reader.cancel().catch(() => {});
  const survivedCancel = await readResponse(survivor);
  const afterCancel = await readAudio(audio.url);
  if (playbackWrites === 0) await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(playbackWrites, 1, "Concurrent streams write one shared cache update");
  console.log(`PASS: four concurrent stream calls; sequential, parallel and cancelled-reader recovery; ${song.name}, m4a, ${[first, second, ...parallel, survivedCancel, afterCancel].join("/")} bytes`);
  const oldChildren = [...children];
  const oldStopped = oldChildren.map((child) => new Promise((accept) => child.once("close", accept)));
  resetPlayback();
  await Promise.all(oldStopped);
  const restarted = await api.stream({ id: song.id, quality: "high" });
  await readAudio(restarted.url);
  assert.equal(helpersStarted, 2, "Reset must allow a fresh helper");
  console.log("PASS: helper reset and restart");
} finally {
  const remaining = [...children];
  const stopped = remaining.map((child) => new Promise((accept) => child.once("close", accept)));
  resetPlayback?.();
  for (const child of remaining) child.kill();
  await Promise.all(stopped);
  await rm(temp, { recursive: true, force: true });
}
