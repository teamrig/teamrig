import type { Files } from '../core/files.ts';
import { instantField, numberField, stringField } from '../core/guards.ts';
import { KIT_NAME } from '../core/home.ts';
import { parseJsonl } from '../core/jsonl.ts';
import { median } from '../core/quantile.ts';
import { HOOK_UNFINISHED_AFTER_MS } from '../hooks/hook-carry.ts';
import { hookLimitMs } from './hook-timeouts.ts';
import { SLOW_HOOK_MARK_MS, SLOW_HOOK_VERSION, slowHookLogs } from './slow-hook.ts';
import type { UnownedWarning } from './unowned.ts';

/** How far back the record is judged: a day, so a machine that was freed clears its flag by the next one. */
export const HOOK_TIMES_SPAN_MS = 24 * 60 * 60_000;

/** The slow runs of one hook in the span that flag it: a few come of a moment's load, not of its usual time. */
export const HOOK_SLOW_RUNS = 10;

/** Waits by design (a rewake), so its time says nothing of the machine. */
const WAITING_HOOKS: ReadonlySet<string> = new Set(['refresh-wake']);

/** One trouble with the hooks' time, as `doctor` prints it; `check` gives it to the lead (hookTimeWarnings). */
export interface HookTimeFinding {
  readonly kind: 'hook-cut' | 'hook-slow';
  readonly detail: string;
}

/** One recorded run: `ms` is undefined while it has no end. */
interface RecordedRun {
  readonly hook: string;
  readonly host: string | undefined;
  readonly at: number;
  readonly ms: number | undefined;
}

/** The recorded runs of one hook on one AI CLI. */
interface HookRuns {
  readonly label: string;
  readonly unfinished: number;
  /** The times of the finished runs past the hook's slow mark. */
  readonly slow: readonly number[];
}

/** Pairs each run's first line with its end by id. An end whose first line the full file's move dropped is left out. */
function recordedRuns(text: string): RecordedRun[] {
  const begun = new Map<string, Omit<RecordedRun, 'ms'>>();
  const ended = new Map<string, number>();
  for (const { record, version } of parseJsonl(text).records) {
    const id = stringField(record, 'id');
    if (version !== SLOW_HOOK_VERSION || id === undefined) {
      continue;
    }
    const hook = stringField(record, 'hook');
    const at = instantField(record, 'at');
    const ms = numberField(record, 'ms');
    if (hook !== undefined && at !== undefined) {
      begun.set(id, { hook, host: stringField(record, 'host'), at });
    } else if (ms !== undefined) {
      ended.set(id, ms);
    }
  }
  return [...begun].map(([id, run]) => ({ ...run, ms: ended.get(id) }));
}

/** The time from which a run of the hook counts as slow; undefined for a hook that waits by design or is none of ours. */
function slowMarkMs(hook: string): number | undefined {
  const limit = WAITING_HOOKS.has(hook) ? undefined : hookLimitMs(hook);
  return limit === undefined ? undefined : Math.max(SLOW_HOOK_MARK_MS, limit / 3);
}

function runsByHook(runs: readonly RecordedRun[], now: number): HookRuns[] {
  const groups = new Map<string, { unfinished: number; readonly slow: number[] }>();
  for (const { hook, host, at, ms } of runs) {
    const mark = slowMarkMs(hook);
    const cut = ms === undefined && now - at >= HOOK_UNFINISHED_AFTER_MS;
    const slow = mark !== undefined && ms !== undefined && ms >= mark;
    if (mark === undefined || now - at > HOOK_TIMES_SPAN_MS || (!cut && !slow)) {
      continue;
    }
    const label = host === undefined ? hook : `${hook} (${host})`;
    const group = groups.get(label) ?? { unfinished: 0, slow: [] };
    groups.set(label, group);
    if (cut) {
      group.unfinished += 1;
    } else if (ms !== undefined) {
      group.slow.push(ms);
    }
  }
  return [...groups].map(([label, group]) => ({ label, ...group }));
}

function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

const REMEDY =
  `free the machine (${KIT_NAME} queue runs heavy steps in turn), run ${KIT_NAME} serve, which answers the hooks of each call without loading ${KIT_NAME} again, ` +
  `and where an AI CLI keeps its own hooks file, ${KIT_NAME} setup hooks --host <name> --yes writes today's longer limits`;

/**
 * The hooks that never finished, or often take long, by the record their entry scripts keep (slow-hook.ts, T8047): one
 * finding of each kind naming every such hook, worst first. The record holds slow runs only, so the text gives counts
 * and never a share of all runs; and a closed tab ends a hook as a time limit does, so it names both.
 */
export async function hookTimeFindings(files: Pick<Files, 'read'>, kitHome: string, now: number): Promise<HookTimeFinding[]> {
  const logs = slowHookLogs(kitHome);
  const texts = [await files.read(logs.old), await files.read(logs.live)];
  const hooks = runsByHook(recordedRuns(texts.map((text) => text ?? '').join('\n')), now);
  const cut = hooks.filter(({ unfinished }) => unfinished > 0).sort((a, b) => b.unfinished - a.unfinished);
  const slow = hooks.filter((hook) => hook.slow.length >= HOOK_SLOW_RUNS).sort((a, b) => b.slow.length - a.slow.length);
  const findings: HookTimeFinding[] = [];
  if (cut.length > 0) {
    const named = cut.map(({ label, unfinished }) => `${label} ${unfinished}`).join(', ');
    findings.push({
      kind: 'hook-cut',
      detail:
        `hook runs of the last 24 h that never finished, cut at their time limit or ended with their tab: ${named}; the AI CLI drops what a cut hook printed, ` +
        `so the session's next prompt gives the text a cut prompt, stop, tool-end, tool-failed or session-start hook had ready, and a cut guard's is not given: ${REMEDY}`,
    });
  }
  if (slow.length > 0) {
    const named = slow.map(({ label, slow: times }) => `${label} ${times.length} (median ${seconds(median(times) ?? 0)}, longest ${seconds(Math.max(...times))})`).join(', ');
    findings.push({ kind: 'hook-slow', detail: `slow hook runs of the last 24 h, near the time limit that would cut them: ${named}: ${REMEDY}` });
  }
  return findings;
}

/**
 * HOOK-CUT and HOOK-SLOW, for `check`. The record is this machine's, every team's on it, not one session's area, so
 * each goes to the lead, once while it stands however its counts move.
 */
export async function hookTimeWarnings(files: Pick<Files, 'read'>, kitHome: string, now: number): Promise<UnownedWarning[]> {
  const source = `the hook time record ${slowHookLogs(kitHome).live}`;
  return (await hookTimeFindings(files, kitHome, now)).map(({ kind, detail }) => ({ key: kind, source, text: `${kind.toUpperCase()} ${detail}` }));
}
