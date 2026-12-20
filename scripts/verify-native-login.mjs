import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import * as plugin from "../plugin/index.mjs";

const developerToken = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.test`;
const originalFetch = globalThis.fetch;
let storage;
let processes;
let requests;

function fakeProcess() {
  const lines = [];
  const waiters = [];
  let closed = false;
  const process = {
    write(line) {
      const request = JSON.parse(line);
      const result =
        request.method === "nativeSignIn"
          ? {
              signedIn: true,
              token: "native-token",
              region: "us",
              account: "Listener",
              accountId: "native-id",
              refreshAt: Date.now() + 3_600_000,
            }
          : request.method === "token"
            ? {
                token: "refreshed-token",
                region: "us",
                account: "Listener",
                accountId: "native-id",
                refreshAt: Date.now() + 3_600_000,
              }
            : request.method === "nativeStatus"
              ? { mode: "native", ready: true, regions: ["us"], accounts: [] }
              : { ok: true };
      const response = JSON.stringify({ id: request.id, ok: true, result });
      if (waiters.length) waiters.shift()(response);
      else lines.push(response);
    },
    readLine() {
      if (lines.length) return Promise.resolve(lines.shift());
      if (closed) return Promise.resolve(null);
      return new Promise((resolve) => waiters.push(resolve));
    },
    wait: () => new Promise(() => {}),
    kill() {
      closed = true;
      while (waiters.length) waiters.shift()(null);
    },
    errorOutput: () => "",
  };
  processes.push(process);
  return process;
}

beforeEach(() => {
  storage = new Map([["appleMusicDeveloperToken", developerToken]]);
  processes = [];
  requests = [];
  globalThis.host = {
    platform: "darwin",
    arch: "arm64",
    dataDir: "/plugin-data",
    language: () => "zh-CN",
    t: (text) => text,
    setting: () => "",
    storage: {
      get: (key) => storage.get(key),
      set: (key, value) => storage.set(key, value),
      remove: (key) => storage.delete(key),
    },
    spawn: fakeProcess,
    crypto: { md5: (value) => createHash("md5").update(value).digest("hex") },
  };
  globalThis.fetch = async (url, options) => {
    const parsed = new URL(url);
    requests.push({ url: parsed, options });
    if (parsed.pathname.endsWith("/storefront"))
      return Response.json({ data: [{ id: "us" }] });
    if (parsed.pathname.endsWith("/social-profile"))
      return Response.json({ data: [{ attributes: { name: "Listener" } }] });
    if (parsed.pathname.endsWith("/account"))
      return Response.json({ data: [] });
    return Response.json({ data: [] });
  };
});

afterEach(() => {
  plugin.signOut();
  globalThis.fetch = originalFetch;
});

test("signs in through amhelper JSONL without using webSignIn", async () => {
  const account = await plugin.signIn();
  assert.deepEqual(account, { id: "native-id", name: "Listener" });
  assert.equal(typeof host.webSignIn, "undefined");
  assert.equal(storage.get("appleMusicAccount").source, "native");
  assert.deepEqual(storage.get("nativeAccount"), {
    accountId: "native-id",
    token: "native-token",
    region: "us",
    signedOut: false,
  });
  assert.ok(processes.length >= 1);
  assert.ok(
    requests.some(({ url }) => url.pathname.endsWith("/social-profile")),
  );
});

test("restores a native account and signs out with an explicit local guard", async () => {
  storage.set("nativeAccount", {
    token: "native-token",
    region: "us",
    accountId: "native-id",
    signedOut: false,
  });
  const first = await plugin.account();
  assert.equal(first.name, "Listener");
  plugin.signOut();
  assert.equal(await plugin.account(), null);
  assert.equal(storage.get("nativeAccount").signedOut, true);
  assert.equal(storage.has("appleMusicAccount"), false);
});
