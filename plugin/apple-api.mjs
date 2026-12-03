export const webOrigin = "https://music.apple.com";
const apiOrigin = "https://amp-api.music.apple.com";
export const userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const developerTokenKey = "appleMusicDeveloperToken";
const playbackEndpoints = new Map([
  ["playback", "https://play.music.apple.com/WebObjects/MZPlay.woa/wa/webPlayback"],
  ["license", "https://play.itunes.apple.com/WebObjects/MZPlay.woa/wa/acquireWebPlaybackLicense"],
]);

let developerTokenValue = "";
let developerTokenRefresh;

export function error(code, text) {
  return Object.assign(new Error(host.t(text)), { code });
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
  const legacy = host.storage.get("appleMusicAccount")?.developerToken ?? host.setting("developerToken").trim();
  if (validDeveloperToken(legacy)) {
    developerTokenValue = legacy;
    host.storage.set(developerTokenKey, legacy);
    return legacy;
  }
  return "";
}

async function fetchText(url, signal) {
  const response = await fetch(url, {
    headers: { "User-Agent": userAgent },
    redirect: "follow",
    signal,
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

    const signal = AbortSignal.timeout(15_000);
    const page = await fetchText(`${webOrigin}/us/browse`, signal);
    const find = (text) => (text.match(/eyJ[\w-]{10,}\.[\w-]+\.[\w-]+/g) ?? [])
      .find((candidate) => candidate !== rejected && validDeveloperToken(candidate));
    let token = find(page);
    const scripts = [
      ...new Set(page.match(/\/assets\/index[~-][^"'\s]+\.js/g) ?? []),
    ].slice(0, 12);
    for (const path of scripts) {
      if (token) break;
      const script = await fetchText(webOrigin + path, signal).catch(() => "");
      token = find(script);
    }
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

export function checkedApiPath(path) {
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
  const body = typeof options.body === "function" ? options.body(token) : options.body;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(15_000),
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
  return options.ignoreBody || response.status === 204 || response.status === 202 ? null : response.json();
}

export async function requestApple(url, { userToken = "", check, ...options } = {}) {
  const token = await developerToken();
  check?.();
  try {
    const result = await appleRequest(url, token, userToken, options);
    check?.();
    return result;
  } catch (err) {
    check?.();
    if (err.status !== 401) throw err;
    const refreshed = await developerToken(true, token);
    check?.();
    const result = await appleRequest(url, refreshed, userToken, options);
    check?.();
    return result;
  }
}

export function publicCatalog(path, { signal } = {}) {
  return requestApple(checkedApiPath(path).href, { signal });
}

export function requestPlayback(endpoint, options) {
  const url = playbackEndpoints.get(endpoint);
  if (!url) throw error("failed", "Apple Music returned an invalid API link.");
  return requestApple(url, { ...options, userHeader: "X-Apple-Music-User-Token" });
}

export function sendListeningEvent(event, { userToken, check }) {
  return requestApple("https://universal-activity-service.itunes.apple.com/play", {
    method: "POST",
    userToken,
    check,
    ignoreBody: true,
    body: (token) => ({
      client_id: "JSCLIENT",
      event_type: "JSPLAY",
      data: [{ ...event, "developer-token": token, "user-token": userToken, "user-agent": userAgent }],
    }),
  });
}
