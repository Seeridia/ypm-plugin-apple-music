// Focused regression checks for opt-in logging and motion fallback diagnostics.
// Also exercises the bundled native JSONL writer; no account/network is used.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile, stat, rm, mkdir } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import * as diagnostics from "../plugin/diagnostics.mjs";
import { withMotionArtwork, requestMotionArtwork, resetMotionArtwork, motionArtworkStatus } from "../plugin/motion-artwork.mjs";
import { menuAction, trackMenu } from "../plugin/index.mjs";

const original = { host: globalThis.host, fetch: globalThis.fetch, setTimeout: globalThis.setTimeout };
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
let enabled = false;
let mode = "absent";
let spawnFailure = false;
let writerFailure = false;
let holdWriter;
let motionHelloDelay;
let motionCalls = 0;
let committed = false;
const processes = [];
const events = [];
const token = `test.${Buffer.from(JSON.stringify({ exp: Date.now() / 1000 + 3600 })).toString("base64url")}.test`;
const track = { id: "123", album: { id: "us:456", imageUrl: "https://example.mzstatic.com/image.jpg" } };
const immediate = () => new Promise(resolve => setImmediate(resolve));

function child(command) {
  if (spawnFailure && !command.includes("ffmpeg")) throw new Error("starting programs is not allowed");
  const stopped = Promise.withResolvers();
  const replies = [];
  const p = {
    command, config: undefined, killed: false,
    write(line) {
      const value = JSON.parse(line);
      if (!p.config) { p.config = value; return; }
      if (p.config.diagnostics) {
        if (writerFailure) throw new Error("writer pipe failed");
        events.push(value);
        replies.push(JSON.stringify({ ok: true, seq: value.seq }));
      }
    },
    async readLine() {
      if (p.config?.diagnostics) {
        if (holdWriter) await holdWriter.promise;
        return replies.shift() ?? JSON.stringify({ mode: "diagnostics", ready: true });
      }
      if (motionHelloDelay) await motionHelloDelay.promise;
      return JSON.stringify({ mode: "motion", port: 28001, secret: "b".repeat(32) });
    },
    wait() { return command.includes("ffmpeg") ? mode === "encode_timeout" ? stopped.promise : Promise.resolve(mode === "encode_failure" ? 7 : 0) : stopped.promise; },
    kill() { p.killed = true; setImmediate(() => stopped.resolve(0)); },
    closeStdin() { p.kill(); },
    errorOutput() { return "codec failed; token=hidden-ffmpeg https://example.mzstatic.com/private?key=123"; },
  };
  processes.push(p);
  return p;
}

globalThis.host = {
  platform: "windows", arch: "amd64", dataDir: "C:/Users/diagnostic-user/plugin-data/test", dir: "C:/Users/diagnostic-user/plugin/test",
  setting: key => key === "diagnostics" && enabled ? "true" : "",
  storage: { get: key => key === "appleMusicDeveloperToken" ? token : undefined },
  t: value => value, crypto: { md5: value => createHash("md5").update(value).digest("hex") }, spawn: child,
};
globalThis.fetch = async (link, options) => {
  const url = new URL(link);
  if (url.hostname === "amp-api.music.apple.com") {
    if (mode === "metadata_failure") return new Response("", { status: 503 });
    return Response.json({ data: [{ attributes: mode === "absent" ? {} : { editorialVideo: { motionDetailSquare: { video: "https://example.mzstatic.com/video.m3u8?token=media-secret" } } } }] });
  }
  motionCalls++;
  const body = JSON.parse(options.body);
  if (url.pathname.endsWith("/present")) {
    const keys = body.tracks.map(item => item.key);
    return Response.json({ paths: committed ? Object.fromEntries(keys.map(key => [key, "file:///plugin-data/ready.webp"])) : {}, ready: committed ? keys : [] });
  }
  if (url.pathname.endsWith("/input")) {
    if (mode === "input_failure") return new Response("no supported artwork", { status: 502 });
    return Response.json({ input: "/input.mp4", output: "/output.webp" });
  }
  if (url.pathname.endsWith("/commit")) committed = true;
  return Response.json({ ok: true });
};

async function idle() {
  for (let i = 0; i < 100; i++) {
    await immediate();
    if (!motionArtworkStatus().running && motionArtworkStatus().cache.pendingLookups === 0) {
      await diagnostics.flushDiagnostics();
      if (!motionArtworkStatus().running && motionArtworkStatus().cache.pendingLookups === 0) return;
    }
    await new Promise(resolve => original.setTimeout(resolve, 2));
  }
  throw new Error("motion queue did not settle");
}

async function scenario(nextMode) {
  resetMotionArtwork();
  committed = false;
  mode = nextMode;
  const before = events.length;
  const result = await withMotionArtwork([track]);
  await idle();
  return { result, events: events.slice(before) };
}

try {
  diagnostics.recordDiagnostic("test.disabled");
  assert.equal(processes.length, 0);
  assert.ok(!trackMenu({ track }).some(item => item.id === "check-motion-diagnostics"));
  const disabled = await scenario("absent");
  assert.equal(disabled.result[0].album.imageUrl, track.album.imageUrl);
  assert.ok(!processes.some(p => p.config?.diagnostics));

  enabled = true;
  diagnostics.recordDiagnostic("test.redaction", {
    token: "hidden-field", nested: { Authorization: "hidden-auth" },
    message: `token=hidden-message password="hidden-pass" secret: hidden-secret\nCookie: hidden-cookie\nBearer ${"eyJabc.abc.abc"}\nhttps://127.0.0.1/${"a".repeat(32)}/input C:/Users/diagnostic-user/something`,
  });
  await diagnostics.flushDiagnostics();
  const redacted = JSON.stringify(events);
  for (const secret of ["hidden-field", "hidden-auth", "hidden-message", "hidden-pass", "hidden-secret", "hidden-cookie", "eyJabc", "diagnostic-user", "a".repeat(32)]) assert.ok(!redacted.includes(secret), secret);
  assert.equal(diagnostics.diagnosticsStatus().state, "ready");
  const writer = processes.find(p => p.config?.diagnostics);
  enabled = false;
  diagnostics.recordDiagnostic("test.off");
  assert.equal(writer.killed, true);
  assert.ok(!events.some(event => event.event === "test.off"));

  enabled = true;
  holdWriter = Promise.withResolvers();
  for (let i = 0; i < 150; i++) diagnostics.recordDiagnostic("test.burst", { i });
  assert.equal(diagnostics.diagnosticsStatus().pending, 100);
  assert.ok(diagnostics.diagnosticsStatus().dropped >= 50);
  holdWriter.resolve();
  holdWriter = undefined;
  await diagnostics.flushDiagnostics();
  diagnostics.recordDiagnostic("test.unicode", { large: Array(20).fill("测".repeat(1024)) });
  await diagnostics.flushDiagnostics();
  assert.ok(Buffer.byteLength(JSON.stringify(events.at(-1)) + "\n") <= 4096);

  const absent = await scenario("absent");
  assert.equal(absent.result[0].album.imageUrl, track.album.imageUrl);
  assert.ok(absent.events.some(e => e.event === "motion.resource_unavailable"));
  requestMotionArtwork(track.id);
  await diagnostics.flushDiagnostics();
  assert.ok(events.some(e => e.event === "motion.cooldown" && e.fields.retryInMs > 0));

  const input = await scenario("input_failure");
  assert.ok(input.events.some(e => e.event === "motion.helper_response" && e.fields.status === 502 && e.fields.helperMessage === "no supported artwork"));
  const metadata = await scenario("metadata_failure");
  assert.ok(metadata.events.some(e => e.event === "motion.failed" && e.fields.stage === "metadata" && e.fields.error.status === 503));
  const encoding = await scenario("encode_failure");
  assert.equal(encoding.result[0].album.imageUrl, track.album.imageUrl);
  assert.ok(encoding.events.some(e => e.event === "motion.encode" && e.fields.exitCode === 7));
  assert.ok(!JSON.stringify(encoding.events).includes("hidden-ffmpeg"));

  globalThis.setTimeout = (fn, ms, ...args) => original.setTimeout(fn, ms === 45000 ? 1 : ms, ...args);
  const timeout = await scenario("encode_timeout");
  globalThis.setTimeout = original.setTimeout;
  assert.ok(timeout.events.some(e => e.event === "motion.encode" && e.fields.error?.message === "Motion encoding timed out"));

  const success = await scenario("success");
  assert.ok(success.events.some(e => e.event === "motion.cache_committed" && e.fields.pathReady));
  const cached = await withMotionArtwork([track]);
  assert.match(cached[0].album.imageUrl, /ready.webp$/);

  resetMotionArtwork();
  committed = false;
  mode = "absent";
  motionHelloDelay = Promise.withResolvers();
  const waiting = await withMotionArtwork([track]);
  assert.equal(waiting[0].album.imageUrl, track.album.imageUrl);
  await diagnostics.flushDiagnostics();
  assert.ok(events.some(e => e.event === "motion.list" && e.fields.budgetExpired));
  motionHelloDelay.resolve();
  motionHelloDelay = undefined;
  await idle();

  const beforeCheck = motionCalls;
  const check = await menuAction({ id: "check-motion-diagnostics", track });
  assert.match(check.toast, /saved/);
  assert.equal(motionCalls, beforeCheck);
  assert.ok(events.some(e => e.event === "motion.snapshot"));
  assert.match((await menuAction({ id: "copy-motion-diagnostics-path", track })).copy, /diagnostics\/motion-artwork.log$/);

  writerFailure = true;
  const failedCheck = await menuAction({ id: "check-motion-diagnostics", track });
  assert.match(failedCheck.toast, /Could not write/);
  assert.equal(diagnostics.diagnosticsStatus().state, "failed");
  assert.equal((await withMotionArtwork([track]))[0].album.imageUrl, track.album.imageUrl);
  writerFailure = false;
  enabled = false;
  diagnostics.diagnosticsEnabled();
  enabled = true;
  resetMotionArtwork();
  spawnFailure = true;
  const denied = await withMotionArtwork([track]);
  await diagnostics.flushDiagnostics();
  assert.equal(denied[0].album.imageUrl, track.album.imageUrl);
  assert.match(diagnostics.diagnosticsStatus().lastError.message, /not allowed/);
  spawnFailure = false;

  // Repeated bursts must not exceed the per-plugin-load logging budget.
  enabled = false;
  diagnostics.diagnosticsEnabled();
  enabled = true;
  for (let i = 0; i < 7000; i++) diagnostics.recordDiagnostic("test.cap", { message: "x".repeat(1024) });
  await diagnostics.flushDiagnostics();
  assert.equal(diagnostics.diagnosticsStatus().capped, true);
  assert.equal(events.filter(e => e.event === "diagnostics.capped").length, 1);
  console.log("PASS: opt-in lifecycle, bounded queue/records, redaction, snapshots, cache delay, metadata/input/encoder failures, cooldown, success and failure isolation");
} finally {
  enabled = false;
  diagnostics.diagnosticsEnabled();
  resetMotionArtwork();
  for (const p of processes) p.kill();
  globalThis.host = original.host;
  globalThis.fetch = original.fetch;
  globalThis.setTimeout = original.setTimeout;
}

// Real helper protocol/file checks. Use only this script's own dist directory.
const binaries = { win32: "amhelper.exe", darwin: "amhelper", linux: "amhelper-linux-x64" };
const supported = (process.platform === "win32" || process.platform === "linux") && process.arch === "x64" || process.platform === "darwin" && process.arch === "arm64";
if (!supported) {
  console.log("SKIP: native diagnostic writer on this platform");
} else {
  await mkdir(join(root, "dist"), { recursive: true });
  const work = await mkdtemp(join(root, "dist", "verify-diagnostics-"));
  const native = new Set();
  async function openWriter(dir) {
    const p = spawn(join(root, "plugin/bin", binaries[process.platform]), [], { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    native.add(p);
    const exit = new Promise((resolve, reject) => { p.once("error", reject); p.once("exit", code => resolve(code)); });
    const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
    const reply = async () => {
      let timer;
      try {
        const value = await Promise.race([lines.next(), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("native writer reply timed out")), 5000); })]);
        assert.equal(value.done, false);
        return JSON.parse(value.value);
      } finally { clearTimeout(timer); }
    };
    p.stdin.write(JSON.stringify({ diagnostics: dir }) + "\n");
    return { p, reply, exit, hello: await reply() };
  }
  try {
    const path = join(work, "motion-artwork.log");
    await writeFile(path, "x".repeat((1 << 20) - 10));
    const writer = await openWriter(work);
    assert.equal(writer.hello.ready, true);
    writer.p.stdin.write(JSON.stringify({ seq: 1, event: "real.write", message: "真实日志写入" }) + "\n");
    assert.equal((await writer.reply()).ok, true);
    assert.equal((await stat(join(work, "motion-artwork.1.log"))).size, (1 << 20) - 10);
    assert.equal(JSON.parse((await readFile(path, "utf8")).trim()).event, "real.write");
    const filler = "x".repeat(3800);
    let capped = false;
    for (let seq = 2; seq < 1600; seq++) {
      writer.p.stdin.write(JSON.stringify({ seq, event: "real.capacity", message: filler }) + "\n");
      const ack = await writer.reply();
      if (ack.ok === false) { assert.equal(ack.code, "session_limit"); capped = true; break; }
    }
    assert.ok(capped);
    writer.p.stdin.end();
    assert.equal(await writer.exit, 0);
    assert.ok((await stat(path)).size <= 1 << 20);
    assert.ok((await stat(join(work, "motion-artwork.1.log"))).size <= 1 << 20);
    assert.match(await readFile(path, "utf8"), /diagnostics.capped/);
    const again = await openWriter(work);
    assert.equal(again.hello.ready, true);
    again.p.stdin.end();
    assert.equal(await again.exit, 0);
    const denied = await openWriter(path); // A file cannot be a log directory.
    assert.equal(denied.hello.code, "storage_create_failed");
    denied.p.stdin.end();
    assert.equal(await denied.exit, 0);
    const invalid = await openWriter(join(work, "invalid"));
    invalid.p.stdin.write("{\"seq\":0}\n");
    assert.equal((await invalid.reply()).code, "invalid_record");
    invalid.p.stdin.end();
    assert.equal(await invalid.exit, 0);
    // Exercise the actual QuickJS-facing module against the real writer using
    // a Node-only adapter for the documented host process API.
    const previousHost = globalThis.host;
    const bridgeDir = join(work, "bridge");
    let bridgeEnabled = true;
    const bridgeProcesses = [];
    try {
      globalThis.host = {
        platform: process.platform === "win32" ? "windows" : process.platform,
        arch: process.arch, dataDir: bridgeDir, dir: join(root, "plugin"),
        setting: () => bridgeEnabled ? "true" : "",
        spawn(command, args) {
          const p = spawn(join(root, "plugin", command), args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
          native.add(p);
          const lines = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
          const exit = new Promise((resolve, reject) => { p.once("error", reject); p.once("exit", resolve); });
          p.stdin.on("error", () => {});
          bridgeProcesses.push({ p, exit });
          return {
            write: text => p.stdin.write(text), closeStdin: () => p.stdin.end(),
            readLine: async () => { const next = await lines.next(); return next.done ? null : next.value; },
            wait: () => exit, kill: () => p.kill(),
          };
        },
      };
      const bridge = await import(`../plugin/diagnostics.mjs?native=${Date.now()}`);
      const seq = bridge.recordDiagnostic("integration.snapshot", { message: "中文 token=bridge-private https://example.com/private" });
      const status = await bridge.flushDiagnostics();
      assert.equal(status.acknowledged, seq);
      assert.equal(status.state, "ready");
      const saved = await readFile(join(bridgeDir, "diagnostics/motion-artwork.log"), "utf8");
      assert.match(saved, /中文/);
      assert.ok(!saved.includes("bridge-private") && !saved.includes("example.com"));
      bridgeEnabled = false;
      bridge.diagnosticsEnabled();
      await Promise.all(bridgeProcesses.map(({ exit }) => exit));
    } finally { globalThis.host = previousHost; }
    console.log(`PASS: real ${process.platform}/${process.arch} writer handshake, acknowledged UTF-8 write, rotation, 5 MiB cap, storage errors, invalid input and EOF shutdown`);
    console.log("PASS: actual JavaScript diagnostics module to bundled native writer, write acknowledgement and redacted file content");
  } finally {
    for (const p of native) p.kill();
    if (dirname(work) !== join(root, "dist")) throw new Error("Unexpected diagnostic test directory");
    await rm(work, { recursive: true, force: true });
  }
}
