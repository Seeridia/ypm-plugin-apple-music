import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { signOut, stream } from "../plugin/index.mjs";
import { resetPlayback } from "../plugin/playback.mjs";
import { resetMotionArtwork } from "../plugin/motion-artwork.mjs";

const developerToken = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.test`;
const account = { id: "account-a", userToken: "test-user-a", storefront: "us" };
const cacheKey = "appleMusicPlaybackCache";
const song = { media: "https://media.apple.com/a.mp4", key: "0".repeat(32), seconds: 60 };
const upload = "https://content.blobstore.apple.com/song.m4a";
const originalFetch = globalThis.fetch;
let storage;
let processes;
let requests;
let playbackFetch;

function child(command) {
  const exited = Promise.withResolvers();
  const process = {
    command,
    config: undefined,
    killed: false,
    readLine: async () => JSON.stringify({ port: 28000 + processes.length, secret: "b".repeat(32) }),
    write: (line) => { process.config = JSON.parse(line); },
    wait: () => exited.promise,
    kill() {
      process.killed = true;
      exited.resolve(0);
    },
  };
  processes.push(process);
  return process;
}

beforeEach(() => {
  storage = new Map([
    ["appleMusicAccount", account],
    ["appleMusicDeveloperToken", developerToken],
    [cacheKey, { accountId: account.id, songs: [["123", song], ["456", song]] }],
  ]);
  processes = [];
  requests = [];
  globalThis.host = {
    platform: "darwin",
    arch: "arm64",
    dataDir: "/plugin-data",
    t: (text) => text,
    setting: () => "",
    storage: {
      get: (key) => storage.get(key),
      set: (key, value) => storage.set(key, value),
      remove: (key) => storage.delete(key),
    },
    spawn: child,
    crypto: { md5: (value) => createHash("md5").update(value).digest("hex") },
  };
  playbackFetch = async (url, options) => {
    requests.push({ url: new URL(url), options });
    return Response.json({ loudness: { lkfs: -18 } });
  };
  // ID-only stream requests also schedule public artwork lookups. Keep these
  // independent of audio mocks/counters; no motion resource exists in this fixture.
  globalThis.fetch = (url, ...args) => new URL(url).hostname === "amp-api.music.apple.com"
    ? Promise.resolve(Response.json({ data: [] })) : playbackFetch(url, ...args);
});

afterEach(() => {
  resetMotionArtwork();
  resetPlayback();
  globalThis.fetch = originalFetch;
});

test("deduplicates one song while sharing the helper between songs", async () => {
  storage.set("mediaUserToken", "old-duplicate-token");
  storage.set("quality", "lossless");
  const [a, b, c] = await Promise.all([stream({ id: "123" }), stream({ id: "123" }), stream({ id: "456" })]);
  assert.deepEqual(a, b);
  assert.notEqual(a.url, c.url);
  assert.equal(a.type, "m4a");
  assert.equal(a.bitRate, 256000);
  assert.equal(a.gain, -2);
  assert.equal(processes.length, 1);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.method, "POST");
  assert.equal(storage.has("mediaUserToken"), false);
  assert.equal(storage.has("quality"), false);
  assert.equal(storage.get("appleMusicAccount"), account);
});

test("recovers from a synchronous spawn failure and a malformed handshake", async () => {
  host.spawn = () => { throw new Error("starting programs is not allowed"); };
  await assert.rejects(stream({ id: "123" }), { code: "setup", message: /settings/ });
  host.spawn = (command) => {
    const process = child(command);
    process.readLine = async () => '{"port":123,"secret":["bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"]}';
    return process;
  };
  await assert.rejects(stream({ id: "123" }), { code: "setup", message: /could not start/ });
  assert.equal(processes[0].killed, true);
  host.spawn = child;
  await stream({ id: "123" });
  assert.equal(processes.length, 2);
});

test("re-registers a song when its helper exits during preparation", async () => {
  const next = playbackFetch;
  playbackFetch = async (...args) => {
    if (processes.length === 1) {
      processes[0].kill();
      throw new TypeError("fetch failed");
    }
    return next(...args);
  };
  const audio = await stream({ id: "123" });
  assert.equal(processes.length, 2);
  assert.equal(new URL(audio.url).port, "28002");
});

test("asks Apple again when the helper reports a stale cached media URL", async () => {
  const urls = [];
  playbackFetch = async (url, options) => {
    urls.push(new URL(url).hostname);
    if (urls.length === 1) return Response.json({ code: "media" }, { status: 502 });
    assert.equal(options.headers.Authorization, `Bearer ${developerToken}`);
    assert.equal(options.headers["X-Apple-Music-User-Token"], account.userToken);
    assert.equal(JSON.parse(options.body).salableAdamId, "123");
    return Response.json({ failureType: "3076" });
  };
  await assert.rejects(stream({ id: "123" }), { code: "unavailable" });
  assert.deepEqual(urls, ["127.0.0.1", "play.music.apple.com"]);
});

test("rejects old requests on sign-out and routes personal uploads to the new account's helper", async () => {
  const registered = Promise.withResolvers();
  const response = Promise.withResolvers();
  playbackFetch = () => {
    registered.resolve();
    return response.promise;
  };
  const old = stream({ id: "123" });
  const rejected = assert.rejects(old, { code: "signIn" });
  await registered.promise;
  signOut();
  assert.equal(processes[0].killed, true);
  assert.equal(storage.has(cacheKey), false);
  storage.set("appleMusicAccount", { ...account, id: "account-b", userToken: "test-user-b" });
  host.platform = "linux";
  host.arch = "amd64";
  playbackFetch = async (url, options) => {
    if (new URL(url).hostname === "play.music.apple.com") {
      assert.equal(options.headers["X-Apple-Music-User-Token"], "test-user-b");
      assert.deepEqual(JSON.parse(options.body), {
        universalLibraryId: "i.upload",
        isLibrary: true,
        language: "en-US",
      });
      return Response.json({ songList: [{ assets: [{ metadata: { fileExtension: "m4a" }, URL: upload }] }] });
    }
    assert.match(new URL(url).pathname, /\/upload\/i\.upload$/);
    assert.deepEqual(JSON.parse(options.body), { url: upload });
    return Response.json({ size: 321 });
  };
  const uploaded = await stream({ id: "i.upload" });
  assert.equal(uploaded.size, 321);
  assert.equal(processes[1].command, "bin/amhelper-linux-x64");
  assert.notEqual(processes[0].config.uploads, processes[1].config.uploads);
  response.resolve(Response.json({}));
  await rejected;
  assert.equal(storage.has(cacheKey), false);
  assert.equal(processes[1].killed, false);
});

test("stops a fresh AAC lookup when the account changes while the playlist is loading", async () => {
  const loading = Promise.withResolvers();
  const playlist = Promise.withResolvers();
  playbackFetch = async (url) => {
    const hostname = new URL(url).hostname;
    if (hostname === "play.music.apple.com") {
      return Response.json({ songList: [{ "hls-playlist-url": "https://media.apple.com/a.m3u8" }] });
    }
    assert.equal(hostname, "media.apple.com", "An expired session must not request a license");
    loading.resolve();
    return playlist.promise;
  };

  const old = stream({ id: "789" });
  const rejected = assert.rejects(old, { code: "signIn" });
  await loading.promise;
  signOut();
  playlist.resolve(new Response([
    "#EXTM3U",
    '#EXT-X-KEY:URI="data:text/plain;base64,AAAA"',
    '#EXT-X-MAP:URI="https://media.apple.com/a.mp4"',
    "#EXTINF:60.0,",
  ].join("\n")));
  await rejected;
  assert.equal(processes.length, 0);
  assert.equal(storage.has(cacheKey), false);
});
