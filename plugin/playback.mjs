import { error, playbackClient, onSessionReset, publicCatalog } from "./account.mjs";
import { resolveAAC, uploadLink } from "./mygo-playback.mjs";

import { isCatalogSong, isLibrarySong } from "./models.mjs";

const cacheKey = "appleMusicPlaybackCache";
const legacyKeys = ["mediaUserToken", "resolved", "devToken", "quality", "lossless", "wrapperAccount", "storefront"];
const cacheLimit = 3000;
let playback;

function clearLegacyStorage() {
  for (const key of legacyKeys) host.storage.remove(key);
}

export function resetPlayback() {
  const previous = playback;
  playback = undefined;
  if (previous?.persistTimer !== undefined) clearTimeout(previous.persistTimer);
  previous?.helper?.process?.kill();
  host.storage.remove(cacheKey);
  clearLegacyStorage();
}

onSessionReset(resetPlayback);

function helperProgram() {
  const x64 = host.arch === "amd64" || host.arch === "x64";
  if (host.platform === "windows" && x64) return "bin/amhelper.exe";
  if (host.platform === "darwin" && host.arch === "arm64") return "bin/amhelper";
  if (host.platform === "linux" && x64) return "bin/amhelper-linux-x64";
  throw error("unsupported", "Apple Music playback supports Windows x64, macOS Apple Silicon, and Linux x64 in this plugin.");
}

function checkAccount(state) {
  if (playback !== state) throw error("signIn", "The Apple Music account changed.");
  state.account.check();
}

async function startHelper(state, attempt, command) {
  let timer;
  try {
    let child;
    try {
      child = host.spawn(command, []);
    } catch (cause) {
      // The host reports non-executable files the same way as missing files.
      if (command === "bin/amhelper.exe" || !host.dir?.startsWith("/") ||
          cause?.message !== `spawn: ${command} was not found`) {
        throw cause;
      }
      const repair = host.spawn("/bin/chmod", ["u+x", `${host.dir}/${command}`]);
      attempt.process = repair;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 3000); });
      const exitCode = await Promise.race([repair.wait(), timeout]);
      clearTimeout(timer);
      checkAccount(state);
      if (exitCode !== 0) throw new Error("Could not restore playback helper permission");
      attempt.process = undefined;
      child = host.spawn(command, []);
    }
    attempt.process = child;
    const onExit = () => {
      if (state.helper === attempt) state.helper = undefined;
      return null;
    };
    const stopped = child.wait().then(onExit, onExit);
    const uploads = `${host.dataDir}/uploads-${host.crypto.md5(state.account.id)}`;
    child.write(JSON.stringify({ uploads }) + "\n");
    const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(null), 5000); });
    const line = await Promise.race([child.readLine(), stopped, timeout]);
    checkAccount(state);
    const hello = line ? JSON.parse(line) : null;
    if (state.helper !== attempt || !Number.isInteger(hello?.port) || hello.port < 1 ||
        hello.port > 65535 || typeof hello.secret !== "string" || !/^[0-9a-f]{32}$/.test(hello.secret)) {
      throw new Error("Invalid playback helper handshake");
    }
    return `http://127.0.0.1:${hello.port}/${hello.secret}`;
  } catch (cause) {
    if (state.helper === attempt) {
      state.helper = undefined;
      attempt.process?.kill();
    }
    checkAccount(state);
    if (/allow/i.test(cause?.message ?? "")) {
      throw error("setup", "Allow Apple Music to start programs in its settings, to play songs");
    }
    throw error("setup", "The Apple Music playback helper could not start. Check the plugin's permission to run programs and the helper's executable permission on macOS or Linux.");
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function helperAttempt(state, command) {
  checkAccount(state);
  if (!state.helper) {
    const helper = {};
    state.helper = helper;
    helper.ready = startHelper(state, helper, command);
    return helper;
  }
  return state.helper;
}

async function register(state, command, path, payload) {
  for (let attempt = 0; ; attempt++) {
    const helper = helperAttempt(state, command);
    const base = await helper.ready;
    checkAccount(state);
    try {
      const response = await fetch(`${base}/${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(path.startsWith("upload/") ? 35000 : 15000),
      });
      const body = (await response.json().catch(() => null)) ?? {};
      checkAccount(state);
      if (state.helper !== helper) throw new Error("Playback helper exited");
      if (!response.ok) {
        throw Object.assign(error("failed", "The Apple Music playback helper could not prepare this song."), {
          stale: body?.code === "media",
        });
      }
      return { url: `${base}/${path}.m4a`, body };
    } catch (cause) {
      checkAccount(state);
      if (state.helper !== helper && attempt === 0) continue;
      if (cause?.stale === true) throw cause;
      throw error("failed", "The Apple Music playback helper could not prepare this song.");
    }
  }
}

function remember(state, id, song) {
  const { songs } = state;
  songs.delete(id);
  songs.set(id, song);
  if (songs.size > cacheLimit) songs.delete(songs.keys().next().value);
  schedulePersistence(state);
}

function schedulePersistence(state) {
  if (state.persistTimer !== undefined) return;
  state.persistTimer = setTimeout(() => {
    state.persistTimer = undefined;
    if (playback !== state) return;
    try {
      state.account.check();
      host.storage.set(cacheKey, { accountId: state.account.id, songs: [...state.songs] });
    } catch {
      // Keep the in-memory cache if the host cannot persist it.
    }
  }, 1000);
}

function streamGain(loudness) {
  const lkfs = loudness?.lkfs;
  if (!Number.isFinite(lkfs) || lkfs === 0) return {};
  // YesPlayMusic uses the fallback gain directly. Target Apple Sound Check's -16 LKFS.
  const gain = Math.round((-16 - lkfs) * 100) / 100;
  if (!gain) return {};
  const peak = loudness?.peak;
  return gain > 0 && Number.isFinite(peak) && peak > 0 ? { gain, peak } : { gain };
}

async function resolveCatalogSong(state, id) {
  const { request, storefront } = state.account;
  const check = () => checkAccount(state);
  try {
    return await resolveAAC(id, request, check);
  } catch (cause) {
    if (!cause?.tryEquivalent || !/^[a-z]{2}$/.test(storefront)) throw cause;
    check();
    const result = await publicCatalog(`/v1/catalog/${storefront}/songs?filter%5Bequivalents%5D=${id}`)
      .catch((err) => {
        if (err.code !== "unavailable") throw err;
        return null;
      });
    check();
    const candidates = result?.meta?.filters?.equivalents?.[id];
    const replacement = Array.isArray(candidates)
      ? candidates.find((song) => song?.type === "songs" && isCatalogSong(song.id) && song.id !== id)
      : null;
    if (!replacement) throw cause;
    return resolveAAC(replacement.id, request, check);
  }
}

async function play(state, command, id) {
  const result = { type: "m4a", quality: "high", bitRate: 256000 };
  if (isLibrarySong(id)) {
    const [link] = await Promise.all([
      uploadLink(id, state.account.request),
      helperAttempt(state, command).ready,
    ]);
    const { url, body } = await register(state, command, `upload/${id}`, { url: link });
    return { url, type: result.type, ...(Number.isSafeInteger(body.size) && body.size > 0 ? { size: body.size } : {}) };
  }

  const path = `aac/${id}`;
  let song = state.songs.get(id);
  if (song) {
    try {
      const { url, body } = await register(state, command, path, song);
      return { ...result, url, ...streamGain(body.loudness) };
    } catch (cause) {
      if (!cause?.stale) throw cause;
      state.songs.delete(id);
      schedulePersistence(state);
    }
  }
  [song] = await Promise.all([
    resolveCatalogSong(state, id),
    helperAttempt(state, command).ready,
  ]);
  const { url, body } = await register(state, command, path, song);
  checkAccount(state);
  remember(state, id, song);
  return { ...result, url, ...streamGain(body.loudness) };
}

export async function stream({ id }) {
  if (!isCatalogSong(id) && !isLibrarySong(id)) {
    throw error("unavailable", "Apple Music won't play this song");
  }
  const account = playbackClient();
  const command = helperProgram();
  if (playback && playback.account.id !== account.id) resetPlayback();
  if (!playback) {
    clearLegacyStorage();
    const persisted = host.storage.get(cacheKey);
    const entries = persisted?.accountId === account.id && Array.isArray(persisted.songs) ? persisted.songs : [];
    playback = { account, songs: new Map(entries), pending: new Map() };
  }
  const state = playback;
  let job = state.pending.get(id);
  if (!job) {
    job = play(state, command, id);
    state.pending.set(id, job);
    const done = () => state.pending.delete(id);
    void job.then(done, done);
  }
  try {
    return await job;
  } finally {
    checkAccount(state);
  }
}
