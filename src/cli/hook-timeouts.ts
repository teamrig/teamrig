import { GUARD_LIMIT_MS } from './guard-runner.ts';

/**
 * The shortest time limit any hook line gives each `hook <name>` command, in ms: hookLockDeadline ends its lock waits
 * by it. A hooks file an earlier setup wrote for another AI CLI goes on giving 15 s (a guard's runner GUARD_LIMIT_MS,
 * tool-end 5 s) until setup rewrites it, so plugins/teamrig/hooks/hooks.json may give more than this and never less
 * (T7817): a longer line lets a hook run on a slow host, not wait longer for a busy lock. The hooks the plugin's mod
 * runs have what its hands give them (src/mod/*-hand.ts). The one place that knows them (#737): hook-timeouts.test.ts
 * holds hooks.json and the hands to it, and that every `hook` command has one.
 */
export const HOOK_TIMEOUT_MS: Readonly<Record<string, number>> = {
  guards: GUARD_LIMIT_MS,
  'push-guard': GUARD_LIMIT_MS,
  'package-guard': GUARD_LIMIT_MS,
  'secret-guard': GUARD_LIMIT_MS,
  'db-write-guard': GUARD_LIMIT_MS,
  'exec-guard': GUARD_LIMIT_MS,
  'queue-guard': GUARD_LIMIT_MS,
  'pass-record-guard': GUARD_LIMIT_MS,
  'install-guard': GUARD_LIMIT_MS,
  'service-role-guard': GUARD_LIMIT_MS,
  'cold-send': GUARD_LIMIT_MS,
  'helper-gate': GUARD_LIMIT_MS,
  'picker-guard': GUARD_LIMIT_MS,
  after: 15_000,
  'failed-send': 15_000,
  'missing-cli': 15_000,
  'route-reminder': 15_000,
  'loop-nudge': 15_000,
  'secret-redact': 15_000,
  'inbox-reminder': 15_000,
  'session-start': 15_000,
  stop: 15_000,
  'subagent-start': 15_000,
  'subagent-stop': 15_000,
  'refresh-wake': 90_000,
  'restore-track': 15_000,
  'effort-writeback': 15_000,
  'tab-status': 15_000,
  'tool-end': 5_000,
  'readonly-allow': 15_000,
  'prompt-refuse': 15_000,
  'route-allow': 15_000,
  'pre-compact': 15_000,
  'clear-dir': 30_000,
  'clear-claim': 30_000,
  'wake-check': 30_000,
  'wake-dropped': 30_000,
  'wake-lines': 30_000,
  'meeting-due': 30_000,
  'meeting-panel': 30_000,
  'needs-you': 30_000,
  'needs-you-focus': 30_000,
  'update-check': 90_000,
  'update-dismiss': 90_000,
  'update-apply': 400_000,
  'refresh-mid': 15_000,
  'compact-check': 15_000,
  'slash-command': 180_000,
  // The mod's hand watch runs it with HAND_TRACE_TIMEOUT_MS (src/mod/hand-watch.ts).
  'hand-trace': 10_000,
};

// A map, so a name such as `constructor` reads as no hook rather than the object's own fields.
const LIMITS: ReadonlyMap<string, number> = new Map(Object.entries(HOOK_TIMEOUT_MS));

/**
 * The longest any hooks line lets `hook session-start` run, in ms; the prompt hook has as long. A hook that reaches it
 * was cut by the host, so what it prints after reaches no one (T8093). HOOK_TIMEOUT_MS holds the shortest instead.
 */
export const SESSION_START_LIMIT_MS = 60_000;

/** The time a hook keeps after its last lock wait to print its output and exit, Node's start included. */
export const HOOK_OUTPUT_MARGIN_MS = 3_000;

/**
 * The time by which every lock wait of `hook <name>` (the command's name, `hook <name>`) started at `startedAt` gives
 * up, so a busy lock never outlasts the hook's time limit and the hook still prints its output (#737); undefined for
 * any other command.
 */
export function hookLockDeadline(command: string, startedAt: number): number | undefined {
  const name = command.startsWith('hook ') ? command.slice('hook '.length) : undefined;
  const limit = name === undefined ? undefined : LIMITS.get(name);
  return limit === undefined ? undefined : startedAt + Math.max(0, limit - HOOK_OUTPUT_MARGIN_MS);
}
