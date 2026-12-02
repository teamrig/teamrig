import { join } from 'node:path';
import { FIND_TEAMRIG_CLI } from '../core/launcher-script.ts';
import { CACHE_FIELDS_FILE, CACHED_LINE_MS, CACHED_LINES_FOLDER, STATUS_LINE_CACHE_FOLDER, STATUS_LINE_CACHE_FORMAT } from './cache.ts';

/** The launcher's place under the kit home: `<kit home>/bin/statusline.mjs`. */
export function launcherPath(kitHome: string): string {
  return join(kitHome, 'bin', 'statusline.mjs');
}

/** The cache's names and time the launcher reads, as src/statusline/cache.ts sets them. */
const CACHE_NAMES = JSON.stringify({
  folder: STATUS_LINE_CACHE_FOLDER,
  fields: CACHE_FIELDS_FILE,
  lines: CACHED_LINES_FOLDER,
  ms: CACHED_LINE_MS,
  v: STATUS_LINE_CACHE_FORMAT,
});

/**
 * The launcher `teamrig statusline install` writes. Claude Code's settings name this file because it never
 * moves, while the version and plugin folders change with every version. On each run it finds teamrig's CLI
 * (FIND_TEAMRIG_CLI: the kit launcher, else Claude Code's plugin) and runs `teamrig statusline` (with `--pass` when
 * given) on the same input. It always exits 0, so a missing version or a failed run never breaks the status bar;
 * with `--pass` it then passes the input on itself, so the status line after it still runs. The text
 * carries no kit version: it changes only when its own logic does, so an update leaves it alone.
 *
 * Starting the CLI costs about half a second of CPU, and a busy session redraws several times a second (T6352). So
 * the launcher keys each run by the values of the fields the core named in `fields.json` (src/statusline/cache.ts)
 * and keeps the core's output per session; while the key holds and the line is younger than `CACHED_LINE_MS`, it
 * shows that line again (with `--pass`, the current input) without starting the CLI. No `fields.json`, an input it
 * cannot read or a session id that is no plain file name: it runs the CLI, as before. A cache it cannot read or write
 * is skipped, never breaking the bar.
 */
export const LAUNCHER_SCRIPT = String.raw`// Written by "teamrig statusline install"; "teamrig statusline uninstall" removes it.
// Runs "teamrig statusline" (the kit launcher, else Claude Code's plugin) on Claude Code's status input,
// showing its last line again while the fields it is drawn from hold.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const pass = process.argv.includes('--pass');
let input = '';
try {
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) input += chunk;
} catch {}

${FIND_TEAMRIG_CLI}

const CACHE = ${CACHE_NAMES};

function valueAt(record, path) {
  let value = record;
  for (const step of path) {
    if (value === null || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, step)) return undefined;
    value = value[step];
  }
  return value;
}

function isPath(path) {
  return Array.isArray(path) && path.length > 0 && path.every((step) => typeof step === 'string');
}

function cacheOf() {
  try {
    const dir = join(dirname(dirname(fileURLToPath(import.meta.url))), CACHE.folder);
    const named = JSON.parse(readFileSync(join(dir, CACHE.fields), 'utf8'));
    if (named?.v !== CACHE.v || !isPath(named.session) || !Array.isArray(named.fields) || !named.fields.every(isPath)) return undefined;
    const status = JSON.parse(input);
    const session = valueAt(status, named.session);
    if (typeof session !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(session) || session === '.' || session === '..') return undefined;
    const key = JSON.stringify(named.fields.map((path) => valueAt(status, path) ?? null));
    return { file: join(dir, CACHE.lines, session + '.json'), key };
  } catch {
    return undefined;
  }
}

function cachedLine(cache, now) {
  if (cache === undefined) return undefined;
  try {
    const entry = JSON.parse(readFileSync(cache.file, 'utf8'));
    const age = now - entry?.at;
    const fresh = entry?.v === CACHE.v && entry.key === cache.key && entry.pass === pass && typeof entry.out === 'string' && age >= 0 && age < CACHE.ms;
    return fresh ? entry.out : undefined;
  } catch {
    return undefined;
  }
}

function keepLine(cache, out, at) {
  if (cache === undefined) return;
  const temp = cache.file + '.' + process.pid + '.tmp';
  try {
    mkdirSync(dirname(cache.file), { recursive: true });
    writeFileSync(temp, JSON.stringify({ v: CACHE.v, key: cache.key, at, pass, out: pass ? '' : out }));
    renameSync(temp, cache.file);
  } catch {
    try {
      rmSync(temp, { force: true });
    } catch {}
  }
}

const cache = cacheOf();
const started = Date.now();
const cached = cachedLine(cache, started);
if (cached !== undefined) {
  process.stdout.write(pass ? input.replace(/\r?\n$/, '') + '\n' : cached);
} else {
  const main = teamrigCli();
  const run = main === undefined
    ? undefined
    : spawnSync(process.execPath, [main, 'statusline', ...(pass ? ['--pass'] : [])], { input, encoding: 'utf8', windowsHide: true });
  if (run?.stderr) process.stderr.write(run.stderr);
  if (run !== undefined && run.status === 0) {
    process.stdout.write(run.stdout);
    keepLine(cache, run.stdout, started);
  } else {
    const problem = main === undefined ? 'teamrig not found' : 'teamrig failed';
    process.stderr.write('teamrig statusline: ' + problem + '\n');
    process.stdout.write(pass ? input : problem + '\n');
  }
}
`;
