import { writeSync } from 'node:fs';
import { homedir } from 'node:os';
import { extname } from 'node:path';
import { performance } from 'node:perf_hooks';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { BLOCK_REPLIES, blockReply } from '../kit/launcher.ts';
import { nodeGuardHost } from './guard-host.ts';
import { runGuard } from './guard-runner.ts';
import { threadGuardLoad } from './guard-thread.ts';
import { lookUpProgramsOnPathOnly } from './program-lookup.ts';

/**
 * The entry script hooks.json runs each guard hook through (T1818): `guard-main.js hook <name>`. It imports only
 * Node.js, the runner, its host, the thread starter, the kit launcher's block replies and the program lookup; the runner
 * first asks a running `teamrig serve` through the hook client, imported only then (T7567), and else loads the CLI on a
 * worker thread (T2433),
 * so a CLI module that fails to load, a throw, a hang, synchronous work past the time limit or a wrong answer blocks the
 * call (exit 2) instead of letting it through. It holds no function of its own: only wiring, so its coverage never
 * hangs on how fast a loaded host answers its specs (T6851).
 */
/** `.ts` in a checkout, `.js` in the build: the scripts beside this one carry the same. */
const extension = extname(fileURLToPath(import.meta.url));

// Own process on purpose: the guard's entry script sets the lookup of its own process, before it starts any program.
lookUpProgramsOnPathOnly(process.env, process.platform);
const host = nodeGuardHost({
  process,
  setTimeout,
  clock: performance,
  writeSync,
  text,
  homedir,
  blockReply: (argv, event, reason) => blockReply(BLOCK_REPLIES, argv, event, reason),
  loadClient: () => import('../serve/hook-client-node.ts'),
});
/** The CLI's own entry beside this one, which `teamrig open` starts. */
const script = fileURLToPath(new URL(`./main${extension}`, import.meta.url));

void runGuard(process.argv.slice(2), script, threadGuardLoad(new URL(`./guard-worker${extension}`, import.meta.url)), host);
