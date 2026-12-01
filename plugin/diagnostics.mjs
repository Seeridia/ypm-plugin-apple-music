// QuickJS-safe diagnostics. File access belongs to a separate, token-free
// helper instance; failures here must never reject a catalog/playback request.
const maxLineBytes = 4096;
const sessionLimit = 5 * 1024 * 1024;
const queueLimit = 100;
let enabled = false;
let writer;
let draining;
let pending = [];
let sequence = 0;
let acknowledged = 0;
let budgetBytes = 0;
let writtenBytes = 0;
let dropped = 0;
let capped = false;
let retryAt = 0;
let lastError;

export function diagnosticsPath() { return `${host.dataDir}/diagnostics/motion-artwork.log`; }

export function redactDiagnostic(value) {
  let text = String(value ?? "");
  for (const [path, replacement] of [[host.dataDir, "<dataDir>"], [host.dir, "<pluginDir>"]]) {
    if (path) {
      text = text.split(path).join(replacement);
      text = text.split(path.replaceAll("\\", "/")).join(replacement);
    }
  }
  return text
    .replace(/\b(?:https?|file):\/\/[^\s"'<>]+/gi, "<url>")
    .replace(/\b((?:set-)?cookie|(?:proxy-)?authorization)\s*[:=][^\r\n]*/gi, "$1: ***")
    .replace(/("?[\w-]*(?:token|password|passwd|secret)"?\s*[:=]\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s&,;}]+)/gi, "$1***")
    .replace(/\beyJ[\w-]+\.[\w-]+\.[\w-]+/g, "***")
    .replace(/\b[0-9a-f]{32}\b/gi, "<hash>")
    .replace(/[a-z]:[\\/]Users[\\/][^\\/\s"']+/gi, "<user>")
    .replace(/\/(?:Users|home)\/[^/\s"']+/g, "<user>");
}

function clean(value, depth = 0) {
  if (depth > 4) return "<depth limit>";
  if (value == null || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return redactDiagnostic(value).slice(0, 1024);
  if (Array.isArray(value)) return value.slice(0, 20).map(item => clean(item, depth + 1));
  if (typeof value === "object") {
    const result = {};
    for (const key of Object.keys(value).slice(0, 40)) {
      if (/cookie|authorization|token|password|passwd|secret|headers|responseBody/i.test(key)) continue;
      result[key] = clean(value[key], depth + 1);
    }
    return result;
  }
  return undefined;
}

export function diagnosticError(cause) {
  try { return clean({ name: cause?.name, code: cause?.code, status: cause?.status, message: cause?.message ?? String(cause) }); }
  catch { return { message: "Unknown diagnostic error" }; }
}

function stopWriter() {
  const old = writer;
  writer = undefined;
  if (old) {
    try { old.process.closeStdin(); } catch { /* best effort */ }
    try { old.process.kill(); } catch { /* best effort */ }
  }
}

export function diagnosticsEnabled() {
  let next = false;
  try { next = host.setting("diagnostics") === "true"; } catch { /* unavailable during teardown */ }
  if (!next && enabled) {
    dropped += pending.length;
    pending = [];
    stopWriter();
  }
  if (next && !enabled) retryAt = 0;
  enabled = next;
  return enabled;
}

function command() {
  const x64 = host.arch === "amd64" || host.arch === "x64";
  if (host.platform === "windows" && x64) return "bin/amhelper.exe";
  if (host.platform === "darwin" && host.arch === "arm64") return "bin/amhelper";
  if (host.platform === "linux" && x64) return "bin/amhelper-linux-x64";
  throw new Error("Unsupported diagnostics platform");
}

async function readReply(child) {
  let timer;
  try {
    const line = await Promise.race([
      child.readLine(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Diagnostics writer timed out")), 4000); }),
    ]);
    if (!line) throw new Error("Diagnostics writer closed its output");
    return JSON.parse(line);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}

function fail(cause) {
  lastError = diagnosticError(cause);
  retryAt = Date.now() + 60000;
  dropped += pending.length;
  pending = [];
  stopWriter();
}

function startDrain() {
  if (draining || !pending.length || !diagnosticsEnabled() || Date.now() < retryAt) return;
  // Defer spawn and serialization I/O until after the caller has returned.
  draining = Promise.resolve().then(async () => {
    if (!diagnosticsEnabled()) return;
    if (!writer) {
      const attempt = { process: host.spawn(command(), []), state: "starting" };
      writer = attempt;
      void attempt.process.wait().then(code => {
        if (writer === attempt) fail(new Error(`Diagnostics writer exited (${code})`));
      }, cause => { if (writer === attempt) fail(cause); });
      attempt.process.write(JSON.stringify({ diagnostics: `${host.dataDir}/diagnostics` }) + "\n");
      const hello = await readReply(attempt.process);
      if (writer !== attempt || !diagnosticsEnabled()) return;
      if (hello.mode !== "diagnostics" || hello.ready !== true) throw new Error(`Diagnostics writer: ${hello.code ?? "invalid handshake"}`);
      attempt.state = "ready";
      lastError = undefined;
    }
    const attempt = writer;
    while (attempt && writer === attempt && pending.length && diagnosticsEnabled()) {
      const item = pending.shift();
      try {
        attempt.process.write(item.line);
        const reply = await readReply(attempt.process);
        if (writer !== attempt || !diagnosticsEnabled()) return;
        if (reply.ok !== true || reply.seq !== item.seq) throw new Error(`Diagnostics writer: ${reply.code ?? "invalid acknowledgement"}`);
        acknowledged = item.seq;
        writtenBytes += item.bytes;
      } catch (cause) { dropped++; throw cause; }
    }
  }).catch(cause => { if (enabled) fail(cause); }).finally(() => {
    draining = undefined;
    startDrain();
  });
}

export function recordDiagnostic(event, fields = {}, level = "info") {
  try {
    if (!diagnosticsEnabled() || capped) return;
    const seq = ++sequence;
    let entry = { time: new Date().toISOString(), level: String(level).slice(0, 12), event: redactDiagnostic(event).slice(0, 64), seq, fields: clean(fields) };
    let line = JSON.stringify(entry) + "\n";
    if (new TextEncoder().encode(line).length > maxLineBytes) {
      entry.fields = { truncated: true, detail: JSON.stringify(entry.fields).slice(0, 1024) };
      line = JSON.stringify(entry) + "\n";
      while (new TextEncoder().encode(line).length > maxLineBytes) {
        entry.fields.detail = entry.fields.detail.slice(0, Math.floor(entry.fields.detail.length / 2));
        line = JSON.stringify(entry) + "\n";
      }
    }
    let bytes = new TextEncoder().encode(line).length;
    if (budgetBytes + bytes > sessionLimit - 256) {
      capped = true;
      entry = { time: entry.time, level: "warn", event: "diagnostics.capped", seq, fields: { limitBytes: sessionLimit } };
      line = JSON.stringify(entry) + "\n";
      bytes = new TextEncoder().encode(line).length;
    }
    budgetBytes += bytes;
    if (pending.length >= queueLimit) { pending.shift(); dropped++; }
    pending.push({ line, bytes, seq });
    startDrain();
    return seq;
  } catch { /* Logging must not affect plugin results. */ }
}

export function diagnosticsStatus() {
  return {
    enabled: diagnosticsEnabled(), state: writer?.state ?? (lastError ? "failed" : "stopped"),
    platform: host.platform, arch: host.arch,
    path: diagnosticsPath(), pending: pending.length, acknowledged, writtenBytes, dropped,
    capped, retryAt, lastError,
  };
}

// Used only by the explicit menu check, never awaited by catalog/playback.
export async function flushDiagnostics() {
  try {
    if (!diagnosticsEnabled()) return diagnosticsStatus();
    startDrain();
    let timer;
    try {
      if (draining) await Promise.race([draining, new Promise(resolve => { timer = setTimeout(resolve, 4500); })]);
    } finally { if (timer !== undefined) clearTimeout(timer); }
  } catch { /* status below explains failures */ }
  return diagnosticsStatus();
}
