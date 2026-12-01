import { publicCatalog } from "./account.mjs";
import { catalogStorefront } from "./catalog.mjs";
import { diagnosticError, diagnosticsEnabled, diagnosticsStatus, recordDiagnostic } from "./diagnostics.mjs";

const records = new Map();
const cached = new Map();
const retryAfter = new Map();
let helper;
let blockedUntil = 0;
let epoch = 0;
let queue = [];
let running = false;
let activeKey;
let encoder;
const cacheWaitMs = 200;
const cacheRetryMs = 60000;
let taskNumber = 0;
let activeTask;
let lastFailure;

function note(event, fields = {}, level = "info") {
  recordDiagnostic(`motion.${event}`, fields, level);
}

function failed(stage, cause, fields = {}) {
  lastFailure = { time: new Date().toISOString(), stage, ...fields, error: diagnosticError(cause) };
  note("failed", lastFailure, "warn");
}

function stderr(child) {
  if (!diagnosticsEnabled()) return undefined;
  try { return child?.errorOutput()?.slice(0, 2048); } catch { return undefined; }
}

export function motionArtworkStatus() {
  const now = Date.now();
  return {
    helper: helper ? (helper.started ? "ready" : "starting") : "stopped",
    helperRetryInMs: Math.max(0, blockedUntil - now), running,
    activeTask: activeTask ? { ...activeTask, elapsedMs: now - activeTask.startedAt } : null,
    queue: queue.map(({ albumId, storefront }) => ({ albumId, storefront })),
    cache: { trackedSongs: records.size, checkedAlbums: cached.size,
      readyAlbums: [...cached.values()].filter(state => state.path).length,
      pendingLookups: [...cached.values()].filter(state => state.pending).length },
    coolingAlbums: [...retryAfter.values()].filter(until => until > now).length,
    cooldowns: [...retryAfter].filter(([, until]) => until > now).slice(0, 20)
      .map(([key, until]) => {
        const entry = [...records.values()].find(item => item.key === key);
        return { albumId: entry?.albumId, storefront: entry?.storefront, retryInMs: until - now };
      }),
    lastFailure, diagnostics: diagnosticsStatus(),
    limits: { cacheWaitMs, cacheRetryMs, queue: 2, encodeMs: 45000 },
  };
}

function isReady(key) { return Boolean(cached.get(key)?.path); }

// Use the existing helper's presentation endpoint as a disk-cache lookup only.
// An empty URL prevents static downloads and per-song aliases on a cache miss.
// Share pending lookups and read each album once, even across concurrent lists.
async function findCached(entries, currentEpoch) {
  const pending = new Set();
  const missing = [];
  for (const entry of entries) {
    let state = cached.get(entry.key);
    if (state?.pending) pending.add(state.pending);
    else if (!state?.path && (!state || Date.now() >= state.checkAfter)) {
      state = { checkAfter: 0 };
      cached.set(entry.key, state);
      missing.push({ key: entry.key, state });
    }
  }
  if (missing.length) {
    const lookup = (async () => {
      const started = Date.now();
      try {
        const response = await call("present", {
          generation: host.crypto.md5(`cache:${currentEpoch}`),
          tracks: missing.map(({ key }) => ({ key, id: key, url: "" })),
        }, 3000);
        if (epoch !== currentEpoch) return;
        for (const { key, state } of missing) {
          const path = response.paths?.[key];
          if (response.ready?.includes(key) && typeof path === "string" && path) state.path = path;
        }
        note("cache_lookup", { albums: missing.length, hits: missing.filter(({ state }) => state.path).length, elapsedMs: Date.now() - started });
      } catch (cause) {
        failed("cache_lookup", cause, { albums: missing.length, elapsedMs: Date.now() - started });
        // A failed cache probe must never hold up a catalog response.
      } finally {
        for (const { state } of missing) {
          state.pending = undefined;
          state.checkAfter = Date.now() + cacheRetryMs;
        }
      }
    })();
    for (const { state } of missing) state.pending = lookup;
    pending.add(lookup);
  }
  await Promise.all([...pending]);
  while (cached.size > 3000) cached.delete(cached.keys().next().value);
}

function programs() {
  const x64 = host.arch === "amd64" || host.arch === "x64";
  if (host.platform === "windows" && x64) return ["bin/amhelper.exe", "bin/ffmpeg-motion.exe"];
  if (host.platform === "darwin" && host.arch === "arm64") return ["bin/amhelper", "bin/ffmpeg-motion"];
  if (host.platform === "linux" && x64) return ["bin/amhelper-linux-x64", "bin/ffmpeg-motion-linux-x64"];
  throw new Error("Unsupported motion artwork platform");
}

async function service() {
  if (Date.now() < blockedUntil) {
    note("helper_cooldown", { retryInMs: blockedUntil - Date.now() });
    throw new Error("Motion helper unavailable");
  }
  if (!helper) {
    const attempt = {};
    helper = attempt;
    attempt.ready = (async () => {
      let timer;
      const started = Date.now();
      try {
        note("helper_start", { platform: host.platform, arch: host.arch, timeoutMs: 4000 });
        const child = host.spawn(programs()[0], []);
        attempt.process = child;
        const stopped = child.wait().then(code => {
          if (helper === attempt) { helper = undefined; note("helper_exit", { exitCode: code, stderr: stderr(child) }, "warn"); }
          return null;
        }, () => null);
        child.write(JSON.stringify({ motion: `${host.dataDir}/motion-artwork` }) + "\n");
        const timeout = new Promise(resolve => { timer = setTimeout(() => resolve(null), 4000); });
        const line = await Promise.race([child.readLine(), stopped, timeout]);
        const hello = line ? JSON.parse(line) : null;
        if (helper !== attempt || !Number.isInteger(hello?.port) || hello.port < 1 || hello.port > 65535 ||
            !/^[0-9a-f]{32}$/.test(hello?.secret ?? "") || hello.mode !== "motion") {
          throw new Error("Invalid motion helper handshake");
        }
        attempt.started = true;
        note("helper_ready", { elapsedMs: Date.now() - started });
        return `http://127.0.0.1:${hello.port}/${hello.secret}`;
      } catch (cause) {
        failed("helper_start", cause, { elapsedMs: Date.now() - started, stderr: stderr(attempt.process), retryInMs: 60000 });
        attempt.process?.kill();
        if (helper === attempt) helper = undefined;
        blockedUntil = Date.now() + 60000;
        throw cause;
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }
    })();
    // spawn can fail before the first await and clear the shared helper. Return
    // this attempt's promise so the static fallback also consumes its rejection.
    return attempt.ready;
  }
  return helper.ready;
}

async function call(path, body, timeout = 30000) {
  const started = Date.now();
  const context = body.key === activeKey && activeTask
    ? { jobId: activeTask.jobId, albumId: activeTask.albumId, storefront: activeTask.storefront } : {};
  const base = await service();
  try {
    const response = await fetch(`${base}/${path}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) {
      // Existing helper messages are generic. Keep their actual text without
      // guessing which codec/playlist validation caused the rejection.
      let helperMessage;
      if (diagnosticsEnabled()) {
        try { helperMessage = (await response.text()).slice(0, 1024); } catch { /* diagnostic only */ }
      }
      note("helper_response", { ...context, endpoint: path, status: response.status, helperMessage, reason: "helper_rejected_unknown_detail", elapsedMs: Date.now() - started }, "warn");
      throw Object.assign(new Error("Motion artwork preparation failed"), { status: response.status });
    }
    const result = await response.json();
    note("helper_response", { ...context, endpoint: path, status: response.status, elapsedMs: Date.now() - started });
    return result;
  } catch (cause) {
    failed(`helper_${path}`, cause, { ...context, timeoutMs: timeout, elapsedMs: Date.now() - started });
    throw cause;
  }
}

function remember(track, next) {
  const linked = /^([a-z]{2}):(\d+)$/.exec(track.album?.id ?? "")
    || /music\.apple\.com\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)/i.exec(track.url ?? "");
  if (!linked || !/^\d+$/.test(track.id ?? "") || !/^https:\/\//.test(track.album?.imageUrl ?? "")) return null;
  const storefront = linked[1].toLowerCase() || catalogStorefront();
  const albumId = linked[2];
  const key = host.crypto.md5(`motion-v1:${storefront}:${albumId}:512:15:75`);
  const entry = { id: track.id, storefront, albumId, key, next };
  records.delete(track.id);
  records.set(track.id, entry);
  while (records.size > 3000) records.delete(records.keys().next().value);
  return entry;
}

function copyResult(value, tracks, depth = 0) {
  if (!value || typeof value !== "object" || depth > 24) return value;
  if (Array.isArray(value)) return value.map(item => copyResult(item, tracks, depth + 1));
  if (typeof value.id === "string" && value.album && typeof value.album === "object") {
    const track = { ...value, album: { ...value.album } };
    tracks.push(track);
    return track;
  }
  const result = {};
  for (const key of Object.keys(value)) result[key] = copyResult(value[key], tracks, depth + 1);
  return result;
}

// Publish only completed animations. Uncached tracks keep their CDN image;
// later metadata loads get a distinct .webp path without refreshing during play.
export async function withMotionArtwork(value) {
  const started = Date.now();
  const tracks = [];
  const result = copyResult(value, tracks);
  if (!tracks.length) { note("list", { tracks: 0, reason: "no_tracks" }); return value; }
  const batch = [];
  for (let i = 0; i < tracks.length; i++) {
    const entry = remember(tracks[i], tracks[i + 1]?.id);
    if (entry) batch.push({ track: tracks[i], entry });
  }
  if (!batch.length) { note("list", { tracks: tracks.length, eligible: 0, reason: "ineligible_metadata" }); return result; }
  const currentEpoch = epoch;
  const selected = batch.slice(0, 200);
  const albums = [...new Map(selected.map(({ entry }) => [entry.key, entry])).values()];
  const lookup = findCached(albums, currentEpoch);
  // Disk hits should be used before deciding what to convert. If the helper is
  // slow to start, let lookup/prefetch continue after the page has returned.
  void lookup.then(() => {
    if (epoch === currentEpoch && Date.now() >= blockedUntil) schedule(albums.slice(0, 2), false);
  });
  let timer;
  let budgetExpired = false;
  try {
    await Promise.race([lookup, new Promise(resolve => { timer = setTimeout(() => { budgetExpired = true; resolve(); }, cacheWaitMs); })]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
  if (epoch !== currentEpoch) return result;
  let hits = 0;
  for (const { track, entry } of selected) {
    const path = cached.get(entry.key)?.path;
    if (path) { track.album.imageUrl = path; hits++; }
  }
  note("list", { tracks: tracks.length, eligible: batch.length, skipped: tracks.length - batch.length,
    batchLimited: batch.length - selected.length, albums: albums.length, dynamicPaths: hits,
    staticImages: tracks.length - hits, budgetExpired, budgetMs: cacheWaitMs, elapsedMs: Date.now() - started,
    reason: hits === selected.length ? "cache_ready" : "static_fallback_pending_or_unavailable" });
  return result;
}

export function requestMotionArtwork(id) {
  const entry = records.get(id);
  if (!entry) { note("request_skipped", { reason: "track_not_registered" }); return; }
  note("requested", { albumId: entry.albumId, storefront: entry.storefront, source: "playback_or_preload" });
  const next = records.get(entry.next);
  // stream/lyrics may be called for either playback or the host's next-track
  // preload. The protocol exposes no queue or "isPreload" flag; this is best effort.
  schedule([entry, next].filter(Boolean));
}

function schedule(entries, urgent = true) {
  // Browsing another list must not displace a next-track request already queued
  // by playback. A metadata-only prediction is lower priority.
  const unique = new Map();
  const skipped = { active: 0, cached: 0, cooldown: 0, duplicate: 0 };
  for (const entry of urgent ? [...entries, ...queue] : [...queue, ...entries]) {
    if (entry.key === activeKey) skipped.active++;
    else if (isReady(entry.key)) skipped.cached++;
    else if ((retryAfter.get(entry.key) ?? 0) > Date.now()) {
      skipped.cooldown++;
      note("cooldown", { albumId: entry.albumId, storefront: entry.storefront, retryInMs: retryAfter.get(entry.key) - Date.now() });
    } else if (unique.has(entry.key)) skipped.duplicate++;
    if (entry.key !== activeKey && !isReady(entry.key) && (retryAfter.get(entry.key) ?? 0) <= Date.now()) unique.set(entry.key, entry);
  }
  queue = [...unique.values()].slice(0, 2);
  note("scheduled", { source: urgent ? "playback_or_preload" : "browse", queued: queue.length, capacitySkipped: Math.max(0, unique.size - 2), skipped });
  if (!running && queue.length) void drain();
}

async function drain() {
  running = true;
  const currentEpoch = epoch;
  try {
    while (queue.length && currentEpoch === epoch) {
      const entry = queue.shift();
      if (isReady(entry.key)) continue;
      activeKey = entry.key;
      const task = { jobId: `${currentEpoch}-${++taskNumber}`, albumId: entry.albumId, storefront: entry.storefront, stage: "cache", startedAt: Date.now() };
      activeTask = task;
      note("task_start", task);
      try {
        const available = await convert(entry, currentEpoch);
        if (currentEpoch === epoch && !available) {
          retryAfter.set(entry.key, Date.now() + 6 * 60 * 60 * 1000);
          note("resource_unavailable", { ...task, reason: "no_usable_square_video_in_metadata", retryInMs: 6 * 60 * 60 * 1000 });
        }
        note("task_end", { ...task, available, elapsedMs: Date.now() - task.startedAt, cancelled: currentEpoch !== epoch });
      } catch (cause) {
        failed(task.stage, cause, { ...task, elapsedMs: Date.now() - task.startedAt, cancelled: currentEpoch !== epoch, retryInMs: currentEpoch === epoch ? 30000 : 0 });
        if (currentEpoch === epoch) retryAfter.set(entry.key, Date.now() + 30000);
      } finally {
        if (currentEpoch === epoch) { activeKey = undefined; activeTask = undefined; }
        while (retryAfter.size > 3000) retryAfter.delete(retryAfter.keys().next().value);
      }
    }
  } finally {
    if (currentEpoch === epoch) running = false;
  }
}

async function convert(entry, currentEpoch) {
  let child;
  let timer;
  let prepared = false;
  const task = activeTask;
  const stage = name => { if (task) task.stage = name; note("stage", { jobId: task?.jobId, albumId: entry.albumId, storefront: entry.storefront, stage: name }); };
  try {
    await findCached([entry], currentEpoch);
    if (currentEpoch !== epoch || Date.now() < blockedUntil) throw new Error("Motion artwork unavailable");
    if (isReady(entry.key)) return true;
    stage("metadata");
    const metadataStart = Date.now();
    const album = await publicCatalog(`/v1/catalog/${entry.storefront}/albums/${entry.albumId}?extend=editorialVideo&platform=web`);
    const url = album?.data?.[0]?.attributes?.editorialVideo?.motionDetailSquare?.video;
    note("metadata", { jobId: task?.jobId, albumId: entry.albumId, storefront: entry.storefront, elapsedMs: Date.now() - metadataStart,
      squareVideoPresent: typeof url === "string", usableHttpsVideo: typeof url === "string" && url.startsWith("https://") });
    if (typeof url !== "string" || !url.startsWith("https://")) return false;
    if (currentEpoch !== epoch) throw new Error("Motion artwork reset");
    // H.264 ONLY is intentional: all three bundled FFmpeg builds omit HEVC to
    // reduce the plugin's installation/download size. The helper selects an
    // avc1/avc3 video rendition; HEVC-only resources fall back to static artwork.
    stage("prepare_input");
    const job = await call("input", { key: entry.key, url }, 30000);
    prepared = true;
    if (currentEpoch !== epoch) throw new Error("Motion artwork reset");
    stage("encode");
    const encodeStart = Date.now();
    child = host.spawn(programs()[1], [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-threads", "1",
      "-i", job.input, "-an", "-sn", "-dn",
      "-vf", "scale=512:512:force_original_aspect_ratio=decrease,fps=15",
      // Lower encoding effort preserves the quality setting while trading a
      // modestly larger cache file for much less CPU work. Reuse older caches.
      "-c:v", "libwebp_anim", "-quality", "75", "-compression_level", "2",
      "-loop", "0", "-f", "webp", job.output,
    ]);
    encoder = child;
    const timedOut = new Promise((_, reject) => {
      timer = setTimeout(() => { child.kill(); reject(new Error("Motion encoding timed out")); }, 45000);
    });
    let exitCode;
    try { exitCode = await Promise.race([child.wait(), timedOut]); }
    catch (cause) { note("encode", { jobId: task?.jobId, elapsedMs: Date.now() - encodeStart, timeoutMs: 45000, error: diagnosticError(cause), stderr: stderr(child) }, "warn"); throw cause; }
    note("encode", { jobId: task?.jobId, exitCode, elapsedMs: Date.now() - encodeStart, stderr: exitCode !== 0 ? stderr(child) : undefined });
    if (exitCode !== 0 || currentEpoch !== epoch) throw new Error("Motion encoding failed");
    stage("commit");
    await call("commit", { key: entry.key }, 6000);
    if (currentEpoch !== epoch) throw new Error("Motion artwork reset");
    cached.delete(entry.key);
    await findCached([entry], currentEpoch);
    note("cache_committed", { jobId: task?.jobId, albumId: entry.albumId, pathReady: isReady(entry.key) });
    return true;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (encoder === child) encoder = undefined;
    if (prepared && helper && currentEpoch === epoch) await call("discard", { key: entry.key }, 3000).catch(() => {});
  }
}

export function resetMotionArtwork() {
  note("reset", { cancelledTask: activeTask?.jobId, queued: queue.length });
  epoch++;
  queue = [];
  running = false;
  activeKey = undefined;
  activeTask = undefined;
  encoder?.kill();
  encoder = undefined;
  helper?.process?.kill();
  helper = undefined;
  blockedUntil = 0;
  records.clear();
  cached.clear();
  retryAfter.clear();
}
