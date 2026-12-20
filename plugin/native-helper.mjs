// Small JSONL client for the native MyGo amhelper. It is deliberately kept
// separate from the HTTP playback helper so the stream contract stays stable.

function codedError(code, message) {
  return Object.assign(new Error(host.t(message)), { code });
}

function program() {
  const x64 =
    host.arch === "amd64" || host.arch === "x64" || host.arch === "x86_64";
  if (host.platform === "windows" && x64) return "bin/amhelper-native.exe";
  if (host.platform === "darwin" && host.arch === "arm64")
    return "bin/amhelper-native";
  if (host.platform === "darwin" && x64) return "bin/amhelper-native-macos-x64";
  if (host.platform === "linux" && x64) return "bin/amhelper-native-linux-x64";
  throw codedError(
    "unsupported",
    "Apple Music native sign-in supports Windows x64, macOS Apple Silicon and Intel, and Linux x64.",
  );
}

function setupError(cause) {
  if (cause?.code) return cause;
  if (/allow/i.test(cause?.message ?? "")) {
    return codedError(
      "setup",
      "Allow Apple Music to start programs in its settings, to sign in to Apple Music.",
    );
  }
  return codedError(
    "setup",
    "The Apple Music native sign-in helper could not start. Check the plugin's permission to run programs and the helper's executable permission.",
  );
}

function rpcError(envelope) {
  const detail = envelope?.error ?? {};
  const code = ["signIn", "setup", "unsupported", "unavailable"].includes(
    detail.code,
  )
    ? detail.code
    : "setup";
  return codedError(
    code,
    detail.message || "Apple Music native sign-in failed.",
  );
}

function config() {
  const native = host.storage.get("nativeAccount") ?? {};
  return {
    dataDir: host.dataDir,
    authMode: "native",
    accountId: native.accountId ?? "",
    signedOut: native.signedOut === true,
    language: host.language() === "zh-CN" ? "zh-Hans-CN" : "en-US",
  };
}

async function spawnHelper(command, args) {
  try {
    return host.spawn(command, args);
  } catch (cause) {
    if (
      host.platform === "windows" ||
      command.endsWith(".exe") ||
      !host.dir?.startsWith("/") ||
      cause?.message !== `spawn: ${command} was not found`
    )
      throw cause;
    const repair = host.spawn("/bin/chmod", ["u+x", `${host.dir}/${command}`]);
    let timer;
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(null), 3000);
    });
    const code = await Promise.race([repair.wait(), timeout]);
    clearTimeout(timer);
    if (code === null) repair.kill();
    if (code !== 0)
      throw new Error("Could not restore native sign-in helper permission");
    return host.spawn(command, args);
  }
}

async function withHelper(action) {
  let process;
  const pending = new Map();
  let nextId = 1;
  let stopped = false;

  const rejectAll = (cause) => {
    stopped = true;
    for (const item of pending.values()) {
      clearTimeout(item.timer);
      item.reject(cause);
    }
    pending.clear();
  };

  try {
    process = await spawnHelper(program(), ["--remote"]);
    void (async () => {
      try {
        for (;;) {
          const line = await process.readLine();
          if (line === null) break;
          if (!line.trim()) continue;
          let message;
          try {
            message = JSON.parse(line);
          } catch {
            continue;
          }
          if (typeof message.id !== "number") continue;
          const item = pending.get(message.id);
          if (!item) continue;
          pending.delete(message.id);
          clearTimeout(item.timer);
          if (message.ok) item.resolve(message.result);
          else item.reject(rpcError(message));
        }
      } catch (cause) {
        rejectAll(setupError(cause));
        return;
      }
      if (!stopped)
        rejectAll(
          setupError(new Error(process.errorOutput?.() || "amhelper exited")),
        );
    })();

    const call = (method, params = {}, timeoutMs = 30_000) => {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(
            codedError(
              "setup",
              `Apple Music native sign-in timed out (${method}).`,
            ),
          );
        }, timeoutMs);
        pending.set(id, { resolve, reject, timer });
        try {
          process.write(JSON.stringify({ id, method, params }) + "\n");
        } catch (cause) {
          clearTimeout(timer);
          pending.delete(id);
          reject(setupError(cause));
        }
      });
    };

    await call("hello", {}, 5_000);
    await call("configure", config(), 10_000);
    return await action(call);
  } catch (cause) {
    throw setupError(cause);
  } finally {
    stopped = true;
    for (const item of pending.values()) clearTimeout(item.timer);
    pending.clear();
    try {
      process?.kill();
    } catch {}
  }
}

export async function nativeSignIn() {
  const result = await withHelper((call) =>
    call("nativeSignIn", { language: host.language() }, 600_000),
  );
  if (!result?.signedIn || typeof result.token !== "string" || !result.token) {
    throw codedError("signIn", "Apple Music didn't sign you in.");
  }
  return result;
}

export async function nativeToken(accountId = "", refresh = false) {
  const result = await withHelper((call) =>
    call("token", { account: accountId, refresh }, 60_000),
  );
  if (!result?.token || typeof result.token !== "string") {
    throw codedError(
      "signIn",
      "Apple Music did not return a media user token.",
    );
  }
  return result;
}

export async function nativeSignOut(accountId = "") {
  if (!accountId) return;
  try {
    await withHelper((call) => call("signOut", { account: accountId }, 15_000));
  } catch {
    // Local plugin state is still cleared when the helper has already exited.
  }
}
