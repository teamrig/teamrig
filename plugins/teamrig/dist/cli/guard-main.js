var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res, err) => function __init() {
  if (err) throw err[0];
  try {
    return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
  } catch (e) {
    throw err = [e], e;
  }
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// plugins/teamrig/dist/serve/hook-signing.js
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
function hookRequestMac(key, nonce, body) {
  return macOf(key, REQUEST_LABEL, nonce, body);
}
function hookAnswerMac(key, nonce, answer) {
  return macOf(key, ANSWER_LABEL, nonce, answer);
}
function isHookAnswerMac(key, nonce, answer, given) {
  return sameMac(given, hookAnswerMac(key, nonce, answer));
}
function macOf(key, label, nonce, bytes) {
  const digest = createHash("sha256").update(bytes).digest();
  return createHmac("sha256", key).update(label).update(nonce).update(digest).digest("base64url");
}
function sameMac(given, wanted) {
  return timingSafeEqual(createHash("sha256").update(given).digest(), createHash("sha256").update(wanted).digest());
}
var HOOK_PATH, HOOK_NONCE_HEADER, HOOK_MAC_HEADER, HOOK_ANSWER_MAC_HEADER, REQUEST_LABEL, ANSWER_LABEL;
var init_hook_signing = __esm({
  "plugins/teamrig/dist/serve/hook-signing.js"() {
    "use strict";
    HOOK_PATH = "/api/hook";
    HOOK_NONCE_HEADER = "x-teamrig-hook-nonce";
    HOOK_MAC_HEADER = "x-teamrig-hook-mac";
    HOOK_ANSWER_MAC_HEADER = "x-teamrig-hook-answer-mac";
    REQUEST_LABEL = "teamrig hook request\n";
    ANSWER_LABEL = "teamrig hook answer\n";
  }
});

// plugins/teamrig/dist/core/ids.js
var init_ids = __esm({
  "plugins/teamrig/dist/core/ids.js"() {
    "use strict";
  }
});

// plugins/teamrig/dist/core/home.js
import { isAbsolute, join } from "node:path";
function resolveKitHome(env, userHome) {
  const fromEnv = env[ENV.home]?.trim();
  return fromEnv ? fromEnv : join(userHome, `.${KIT_NAME}`);
}
var KIT_NAME, ENV, SERVE_RECORD, SERVE_HOOK_KEY;
var init_home = __esm({
  "plugins/teamrig/dist/core/home.js"() {
    "use strict";
    init_ids();
    KIT_NAME = "teamrig";
    ENV = {
      /**
       * Overrides the kit home folder. It is the only override: a plugin user option would reach the hooks
       * but not the `teamrig` commands Claude runs in its Bash tool, so the two would use different homes.
       */
      home: "TEAMRIG_HOME",
      /** The team a command or hook runs for; wins over a `.teamrig.json` pointer. */
      team: "TEAMRIG_TEAM",
      /** The calling session's name when `--session` is not given. */
      session: "TEAMRIG_SESSION",
      /**
       * The token of the host lock a running step holds (`queue`, `merge`, `deploy`), set for the processes it starts:
       * a `teamrig queue` among them, such as a git hook's checks, runs at once under that lock instead of waiting on its parent.
       */
      hostLock: "TEAMRIG_HOST_LOCK",
      /**
       * The file a queued step may write its status to, one JSON object (a merge's read of its checks), set for the
       * processes it starts; `teamrig queue --json` shows it while the step runs.
       */
      stepStatus: "TEAMRIG_STEP_STATUS",
      /**
       * How many processes a queued step should run at once (`CpuFit`), set for the processes it starts: the idle cores for
       * one let in on a host with few, and for a heavy step never more than `host.cpuMaxPct` of the cores. A runner that
       * starts a worker per core reads it. Unset for a small step on an idle host, and where the ceiling limits nothing.
       */
      cpuWorkers: "TEAMRIG_CPU_WORKERS",
      /**
       * The reason `teamrig test --local-why` was given, set for the `teamrig queue` it starts alone: in the command, one
       * shell line, its text would be read as shell. The queue takes it out of its step's environment.
       */
      localWhy: "TEAMRIG_LOCAL_WHY",
      /** The session `teamrig launch` runs Claude Code for: it starts Claude Code again after an automatic restart. */
      launched: "TEAMRIG_LAUNCHED",
      /**
       * How many times longer the kit's wall-clock limits on a child program run, 1 to 20 (time-limit.ts). The check sets
       * it for the specs it runs, so a loaded host slows them without failing them; unset, every limit is as written.
       */
      timeScale: "TEAMRIG_TIME_SCALE"
    };
    SERVE_RECORD = "serve.json";
    SERVE_HOOK_KEY = "serve-hook.key";
  }
});

// plugins/teamrig/dist/core/guards.js
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isStringArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
function isNonNegativeInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}
var init_guards = __esm({
  "plugins/teamrig/dist/core/guards.js"() {
    "use strict";
  }
});

// plugins/teamrig/dist/serve/credentials.js
import { createHash as createHash2, createHmac as createHmac2, randomBytes, timingSafeEqual as timingSafeEqual2 } from "node:crypto";
function proofOf(token, nonce) {
  return createHmac2("sha256", token).update(nonce).digest("base64url");
}
function isProof(token, nonce, given) {
  return timingSafeEqual2(hashOf(given), hashOf(proofOf(token, nonce)));
}
function hashOf(value) {
  return createHash2("sha256").update(value).digest();
}
var init_credentials = __esm({
  "plugins/teamrig/dist/serve/credentials.js"() {
    "use strict";
  }
});

// plugins/teamrig/dist/serve/gate.js
var PROOF_PATH, PROOF_NONCE_KEY;
var init_gate = __esm({
  "plugins/teamrig/dist/serve/gate.js"() {
    "use strict";
    init_hook_signing();
    PROOF_PATH = "/proof";
    PROOF_NONCE_KEY = "n";
  }
});

// plugins/teamrig/dist/serve/hook-env.js
function hookEnvAllows(list) {
  const fold = list.foldCase ? (name) => name.toUpperCase() : (name) => name;
  const allowed = new Set(list.names.map(fold));
  const prefix = fold(list.prefix);
  return (name) => allowed.has(fold(name)) || fold(name).startsWith(prefix) && name.length > prefix.length && !SECRET_NAME.test(name);
}
function parseHookEnvList(value) {
  if (!isRecord(value)) {
    return void 0;
  }
  const { names, prefix, foldCase } = value;
  if (!isStringArray(names) || names.some((name) => name === "") || typeof prefix !== "string" || prefix === "" || typeof foldCase !== "boolean") {
    return void 0;
  }
  return { names, prefix, foldCase };
}
var SECRET_NAME;
var init_hook_env = __esm({
  "plugins/teamrig/dist/serve/hook-env.js"() {
    "use strict";
    init_guards();
    SECRET_NAME = /_(?:TOKEN|KEY|SECRET|PASSWORD)$/i;
  }
});

// plugins/teamrig/dist/serve/hook-key-file.js
function parseHookKeyFile(text2) {
  let value;
  try {
    value = JSON.parse(text2);
  } catch {
    return void 0;
  }
  if (!isRecord(value)) {
    return void 0;
  }
  const { key, env: envValue } = value;
  const env = parseHookEnvList(envValue);
  if (typeof key !== "string" || key === "" || env === void 0) {
    return void 0;
  }
  return { key, env };
}
var init_hook_key_file = __esm({
  "plugins/teamrig/dist/serve/hook-key-file.js"() {
    "use strict";
    init_guards();
    init_hook_env();
  }
});

// plugins/teamrig/dist/core/retry.js
var TRANSIENT_RETRY_DELAYS_MS, REPLACE_RETRY_DELAYS_MS;
var init_retry = __esm({
  "plugins/teamrig/dist/core/retry.js"() {
    "use strict";
    init_guards();
    TRANSIENT_RETRY_DELAYS_MS = [5, 10, 20, 40, 80, 120, 160, 160, 160, 160];
    REPLACE_RETRY_DELAYS_MS = [...TRANSIENT_RETRY_DELAYS_MS, ...Array.from({ length: 18 }, () => 500)];
  }
});

// plugins/teamrig/dist/core/files.js
import { constants } from "node:fs";
var OPEN_READ_NONBLOCKING;
var init_files = __esm({
  "plugins/teamrig/dist/core/files.js"() {
    "use strict";
    init_guards();
    init_retry();
    OPEN_READ_NONBLOCKING = constants.O_RDONLY | ("O_NONBLOCK" in constants ? constants.O_NONBLOCK : 0);
  }
});

// plugins/teamrig/dist/serve/record.js
function parseServeRecord(text2) {
  let value;
  try {
    value = JSON.parse(text2);
  } catch {
    return void 0;
  }
  if (!isRecord(value)) {
    return void 0;
  }
  const { port, pid, token, version } = value;
  if (!isNonNegativeInteger(port) || port < 1 || port > 65535 || !isNonNegativeInteger(pid) || pid < 1) {
    return void 0;
  }
  if (typeof token !== "string" || token === "" || typeof version !== "string") {
    return void 0;
  }
  return { port, pid, token, version };
}
var init_record = __esm({
  "plugins/teamrig/dist/serve/record.js"() {
    "use strict";
    init_files();
    init_guards();
    init_credentials();
  }
});

// plugins/teamrig/dist/serve/hook-client.js
import { join as join2 } from "node:path";
function isServedHook(argv) {
  const [first] = argv;
  const names = argv.slice(1, -2);
  const [flag, host2] = argv.slice(-2);
  return first === "hook" && names.length > 0 && names.every((name) => SERVED_HOOKS.has(name)) && flag === "--host" && host2 !== void 0 && HOST_ID.test(host2);
}
function servePathsOf(env, userHome) {
  const kitHome = resolveKitHome(env, userHome);
  return { record: join2(kitHome, SERVE_RECORD), key: join2(kitHome, SERVE_HOOK_KEY) };
}
function fallback(reason) {
  return { kind: "fallback", reason };
}
async function askServe(call, paths, ports) {
  const recordText = await ports.readText(paths.record);
  const record = recordText === void 0 ? void 0 : parseServeRecord(recordText);
  if (record === void 0) {
    return fallback("no-record");
  }
  const keyText = await ports.readText(paths.key);
  const keyFile = keyText === void 0 ? void 0 : parseHookKeyFile(keyText);
  if (keyFile === void 0) {
    return fallback("no-key");
  }
  const connection = ports.connect(record.port);
  try {
    return await askOn(connection, call, record.token, keyFile, ports);
  } finally {
    connection.close();
  }
}
async function askOn(connection, call, token, keyFile, ports) {
  const { key } = keyFile;
  const deadline = ports.now() + HOOK_CLIENT_WAIT_MS;
  const left = () => Math.max(0, deadline - ports.now());
  const proofNonce = ports.mint();
  const proof = await connection.send({ method: "GET", path: `${PROOF_PATH}?${PROOF_NONCE_KEY}=${proofNonce}`, headers: {}, timeoutMs: left() });
  if (proof === void 0) {
    return fallback("unreachable");
  }
  if (proof.status !== 200 || !isProof(token, proofNonce, new TextDecoder().decode(proof.body).trim())) {
    return fallback("no-proof");
  }
  const nonce = ports.mint();
  const body = JSON.stringify({ ...call, env: sentEnvOf(call.env, hookEnvAllows(keyFile.env)) });
  const headers = { "content-type": "application/json", [HOOK_NONCE_HEADER]: nonce, [HOOK_MAC_HEADER]: hookRequestMac(key, nonce, body) };
  const reply = await connection.send({ method: "POST", path: HOOK_PATH, headers, body, timeoutMs: left() });
  if (reply === void 0) {
    return fallback("unreachable");
  }
  if (reply.status !== 200) {
    return fallback("refused");
  }
  if (reply.answerMac === void 0 || !isHookAnswerMac(key, nonce, reply.body, reply.answerMac)) {
    return fallback("unsigned");
  }
  const answer = answerOf(reply.body);
  return answer === void 0 ? fallback("malformed") : { kind: "answered", ...answer };
}
function answerOf(bytes) {
  let value;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return void 0;
  }
  if (!isRecord(value)) {
    return void 0;
  }
  const { stdout, stderr, exitCode } = value;
  if (typeof stdout !== "string" || typeof stderr !== "string" || typeof exitCode !== "number" || !Number.isSafeInteger(exitCode)) {
    return void 0;
  }
  return { stdout, stderr, exitCode };
}
function sentEnvOf(env, allows) {
  const sent = [];
  for (const [name, value] of Object.entries(env)) {
    if (value !== void 0 && allows(name)) {
      sent.push([name, value]);
    }
  }
  return Object.fromEntries(sent);
}
var SERVED_HOOKS, HOST_ID, HOOK_CLIENT_WAIT_MS;
var init_hook_client = __esm({
  "plugins/teamrig/dist/serve/hook-client.js"() {
    "use strict";
    init_home();
    init_guards();
    init_credentials();
    init_gate();
    init_hook_env();
    init_hook_key_file();
    init_hook_signing();
    init_record();
    SERVED_HOOKS = /* @__PURE__ */ new Set([
      "guards",
      "push-guard",
      "package-guard",
      "secret-guard",
      "db-write-guard",
      "exec-guard",
      "pass-record-guard",
      "install-guard",
      "service-role-guard",
      "picker-guard",
      "readonly-allow",
      "route-allow",
      "sandbox-writer",
      "cold-send",
      "helper-gate",
      "after",
      "secret-redact",
      "loop-nudge",
      "missing-cli",
      "failed-send",
      "route-reminder",
      "tool-end",
      "tab-status"
    ]);
    HOST_ID = /^[a-z][a-z0-9-]{0,63}$/;
    HOOK_CLIENT_WAIT_MS = 3500;
  }
});

// plugins/teamrig/dist/serve/hook-client-node.js
var hook_client_node_exports = {};
__export(hook_client_node_exports, {
  HOOK_ANSWER_LIMIT: () => HOOK_ANSWER_LIMIT,
  nodeAskServe: () => nodeAskServe,
  nodeHookClientPorts: () => nodeHookClientPorts,
  nodeHookConnection: () => nodeHookConnection
});
import { randomBytes as randomBytes2 } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Agent, request } from "node:http";
function nodeAskServe(argv, stdin, context, ports = nodeHookClientPorts()) {
  if (!isServedHook(argv)) {
    return Promise.resolve({ kind: "fallback", reason: "not-served" });
  }
  const call = { argv, stdin, cwd: context.cwd, env: context.env, callerPid: context.callerPid, parentPid: context.parentPid };
  return askServe(call, servePathsOf(context.env, context.userHome), ports);
}
function nodeHookConnection(port, limit = HOOK_ANSWER_LIMIT) {
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  let first;
  const takes = (socket) => {
    first ??= socket;
    return socket === first;
  };
  return {
    send: (sent) => sendOn({ agent, port, limit, takes }, sent),
    close: () => agent.destroy()
  };
}
function sendOn({ agent, port, limit, takes }, sent) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (reply) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(reply);
      }
    };
    const headers = { ...sent.headers };
    if (sent.body !== void 0) {
      headers["content-length"] = String(Buffer.byteLength(sent.body));
    }
    const asked = request({ host: LOOPBACK, port, path: sent.path, method: sent.method, headers, agent }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > limit) {
          asked.destroy();
          finish(void 0);
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        const mac = response.headers[HOOK_ANSWER_MAC_HEADER];
        finish({ status: response.statusCode ?? 0, answerMac: typeof mac === "string" ? mac : void 0, body: Buffer.concat(chunks) });
      });
      response.on("error", () => finish(void 0));
    });
    const timer = setTimeout(() => {
      asked.destroy();
      finish(void 0);
    }, sent.timeoutMs);
    asked.on("error", () => finish(void 0));
    asked.once("socket", (socket) => {
      if (takes(socket)) {
        asked.end(sent.body);
        return;
      }
      asked.destroy();
      finish(void 0);
    });
  });
}
function nodeHookClientPorts() {
  return {
    readText: async (path) => {
      try {
        return await readFile(path, "utf8");
      } catch {
        return void 0;
      }
    },
    connect: (port) => nodeHookConnection(port),
    mint: () => randomBytes2(32).toString("base64url"),
    now: () => performance.now()
  };
}
var LOOPBACK, HOOK_ANSWER_LIMIT;
var init_hook_client_node = __esm({
  "plugins/teamrig/dist/serve/hook-client-node.js"() {
    "use strict";
    init_hook_signing();
    init_hook_client();
    LOOPBACK = "127.0.0.1";
    HOOK_ANSWER_LIMIT = 4 * 1024 * 1024;
  }
});

// plugins/teamrig/dist/cli/guard-main.js
import { writeSync } from "node:fs";
import { homedir } from "node:os";
import { extname } from "node:path";
import { performance as performance2 } from "node:perf_hooks";
import { text } from "node:stream/consumers";
import { fileURLToPath } from "node:url";
import { BLOCK_REPLIES, blockReply } from "../kit/launcher.js";

// plugins/teamrig/dist/cli/guard-host.js
import { writeWhole } from "../kit/launcher.js";
function nodeGuardHost(deps) {
  const own = deps.process;
  let answered = false;
  const writeAnswer = (fd, bytes, offset) => {
    const written = deps.writeSync(fd, bytes, offset);
    answered ||= written > 0;
    return written;
  };
  return {
    onFatal: (listener) => {
      own.on("uncaughtException", listener);
      own.on("unhandledRejection", listener);
    },
    startLimit: (ms, fire) => {
      const timer = deps.setTimeout(fire, ms);
      return { release: () => timer.unref() };
    },
    now: () => deps.clock.now(),
    write: (text2) => writeWhole(writeAnswer, 1, text2),
    writeError: (text2) => writeWhole(deps.writeSync, 2, text2),
    blockReply: (argv, event, reason) => answered ? void 0 : deps.blockReply(argv, event, reason),
    exit: (code) => own.exit(code),
    setExitCode: (code) => {
      own.exitCode = code;
    },
    readStdin: () => deps.text(own.stdin),
    askServe: async (argv, stdin) => {
      const client = await deps.loadClient();
      return client.nodeAskServe(argv, stdin, { env: own.env, cwd: own.cwd(), callerPid: own.pid, parentPid: own.ppid, userHome: deps.homedir() });
    }
  };
}

// plugins/teamrig/dist/cli/guard-runner.js
var GUARD_LIMIT_MS = 12e3;
function causeText(cause) {
  const text2 = cause instanceof Error ? cause.message : String(cause);
  return text2.split(/\r?\n/, 1)[0] ?? "";
}
function isJsonObject(text2) {
  try {
    const parsed = JSON.parse(text2);
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed);
  } catch {
    return false;
  }
}
var UPDATE_FIX = "update the teamrig plugin and restart the session; if that does not clear it, tell your lead.";
var SLOW_FIX = "retry the call; if every call times out, the host is overloaded or the guard hangs: tell your lead.";
var QUOTE_CHARS = 200;
function blocked(subject, what, fix) {
  return {
    exitCode: 2,
    stdout: "",
    stderr: `teamrig blocked this call: its ${subject} ${what}, and a guard that cannot answer must not let a call through. Fix: ${fix}
`
  };
}
function judgeGuard(subject, outcome) {
  switch (outcome.kind) {
    case "load-failed":
      return blocked(subject, `could not load (${causeText(outcome.cause)})`, UPDATE_FIX);
    case "crashed":
      return blocked(subject, `crashed (${causeText(outcome.cause)})`, UPDATE_FIX);
    case "timed-out":
      return blocked(subject, `gave no answer within ${outcome.limitMs / 1e3} s`, SLOW_FIX);
    case "not-a-hook":
      return {
        exitCode: 2,
        stdout: "",
        stderr: `teamrig blocked this run: the guard entry runs only \`hook <name>\` or \`hook guards <name> ...\`, never ${JSON.stringify(outcome.argv.join(" ").slice(0, QUOTE_CHARS))}; run other commands through \`teamrig\`.
`
      };
    case "answered":
      break;
  }
  const text2 = outcome.stdout.join("\n");
  if (outcome.code === 2) {
    return { exitCode: 2, stdout: "", stderr: text2.trim() === "" ? "" : `${text2}
` };
  }
  if (outcome.code !== 0) {
    return blocked(subject, `ended with exit ${outcome.code}`, UPDATE_FIX);
  }
  if (text2.trim() === "") {
    return { exitCode: 0, stdout: "", stderr: "" };
  }
  if (!isJsonObject(text2)) {
    return blocked(subject, `printed something other than its JSON answer (${JSON.stringify(text2.slice(0, QUOTE_CHARS))})`, UPDATE_FIX);
  }
  return { exitCode: 0, stdout: `${text2}
`, stderr: "" };
}
var GUARD_HOOKS = /* @__PURE__ */ new Set([
  "push-guard",
  "package-guard",
  "secret-guard",
  "db-write-guard",
  "exec-guard",
  "pass-record-guard",
  "install-guard",
  "service-role-guard",
  "cold-send",
  "helper-gate",
  "picker-guard"
]);
var GUARD_SET_HOOK = "guards";
var SET_GUARDS = /* @__PURE__ */ new Set([
  "push-guard",
  "package-guard",
  "secret-guard",
  "db-write-guard",
  "exec-guard",
  "pass-record-guard",
  "install-guard",
  "service-role-guard",
  "picker-guard",
  "readonly-allow",
  "route-allow",
  "sandbox-writer"
]);
var HOST_FLAG = "--host";
var HOST_ID_WORD = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;
var HOST_EVENT_FLAG = "--host-event";
var HOST_EVENT_WORD = /^[A-Za-z]+$/u;
var ANSWER_LIMIT_FLAG = "--answer-within";
var ANSWER_LIMIT_WORD = /^[1-9][0-9]{0,2}$/u;
var GUARD_EVENT = "PreToolUse";
var HOOK_FLAGS = /* @__PURE__ */ new Map([
  [HOST_FLAG, HOST_ID_WORD],
  [HOST_EVENT_FLAG, HOST_EVENT_WORD],
  [ANSWER_LIMIT_FLAG, ANSWER_LIMIT_WORD]
]);
function guardsOf(argv) {
  const [group, name, ...after] = argv;
  if (group !== "hook" || name === void 0) {
    return void 0;
  }
  if (name !== GUARD_SET_HOOK) {
    return GUARD_HOOKS.has(name) ? { guards: [name], flags: after } : void 0;
  }
  const end = after.findIndex((word) => word.startsWith("--"));
  const guards = end === -1 ? after : after.slice(0, end);
  const named = guards.length > 0 && new Set(guards).size === guards.length && guards.every((guard) => SET_GUARDS.has(guard));
  return named ? { guards, flags: after.slice(guards.length) } : void 0;
}
function hookFlagsOk(flags) {
  if (flags.length % 2 !== 0) {
    return false;
  }
  const seen = /* @__PURE__ */ new Set();
  for (let index = 0; index < flags.length; index += 2) {
    const flag = flags[index] ?? "";
    const shape = HOOK_FLAGS.get(flag);
    const value = flags[index + 1] ?? "";
    if (shape === void 0 || seen.has(flag) || !shape.test(value)) {
      return false;
    }
    seen.add(flag);
  }
  return true;
}
function isHookArgv(argv) {
  const named = guardsOf(argv);
  return named !== void 0 && hookFlagsOk(named.flags);
}
function guardLimitMs(argv) {
  const at = argv.indexOf(ANSWER_LIMIT_FLAG);
  const seconds = at === -1 ? "" : argv[at + 1] ?? "";
  return ANSWER_LIMIT_WORD.test(seconds) ? Number(seconds) * 1e3 : GUARD_LIMIT_MS;
}
function withoutAnswerLimit(argv) {
  const at = argv.indexOf(ANSWER_LIMIT_FLAG);
  return at === -1 ? argv : [...argv.slice(0, at), ...argv.slice(at + 2)];
}
function guardSubject(argv) {
  const guards = guardsOf(argv)?.guards ?? [];
  if (argv[1] !== GUARD_SET_HOOK) {
    return `${guards[0] ?? argv[1] ?? "hook"} guard`;
  }
  const last = guards.at(-1) ?? "";
  return guards.length <= 1 ? `guards ${last}` : `guards ${guards.slice(0, -1).join(", ")} and ${last}`;
}
async function askedServe(argv, readStdin, host2) {
  try {
    const asked = await host2.askServe(argv, await readStdin());
    return asked.kind === "answered" ? asked : void 0;
  } catch {
    return void 0;
  }
}
function tell(argv, verdict, host2) {
  if (verdict.stdout !== "") {
    host2.write(verdict.stdout);
  }
  if (verdict.stderr !== "") {
    host2.writeError(verdict.stderr);
  }
  if (verdict.exitCode === 0) {
    return 0;
  }
  const at = argv.indexOf(HOST_EVENT_FLAG);
  const event = at === -1 ? GUARD_EVENT : argv[at + 1] ?? GUARD_EVENT;
  const reply = host2.blockReply(argv, event, verdict.stderr.trim() === "" ? "teamrig blocked this call" : verdict.stderr.trim());
  if (reply === void 0) {
    return 2;
  }
  try {
    host2.write(`${reply}
`);
    return 0;
  } catch {
    return 2;
  }
}
async function runGuard(argv, script2, load, host2, limitMs = guardLimitMs(argv)) {
  if (!isHookArgv(argv)) {
    host2.exit(tell(argv, judgeGuard("entry", { kind: "not-a-hook", argv }), host2));
    return;
  }
  const subject = guardSubject(argv);
  const hookLine = withoutAnswerLimit(argv);
  let told;
  const settle = (outcome) => told ??= tell(argv, judgeGuard(subject, outcome), host2);
  const end = (outcome) => host2.exit(settle(outcome));
  host2.onFatal((cause) => end({ kind: "crashed", cause }));
  const startedAt = host2.now();
  const limits = [host2.startLimit(limitMs, () => end({ kind: "timed-out", limitMs }))];
  const releaseLimits = () => limits.forEach((limit) => limit.release());
  let shortestMs = limitMs;
  const shorten = (ms) => {
    if (told !== void 0 || ms >= shortestMs) {
      return;
    }
    shortestMs = ms;
    const fire = () => {
      if (told === void 0) {
        end({ kind: "timed-out", limitMs: ms });
      }
    };
    limits.push(host2.startLimit(Math.max(0, ms - (host2.now() - startedAt)), fire));
  };
  let stdinRead;
  const readStdin = () => stdinRead ??= host2.readStdin();
  const served = await askedServe(hookLine, readStdin, host2);
  if (served !== void 0) {
    if (served.stderr !== "") {
      host2.writeError(served.stderr);
    }
    host2.setExitCode(settle({ kind: "answered", code: served.exitCode, stdout: served.stdout === "" ? [] : [served.stdout.replace(/\n$/u, "")] }));
    releaseLimits();
    return;
  }
  let main;
  try {
    main = await load();
  } catch (cause) {
    end({ kind: "load-failed", cause });
    return;
  }
  const stdout = [];
  const entry = { out: { stdout: (line) => stdout.push(line), stderr: (line) => host2.writeError(`${line}
`) }, script: script2, readStdin, guardLimit: shorten };
  try {
    const code = await main(hookLine, entry);
    host2.setExitCode(settle({ kind: "answered", code, stdout }));
    releaseLimits();
  } catch (cause) {
    end({ kind: "crashed", cause });
  }
}

// plugins/teamrig/dist/cli/guard-thread.js
import { Worker } from "node:worker_threads";

// plugins/teamrig/dist/cli/guard-thread-messages.js
function isFields(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function isGuardThreadMessage(value) {
  if (!isFields(value)) {
    return false;
  }
  switch (value["kind"]) {
    case "loaded":
      return true;
    case "load-failed":
    case "crashed":
      return typeof value["message"] === "string";
    case "stdout":
    case "stderr":
      return typeof value["line"] === "string";
    case "limit":
      return typeof value["ms"] === "number" && Number.isFinite(value["ms"]) && value["ms"] > 0;
    case "answered":
      return typeof value["code"] === "number";
    default:
      return false;
  }
}

// plugins/teamrig/dist/cli/guard-thread.js
function threadGuardLoad(workerScript) {
  return () => new Promise((loaded, loadFailed) => {
    const worker = new Worker(workerScript);
    let run;
    let failure;
    const fail = (cause) => {
      failure ??= { cause };
      loadFailed(failure.cause);
      run?.reject(failure.cause);
    };
    const main = async (argv, entry) => {
      const input = await entry.readStdin();
      return new Promise((resolve, reject) => {
        if (failure !== void 0) {
          reject(failure.cause);
          return;
        }
        run = { entry, resolve, reject };
        const ask = { argv: [...argv], script: entry.script, input };
        worker.postMessage(ask);
      });
    };
    worker.on("message", (value) => {
      if (!isGuardThreadMessage(value)) {
        fail(new Error("its thread sent a message the entry cannot read"));
        return;
      }
      switch (value.kind) {
        case "loaded":
          loaded(main);
          return;
        case "load-failed":
        case "crashed":
          fail(new Error(value.message));
          return;
        case "stdout":
          run?.entry.out.stdout(value.line);
          return;
        case "stderr":
          run?.entry.out.stderr(value.line);
          return;
        case "limit":
          run?.entry.guardLimit?.(value.ms);
          return;
        case "answered":
          run?.resolve(value.code);
          return;
      }
    });
    let thrown;
    worker.on("error", (cause) => {
      thrown = { cause };
    });
    worker.on("exit", (code) => fail(thrown === void 0 ? new Error(`its thread ended with exit ${code} before it answered`) : thrown.cause));
  });
}

// plugins/teamrig/dist/cli/guard-main.js
var extension = extname(fileURLToPath(import.meta.url));
var host = nodeGuardHost({
  process,
  setTimeout,
  clock: performance2,
  writeSync,
  text,
  homedir,
  blockReply: (argv, event, reason) => blockReply(BLOCK_REPLIES, argv, event, reason),
  loadClient: () => Promise.resolve().then(() => (init_hook_client_node(), hook_client_node_exports))
});
var script = fileURLToPath(new URL(`./main${extension}`, import.meta.url));
void runGuard(process.argv.slice(2), script, threadGuardLoad(new URL(`./guard-worker${extension}`, import.meta.url)), host);
