const webOrigin = "https://music.apple.com";
const apiOrigin = "https://amp-api.music.apple.com";
const userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const sessionKey = "appleMusicAccount";
const developerTokenKey = "appleMusicDeveloperToken";
const givenTokenKey = "appleMusicGivenToken";
const profileKey = "appleMusicProfile";
const playbackEndpoints = new Map([
  ["playback", "https://play.music.apple.com/WebObjects/MZPlay.woa/wa/webPlayback"],
  ["license", "https://play.itunes.apple.com/WebObjects/MZPlay.woa/wa/acquireWebPlaybackLicense"],
]);
const storefrontPath = "/v1/me/storefront";
const profileKept = 24 * 60 * 60 * 1000;

let loginAttempt = 0;
let developerTokenValue = "";
let developerTokenRefresh;
let forgetLibrary = () => {};
let resetPlayback = () => {};

export function setPlaybackResetter(reset) {
  resetPlayback = reset;
}

export function setLibraryResetter(reset) {
  forgetLibrary = typeof reset === "function" ? reset : () => {};
}

export function error(code, text) {
  return Object.assign(new Error(host.t(text)), { code });
}

function codedError(code, text, cause) {
  return Object.assign(new Error(text, cause === undefined ? undefined : { cause }), { code });
}

function savedSession() {
  return host.storage.get(sessionKey);
}

function currentSession(id) {
  const session = savedSession();
  if (session?.id !== id) throw error("signIn", "The Apple Music account changed.");
  return session;
}

function asAccount(session) {
  const profile = host.storage.get(profileKey);
  const region = session.storefront.toUpperCase();
  return {
    id: session.id,
    name: profile?.id === session.id && profile.name ? profile.name : `Apple Music (${region})`,
    ...(profile?.id === session.id && profile.imageUrl ? { imageUrl: profile.imageUrl } : {}),
  };
}

function cookieValue(cookie, name) {
  if (typeof cookie !== "string") return "";
  for (const part of cookie.split(";")) {
    const at = part.indexOf("=");
    if (at <= 0 || part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim().replace(/^"(.*)"$/, "$1");
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return "";
}

function givenMediaUserToken() {
  const given = host.setting("mediaUserToken").trim();
  if (!given) return "";
  if (/(^|[\s;])media-user-token=/.test(given)) {
    return cookieValue(given.replace(/^cookie:\s*/i, ""), "media-user-token");
  }
  return given.replace(/^"(.*)"$/, "$1").trim();
}

function validUserToken(token) {
  return typeof token === "string" && /^[\x21-\x7e]{1,8192}$/.test(token);
}

function jwtExpiry(token) {
  try {
    const part = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const claims = JSON.parse(atob(part + "=".repeat((4 - (part.length % 4)) % 4)));
    return Number.isFinite(claims.exp) ? claims.exp * 1000 : 0;
  } catch {
    return 0;
  }
}

function validDeveloperToken(token) {
  return (
    typeof token === "string" &&
    token.length <= 4096 &&
    /^[\w-]+\.[\w-]+\.[\w-]+$/.test(token) &&
    jwtExpiry(token) > Date.now() + 5 * 60_000
  );
}

function cachedDeveloperToken() {
  if (validDeveloperToken(developerTokenValue)) return developerTokenValue;

  const saved = host.storage.get(developerTokenKey);
  if (validDeveloperToken(saved)) {
    developerTokenValue = saved;
    return saved;
  }

  // Keep an existing 0.2 session usable while it still has a valid credential.
  const legacy = savedSession()?.developerToken ?? host.setting("developerToken").trim();
  if (validDeveloperToken(legacy)) {
    developerTokenValue = legacy;
    host.storage.set(developerTokenKey, legacy);
    return legacy;
  }
  return "";
}

async function fetchText(url) {
  const response = await fetch(url, {
    headers: { "User-Agent": userAgent },
    redirect: "follow",
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new Error(`${host.t("Apple Music web player request failed.")} (HTTP ${response.status})`);
  }
  return response.text();
}

async function refreshDeveloperToken(rejected = "") {
  if (developerTokenRefresh) return developerTokenRefresh;
  developerTokenRefresh = (async () => {
    const cached = cachedDeveloperToken();
    if (cached && cached !== rejected) return cached;

    const page = await fetchText(`${webOrigin}/us/browse`);
    const found = new Set(page.match(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/g) ?? []);
    const scripts = [
      ...new Set(page.match(/\/assets\/index[~-][^"'\s]+\.js/g) ?? []),
    ].slice(0, 12);
    for (const path of scripts) {
      const script = await fetchText(webOrigin + path);
      for (const token of script.match(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/g) ?? []) {
        if (validDeveloperToken(token)) found.add(token);
      }
    }

    const token = [...found].find((candidate) => validDeveloperToken(candidate) && candidate !== rejected);
    if (!token) {
      throw error("failed", "Could not read the Apple Music web player token.");
    }
    developerTokenValue = token;
    host.storage.set(developerTokenKey, token);
    return token;
  })();
  try {
    return await developerTokenRefresh;
  } finally {
    developerTokenRefresh = undefined;
  }
}

async function developerToken(fresh = false, rejected = "") {
  if (!fresh) {
    const cached = cachedDeveloperToken();
    if (cached && cached !== rejected) return cached;
  }
  return refreshDeveloperToken(rejected);
}

function checkedApiPath(path) {
  const url = new URL(path, apiOrigin);
  if (
    url.origin !== apiOrigin ||
    url.username ||
    url.password ||
    !/^\/v1\/(?:me(?:\/|$)|catalog(?:\/|$)|storefronts$)/.test(url.pathname)
  ) {
    throw error("failed", "Apple Music returned an invalid API link.");
  }
  return url;
}

async function appleRequest(url, token, userToken, options = {}) {
  const method = options.method ?? (options.body === undefined ? "GET" : "POST");
  const headers = {
    Authorization: `Bearer ${token}`,
    Origin: webOrigin,
    Referer: `${webOrigin}/`,
    "User-Agent": userAgent,
    Accept: "application/json",
  };
  if (userToken) headers[options.userHeader ?? "media-user-token"] = userToken;
  if (options.body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(url, {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: "error",
    signal: AbortSignal.timeout(15_000),
  });
  if (response.status === 401) {
    throw Object.assign(error("signIn", "Apple Music authorization was rejected. Sign in again."), {
      status: 401,
    });
  }
  if (response.status === 403) {
    throw Object.assign(error("signIn", "Apple Music authorization was rejected. Sign in again."), {
      status: 403,
    });
  }
  if (response.status === 404) {
    throw error("unavailable", "This Apple Music item is unavailable.");
  }
  if (!response.ok) {
    const message = `${host.t("Apple Music request failed.")} (HTTP ${response.status})`;
    throw Object.assign(new Error(message), { status: response.status });
  }
  return response.status === 204 || response.status === 202 ? null : response.json();
}

function readStorefront(result) {
  const id = result?.data?.[0]?.id;
  if (typeof id !== "string" || !/^[a-z]{2}$/.test(id)) {
    throw error("failed", "Apple Music did not return a storefront.");
  }
  return id;
}

async function verifySession(userToken) {
  const token = await developerToken();
  const result = await appleRequest(checkedApiPath(storefrontPath).href, token, userToken);
  return readStorefront(result);
}

function clearSessionStorage() {
  host.storage.remove(sessionKey);
  host.storage.remove(profileKey);
  resetPlayback();
  forgetLibrary();
}

function sessionId(userToken) {
  return host.crypto.md5(userToken);
}

async function useGivenToken() {
  const given = givenMediaUserToken();
  const used = host.storage.get(givenTokenKey) ?? "";
  if (given === used) return;

  if (given && /[\s;,]/.test(given)) {
    throw error("setup", "That isn't a media-user-token. Paste the value of the media-user-token cookie.");
  }
  if (given) {
    if (!validUserToken(given)) {
      throw error("setup", "That isn't a media-user-token. Paste the value of the media-user-token cookie.");
    }
    const storefront = await verifySession(given);
    const session = {
      id: sessionId(given),
      storefront,
      userToken: given,
      source: "setting",
    };
    host.storage.set(givenTokenKey, given);
    clearSessionStorage();
    host.storage.set(sessionKey, session);
    forgetLibrary();
    return;
  }

  host.storage.remove(givenTokenKey);
  if (savedSession()?.source === "setting") signOut();
}

async function rememberProfile(session) {
  const kept = host.storage.get(profileKey);
  if (kept?.id === session.id && Date.now() - kept.at < profileKept) return;

  const [social, own] = await Promise.all([
    personalRequest(session.id, "/v1/me/social-profile").catch(() => null),
    personalRequest(session.id, "/v1/me/account").catch(() => null),
  ]);
  const attributes = social?.data?.[0]?.attributes;
  const name = attributes?.name?.trim();
  const artwork = attributes?.artwork ?? own?.data?.[0]?.attributes?.avatarArtwork;
  const imageUrl =
    typeof artwork?.url === "string"
      ? artwork.url.replace("{w}", "300").replace("{h}", "300").replace("{f}", "jpg")
      : "";
  if (name || imageUrl) {
    host.storage.set(profileKey, { id: session.id, name, imageUrl, at: Date.now() });
  }
}

export async function account() {
  try {
    await useGivenToken();
  } catch {
    // A bad setting doesn't erase whoever was already signed in.
  }

  const session = savedSession();
  if (!session) return null;
  try {
    const storefront = readStorefront(await personalRequest(session.id, storefrontPath));
    if (savedSession()?.id !== session.id) return null;
    if (storefront !== session.storefront) {
      const latest = currentSession(session.id);
      host.storage.set(sessionKey, { ...latest, storefront });
    }
    await rememberProfile(currentSession(session.id));
    return savedSession()?.id === session.id ? asAccount(savedSession()) : null;
  } catch (err) {
    if (err.code === "signIn" && savedSession()?.id === session.id) {
      clearSessionStorage();
    }
    if (err.code === "signIn") return null;
    // Keep a previously verified account visible during transient failures.
    return savedSession()?.id === session.id ? asAccount(session) : null;
  }
}

export async function signIn() {
  const attempt = ++loginAttempt;
  const given = givenMediaUserToken();
  if (given) {
    if (/[\s;,]/.test(given) || !validUserToken(given)) {
      throw error("setup", "That isn't a media-user-token. Paste the value of the media-user-token cookie.");
    }
    const storefront = await verifySession(given);
    if (attempt !== loginAttempt) return null;
    const session = {
      id: sessionId(given),
      storefront,
      userToken: given,
      source: "setting",
    };
    host.storage.set(givenTokenKey, given);
    clearSessionStorage();
    host.storage.set(sessionKey, session);
    host.storage.remove(profileKey);
    forgetLibrary();
    await rememberProfile(session);
    return asAccount(currentSession(session.id));
  }

  if (typeof host.webSignIn !== "function") {
    throw error("unsupported", "This version of YesPlayMusic can't show Apple Music's sign-in page.");
  }

  let cookie;
  try {
    ({ cookie } = await host.webSignIn({
      url: `${webOrigin}/us/browse`,
      cookiesOf: webOrigin,
      until: ["media-user-token"],
      userAgent,
    }));
  } catch (cause) {
    if (attempt !== loginAttempt) return null;
    const message = String(cause?.message ?? cause ?? "");
    if (/only available on macOS/i.test(message)) {
      throw error(
        "unsupported",
        "Apple Music sign-in is available on macOS. Paste a media-user-token in the plugin settings on this system.",
      );
    }
    if (/cancel|clos/i.test(message)) {
      throw codedError("signIn", host.t("Apple Music sign-in was cancelled."), cause);
    }
    throw codedError("signIn", `${host.t("Apple Music sign-in failed.")} ${message}`.trim(), cause);
  }

  if (attempt !== loginAttempt) return null;
  const userToken = cookieValue(cookie ?? "", "media-user-token");
  if (!validUserToken(userToken)) {
    throw error("signIn", "Apple Music didn't sign you in.");
  }
  const storefront = await verifySession(userToken);
  if (attempt !== loginAttempt) return null;

  const session = {
    id: sessionId(userToken),
    storefront,
    userToken,
    source: "web",
  };
  host.storage.remove(givenTokenKey);
  clearSessionStorage();
  host.storage.set(sessionKey, session);
  host.storage.remove(profileKey);
  forgetLibrary();
  await rememberProfile(session);
  return asAccount(currentSession(session.id));
}

export function signOut() {
  loginAttempt++;
  clearSessionStorage();
}

async function requestForSession(id, url, options = {}) {
  let session = currentSession(id);
  const token = await developerToken(false, session.developerToken ?? "");
  currentSession(id);
  let result;
  try {
    result = await appleRequest(url, token, session.userToken, options);
  } catch (err) {
    if (err.status !== 401) throw err;

    session = currentSession(id);
    const refreshed = await developerToken(true, token);
    currentSession(id);
    result = await appleRequest(url, refreshed, session.userToken, options);
  }
  currentSession(id);
  return result;
}

async function personalRequest(id, path, options) {
  return requestForSession(id, checkedApiPath(path).href, options);
}

export function playbackClient() {
  const session = savedSession();
  if (!session?.userToken) throw error("signIn", "Sign in to play Apple Music songs.");
  return {
    id: session.id,
    check() { currentSession(session.id); },
    request(endpoint, body) {
      const url = playbackEndpoints.get(endpoint);
      if (!url) throw error("failed", "Apple Music returned an invalid API link.");
      return requestForSession(session.id, url, { body, userHeader: "X-Apple-Music-User-Token" });
    },
  };
}

export function personalClient() {
  const session = savedSession();
  if (!session) throw error("signIn", "Sign in to browse your Apple Music library.");
  return {
    storefront: session.storefront,
    get(path) {
      return personalRequest(session.id, path);
    },
    post(path, body) {
      return personalRequest(session.id, path, { method: "POST", body });
    },
    put(path, body) {
      return personalRequest(session.id, path, { method: "PUT", body });
    },
    patch(path, body) {
      return personalRequest(session.id, path, { method: "PATCH", body });
    },
    delete(path, params) {
      return personalRequest(session.id, params ? `${path}?${new URLSearchParams(params)}` : path, {
        method: "DELETE",
      });
    },
  };
}

export function hasSession() {
  return Boolean(savedSession()?.userToken);
}

export async function publicCatalog(path) {
  const url = checkedApiPath(path).href;
  let token = await developerToken();
  try {
    return await appleRequest(url, token, "");
  } catch (err) {
    if (err.status !== 401) throw err;
    token = await developerToken(true, token);
    return appleRequest(url, token, "");
  }
}
