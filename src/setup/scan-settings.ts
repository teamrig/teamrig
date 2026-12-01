import { formatCount } from '../budget/format.ts';
import { clipEnd } from '../core/clip.ts';
import type { Files } from '../core/files.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { hookCommandLine, hookCommandsOf } from '../doctor/settings-hooks.ts';
import { countOf, formatCounts, type KeepList } from '../permissions/allow-rules.ts';
import type { SettingsFile } from '../permissions/settings-scope.ts';
import { planScope, type ReadPlan } from '../permissions/trim.ts';
import type { HostPermissions, PermissionsReading } from '../ports/host/index.ts';
import { CONTEXT_HOOK_EVENTS, hookOutputKey, recordedCommandOf, type HookOutputs } from './scan-hook-output.ts';
import { tokensOf } from './scan-finding.ts';

/** What a settings check finds: allow rules a trim removes, no deny rule, prompts turned off, a hook that writes into the context. */
export type SettingsFindingKind = 'wide-allow' | 'no-deny' | 'bypass' | 'context-hook';

export interface SettingsFinding {
  readonly kind: SettingsFindingKind;
  readonly path: string;
  readonly what: string;
  /** How many worktree copies of the file hold this same finding besides the one at `path`, folded into it. */
  readonly copies: number;
}

/** A file's finding, before the same one in the file's worktree copies is folded in. */
export type FileFinding = Omit<SettingsFinding, 'copies'>;

/** A hook's command prints up to this many characters. */
const HOOK_COMMAND_MAX_CHARS = 80;

function wideFindings(plan: ReadPlan): FileFinding[] {
  const removed = countOf(plan.trim.removed);
  return removed === 0 ? [] : [{ kind: 'wide-allow', path: plan.file.path, what: `${removed} allow rule(s) approve a whole tool or hold a credential: ${formatCounts(plan.trim.removed)}` }];
}

/**
 * The context hooks of a settings file, or of a plugin's hooks file named by its `<plugin>@<marketplace>`, that the
 * transcripts read show printing into the context, with what they printed: a hook that never ran there, or printed
 * nothing (a title, a guard), costs no context and is no finding.
 */
export function hookFindings(path: string, settings: JsonRecord, hooks: HookOutputs, secrets: SecretScanner, plugin?: string): FileFinding[] {
  return hookCommandsOf(settings, CONTEXT_HOOK_EVENTS).flatMap((hook): FileFinding[] => {
    const output = hooks.get(hookOutputKey(hook.event, recordedCommandOf(hook)));
    if (output === undefined || output.printed === 0) {
      return [];
    }
    const shown = clipEnd(secrets.redact(hookCommandLine(hook)), HOOK_COMMAND_MAX_CHARS);
    const average = output.chars / output.runs;
    const printed = `printed ~${formatCount(average)} chars (~${formatCount(tokensOf(average))} tokens) a run on average over ${output.runs} run(s) read, something in ${output.printed}`;
    const owner = plugin === undefined ? '' : ` of plugin ${plugin}`;
    return [{ kind: 'context-hook', path, what: `${hook.event} hook "${shown}"${owner}: ${printed}; it enters the context` }];
  });
}

function fileFindings(path: string, settings: JsonRecord, reading: PermissionsReading, hooks: HookOutputs, secrets: SecretScanner): FileFinding[] {
  const bypass: FileFinding[] = reading.bypass === undefined ? [] : [{ kind: 'bypass', path, what: `${reading.bypass}: every tool call runs without asking` }];
  return [...bypass, ...hookFindings(path, settings, hooks, secrets)];
}

/**
 * The settings findings of the host's settings files in `scope`: per file, the allow rules a `permissions trim`
 * removes (counted by class, never printed), prompts turned off, and the context hooks `hooks` (the transcripts read)
 * show printing into the context, with what they printed, the same finding in a file's worktree copies folded into its
 * first, with their count; then one finding when no file denies anything, on `userSettings`, the person's own settings
 * file, where a deny rule holds in every project. It only reads.
 */
export async function scanSettings(
  permissions: HostPermissions,
  files: Files,
  userSettings: string,
  scope: readonly SettingsFile[],
  keep: KeepList,
  secrets: SecretScanner,
  hooks: HookOutputs,
): Promise<SettingsFinding[]> {
  /** Keyed by the file (a worktree's copy as the project folder's own), the kind and the words. */
  const found = new Map<string, SettingsFinding>();
  let denies = false;
  for (const plan of await planScope(permissions, files, scope, keep, 'wide', secrets)) {
    if (plan.kind !== 'read') {
      continue;
    }
    const parsed = permissions.document.parse(plan.text);
    const settings = parsed.ok ? parsed.value : {};
    const reading = permissions.read(settings);
    denies ||= reading.deny.length > 0;
    const file = plan.file.projectFile ?? plan.file.path;
    for (const finding of [...wideFindings(plan), ...fileFindings(plan.file.path, settings, reading, hooks, secrets)]) {
      const key = JSON.stringify([file, finding.kind, finding.what]);
      const first = found.get(key);
      found.set(key, first === undefined ? { ...finding, copies: 0 } : { ...first, copies: first.copies + 1 });
    }
  }
  const grouped = [...found.values()];
  if (!denies) {
    grouped.push({ kind: 'no-deny', path: userSettings, what: `no settings file has a ${permissions.denySetting} rule, so nothing is refused outright (secret files, force pushes)`, copies: 0 });
  }
  return grouped;
}
