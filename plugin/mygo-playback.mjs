// ../../../../private/tmp/mygo-apple-reference/src/util.ts
function fail(code, message) {
  const e = new Error(message || code);
  e.code = code;
  return e;
}
var codeOf = (e) => e?.code;
var t = (text) => host.t(text);
var sleep = (ms) => new Promise((resolve2) => setTimeout(resolve2, ms));
var isCatalogID = (id) => /^\d+$/.test(id);
var isLibrarySong = (id) => /^i\.[\w-]+$/.test(id);

// ../../../../private/tmp/mygo-apple-reference/src/amhelper.ts
var settings = () => ({
  wrapper: host.setting("wrapper").trim(),
  token: host.setting("wrapperKey").trim()
});
var hasWrapper = () => !!settings().wrapper;
var program = () => host.platform === "windows" ? "bin/amhelper.exe" : "bin/amhelper";
var helper = null;
var helperConfig = "";
var missing = false;
var helperMissing = () => missing;
async function helperBase() {
  return (await running()).base;
}
function running() {
  const config = JSON.stringify({
    ...settings(),
    cache: `${host.dataDir}/lossless`,
    covers: host.dataDir,
    uploads: `${host.dataDir}/uploads`
  });
  if (helper && helperConfig !== config) {
    void helper.then((h) => h.proc.kill()).catch(() => {
    });
    helper = null;
  }
  if (!helper) {
    helperConfig = config;
    const started = start(config);
    helper = started;
    started.catch(() => {
      if (helper === started) helper = null;
    });
  }
  return helper;
}
async function start(config) {
  let proc;
  try {
    proc = host.spawn(program(), []);
  } catch (e) {
    if (/allow/i.test(e.message)) {
      throw fail("setup", t("Allow Apple Music to start programs in its settings, to play songs"));
    }
    missing = true;
    throw e;
  }
  proc.write(config + "\n");
  const hello = await Promise.race([proc.readLine(), new Promise((r) => setTimeout(() => r(null), 5e3))]);
  if (!hello) {
    proc.kill();
    throw new Error(`amhelper: ${proc.errorOutput().trim().split("\n").pop() ?? "didn't start"}`);
  }
  const { port, secret } = JSON.parse(hello);
  const self = { proc, base: `http://127.0.0.1:${port}/${secret}` };
  void proc.wait().then(() => {
    void helper?.then((h) => {
      if (h === self) helper = null;
    });
  });
  return self;
}

// ../../../../private/tmp/mygo-apple-reference/src/constants.ts
var UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
var WEB = "https://music.apple.com";
var AMP = "https://amp-api.music.apple.com";
var PLAYBACK = "https://play.music.apple.com/WebObjects/MZPlay.woa/wa/webPlayback";
var LICENSE = "https://play.itunes.apple.com/WebObjects/MZPlay.woa/wa/acquireWebPlaybackLicense";
var WIDEVINE_SYSTEM = "edef8ba9-79d6-4ace-a3c8-27dcd51d21ed";

// ../../../../private/tmp/mygo-apple-reference/src/session.ts
var devToken = null;
function jwtExpiry(jwt) {
  try {
    const part = jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    return JSON.parse(atob(part + "=".repeat((4 - part.length % 4) % 4))).exp * 1e3;
  } catch {
    return 0;
  }
}
async function developerToken(fresh = false) {
  if (!fresh) {
    devToken ??= host.storage.get("devToken") ?? null;
    if (devToken && jwtExpiry(devToken) > Date.now() + 3600 * 1e3) return devToken;
  }
  const page = await (await fetch(WEB, { headers: { "User-Agent": UA } })).text();
  const scripts = [...new Set(page.match(/\/assets\/index[~-][^"'\s]+\.js/g) ?? [])];
  for (const path2 of scripts) {
    const js = await (await fetch(WEB + path2, { headers: { "User-Agent": UA } })).text();
    const found = js.match(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/);
    if (found) {
      devToken = found[0];
      host.storage.set("devToken", devToken);
      return devToken;
    }
  }
  throw new Error(t("Couldn't read the Apple Music web player's token"));
}
function userToken() {
  return host.storage.get("mediaUserToken") ?? "";
}
var signedIn = () => !!userToken();
function needAccount() {
  if (!signedIn()) throw fail("signIn");
}

// ../../../../private/tmp/mygo-apple-reference/src/wrapperaccount.ts
var wrapperAccount = () => host.setting("wrapperAccount").trim();
var wrapperAndAccount = () => `${host.setting("wrapper").trim()}
${wrapperAccount()}`;
var SOONEST = 60 * 1e3;
var LATEST = 60 * 60 * 1e3;
var RETRY = 5 * 60 * 1e3;
function askAt(nextRefresh) {
  const wait = nextRefresh * 1e3 + 5e3 - Date.now();
  return Date.now() + Math.min(LATEST, Math.max(SOONEST, wait || LATEST));
}
async function askWrapper() {
  if (!hasWrapper()) {
    throw fail("setup", t("Set the Wrapper Address too, to sign in with an account the wrapper holds"));
  }
  const of = wrapperAndAccount();
  let base;
  try {
    base = await helperBase();
  } catch (e) {
    if (helperMissing()) {
      throw fail(
        "unsupported",
        t("Signing in with the wrapper needs amhelper, which the plugin for this platform lacks")
      );
    }
    throw e;
  }
  const res = await fetch(`${base}/token?account=${encodeURIComponent(wrapperAccount())}`);
  const body = await res.json();
  if (res.status === 404 && body.code === "account") {
    throw Object.assign(fail("setup", `${t("Check the Wrapper Account in the settings")} (${body.message})`), {
      notHeld: true
    });
  }
  if (!res.ok || !body.token) throw new Error(`amhelper: ${body.message ?? res.status}`);
  return { of, token: body.token, next: askAt(body.next ?? 0) };
}
var kept = () => host.storage.get("wrapperAccount") ?? null;
function inUse() {
  const k = kept();
  return k && k.token === host.storage.get("mediaUserToken") ? k : null;
}
var renewing = null;
function renew() {
  renewing ??= (async () => {
    const was = inUse();
    if (!was || was.of !== wrapperAndAccount()) return null;
    try {
      const got = await askWrapper();
      if (inUse()?.token !== was.token) return null;
      host.storage.set("wrapperAccount", got);
      host.storage.set("mediaUserToken", got.token);
      return got.token;
    } catch (e) {
      if (inUse()?.token === was.token) host.storage.set("wrapperAccount", { ...was, next: Date.now() + RETRY });
      throw e;
    }
  })().finally(() => {
    renewing = null;
  });
  return renewing;
}
function renewIfDue() {
  const k = inUse();
  if (k && Date.now() >= k.next && !renewing) renew().catch(() => {
  });
}
async function renewRefused(refused) {
  if (inUse()?.token !== refused) return false;
  const got = await renew().catch(() => null);
  return !!got && got !== refused;
}

// ../../../../private/tmp/mygo-apple-reference/src/api.ts
function query(params) {
  const parts = [];
  for (const [k, v] of Object.entries(params ?? {})) {
    if (v === void 0 || v === null || v === "") continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(v)}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}
var signInAgain = () => inUse() ? fail("setup", t("Apple Music didn't accept the token of the wrapper's account. Log it in to the wrapper again.")) : fail("signIn", t("Apple Music didn't accept the sign-in. Sign in again."));
async function request(url, { method = "GET", body, user = true, userHeader = "media-user-token" } = {}) {
  if (user) renewIfDue();
  let renewed = false;
  let freshDev = false;
  for (let attempt = 0; ; attempt++) {
    const headers = {
      Authorization: `Bearer ${await developerToken(freshDev)}`,
      Origin: WEB,
      Referer: `${WEB}/`,
      "User-Agent": UA,
      Accept: "application/json"
    };
    const mine = user ? userToken() : "";
    if (mine) headers[userHeader] = mine;
    if (body !== void 0) headers["Content-Type"] = "application/json";
    const res = await fetch(url, { method, headers, body: body === void 0 ? void 0 : JSON.stringify(body) });
    if (res.status === 401 && attempt === 0) {
      freshDev = true;
      continue;
    }
    freshDev = false;
    if (res.status === 204 || res.status === 202) return null;
    const text = await res.text();
    if (res.status === 401 || res.status === 403) {
      if (mine && !renewed && await renewRefused(mine)) {
        renewed = true;
        continue;
      }
      if (mine) throw signInAgain();
      throw new Error(`Apple Music: HTTP ${res.status}`);
    }
    if (res.status === 404) throw fail("unavailable", t("Apple Music doesn't have this"));
    if (res.status >= 400) {
      let why = "";
      try {
        const err = JSON.parse(text).errors?.[0];
        why = err?.detail || err?.title || "";
      } catch {
      }
      throw new Error(`Apple Music: HTTP ${res.status}${why ? ` ${why}` : ""}`);
    }
    return text ? JSON.parse(text) : null;
  }
}
var api = (path2, params, options) => request(AMP + path2 + query(params), options);
async function catalog(path2, params, options) {
  return api(
    `/v1/catalog/${await storefront()}${path2}`,
    { "extend[songs]": "extendedAssetUrls", ...params },
    options
  );
}
function first(body) {
  const item = body?.data?.[0];
  if (!item) throw fail("unavailable", t("Apple Music doesn't have this"));
  return item;
}
async function storefront() {
  if (!signedIn()) return "us";
  let sf = host.storage.get("storefront");
  if (sf) return sf;
  sf = (await api("/v1/me/storefront"))?.data?.[0]?.id;
  if (!sf) throw signInAgain();
  host.storage.set("storefront", sf);
  return sf;
}

// ../../../../private/tmp/mygo-apple-reference/src/ffmpeg.ts
var path = null;
function installFFmpeg() {
  switch (host.platform) {
    case "darwin":
      return t(
        "Apple Music plays through ffmpeg, which isn't installed. Install it with Homebrew (brew install ffmpeg), then play again."
      );
    case "windows":
      return t(
        "Apple Music plays through ffmpeg, which isn't installed. Install it (in a terminal: winget install Gyan.FFmpeg), then restart MyGo Music."
      );
    default:
      return t(
        "Apple Music plays through ffmpeg, which isn't installed. Install it with your package manager (such as sudo pacman -S ffmpeg or sudo apt install ffmpeg), then play again."
      );
  }
}
async function ffmpeg() {
  if (path) return path;
  let broken = null;
  for (const candidate of ["ffmpeg", "/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"]) {
    let proc;
    try {
      proc = host.spawn(candidate, ["-version"]);
    } catch (e) {
      if (/allow/i.test(e.message)) {
        throw fail("setup", t("Allow Apple Music to start programs in its settings, for ffmpeg"));
      }
      continue;
    }
    proc.closeStdin();
    while (await proc.readLine() !== null) {
    }
    if (await proc.wait() === 0) return path = candidate;
    broken ??= proc.errorOutput().trim().split("\n").pop() ?? "";
  }
  if (broken !== null) throw new Error(`${t("ffmpeg is installed but won't start. Reinstall it.")} (${broken})`);
  throw fail("unavailable", installFFmpeg());
}

// ../../../../private/tmp/mygo-apple-reference/src/soundcheck.ts
var TARGET_LKFS = -16;
var PREAMP = 4;
function soundCheck(l) {
  if (!l?.lkfs) return {};
  const lift = TARGET_LKFS - l.lkfs;
  const gain = Math.round((lift - PREAMP) * 100) / 100 || -0.01;
  if (lift <= 0 || !l.peak) return { gain };
  return { gain, peak: Math.min(l.peak, 1) };
}

// ../../../../private/tmp/mygo-apple-reference/src/lossless.ts
var audio = /* @__PURE__ */ new Map();
var AUDIO_MOST = 5e3;
function noteAudio(id, a) {
  if (!a.audioTraits) return;
  audio.delete(id);
  audio.set(id, {
    lossless: a.audioTraits.includes("lossless"),
    hiRes: a.audioTraits.includes("hi-res-lossless"),
    master: a.extendedAssetUrls?.enhancedHls
  });
  if (audio.size > AUDIO_MOST) audio.delete(audio.keys().next().value);
}
async function audioOf(id) {
  if (!audio.has(id)) {
    const song = first(await catalog(`/songs/${id}`, { "fields[songs]": "audioTraits,extendedAssetUrls" }));
    if (song?.attributes) noteAudio(id, song.attributes);
  }
  return audio.get(id) ?? null;
}
var losslessOnly = () => /^lossless$/i.test(host.setting("losslessQuality").trim());
function playlistQuery(a) {
  const only = losslessOnly();
  return query({
    master: a?.master,
    // The wrapper's own playlist is only for the rates the catalog's may leave out, all above 48 kHz.
    device: a?.master && a.hiRes && !only ? 1 : void 0,
    maxRate: only ? 48e3 : void 0,
    maxBits: only ? 24 : void 0
  });
}
var levelOf = (q) => /[?&]maxRate=/.test(q.query);
var known = /* @__PURE__ */ new Map();
var KNOWN_DAYS = 7;
var kept2 = null;
var saving = null;
function loadKnown() {
  if (kept2) return;
  kept2 = {};
  const now = Date.now();
  const stored = host.storage.get("lossless") ?? {};
  for (const [id, k] of Object.entries(stored)) {
    if (now - k.at < KNOWN_DAYS * 864e5) {
      kept2[id] = k;
      known.set(id, k.q);
    }
  }
}
function saveKnown() {
  if (saving) return;
  saving = setTimeout(() => {
    saving = null;
    host.storage.set("lossless", kept2);
  }, 3e3);
}
var preparing = /* @__PURE__ */ new Map();
var KNOWN_MOST = 2e3;
function prepare(id, ahead = false) {
  loadKnown();
  const was = known.get(id);
  if (known.has(id) && (was === null || was?.loudness && levelOf(was) === losslessOnly()))
    return Promise.resolve(was ?? null);
  const current = preparing.get(id);
  if (current && (ahead || !current.ahead)) return current.job;
  const job = (async () => {
    const [base, a] = await Promise.all([helperBase(), audioOf(id).catch(() => null)]);
    if (a && !a.lossless) {
      remember(id, null);
      return null;
    }
    const q = playlistQuery(a);
    const res = await fetch(`${base}/prepare/${id}${q}${ahead ? (q ? "&" : "?") + "ahead=1" : ""}`);
    const body = await res.json();
    if (res.status === 404 && body.code === "noALAC") {
      remember(id, null);
      return null;
    }
    if (!res.ok) throw new Error(`amhelper: ${body.message ?? res.status}`);
    const found = {
      sampleRate: body.sampleRate,
      bitDepth: body.bitDepth,
      bandwidth: body.bandwidth,
      query: q,
      // A file whose header didn't come plays unevened, and is asked about again next time.
      loudness: body.loudness
    };
    remember(id, found);
    return found;
  })();
  const entry = { job, ahead };
  preparing.set(id, entry);
  job.finally(() => {
    if (preparing.get(id) === entry) preparing.delete(id);
  }).catch(() => {
  });
  return job;
}
function remember(id, q) {
  loadKnown();
  known.delete(id);
  known.set(id, q);
  kept2[id] = { q, at: Date.now() };
  if (known.size > KNOWN_MOST) {
    const oldest = known.keys().next().value;
    known.delete(oldest);
    delete kept2[oldest];
  }
  saveKnown();
}
var WAKE_EVERY = 60 * 1e3;
async function losslessStream(id) {
  if (!hasWrapper() || helperMissing()) return null;
  let q;
  try {
    q = await prepare(id);
  } catch (e) {
    if (e.code === "setup") throw e;
    console.log(`Apple Music: playing ${id} as AAC: ${e.message}`);
    return null;
  }
  if (!q) return null;
  const base = await helperBase();
  return {
    url: `${base}/song/${id}.m4a${q.query}`,
    type: "m4a",
    quality: "lossless",
    bitRate: q.bandwidth,
    ...soundCheck(q.loudness)
  };
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/bytes.ts
var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function b64decode(s) {
  s = s.replace(/[\s=]/g, "").replace(/-/g, "+").replace(/_/g, "/");
  const out = new Uint8Array(Math.floor(s.length * 3 / 4));
  let bits = 0;
  let value = 0;
  let n = 0;
  for (const c of s) {
    value = value << 6 | B64.indexOf(c);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[n++] = value >> bits & 255;
    }
  }
  return out.subarray(0, n);
}
function b64encode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : void 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : void 0;
    out += B64[a >> 2] + B64[(a & 3) << 4 | (b ?? 0) >> 4];
    out += b === void 0 ? "=" : B64[(b & 15) << 2 | (c ?? 0) >> 6];
    out += c === void 0 ? "=" : B64[c & 63];
  }
  return out;
}
var hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
var equal = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
function concat(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
var utf8 = (s) => new TextEncoder().encode(s);
function randomBytes(n) {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  return out;
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/aes.ts
var SBOX = new Uint8Array(256);
var INV_SBOX = new Uint8Array(256);
{
  let p = 1;
  let q = 1;
  do {
    p = p ^ p << 1 & 255 ^ (p & 128 ? 27 : 0);
    q ^= q << 1;
    q ^= q << 2;
    q ^= q << 4;
    q &= 255;
    if (q & 128) q ^= 9;
    const x = q ^ (q << 1 | q >> 7) ^ (q << 2 | q >> 6) ^ (q << 3 | q >> 5) ^ (q << 4 | q >> 4);
    SBOX[p] = (x ^ 99) & 255;
  } while (p !== 1);
  SBOX[0] = 99;
  for (let i = 0; i < 256; i++) INV_SBOX[SBOX[i]] = i;
}
var xtime = (b) => (b << 1 ^ (b & 128 ? 27 : 0)) & 255;
function gmul(a, b) {
  let r = 0;
  while (b) {
    if (b & 1) r ^= a;
    a = xtime(a);
    b >>= 1;
  }
  return r;
}
function expandKey(key) {
  const w = new Uint8Array(176);
  w.set(key);
  let rcon = 1;
  for (let i = 16; i < 176; i += 4) {
    let t0 = w[i - 4];
    let t1 = w[i - 3];
    let t2 = w[i - 2];
    let t3 = w[i - 1];
    if (i % 16 === 0) {
      [t0, t1, t2, t3] = [SBOX[t1] ^ rcon, SBOX[t2], SBOX[t3], SBOX[t0]];
      rcon = xtime(rcon);
    }
    w[i] = w[i - 16] ^ t0;
    w[i + 1] = w[i - 15] ^ t1;
    w[i + 2] = w[i - 14] ^ t2;
    w[i + 3] = w[i - 13] ^ t3;
  }
  return w;
}
function encryptBlock(w, input) {
  const s = Uint8Array.from(input);
  for (let i = 0; i < 16; i++) s[i] ^= w[i];
  for (let round = 1; round <= 10; round++) {
    for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]];
    [s[1], s[5], s[9], s[13]] = [s[5], s[9], s[13], s[1]];
    [s[2], s[10]] = [s[10], s[2]];
    [s[6], s[14]] = [s[14], s[6]];
    [s[3], s[7], s[11], s[15]] = [s[15], s[3], s[7], s[11]];
    if (round < 10) {
      for (let c = 0; c < 16; c += 4) {
        const [a0, a1, a2, a3] = [s[c], s[c + 1], s[c + 2], s[c + 3]];
        const all = a0 ^ a1 ^ a2 ^ a3;
        s[c] ^= all ^ xtime(a0 ^ a1);
        s[c + 1] ^= all ^ xtime(a1 ^ a2);
        s[c + 2] ^= all ^ xtime(a2 ^ a3);
        s[c + 3] ^= all ^ xtime(a3 ^ a0);
      }
    }
    for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
  }
  return s;
}
function decryptBlock(w, input) {
  const s = Uint8Array.from(input);
  for (let i = 0; i < 16; i++) s[i] ^= w[160 + i];
  for (let round = 9; round >= 0; round--) {
    [s[1], s[5], s[9], s[13]] = [s[13], s[1], s[5], s[9]];
    [s[2], s[10]] = [s[10], s[2]];
    [s[6], s[14]] = [s[14], s[6]];
    [s[3], s[7], s[11], s[15]] = [s[7], s[11], s[15], s[3]];
    for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]];
    for (let i = 0; i < 16; i++) s[i] ^= w[round * 16 + i];
    if (round > 0) {
      for (let c = 0; c < 16; c += 4) {
        const [a0, a1, a2, a3] = [s[c], s[c + 1], s[c + 2], s[c + 3]];
        s[c] = gmul(a0, 14) ^ gmul(a1, 11) ^ gmul(a2, 13) ^ gmul(a3, 9);
        s[c + 1] = gmul(a0, 9) ^ gmul(a1, 14) ^ gmul(a2, 11) ^ gmul(a3, 13);
        s[c + 2] = gmul(a0, 13) ^ gmul(a1, 9) ^ gmul(a2, 14) ^ gmul(a3, 11);
        s[c + 3] = gmul(a0, 11) ^ gmul(a1, 13) ^ gmul(a2, 9) ^ gmul(a3, 14);
      }
    }
  }
  return s;
}
function aesCbcDecrypt(key, iv, data) {
  const w = expandKey(key);
  const out = new Uint8Array(data.length);
  let prev = iv;
  for (let i = 0; i < data.length; i += 16) {
    const block = data.subarray(i, i + 16);
    const plain = decryptBlock(w, block);
    for (let j = 0; j < 16; j++) out[i + j] = plain[j] ^ prev[j];
    prev = block;
  }
  const pad = out[out.length - 1];
  return pad > 0 && pad <= 16 ? out.subarray(0, out.length - pad) : out;
}
function aesCmac(key, message) {
  const w = expandKey(key);
  const shift = (b) => {
    const out = new Uint8Array(16);
    for (let i = 0; i < 16; i++) out[i] = (b[i] << 1 | (i < 15 ? b[i + 1] >> 7 : 0)) & 255;
    if (b[0] & 128) out[15] ^= 135;
    return out;
  };
  const k1 = shift(encryptBlock(w, new Uint8Array(16)));
  const k2 = shift(k1);
  const n = Math.max(1, Math.ceil(message.length / 16));
  const complete = message.length > 0 && message.length % 16 === 0;
  const last = new Uint8Array(16);
  last.set(message.subarray((n - 1) * 16));
  if (complete) {
    for (let i = 0; i < 16; i++) last[i] ^= k1[i];
  } else {
    last[message.length - (n - 1) * 16] = 128;
    for (let i = 0; i < 16; i++) last[i] ^= k2[i];
  }
  let x = new Uint8Array(16);
  for (let b = 0; b < n - 1; b++) {
    for (let i = 0; i < 16; i++) x[i] ^= message[b * 16 + i];
    x = encryptBlock(w, x);
  }
  for (let i = 0; i < 16; i++) x[i] ^= last[i];
  return encryptBlock(w, x);
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/sha1.ts
function sha1(bytes) {
  const ml = bytes.length;
  const padded = new Uint8Array(ml + 9 + 63 >> 6 << 6);
  padded.set(bytes);
  padded[ml] = 128;
  const bits = ml * 8;
  const dv = new DataView(padded.buffer);
  dv.setUint32(padded.length - 8, Math.floor(bits / 4294967296));
  dv.setUint32(padded.length - 4, bits >>> 0);
  let h0 = 1732584193;
  let h1 = 4023233417;
  let h2 = 2562383102;
  let h3 = 271733878;
  let h4 = 3285377520;
  const w = new Uint32Array(80);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16];
      w[i] = x << 1 | x >>> 31;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let i = 0; i < 80; i++) {
      let f;
      let k;
      if (i < 20) {
        f = b & c | ~b & d;
        k = 1518500249;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 1859775393;
      } else if (i < 60) {
        f = b & c | b & d | c & d;
        k = 2400959708;
      } else {
        f = b ^ c ^ d;
        k = 3395469782;
      }
      const temp = (a << 5 | a >>> 27) + f + e + k + w[i] >>> 0;
      e = d;
      d = c;
      c = (b << 30 | b >>> 2) >>> 0;
      b = a;
      a = temp;
    }
    h0 = h0 + a >>> 0;
    h1 = h1 + b >>> 0;
    h2 = h2 + c >>> 0;
    h3 = h3 + d >>> 0;
    h4 = h4 + e >>> 0;
  }
  const out = new Uint8Array(20);
  const odv = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => odv.setUint32(i * 4, h));
  return out;
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/rsa.ts
function toBig(bytes) {
  return bytes.length ? BigInt("0x" + hex(bytes)) : 0n;
}
function fromBig(n, length) {
  let h = n.toString(16);
  if (h.length % 2) h = "0" + h;
  const out = new Uint8Array(length);
  const raw = (h.match(/../g) ?? []).map((x) => parseInt(x, 16));
  out.set(raw, length - raw.length);
  return out;
}
function modPow(base, exp, mod) {
  let result = 1n;
  base %= mod;
  while (exp > 0n) {
    if (exp & 1n) result = result * base % mod;
    base = base * base % mod;
    exp >>= 1n;
  }
  return result;
}
function parseRSAKey(der) {
  let at = 0;
  const readLength = () => {
    let length = der[at++];
    if (length & 128) {
      const n2 = length & 127;
      length = 0;
      for (let i = 0; i < n2; i++) length = length * 256 + der[at++];
    }
    return length;
  };
  if (der[at++] !== 48) throw new Error("bad RSA key");
  readLength();
  const ints = [];
  while (at < der.length && ints.length < 9) {
    if (der[at++] !== 2) throw new Error("bad RSA key");
    const length = readLength();
    ints.push(toBig(der.subarray(at, at + length)));
    at += length;
  }
  if (ints.length < 9) throw new Error("bad RSA key");
  const [, n, e, d, p, q, dp, dq, qinv] = ints;
  return { n, e, d, p, q, dp, dq, qinv, size: Math.ceil(n.toString(16).length / 2) };
}
function rsaPrivate(key, m) {
  const m1 = modPow(m % key.p, key.dp, key.p);
  const m2 = modPow(m % key.q, key.dq, key.q);
  let h = key.qinv * (m1 - m2) % key.p;
  if (h < 0n) h += key.p;
  return m2 + h * key.q;
}
function mgf1(seed, length) {
  const out = new Uint8Array(length);
  for (let counter = 0, at = 0; at < length; counter++) {
    const c = new Uint8Array([counter >>> 24, counter >>> 16 & 255, counter >>> 8 & 255, counter & 255]);
    const block = sha1(concat(seed, c));
    out.set(block.subarray(0, Math.min(20, length - at)), at);
    at += 20;
  }
  return out;
}
function rsaPssSign(key, message) {
  const emBits = key.n.toString(2).length - 1;
  const emLength = Math.ceil(emBits / 8);
  const salt = randomBytes(20);
  const h = sha1(concat(new Uint8Array(8), sha1(message), salt));
  const db = new Uint8Array(emLength - 21);
  db[db.length - 21] = 1;
  db.set(salt, db.length - 20);
  const mask = mgf1(h, db.length);
  for (let i = 0; i < db.length; i++) db[i] ^= mask[i];
  db[0] &= 255 >> 8 * emLength - emBits;
  const em = concat(db, h, new Uint8Array([188]));
  return fromBig(rsaPrivate(key, toBig(em)), key.size);
}
function rsaOaepDecrypt(key, cipher) {
  const em = fromBig(rsaPrivate(key, toBig(cipher)), key.size);
  const maskedSeed = em.subarray(1, 21);
  const maskedDB = em.subarray(21);
  const seedMask = mgf1(maskedDB, 20);
  const seed = maskedSeed.map((b, i2) => b ^ seedMask[i2]);
  const dbMask = mgf1(seed, maskedDB.length);
  const db = maskedDB.map((b, i2) => b ^ dbMask[i2]);
  let i = 20;
  while (i < db.length && db[i] === 0) i++;
  if (em[0] !== 0 || db[i] !== 1) throw new Error("RSA-OAEP: decryption error");
  return db.subarray(i + 1);
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/device.ts
var WVD = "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KkyHruJpkS6LyxXmsBoViBCGW7zbDvMEd/BmeVrKl9j27ChHn6mh2tSmmzamUvCeODT+bnUMvqh4eASymZvBywE7C3Cwx3/sB7RsLrLF6JD7AtuK2S6cTQ5/rRwC8dTFYQE7CVq0GP3sh+C5xmUTKd8PD8vDr6ITj9T5b89i9+wT9Jc/5wlsLzjLXvYRBKIkSzzGpBcJTcvZdWrlc80YWAqvEab0f6a6WVDKhaJ/fwK+Ml83PcJ3IKiXLfo7Kcp6+ceDVVyy5mB2GiYKEGFwcGxpY2F0aW9uX25hbWUSEmNvbS5hbmRyb2lkLmNocm9tZRoqCgZvcmlnaW4SIEFGOTY3QUU2Q0M2NzFFNjM2OEI1NkNDRjU4ODE3MkM3Gk4KHnBhY2thZ2VfY2VydGlmaWNhdGVfaGFzaF9ieXRlcxIsOFAxc1cwRVBKY3NsdzdVelJzaVhMNjR3K081MEVkK1JCSUN0YXkxZzI0TT0aFgoMY29tcGFueV9uYW1lEgZHb29nbGUaIQoKbW9kZWxfbmFtZRITc2RrX2dwaG9uZTY0X3g4Nl82NBobChFhcmNoaXRlY3R1cmVfbmFtZRIGeDg2XzY0GhUKC2RldmljZV9uYW1lEgZlbXU2NHgaIwoMcHJvZHVjdF9uYW1lEhNzZGtfZ3Bob25lNjRfeDg2XzY0Gl4KCmJ1aWxkX2luZm8SUGdvb2dsZS9zZGtfZ3Bob25lNjRfeDg2XzY0L2VtdTY0eDoxMy9URTFBLjI0MDIxMy4wMDkvMTIzNDI5MTc6dXNlcmRlYnVnL2Rldi1rZXlzGh4KFHdpZGV2aW5lX2NkbV92ZXJzaW9uEgYxNy4wLjAaJAofb2VtX2NyeXB0b19zZWN1cml0eV9wYXRjaF9sZXZlbBIBMBpjChxvZW1fY3J5cHRvX2J1aWxkX2luZm9ybWF0aW9uEkNPRU1DcnlwdG8gTGV2ZWwzIENvZGUgRmViICAyIDIwMjMgMDU6Mzc6NDcgMjg5MjYgWDg2IDY0Yml0IEFQSXYxNy4xMhYIARABIAAoETAAQABIAFABWABgAWgB";
var device = null;
function loadDevice() {
  if (device) return device;
  const raw = b64decode(WVD);
  if (raw[0] !== 87 || raw[1] !== 86 || raw[2] !== 68 || raw[3] !== 2) throw new Error("bad Widevine device");
  let at = 7;
  const keyLength = raw[at] << 8 | raw[at + 1];
  at += 2;
  const key = parseRSAKey(raw.subarray(at, at + keyLength));
  at += keyLength;
  const idLength = raw[at] << 8 | raw[at + 1];
  at += 2;
  device = { key, clientId: raw.subarray(at, at + idLength) };
  return device;
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/protobuf.ts
function varint(n) {
  const out = [];
  let v = BigInt(n);
  do {
    let b = Number(v & 0x7fn);
    v >>= 7n;
    if (v) b |= 128;
    out.push(b);
  } while (v);
  return new Uint8Array(out);
}
function encode(fields) {
  const parts = [];
  for (const [field, value] of fields) {
    if (value === void 0 || value === null) continue;
    if (typeof value === "number" || typeof value === "bigint") {
      parts.push(varint(field << 3), varint(value));
    } else {
      const bytes = typeof value === "string" ? utf8(value) : value;
      parts.push(varint(field << 3 | 2), varint(bytes.length), bytes);
    }
  }
  return concat(...parts);
}
function decode(bytes) {
  const fields = {};
  let at = 0;
  const readVarint = () => {
    let result = 0n;
    let shift = 0n;
    for (; ; ) {
      const b = bytes[at++];
      result |= BigInt(b & 127) << shift;
      if (!(b & 128)) return result;
      shift += 7n;
    }
  };
  while (at < bytes.length) {
    const tag = Number(readVarint());
    const field = tag >> 3;
    let value;
    switch (tag & 7) {
      case 0:
        value = Number(readVarint());
        break;
      case 1:
        value = bytes.subarray(at, at + 8);
        at += 8;
        break;
      case 2: {
        const length = Number(readVarint());
        value = bytes.subarray(at, at + length);
        at += length;
        break;
      }
      case 5:
        value = bytes.subarray(at, at + 4);
        at += 4;
        break;
      default:
        throw new Error("protobuf: unknown wire type");
    }
    (fields[field] ??= []).push(value);
  }
  return fields;
}
function numberOf(fields, field) {
  const v = fields[field]?.[0];
  return typeof v === "number" ? v : void 0;
}
function bytesOf(fields, field) {
  const v = fields[field]?.[0];
  return v instanceof Uint8Array ? v : void 0;
}
function allBytesOf(fields, field) {
  return (fields[field] ?? []).filter((v) => v instanceof Uint8Array);
}

// ../../../../private/tmp/mygo-apple-reference/src/widevine/cdm.ts
function uint64LE(n) {
  const out = new Uint8Array(8);
  let v = BigInt(n);
  for (let i = 0; i < 8; i++) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}
function widevineChallenge(kid) {
  const { key, clientId } = loadDevice();
  const psshData = encode([[2, kid.length > 16 ? kid.slice(-16) : kid]]);
  const requestId = concat(randomBytes(4), new Uint8Array(4), uint64LE(Date.now()));
  const widevinePssh = encode([
    [1, psshData],
    [2, 1],
    [3, utf8(hex(requestId).toUpperCase())]
  ]);
  const contentId = encode([[1, widevinePssh]]);
  const request2 = encode([
    [1, clientId],
    [2, contentId],
    [3, 1],
    // NEW
    [4, Math.floor(Date.now() / 1e3)],
    [6, 21],
    // VERSION_2_1
    [7, Math.floor(Math.random() * 4294967295)]
  ]);
  const signed = encode([
    [1, 1],
    // LICENSE_REQUEST
    [2, request2],
    [3, rsaPssSign(key, request2)]
  ]);
  return {
    challenge: signed,
    parse(license) {
      const msg = decode(license);
      if (numberOf(msg, 1) !== 2) throw new Error("Widevine: the answer isn't a license");
      const sessionKeyCipher = bytesOf(msg, 4);
      const body = bytesOf(msg, 2);
      if (!sessionKeyCipher || !body) throw new Error("Widevine: the license has no keys");
      const sessionKey = rsaOaepDecrypt(key, sessionKeyCipher);
      const encryptionKey = aesCmac(
        sessionKey,
        concat(new Uint8Array([1]), utf8("ENCRYPTION"), new Uint8Array([0]), request2, new Uint8Array([0, 0, 0, 128]))
      );
      return allBytesOf(decode(body), 3).map((raw) => {
        const k = decode(raw);
        const iv = bytesOf(k, 2);
        const encrypted = bytesOf(k, 3);
        return {
          kid: bytesOf(k, 1) ?? new Uint8Array(0),
          type: numberOf(k, 4) ?? 0,
          key: iv && encrypted ? aesCbcDecrypt(encryptionKey, iv, encrypted) : new Uint8Array(0)
        };
      });
    }
  };
}

// ../../../../private/tmp/mygo-apple-reference/src/playback.ts
var signInAgain2 = () => fail("signIn", t("Apple Music didn't accept the sign-in. Sign in again."));
async function webPlayback(id) {
  needAccount();
  const body = await request(PLAYBACK, {
    method: "POST",
    body: { salableAdamId: id, language: "en-US" },
    userHeader: "X-Apple-Music-User-Token"
  });
  if (body?.failureType) {
    const code = String(body.failureType);
    if (code === "2002") throw signInAgain2();
    if (code === "3076" || code === "3077") {
      throw fail("unavailable", t("This song isn't available in your country or region"));
    }
    const why = `${code}${body.customerMessage ? `: ${body.customerMessage}` : ""}`;
    throw fail("unavailable", `${t("Apple Music won't play this song")} (${why})`);
  }
  const song = body?.songList?.[0];
  if (!song) throw fail("unavailable", t("Apple Music won't play this song"));
  const playlist = song["hls-playlist-url"] || song.assets?.find((a) => a.flavor === "28:ctrp256")?.URL;
  if (!playlist) throw fail("unavailable", t("Apple Music has no AAC of this song"));
  return playlist;
}
async function uploadLink(id) {
  needAccount();
  const body = await request(PLAYBACK, {
    method: "POST",
    body: { universalLibraryId: id, isLibrary: true, language: "en-US" },
    userHeader: "X-Apple-Music-User-Token"
  });
  if (body?.failureType) {
    const code = String(body.failureType);
    if (code === "2002") throw signInAgain2();
    const why = `${code}${body.customerMessage ? `: ${body.customerMessage}` : ""}`;
    throw fail("unavailable", `${t("Apple Music won't play this song")} (${why})`);
  }
  for (const song of body?.songList ?? []) {
    for (const a of song.assets ?? []) {
      if (a.metadata?.fileExtension === "m4a" && a.URL && /^https:\/\/[^/]+\.blobstore\.apple\.com\//.test(a.URL)) {
        return a.URL;
      }
    }
  }
  throw fail("unavailable", t("Apple Music won't play this song"));
}
async function uploadStream(id) {
  const url = await uploadLink(id);
  let base;
  try {
    base = await helperBase();
  } catch (e) {
    if (codeOf(e)) throw e;
    throw fail("unavailable", t("Songs you uploaded play only through amhelper, which this platform's plugin lacks"));
  }
  const res = await fetch(`${base}/upload/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url })
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`amhelper: ${body.message ?? res.status}`);
  return { url: `${base}/upload/${id}.m4a`, type: "m4a", quality: "high", bitRate: 256e3, size: body.size };
}
function m3u8Attributes(line) {
  const out = {};
  for (const m of line.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g)) out[m[1]] = m[2].replace(/^"|"$/g, "");
  return out;
}
async function mediaOf(playlistURL) {
  const text = await (await fetch(playlistURL, { headers: { "User-Agent": UA } })).text();
  let keyURI = "";
  let mapURI = "";
  let seconds = 0;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("#EXTINF:")) {
      seconds += parseFloat(line.slice(8)) || 0;
    } else if (line.startsWith("#EXT-X-KEY:")) {
      const a = m3u8Attributes(line.slice(11));
      const widevine = (a.KEYFORMAT ?? "").toLowerCase().includes(WIDEVINE_SYSTEM);
      if (a.URI && (widevine || !keyURI)) keyURI = a.URI;
    } else if (line.startsWith("#EXT-X-MAP:")) {
      const a = m3u8Attributes(line.slice(11));
      if (a.URI) mapURI = new URL(a.URI, playlistURL).toString();
    }
  }
  if (!mapURI || !keyURI) throw fail("unavailable", t("Apple Music has no AAC of this song"));
  return {
    media: mapURI,
    keyURI,
    kid: b64decode(keyURI.slice(keyURI.indexOf(",") + 1)),
    seconds: Math.round(seconds * 1e5) / 1e5
  };
}
async function contentKey(id, keyURI, kid) {
  const session = widevineChallenge(kid);
  const body = await request(LICENSE, {
    method: "POST",
    body: {
      challenge: b64encode(session.challenge),
      uri: keyURI,
      "key-system": "com.widevine.alpha",
      adamId: id,
      isLibrary: false,
      "user-initiated": true
    },
    userHeader: "X-Apple-Music-User-Token"
  });
  if (body?.failureType) {
    const code = String(body.failureType);
    if (code === "2002") throw signInAgain2();
    throw fail("unavailable", `${t("Apple Music won't play this song")} (${code})`);
  }
  if (!body?.license) throw new Error(`${t("Apple Music sent no license")} (status ${body?.status})`);
  const content = session.parse(b64decode(body.license)).filter((k) => k.type === 2);
  const match = content.find((k) => kid.length >= 16 && equal(k.kid, kid.slice(-16))) ?? content[0];
  if (!match) throw new Error(t("Apple Music sent no key for this song"));
  return hex(match.key);
}
var KEYS_KEPT = 3e3;
var keptSongs = null;
function kept3() {
  keptSongs ??= host.storage.get("resolved") ?? {};
  return keptSongs;
}
function remember2(id, media, key, seconds) {
  const all = kept3();
  delete all[id];
  all[id] = { m: media, k: key, s: seconds };
  const ids = Object.keys(all);
  for (let i = 0; i < ids.length - KEYS_KEPT; i++) delete all[ids[i]];
  host.storage.set("resolved", all);
}
function forget(id) {
  const all = kept3();
  if (all[id]) {
    delete all[id];
    host.storage.set("resolved", all);
  }
}
var resolving = /* @__PURE__ */ new Map();
function resolve(id) {
  const song = kept3()[id];
  if (song?.s) return Promise.resolve({ media: song.m, key: song.k, seconds: song.s, kept: true });
  let job = resolving.get(id);
  if (!job) {
    job = (async () => {
      const { media, keyURI, kid, seconds } = await mediaOf(await webPlayback(id));
      const key = song && song.m === media ? song.k : await contentKey(id, keyURI, kid);
      remember2(id, media, key, seconds);
      return { media, key, seconds, kept: false };
    })();
    resolving.set(id, job);
    job.finally(() => resolving.delete(id)).catch(() => {
    });
  }
  return job;
}
async function viaHelper(base, id, song) {
  const res = await fetch(`${base}/aac/${id}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ media: song.media, key: song.key, seconds: song.seconds })
  });
  if (!res.ok) {
    const body2 = await res.json().catch(() => ({}));
    throw Object.assign(new Error(`amhelper: ${body2.message ?? res.status}`), { stale: body2.code === "media" });
  }
  const body = await res.json().catch(() => ({}));
  return { url: `${base}/aac/${id}.m4a`, loudness: body.loudness };
}
var SERVING_MOST = 3;
var serving = [];
async function serve(media, key) {
  const bin = await ffmpeg();
  while (serving.length >= SERVING_MOST) serving.shift()?.kill();
  const port = 2e4 + Math.floor(Math.random() * 4e4);
  const proc = host.spawn(bin, [
    "-nostdin",
    "-hide_banner",
    "-nostats",
    "-loglevel",
    "info",
    "-user_agent",
    UA,
    "-reconnect",
    "1",
    "-reconnect_streamed",
    "1",
    "-reconnect_delay_max",
    "5",
    "-rw_timeout",
    "15000000",
    // Read straight through: seekable, ffmpeg first walks the fragments
    // with a request for each, 27 for a song, which took seconds to start.
    "-seekable",
    "0",
    "-decryption_key",
    key,
    "-i",
    media,
    "-map",
    "0:a:0",
    "-c",
    "copy",
    "-f",
    "adts",
    "-listen",
    "1",
    `http://127.0.0.1:${port}/`
  ]);
  proc.closeStdin();
  serving.push(proc);
  let stopped = false;
  const timer = setTimeout(() => proc.kill(), 20 * 60 * 1e3);
  void proc.wait().then(() => {
    stopped = true;
    clearTimeout(timer);
    const at = serving.indexOf(proc);
    if (at >= 0) serving.splice(at, 1);
  });
  const until = Date.now() + 15e3;
  while (!proc.errorOutput().includes("Input #0")) {
    if (stopped) throw new Error(`ffmpeg: ${proc.errorOutput().trim().split("\n").pop()}`);
    if (Date.now() > until) {
      proc.kill();
      throw new Error(t("The audio didn't start in time"));
    }
    await sleep(5);
  }
  await sleep(40);
  return `http://127.0.0.1:${port}/`;
}
var wanted = null;
var wantedQuality = () => wanted ??= host.storage.get("quality") ?? "";
async function stream({ id, quality }) {
  if (isLibrarySong(id)) return uploadStream(id);
  if (!isCatalogID(id)) throw fail("unavailable", t("Apple Music won't play this song"));
  if ((quality ?? "") !== wantedQuality()) host.storage.set("quality", wanted = quality ?? "");
  if (quality === "lossless") {
    const lossless = await losslessStream(id);
    if (lossless) return lossless;
  }
  needAccount();
  let song = await resolve(id);
  try {
    return await play(id, song);
  } catch (e) {
    if (!song.kept || codeOf(e) || e.stale === false) throw e;
    forget(id);
    song = await resolve(id);
    return await play(id, song);
  }
}
async function play(id, song) {
  let base = null;
  if (!helperMissing()) {
    try {
      base = await helperBase();
    } catch (e) {
      if (codeOf(e)) throw e;
      if (!helperMissing())
        console.log(`Apple Music: playing through ffmpeg, as amhelper didn't start: ${e.message}`);
    }
  }
  if (base) {
    const { url, loudness } = await viaHelper(base, id, song);
    return { url, type: "m4a", quality: "high", bitRate: 256e3, ...soundCheck(loudness) };
  }
  return { url: await serve(song.media, song.key), type: "aac", quality: "high", bitRate: 256e3 };
}
export {
  stream
};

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
