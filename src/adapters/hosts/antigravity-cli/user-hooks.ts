/**
 * teamrig's handlers in the person's own Antigravity CLI hooks file, `~/.gemini/config/hooks.json`.
 *
 * Antigravity loads named top-level hook groups from `hooks.json`, so teamrig keeps all of its handlers under the
 * `teamrig` key and leaves every other group in the file untouched.
 */

import { posix, win32 } from 'node:path';
import {
  isRecord,
  skippedUserHookLine,
  userHooksCounts,
  type HostDeps,
  type HostUserHooks,
  type JsonRecord,
  type UserHooksAnswer,
} from '../../../plugin-api/index.ts';
import { antigravityHooksFile, type HookShell } from './hooks-file.ts';
import { hostPaths } from './paths.ts';

const GROUP_NAME = 'teamrig';
const HOOKS_FILE = 'hooks.json';
/** A group's own switch: agy runs none of the group's handlers when it is false, as the person sets it in /hooks. */
const ENABLED_KEY = 'enabled';
/** Told on every merge while the person keeps the group off, so the guards being off is never silent. */
const GROUP_OFF =
  `every handler: the ${GROUP_NAME} group is off ("${ENABLED_KEY}": false, as set in /hooks) and is kept so, ` +
  `so none of teamrig's guards run in Antigravity until it is set back to true`;
/**
 * agy's App and IDE read the same `~/.gemini/config/hooks.json` as the CLI (agy's hooks.md), so teamrig's handlers
 * run in their agent sessions too.
 */
const AFTER_WRITE = [
  "Antigravity's App and IDE read this hooks file too, so teamrig's hooks also run in their agent sessions; start a new Antigravity session to load them",
];

/** The person's own `enabled: false` on teamrig's group, kept through a merge; empty when the group is on. */
function personSwitch(existing: unknown): JsonRecord {
  return isRecord(existing) && existing[ENABLED_KEY] === false ? { [ENABLED_KEY]: false } : {};
}

function collectHandlers(group: unknown): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  if (!isRecord(group)) return found;
  for (const [event, value] of Object.entries(group)) {
    if (!Array.isArray(value)) continue;
    for (const entry of value) {
      if (!isRecord(entry)) continue;
      if (Array.isArray(entry['hooks'])) {
        const matcher = typeof entry['matcher'] === 'string' ? entry['matcher'] : null;
        for (const handler of entry['hooks']) addHandler(found, event, matcher, handler);
      } else {
        addHandler(found, event, null, entry);
      }
    }
  }
  return found;
}

function addHandler(found: Map<string, string>, event: string, matcher: string | null, handler: unknown): void {
  if (!isRecord(handler) || typeof handler['command'] !== 'string') return;
  const base = JSON.stringify([event, matcher, handler['command']]);
  let key = base;
  for (let repeat = 2; found.has(key); repeat += 1) key = `${base}#${repeat}`;
  found.set(key, JSON.stringify(handler));
}

function merged(current: JsonRecord, source: unknown, pluginRoot: string, shell: HookShell): UserHooksAnswer {
  const existing = current[GROUP_NAME];
  if (existing !== undefined && !isRecord(existing)) {
    return { ok: false, problem: 'the Antigravity hooks file has a non-object teamrig group' };
  }
  const built = antigravityHooksFile(source, { pluginRoot, shell, groupName: GROUP_NAME });
  if (!built.ok) {
    return { ok: false, problem: `teamrig's hooks file cannot be written for Antigravity: ${built.reason}` };
  }
  const kept = personSwitch(existing);
  const nextGroup = { ...kept, ...built.file[GROUP_NAME] };
  const counts = userHooksCounts(collectHandlers(existing), collectHandlers(nextGroup));
  const same = counts.inserted + counts.changed + counts.removed === 0;
  const off = ENABLED_KEY in kept ? [GROUP_OFF] : [];
  return {
    ok: true,
    value: {
      file: same ? undefined : { ...current, [GROUP_NAME]: nextGroup },
      counts,
      skipped: [...off, ...built.skipped.map(skippedUserHookLine)],
    },
  };
}

/** The Antigravity CLI port of the person's hooks file (`~/.gemini/config/hooks.json`). */
export function antigravityUserHooks(platform: HostDeps['platform']): HostUserHooks {
  const path = platform === 'win32' ? win32 : posix;
  const paths = hostPaths(platform);
  const shell: HookShell = platform === 'win32' ? 'cmd' : 'sh';
  return {
    host: 'antigravity-cli',
    file: (userHome) => path.join(paths.home(userHome), HOOKS_FILE),
    merge: (current, source, pluginRoot) => merged(current, source, pluginRoot, shell),
    afterWrite: AFTER_WRITE,
    configLines: [],
    // agy reads only GEMINI.md and AGENTS.md in a folder, with no setting naming other files (T6158).
    instructionsAtStart: true,
  };
}
