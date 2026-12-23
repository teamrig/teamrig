import { join, posix, win32 } from 'node:path';
import { UsageError } from "../args.js";
import { EXIT } from "../runtime.js";
import { installedPluginRoot } from "../plugin-root.js";
import { serveReadAnswers } from "./serve-read.js";
import { serveFollow } from "./serve-events.js";
import { EVENTS_PASS_MS } from "./events.js";
import { stopOnSignal } from "../../core/ending-signals.js";
import { privacyProblem } from "../../core/folder-privacy.js";
import { resolveKitHome, SERVE_HOOK_KEY, SERVE_RECORD } from "../../core/home.js";
import { KIT_VERSION } from "../../core/version.js";
import { CurrentVersionReader, newerVersion } from "../../kit/newer-current.js";
import { LruAnswerCache } from "../../serve/answer-cache.js";
import { serveApp, textAnswer } from "../../serve/app.js";
import { ServeCredentials } from "../../serve/credentials.js";
import { EVENTS_PATH, eventsRoute } from "../../serve/events-route.js";
import { OPEN_CODE_KEY, OPEN_PATH } from "../../serve/gate.js";
import { HOOK_COMMANDS } from "../../hooks/exec-guard.js";
import { SET_GUARDS } from "../guard-runner.js";
import { terminalInsideVariables } from "../../open/open-tab.js";
import { hookEnvAllows, hookEnvListOf } from "../../serve/hook-env.js";
import { hookKeyFileText, parseHookKeyFile } from "../../serve/hook-key-file.js";
import { hookRoute } from "../../serve/hook-route.js";
import { hookCallVariablesOf } from "../host.js";
import { pagesRoute } from "../../serve/pages-route.js";
import { READ_PATH, readRoute } from "../../serve/read-route.js";
import { parseServeRecord, reusableService, serveRecordText } from "../../serve/record.js";
/** The folder below the installed plugin's root the app's pages are served from. */
export const APP_FOLDER = 'app';
const HIGHEST_PORT = 65_535;
/**
 * `teamrig serve`: the local service the app reads (docs/design/serve.md). A kit home any account besides the user's
 * can read, or one whose access teamrig cannot judge, refuses the start before anything else (T7185, F2). A start that finds a recorded service which
 * proves it holds the recorded token (T7185, C4) says where it runs and ends; otherwise it mints a token, listens on
 * 127.0.0.1 alone, writes a hook key of its own and its hook route's variable allowlist user-only to
 * `<kit home>/serve-hook.key` (T7567, M1; T7731, C1), records itself user-only in `<kit home>/serve.json` (C3) and serves until Ctrl-C, a kill signal, or
 * `<kit home>/current` naming a newer teamrig than its own (as `events` ends). `--open` hands the browser a one-time
 * open code, never the token (C2). Neither the token nor a code is ever printed. At its end it removes the record only
 * while the record is still its own, so a start that took over after it keeps its own.
 */
export async function serve(args, runtime) {
    const [extra] = args.positionals;
    if (extra !== undefined) {
        throw new UsageError(`unexpected "${extra}": serve takes no words`);
    }
    const wanted = portOf(args.flags.get('port'));
    const open = args.switches.has('open');
    const kitHome = resolveKitHome(runtime.env, runtime.userHome);
    const privacy = await runtime.folderPrivacy.judge(kitHome);
    if (privacy.kind !== 'private') {
        runtime.out.stderr(privacyRefusal(privacy));
        return EXIT.refused;
    }
    const ports = await runtime.serve();
    const store = ports.recordAt(join(kitHome, SERVE_RECORD));
    const reused = await reusableService(store, {
        alive: (pid) => runtime.sessionProcesses.alive(pid),
        askProof: (port, nonce) => ports.askProof(port, nonce),
        mint: ports.mint,
    });
    if (reused !== undefined) {
        runtime.out.stdout(`teamrig serve runs at ${addressOf(reused.port)} (pid ${reused.pid}, teamrig ${reused.version})`);
        if (!open) {
            return EXIT.ok;
        }
        const code = await ports.askOneTimeCode(reused.port, reused.token);
        if (code === undefined) {
            runtime.out.stderr(`FAILED the service at ${addressOf(reused.port)} gave no open code; run teamrig serve --open again`);
            return EXIT.failed;
        }
        return openAt(runtime, ports, reused.port, code);
    }
    const token = ports.mint();
    const hookKey = ports.mint();
    const credentials = new ServeCredentials(token, runtime.clock, ports.mint);
    const envList = hookEnvListOf([...hookCallVariablesOf(runtime), ...(await terminalInsideVariables())], runtime.platform);
    const hooks = ports.hookPool(runtime.self.script);
    let port = 0;
    const handler = serveApp({
        get port() {
            return port;
        },
        credentials,
        routes: new Map([
            [READ_PATH, readRoute(serveReadAnswers(runtime, new LruAnswerCache()))],
            [EVENTS_PATH, eventsRoute({ open: serveFollow(runtime), sleep: runtime.sleep, clock: runtime.clock, passMs: EVENTS_PASS_MS })],
        ]),
        fallback: pagesFallback(runtime),
        hook: hookRoute({ key: hookKey, hookNames: HOOK_ROUTE_NAMES, isAllowedEnv: hookEnvAllows(envList), run: hooks.run }),
    });
    let listening;
    try {
        listening = await ports.listener.listen(wanted ?? 0, handler);
    }
    catch (error) {
        hooks.close();
        runtime.out.stderr(`REFUSED 127.0.0.1:${wanted ?? 0} could not be listened on (${error instanceof Error ? error.message : String(error)}); name a free one with --port, or leave it out for any`);
        return EXIT.refused;
    }
    port = listening.port;
    const hookKeyStore = ports.recordAt(join(kitHome, SERVE_HOOK_KEY));
    const onSignal = stopOnSignal(runtime.signals, runtime.platform);
    try {
        // The key goes down before the record, so a client that reads this start's record never finds a former start's key.
        await hookKeyStore.writePrivate(hookKeyFileText({ key: hookKey, env: envList }));
        await store.writePrivate(serveRecordText({ port, pid: runtime.pid, token, version: KIT_VERSION }));
        runtime.out.stdout(`teamrig serve runs at ${addressOf(port)}; Ctrl-C ends it`);
        if (open) {
            await openAt(runtime, ports, port, credentials.issueOneTimeCode());
        }
        return await served(runtime, kitHome, onSignal.stop);
    }
    finally {
        onSignal.close();
        await listening.close();
        hooks.close();
        await removeIfOwn(store, token);
        await removeKeyIfOwn(hookKeyStore, hookKey);
    }
}
/** Serves until `stop` aborts or `<kit home>/current` moves to a version newer than this one. */
async function served(runtime, kitHome, stop) {
    const current = new CurrentVersionReader(runtime.files, kitHome);
    const atStart = await current.version();
    while (!stop.aborted) {
        await runtime.sleep(EVENTS_PASS_MS);
        if (stop.aborted) {
            break;
        }
        const now = await current.version();
        const superseding = now === atStart ? undefined : newerVersion(now, KIT_VERSION);
        if (superseding !== undefined) {
            runtime.out.stderr(`ENDED teamrig ${superseding} is installed, and this service ran ${KIT_VERSION}; start it again`);
            return EXIT.ok;
        }
    }
    return EXIT.ok;
}
/** Opens the page at `/open` with a one-time code; the code is never printed, so a browser that did not open is told plainly. */
async function openAt(runtime, ports, port, code) {
    const url = `${originOf(port)}${OPEN_PATH}?${new URLSearchParams({ [OPEN_CODE_KEY]: code }).toString()}`;
    if (await ports.openBrowser(url)) {
        return EXIT.ok;
    }
    runtime.out.stderr('FAILED no browser opened on this system; run teamrig serve --open where a browser can open');
    return EXIT.failed;
}
/** The pages from the installed plugin's `app` folder; a run from the source tree has none, so every page is a 404. */
function pagesFallback(runtime) {
    const root = installedPluginRoot(runtime.self.script, runtime.platform === 'win32' ? win32 : posix);
    if (root === undefined) {
        return () => Promise.resolve(textAnswer(404, 'no such path\n'));
    }
    return pagesRoute({ folder: `${root}/${APP_FOLDER}`, files: runtime.fileBytes });
}
/**
 * The refusal of a kit home others can read (T7185, F2): the token is recorded there, so the service neither starts
 * nor reuses one. An open folder names the lines that make it private; one teamrig cannot judge is refused alike.
 */
function privacyRefusal(verdict) {
    const problem = privacyProblem(verdict);
    return verdict.kind === 'open'
        ? `REFUSED ${problem}, and serve records its token there; run: ${verdict.fix.join(' && ')}`
        : `REFUSED ${problem}, and serve records its token there only once it can tell the folder is yours alone`;
}
/** Removes the record only while it still holds this start's token. */
async function removeIfOwn(store, token) {
    const text = await store.read();
    if (text !== undefined && parseServeRecord(text)?.token === token) {
        await store.remove();
    }
}
/**
 * Every word a hook line the hook route takes may name (T7567): each `teamrig hook` command, and each member `hook
 * guards` runs, some of which (sandbox-writer) are no hook alone, so the shell guards' set line is served whole.
 */
export const HOOK_ROUTE_NAMES = new Set([...HOOK_COMMANDS, ...SET_GUARDS]);
/** Removes the hook key file only while it still holds this start's key, as {@link removeIfOwn} does the record. */
async function removeKeyIfOwn(store, key) {
    const text = await store.read();
    if (text !== undefined && parseHookKeyFile(text)?.key === key) {
        await store.remove();
    }
}
function originOf(port) {
    return `http://127.0.0.1:${port}`;
}
function addressOf(port) {
    return `${originOf(port)}/`;
}
/** `--port`: a whole number from 1 to 65535; left out, any free port. */
function portOf(typed) {
    if (typed === undefined) {
        return undefined;
    }
    const port = /^\d{1,5}$/.test(typed) ? Number(typed) : Number.NaN;
    if (!(port >= 1 && port <= HIGHEST_PORT)) {
        throw new UsageError(`--port takes a whole number from 1 to ${HIGHEST_PORT}; got "${typed}"`);
    }
    return port;
}
