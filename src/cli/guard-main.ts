import { writeSync } from 'node:fs';
import { extname } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { nodeGuardHost } from './guard-host.ts';
import { runGuard } from './guard-runner.ts';
import { threadGuardLoad } from './guard-thread.ts';

/**
 * The entry script hooks.json runs each guard hook through (T1818): `guard-main.js hook <name>`. It imports only
 * Node.js, the runner, its host and the thread starter, and loads the CLI on a worker thread inside the runner (T2433),
 * so a CLI module that fails to load, a throw, a hang, synchronous work past the time limit or a wrong answer blocks the
 * call (exit 2) instead of letting it through. It holds no function of its own: only wiring, so its coverage never
 * hangs on how fast a loaded host answers its specs (T6851).
 */
const host = nodeGuardHost({ process, setTimeout, writeSync, text });

/** `.ts` in a checkout, `.js` in the build: the scripts beside this one carry the same. */
const extension = extname(fileURLToPath(import.meta.url));
/** The CLI's own entry beside this one, which `teamrig open` starts. */
const script = fileURLToPath(new URL(`./main${extension}`, import.meta.url));

void runGuard(process.argv.slice(2), script, threadGuardLoad(new URL(`./guard-worker${extension}`, import.meta.url)), host);
