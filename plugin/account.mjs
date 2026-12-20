import {
  checkedApiPath,
  error,
  publicCatalog,
  requestApple,
  requestPlayback,
  sendListeningEvent,
  userAgent,
  webOrigin,
} from "./apple-api.mjs";
import { artworkUrl } from "./models.mjs";

export { error, publicCatalog } from "./apple-api.mjs";

const sessionKey = "appleMusicAccount";
const profileKey = "appleMusicProfile";
const storefrontPath = "/v1/me/storefront";
const profileKept = 24 * 60 * 60 * 1000;

let loginAttempt = 0;
let sessionGeneration = 0;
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
  if (session?.id !== id || generation !== sessionGeneration) {
    throw error("signIn", "The Apple Music account changed.");
  }
  return session;
}

function asAccount(session) {
  const profile = host.storage.get(profileKey);
  const region = session.storefront.toUpperCase();
  return {
    id: session.id,
    name:
      profile?.id === session.id && profile.name
        ? profile.name
        : `Apple Music (${region})`,
    ...(profile?.id === session.id && profile.imageUrl
      ? { imageUrl: profile.imageUrl }
      : {}),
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
  return readStorefront(
    await requestApple(checkedApiPath(storefrontPath).href, { userToken }),
  );
}

function replaceSession(session) {
  sessionGeneration++;
  if (session) host.storage.set(sessionKey, session);
  else host.storage.remove(sessionKey);
  host.storage.remove(profileKey);
  for (const reset of sessionResetters) reset();
}

function commitSignIn(userToken, storefront) {
  const session = {
    id: host.crypto.md5(userToken),
    storefront,
    userToken,
  };
  if (savedSession()?.id === session.id) host.storage.set(sessionKey, session);
  else replaceSession(session);
  return session;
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
    const signature =
      typeof attributes?.bio === "string" ? attributes.bio : undefined;
    const imageUrl = artworkUrl(
      attributes?.artwork ?? own.value?.data?.[0]?.attributes?.avatarArtwork,
      300,
    );
    if (
      name ||
      imageUrl ||
      social.status === "fulfilled" ||
      own.status === "fulfilled"
    ) {
      host.storage.set(profileKey, {
        id: session.id,
        name,
        imageUrl,
        signature,
        at: Date.now(),
      });
    }
  })();
  profileRequest = { generation, job };
  const done = () => {
    if (profileRequest?.job === job) profileRequest = undefined;
  };
  void job.then(done, done);
  return job;
}

export async function account() {
  const metadataCacheKey = "appleMusicEquivalentMetadataCache";
  if (host.cache?.invalidate && !host.storage.get(metadataCacheKey)) {
    host.cache.invalidate([
      "album",
      "library",
      "playlist",
      "lyrics",
      "home",
      "browse/favorites",
    ]);
    host.storage.set(metadataCacheKey, true);
  }

  const session = savedSession();
  const generation = sessionGeneration;
  if (!session?.userToken) return null;
  try {
    const client = makeClient(session, generation);
    const storefront = readStorefront(await client.get(storefrontPath));
    if (storefront !== session.storefront) {
      host.storage.set(sessionKey, {
        ...currentSession(session.id, generation),
        storefront,
      });
    }
    await rememberProfile(session, generation);
  } catch (cause) {
    if (cause.code === "signIn" && generation === sessionGeneration) {
      replaceSession(null);
    }
  }
  return generation === sessionGeneration ? asAccount(savedSession()) : null;
}

export async function signIn() {
  const attempt = ++loginAttempt;
  if (typeof host.webSignIn !== "function") {
    throw error(
      "unsupported",
      "This version of YesPlayMusic can't show Apple Music's sign-in page.",
    );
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
    throw error(
      "setup",
      "Apple Music could not open the sign-in window. Check your system's web view.",
    );
  }
  if (attempt !== loginAttempt) return null;

  const userToken = cookieValue(cookie ?? "", "media-user-token");
  if (!validUserToken(userToken)) {
    throw error("signIn", "Apple Music didn't sign you in.");
  }
  const storefront = await verifySession(userToken);
  if (attempt !== loginAttempt) return null;

  const session = commitSignIn(userToken, storefront);
  const generation = sessionGeneration;
  await rememberProfile(session, generation);
  return attempt === loginAttempt && generation === sessionGeneration
    ? asAccount(savedSession())
    : null;
}

export function signOut() {
  loginAttempt++;
  replaceSession(null);
}

export async function testConnection({ settings = {} } = {}) {
  const session = savedSession();
  if (session?.userToken) {
    await makeClient(session, sessionGeneration).get(storefrontPath);
    return host.t("Apple Music account connection succeeded.");
  }
  const storefront = /^[a-z]{2}$/i.test(settings.storefront ?? "")
    ? settings.storefront.toLowerCase()
    : "us";
  await publicCatalog(`/v1/catalog/${storefront}/charts?types=songs&limit=1`);
  return host.t(
    "Apple Music catalog connection succeeded. Sign in for personal features.",
  );
}

export async function profile() {
  const session = requireSession("Sign in to browse your Apple Music library.");
  const generation = sessionGeneration;
  await rememberProfile(session, generation);
  const { name, imageUrl } = asAccount(currentSession(session.id, generation));
  const saved = host.storage.get(profileKey);
  return {
    name,
    imageUrl,
    ...(saved?.id === session.id && saved.signature
      ? { signature: saved.signature }
      : {}),
    facts: [
      {
        label: host.t("Account storefront"),
        value: session.storefront.toUpperCase(),
      },
    ],
  };
}

function requireSession(message) {
  const session = savedSession();
  if (!session?.userToken) throw error("signIn", message);
  return session;
}

function makeClient(session, generation = sessionGeneration) {
  const check = () => currentSession(session.id, generation);
  const auth = { check, userToken: session.userToken };
  const request = (method, path, body, signal) =>
    requestApple(checkedApiPath(path).href, {
      ...auth,
      method,
      body,
      signal,
    });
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
  const check = () => currentSession(session.id, generation);
  return {
    id: session.id,
    storefront: session.storefront,
    check,
    request(endpoint, body) {
      return requestPlayback(endpoint, {
        method: "POST",
        body,
        userToken: session.userToken,
        check,
      });
    },
  };
}

export function listeningClient() {
  const session = requireSession("Sign in to play Apple Music songs.");
  const generation = sessionGeneration;
  const check = () => {
    currentSession(session.id, generation);
    if (host.setting("listeningHistory") !== "true") {
      throw error("unsupported", "Listening history sync is disabled.");
    }
  };
  return {
    storefront: session.storefront,
    send: (event) =>
      sendListeningEvent(event, { userToken: session.userToken, check }),
  };
}

export function personalClient() {
  return makeClient(
    requireSession("Sign in to browse your Apple Music library."),
  );
}

export function hasSession() {
  return Boolean(savedSession()?.userToken);
}

export function accountStorefront() {
  return savedSession()?.storefront ?? "";
}
