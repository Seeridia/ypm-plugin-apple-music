import { checkedApiPath, error, publicCatalog, requestApple, requestPlayback, sendListeningEvent, userAgent, webOrigin } from "./apple-api.mjs";
import { artworkUrl } from "./models.mjs";

export { error, publicCatalog } from "./apple-api.mjs";

const sessionKey = "appleMusicAccount";
const givenTokenKey = "appleMusicGivenToken";
const profileKey = "appleMusicProfile";
const storefrontPath = "/v1/me/storefront";
const profileKept = 24 * 60 * 60 * 1000;

let loginAttempt = 0;
let sessionGeneration = 0;
let checkingSetting;
let profileRequest;
const sessionResetters = [];

export function onSessionReset(reset) {
  sessionResetters.push(reset);
}

function savedSession() {
  return host.storage.get(sessionKey);
}

function currentSession(id, generation) {
  const session = savedSession();
  if (session?.id !== id || generation !== sessionGeneration) throw error("signIn", "The Apple Music account changed.");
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

function givenMediaUserToken(value = host.setting("mediaUserToken")) {
  const given = typeof value === "string" ? value.trim() : "";
  if (!given) return "";
  if (/(^|[\s;])media-user-token=/.test(given)) {
    return cookieValue(given.replace(/^cookie:\s*/i, ""), "media-user-token");
  }
  return given.replace(/^"(.*)"$/, "$1").trim();
}

function validUserToken(token) {
  return typeof token === "string" && /^[\x21-\x7e]{1,8192}$/.test(token);
}

function readStorefront(result) {
  const id = result?.data?.[0]?.id;
  if (typeof id !== "string" || !/^[a-z]{2}$/.test(id)) {
    throw error("failed", "Apple Music did not return a storefront.");
  }
  return id;
}

async function verifySession(userToken) {
  return readStorefront(await requestApple(checkedApiPath(storefrontPath).href, { userToken }));
}

function replaceSession(session) {
  sessionGeneration++;
  if (session) host.storage.set(sessionKey, session);
  else host.storage.remove(sessionKey);
  host.storage.remove(profileKey);
  for (const reset of sessionResetters) reset();
}

function settingFingerprint(token) {
  return token ? `md5:${host.crypto.md5(token)}` : "";
}

function appliedSetting() {
  const stored = host.storage.get(givenTokenKey);
  if (!stored || /^md5:[0-9a-f]{32}$/.test(stored)) return stored ?? "";
  const fingerprint = settingFingerprint(stored);
  host.storage.set(givenTokenKey, fingerprint);
  return fingerprint;
}

function markSetting(fingerprint) {
  if (fingerprint) host.storage.set(givenTokenKey, fingerprint);
  else host.storage.remove(givenTokenKey);
}

function validateGiven(token) {
  if (/[\s;,]/.test(token) || !validUserToken(token)) {
    throw error("setup", "That isn't a media-user-token. Paste the value of the media-user-token cookie.");
  }
}

function commitSignIn(userToken, storefront, source, setting) {
  const session = { id: host.crypto.md5(userToken), storefront, userToken, source };
  markSetting(settingFingerprint(setting));
  if (savedSession()?.id === session.id) host.storage.set(sessionKey, session);
  else replaceSession(session);
  return session;
}

function useGivenToken() {
  const given = givenMediaUserToken();
  if (settingFingerprint(given) === appliedSetting()) return;
  if (!given) {
    markSetting("");
    if (savedSession()?.source === "setting") {
      loginAttempt++;
      replaceSession(null);
    }
    return;
  }

  const attempt = loginAttempt;
  if (checkingSetting?.given === given && checkingSetting.attempt === attempt) return checkingSetting.job;
  const job = (async () => {
    validateGiven(given);
    const storefront = await verifySession(given);
    if (attempt === loginAttempt && givenMediaUserToken() === given) {
      commitSignIn(given, storefront, "setting", given);
      return true;
    }
  })();
  checkingSetting = { given, attempt, job };
  const done = () => { if (checkingSetting?.job === job) checkingSetting = undefined; };
  void job.then(done, done);
  return job;
}

async function rememberProfile(session, generation) {
  const kept = host.storage.get(profileKey);
  if (kept?.id === session.id && Date.now() - kept.at < profileKept) return;
  if (profileRequest?.generation === generation) return profileRequest.job;

  const client = makeClient(session, generation);
  const job = (async () => {
    const [social, own] = await Promise.allSettled([
      client.get("/v1/me/social-profile"),
      client.get("/v1/me/account"),
    ]);
    if (generation !== sessionGeneration) return;
    const attributes = social.value?.data?.[0]?.attributes;
    const name = attributes?.name?.trim();
    const signature = typeof attributes?.bio === "string" ? attributes.bio : undefined;
    const imageUrl = artworkUrl(attributes?.artwork ?? own.value?.data?.[0]?.attributes?.avatarArtwork, 300);
    if (name || imageUrl || social.status === "fulfilled" || own.status === "fulfilled") {
      host.storage.set(profileKey, { id: session.id, name, imageUrl, signature, at: Date.now() });
    }
  })();
  profileRequest = { generation, job };
  const done = () => { if (profileRequest?.job === job) profileRequest = undefined; };
  void job.then(done, done);
  return job;
}

export async function account() {
  // Older cached pages and empty lyrics can outlive a plugin update.
  const metadataCacheKey = "appleMusicEquivalentMetadataCache";
  if (host.cache?.invalidate && !host.storage.get(metadataCacheKey)) {
    host.cache.invalidate(["album", "library", "playlist", "lyrics", "home", "browse/favorites"]);
    host.storage.set(metadataCacheKey, true);
  }
  let justVerified = false;
  try {
    justVerified = await useGivenToken();
  } catch {
    // A bad setting doesn't erase whoever was already signed in.
  }
  const session = savedSession();
  const generation = sessionGeneration;
  if (!session) return null;
  try {
    if (!justVerified) {
      const client = makeClient(session, generation);
      const storefront = readStorefront(await client.get(storefrontPath));
      if (storefront !== session.storefront) {
        host.storage.set(sessionKey, { ...currentSession(session.id, generation), storefront });
      }
    }
    await rememberProfile(session, generation);
  } catch (err) {
    if (err.code === "signIn" && generation === sessionGeneration) {
      // Expire the session used for this request without cancelling a sign-in.
      replaceSession(null);
    }
  }
  return generation === sessionGeneration ? asAccount(savedSession()) : null;
}

export async function signIn() {
  const attempt = ++loginAttempt;
  const given = givenMediaUserToken();
  let userToken = given;
  if (given) {
    validateGiven(given);
  } else {
    if (typeof host.webSignIn !== "function") {
      throw error("unsupported", "This version of YesPlayMusic can't show Apple Music's sign-in page.");
    }
    let cookie;
    try {
      ({ cookie } = await host.webSignIn({
        url: `${webOrigin}/${accountStorefront() || "us"}/browse`,
        cookiesOf: webOrigin,
        until: ["media-user-token"],
        userAgent,
      }));
    } catch (cause) {
      if (attempt !== loginAttempt) return null;
      const message = String(cause?.message ?? cause ?? "");
      if (/cancel|closed by|window.*clos/i.test(message)) {
        throw error("signIn", "Apple Music sign-in was cancelled.");
      }
      throw error("setup", "Apple Music could not open the sign-in window. Check your system's web view or use a Media User Token.");
    }
    if (attempt !== loginAttempt) return null;
    userToken = cookieValue(cookie ?? "", "media-user-token");
    if (!validUserToken(userToken)) throw error("signIn", "Apple Music didn't sign you in.");
  }
  let storefront;
  try {
    storefront = await verifySession(userToken);
  } catch (err) {
    if (attempt !== loginAttempt || given !== givenMediaUserToken()) return null;
    throw err;
  }
  if (attempt !== loginAttempt || given !== givenMediaUserToken()) return null;
  const session = commitSignIn(userToken, storefront, given ? "setting" : "web", given);
  const generation = sessionGeneration;
  await rememberProfile(session, generation);
  return attempt === loginAttempt && generation === sessionGeneration ? asAccount(savedSession()) : null;
}

export function signOut() {
  loginAttempt++;
  markSetting(settingFingerprint(givenMediaUserToken()));
  replaceSession(null);
}

export async function testConnection({ settings = {} } = {}) {
  const given = givenMediaUserToken(settings.mediaUserToken ?? "");
  if (given) {
    validateGiven(given);
    await verifySession(given);
    return host.t("Apple Music account connection succeeded.");
  }
  const session = savedSession();
  if (session?.source === "web") {
    await makeClient(session).get(storefrontPath);
    return host.t("Apple Music account connection succeeded.");
  }
  const storefront = /^[a-z]{2}$/i.test(settings.storefront ?? "") ? settings.storefront.toLowerCase() : "us";
  await publicCatalog(`/v1/catalog/${storefront}/charts?types=songs&limit=1`);
  return host.t("Apple Music catalog connection succeeded. Sign in for personal features.");
}

export async function profile() {
  const session = requireSession("Sign in to browse your Apple Music library.");
  const generation = sessionGeneration;
  await rememberProfile(session, generation);
  const { name, imageUrl } = asAccount(currentSession(session.id, generation));
  const saved = host.storage.get(profileKey);
  return {
    name, imageUrl,
    ...(saved?.id === session.id && saved.signature ? { signature: saved.signature } : {}),
    facts: [{ label: host.t("Account storefront"), value: session.storefront.toUpperCase() }],
  };
}

function requireSession(message) {
  const session = savedSession();
  if (!session?.userToken) throw error("signIn", message);
  return session;
}

function makeClient(session, generation = sessionGeneration) {
  const check = () => { currentSession(session.id, generation); };
  const auth = { check, userToken: session.userToken };
  const request = (method, path, body, signal) => requestApple(checkedApiPath(path).href, { ...auth, method, body, signal });
  return {
    id: session.id,
    storefront: session.storefront,
    check,
    get: (path, { signal } = {}) => request("GET", path, undefined, signal),
    post: (path, body) => request("POST", path, body),
    put: (path, body) => request("PUT", path, body),
    patch: (path, body) => request("PATCH", path, body),
    delete: (path) => request("DELETE", path),
  };
}

export function playbackClient() {
  const session = requireSession("Sign in to play Apple Music songs.");
  const generation = sessionGeneration;
  const check = () => { currentSession(session.id, generation); };
  return {
    id: session.id,
    storefront: session.storefront,
    check,
    request(endpoint, body) {
      return requestPlayback(endpoint, { method: "POST", body, userToken: session.userToken, check });
    },
  };
}

export function listeningClient() {
  const session = requireSession("Sign in to play Apple Music songs.");
  const generation = sessionGeneration;
  const check = () => {
    currentSession(session.id, generation);
    if (host.setting("listeningHistory") !== "true") throw error("unsupported", "Listening history sync is disabled.");
  };
  return {
    storefront: session.storefront,
    send: (event) => sendListeningEvent(event, { userToken: session.userToken, check }),
  };
}

export function personalClient() {
  return makeClient(requireSession("Sign in to browse your Apple Music library."));
}

export function hasSession() {
  return Boolean(savedSession()?.userToken);
}

export function accountStorefront() {
  return savedSession()?.storefront ?? "";
}
