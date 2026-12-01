import { personalClient, publicCatalog } from "./account.mjs";
import { catalogStorefront, parseMusicLink } from "./catalog.mjs";
import { diagnosticError, diagnosticsEnabled, diagnosticsStatus, recordDiagnostic } from "./diagnostics.mjs";

const records = new Map();
const cached = new Map();
const retryAfter = new Map();
// Public catalog identities only; never persist account or signed media data.
const mappings = new Map();
const mappingStorageKey = "appleMusicMotionAlbumsV1";
const mappingLifetimeMs = 7 * 24 * 60 * 60 * 1000;
let mappingsLoaded = false;
let mappingSaveTimer;
let cacheLookupTail = Promise.resolve();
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
    queue: queue.map(({ albumId, storefront }) => ({ albumId, storefront, stage: albumId ? "prepare" : "resolve_album" })),
    cache: { trackedSongs: records.size, checkedAlbums: cached.size,
      readyAlbums: [...cached.values()].filter(state => state.path).length,
      pendingLookups: [...cached.values()].filter(state => state.pending).length },
    mapping: { knownSongs: [...mappings.values()].filter(item => item.albumId && now - item.checkedAt < mappingLifetimeMs).length,
      coolingSongs: [...mappings.values()].filter(item => item.retryAt > now).length,
      unresolvedSongs: [...records.values()].filter(entry => !entry.albumId).length },
    coolingAlbums: [...retryAfter.values()].filter(until => until > now).length,
    cooldowns: [...retryAfter].filter(([, until]) => until > now).slice(0, 20)
      .map(([key, until]) => {
        const entry = [...records.values()].find(item => item.key === key);
        return { albumId: entry?.albumId, storefront: entry?.storefront, retryInMs: until - now };
      }),
    lastFailure, diagnostics: diagnosticsStatus(),
    limits: { cacheWaitMs, cacheRetryMs, cacheBatch: 200, cacheConcurrency: 1,
      queue: 2, encodeMs: 45000, persistedMappings: 500, mappingLifetimeMs },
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
    // Serialize disk probes across lists, and respect the helper's 200-item
    // limit without limiting which songs may receive an already-ready path.
    const lookup = cacheLookupTail.then(async () => {
      for (let offset = 0; offset < missing.length; offset += 200) {
        const batch = missing.slice(offset, offset + 200);
        const started = Date.now();
        try {
          if (epoch !== currentEpoch) return;
          const response = await call("present", {
            generation: host.crypto.md5(`cache:${currentEpoch}`),
            tracks: batch.map(({ key }) => ({ key, id: key, url: "" })),
          }, 3000);
          if (epoch !== currentEpoch) return;
          for (const { key, state } of batch) {
            const path = response.paths?.[key];
            if (response.ready?.includes(key) && typeof path === "string" && path) state.path = path;
          }
          note("cache_lookup", { albums: batch.length, hits: batch.filter(({ state }) => state.path).length, elapsedMs: Date.now() - started });
        } catch (cause) {
          failed("cache_lookup", cause, { albums: batch.length, elapsedMs: Date.now() - started });
          // A failed cache probe must never hold up a catalog response.
        } finally {
          for (const { state } of batch) {
            state.pending = undefined;
            state.checkAfter = Date.now() + cacheRetryMs;
          }
        }
      }
    });
    cacheLookupTail = lookup.catch(() => {});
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
        if (helper === attempt) {
          helper = undefined;
          blockedUntil = Date.now() + 60000;
        }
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

function defaultStorefront() {
  // An ID-only request has no source region. Prefer the account's region, then
  // the configured search region (whose documented default is US). Never probe
  // other regions after a miss.
  try {
    const region = personalClient().storefront;
    if (/^[a-z]{2}$/.test(region)) return region;
  } catch { /* Browsing the public catalog does not require an account. */ }
  return catalogStorefront();
}

function albumLink(value) {
  try {
    const url = new URL(value);
    if (url.origin !== "https://music.apple.com" || url.username || url.password) return null;
    return /^\/([a-z]{2})\/album\/(?:[^/]+\/)?(\d+)\/?$/i.exec(url.pathname);
  } catch { return null; }
}

function loadMappings() {
  if (mappingsLoaded) return;
  mappingsLoaded = true;
  try {
    const saved = host.storage.get(mappingStorageKey);
    if (!Array.isArray(saved)) return;
    for (const item of saved.slice(-500)) {
      if (!item || typeof item.id !== "string" || !/^\d+$/.test(item.id) || !/^[a-z]{2}$/.test(item.storefront) ||
          typeof item.albumId !== "string" || !/^\d+$/.test(item.albumId) || !Number.isFinite(item.checkedAt) ||
          item.checkedAt > Date.now() || Date.now() - item.checkedAt >= mappingLifetimeMs) continue;
      mappings.set(`${item.storefront}:${item.id}`, {
        id: item.id, storefront: item.storefront, albumId: item.albumId, checkedAt: item.checkedAt,
      });
    }
  } catch (cause) { failed("mapping_read", cause); }
}

function persistMappings() {
  mappingSaveTimer = undefined;
  try {
    host.storage.set(mappingStorageKey, [...mappings.values()]
      .filter(item => item.albumId && Date.now() - item.checkedAt < mappingLifetimeMs).slice(-500));
  } catch (cause) { failed("mapping_write", cause); }
}

function saveMapping(entry, albumId) {
  const key = `${entry.storefront}:${entry.id}`;
  const previous = mappings.get(key);
  // Coalesce list-sized writes and avoid rewriting unchanged mappings on every
  // metadata load. Expired identities are revalidated on demand.
  if (previous?.albumId === albumId && Date.now() - previous.checkedAt < 24 * 60 * 60 * 1000) return;
  mappings.delete(key);
  mappings.set(key, { id: entry.id, storefront: entry.storefront, albumId, checkedAt: Date.now() });
  while (mappings.size > 3000) mappings.delete(mappings.keys().next().value);
  if (mappingSaveTimer === undefined) mappingSaveTimer = setTimeout(persistMappings, 250);
}

function applyAlbum(entry, albumId) {
  entry.albumId = albumId;
  entry.key = host.crypto.md5(`motion-v1:${entry.storefront}:${albumId}:512:15:75`);
}

function mappingFor(entry) {
  const item = mappings.get(`${entry.storefront}:${entry.id}`);
  if (item?.albumId && Date.now() - item.checkedAt < mappingLifetimeMs) return item;
  return item?.retryAt > Date.now() ? item : null;
}

function remember(track, next, recovering = false) {
  if (!/^\d+$/.test(track.id ?? "")) return null;
  loadMappings();
  const linked = /^([a-z]{2}):(\d+)$/.exec(track.album?.id ?? "") || albumLink(track.url);
  const song = parseMusicLink(track.url);
  // Recovering an old queue may supply only an ID. A previously observed region
  // is more reliable than the account/search fallback, but never overrides a link.
  const known = recovering ? [...mappings.values()].reverse().find(item => item.id === track.id &&
    item.albumId && Date.now() - item.checkedAt < mappingLifetimeMs) : null;
  const storefront = linked?.[1]?.toLowerCase()
    || (song?.type === "song" && song.id === track.id ? song.storefront : null)
    || known?.storefront || defaultStorefront();
  // Keep task inputs independent of later list loads while a helper is using
  // them. Only this entry's own background resolution may update its album.
  const entry = { id: track.id, storefront, key: `song:${storefront}:${track.id}`, next };
  if (linked) { applyAlbum(entry, linked[2]); saveMapping(entry, linked[2]); }
  else {
    const mapping = mappingFor(entry);
    if (mapping?.albumId) applyAlbum(entry, mapping.albumId);
  }
  records.delete(track.id);
  records.set(track.id, entry);
  while (records.size > 3000) records.delete(records.keys().next().value);
  return entry;
}

async function resolveAlbum(entry, currentEpoch) {
  const mapping = mappingFor(entry);
  if (mapping?.albumId) { applyAlbum(entry, mapping.albumId); return true; }
  if (mapping?.retryAt > Date.now()) return false;
  const key = `${entry.storefront}:${entry.id}`;
  const started = Date.now();
  try {
    const result = await publicCatalog(`/v1/catalog/${entry.storefront}/songs/${entry.id}?include=albums`);
    if (currentEpoch !== epoch) return false;
    if (!Array.isArray(result?.data)) throw new Error("Invalid catalog song response");
    const song = result.data.find(item => item.id === entry.id && item.type === "songs");
    const album = song?.relationships?.albums?.data?.find(item => item.type === "albums" && /^\d+$/.test(item.id));
    const linked = albumLink(song?.attributes?.url);
    const albumId = album?.id || (linked?.[1]?.toLowerCase() === entry.storefront ? linked[2] : null);
    if (!albumId) {
      mappings.set(key, { retryAt: Date.now() + 6 * 60 * 60 * 1000 });
      note("mapping_unavailable", { storefront: entry.storefront, reason: "no_public_album", retryInMs: 6 * 60 * 60 * 1000 });
      return false;
    }
    applyAlbum(entry, albumId);
    saveMapping(entry, albumId);
    note("mapping_resolved", { albumId, storefront: entry.storefront, elapsedMs: Date.now() - started });
    return true;
  } catch (cause) {
    if (currentEpoch !== epoch) return false;
    const absent = cause.code === "unavailable";
    const retryInMs = absent ? 6 * 60 * 60 * 1000 : 30000;
    mappings.set(key, { retryAt: Date.now() + retryInMs });
    failed("resolve_album", cause, { storefront: entry.storefront, reason: absent ? "song_unavailable" : "lookup_failed", retryInMs });
    return false;
  } finally {
    while (mappings.size > 3000) mappings.delete(mappings.keys().next().value);
  }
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
  const albums = [...new Map(batch.filter(({ entry }) => entry.albumId).map(({ entry }) => [entry.key, entry])).values()];
  const lookup = findCached(albums, currentEpoch);
  // Disk hits should be used before deciding what to convert. If the helper is
  // slow to start, let lookup/prefetch continue after the page has returned.
  void lookup.then(() => {
    if (epoch === currentEpoch && Date.now() >= blockedUntil) schedule(batch.map(({ entry }) => entry), false);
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
  for (const { track, entry } of batch) {
    const path = cached.get(entry.key)?.path;
    if (path) { track.album.imageUrl = path; hits++; }
  }
  note("list", { tracks: tracks.length, eligible: batch.length, skipped: tracks.length - batch.length,
    unresolved: batch.filter(({ entry }) => !entry.albumId).length, albums: albums.length, dynamicPaths: hits,
    staticImages: tracks.length - hits, budgetExpired, budgetMs: cacheWaitMs, elapsedMs: Date.now() - started,
    reason: hits === batch.length ? "cache_ready" : "static_fallback_pending_or_unavailable" });
  return result;
}

export function requestMotionArtwork(id) {
  const registered = records.has(id);
  let entry = records.get(id) || remember({ id }, undefined, true);
  if (!entry) { note("request_skipped", { reason: "no_catalog_song_id" }); return; }
  if (entry.albumId && !mappingFor(entry)?.albumId) {
    // A long-lived plugin instance must also revalidate expired mappings, while
    // retaining the region observed when the song originally reached us.
    entry = { ...entry, albumId: undefined, key: `song:${entry.storefront}:${entry.id}` };
    records.set(id, entry);
  }
  note("requested", { albumId: entry.albumId, storefront: entry.storefront, registered, source: "playback_or_preload" });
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
    else if (retryTime(entry) > Date.now()) {
      skipped.cooldown++;
      note("cooldown", { albumId: entry.albumId, storefront: entry.storefront, retryInMs: retryTime(entry) - Date.now() });
    } else if (unique.has(entry.key)) skipped.duplicate++;
    if (entry.key !== activeKey && !isReady(entry.key) && retryTime(entry) <= Date.now() && !unique.has(entry.key)) unique.set(entry.key, entry);
  }
  queue = [...unique.values()].slice(0, 2);
  note("scheduled", { source: urgent ? "playback_or_preload" : "browse", queued: queue.length, capacitySkipped: Math.max(0, unique.size - 2), skipped });
  if (!running && queue.length) void drain();
}

function retryTime(entry) {
  return Math.max(retryAfter.get(entry.key) ?? 0, entry.albumId ? 0 : mappingFor(entry)?.retryAt ?? 0);
}

async function drain() {
  running = true;
  const currentEpoch = epoch;
  try {
    while (queue.length && currentEpoch === epoch) {
      const entry = queue.shift();
      if (isReady(entry.key) || retryTime(entry) > Date.now()) continue;
      activeKey = entry.key;
      const task = { jobId: `${currentEpoch}-${++taskNumber}`, albumId: entry.albumId, storefront: entry.storefront, stage: "cache", startedAt: Date.now() };
      activeTask = task;
      note("task_start", task);
      try {
        if (!entry.albumId) {
          task.stage = "resolve_album";
          if (!await resolveAlbum(entry, currentEpoch) || currentEpoch !== epoch) {
            note("task_end", { ...task, available: false, reason: "album_unresolved", cancelled: currentEpoch !== epoch });
            continue;
          }
          activeKey = entry.key;
          task.albumId = entry.albumId;
        }
        if (isReady(entry.key) || retryTime(entry) > Date.now()) continue;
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
    note("cache_committed", { jobId: task?.jobId, albumId: entry.albumId, pathReady: isReady(entry.key),
      delivery: "awaiting_metadata_reload" });
    if (!isReady(entry.key)) throw new Error("Committed motion cache is unavailable");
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
  cacheLookupTail = Promise.resolve();
  if (mappingSaveTimer !== undefined) { clearTimeout(mappingSaveTimer); persistMappings(); }
  mappings.clear();
  mappingsLoaded = false;
}
