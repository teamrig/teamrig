import { posix, win32 } from 'node:path';
import { KIT_NAME } from '../core/home.ts';
import { planHooksSetup, type HooksSetupPlan } from './commands/setup-hooks.ts';
import { listedUserHooksOf, type ListedUserHooks } from './host.ts';
import { pluginRootOf } from './plugin-root.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';
import type { UnownedWarning } from './unowned.ts';

const SOURCE = 'the hook drift check [hosts]';

/** The plugin folder this run's CLI belongs to, or undefined for a run from a source checkout, which plans nothing. */
function installedPluginRoot(runtime: CliRuntime): string | undefined {
  try {
    return pluginRootOf(runtime, 'check');
  } catch (error) {
    if (error instanceof RefusedError) {
      return undefined;
    }
    throw error;
  }
}

/** Why `setup hooks` would change what the files hold: one line per file it would write or cannot plan, none when in step. */
function driftOf(plan: HooksSetupPlan): readonly HookDrift[] {
  const found: HookDrift[] = [];
  if (!plan.answer.ok) {
    found.push({ file: plan.target, why: `cannot be merged into (${plan.answer.problem})` });
  } else if (plan.answer.value.file !== undefined) {
    const { inserted, changed, removed } = plan.answer.value.counts;
    found.push({ file: plan.target, why: plan.existed ? `differs from this install's hooks (${inserted} missing, ${changed} changed, ${removed} stale)` : 'is missing' });
  }
  if (!plan.configs.ok) {
    found.push({ file: plan.configs.file, why: `cannot be edited (${plan.configs.problem})` });
  } else {
    for (const config of plan.configs.plans) {
      if (config.text !== undefined) {
        found.push({ file: config.file, why: `lacks ${config.setting}` });
      }
    }
  }
  return found;
}

/** One file `setup hooks` would write for a host, and why. */
export interface HookDrift {
  readonly file: string;
  readonly why: string;
}

/** The command that heals a host's hooks files: the owner's step, as it writes the person's own files. */
export function hookHealOf(listed: ListedUserHooks): string {
  return `${KIT_NAME} setup hooks --host ${listed.id} --yes`;
}

/** What `setup hooks` would do for a host, or the hooks file it cannot read and why. */
type HooksPlanAnswer = { readonly ok: true; readonly plan: HooksSetupPlan } | { readonly ok: false; readonly unread: HookDrift };

async function hooksPlanOf(runtime: CliRuntime, listed: ListedUserHooks, pluginRoot: string, team: string): Promise<HooksPlanAnswer> {
  try {
    return { ok: true, plan: await planHooksSetup(runtime, listed.port, pluginRoot, team) };
  } catch (error) {
    if (error instanceof RefusedError) {
      return { ok: false, unread: { file: listed.port.file(runtime.userHome), why: `cannot be read (${error.message})` } };
    }
    throw error;
  }
}

async function hostDrift(runtime: CliRuntime, listed: ListedUserHooks, pluginRoot: string, team: string): Promise<UnownedWarning[]> {
  const answer = await hooksPlanOf(runtime, listed, pluginRoot, team);
  return (answer.ok ? driftOf(answer.plan) : [answer.unread]).map(({ file, why }) => ({
    key: `hook-drift ${listed.id} ${file}`,
    source: SOURCE,
    text: `HOOK-DRIFT ${file} ${why}, so ${listed.id} sessions may run without ${KIT_NAME}'s guards. Heal it with ${hookHealOf(listed)} (the owner's step: it writes the person's hooks file).`,
  }));
}

/** A host none of teamrig's hooks would run in: its hooks file, why it holds none, and the host's hooks port. */
export interface MissingHostHooks extends HookDrift {
  readonly listed: ListedUserHooks;
}

/** Why a host would run none of teamrig's hooks, undefined when its file holds any of them, in step or not. */
function hooklessOf(plan: HooksSetupPlan): HookDrift | undefined {
  if (!plan.answer.ok) {
    return { file: plan.target, why: `cannot be merged into (${plan.answer.problem})` };
  }
  const { inserted, unchanged, changed, removed } = plan.answer.value.counts;
  if (inserted === 0 || unchanged + changed + removed > 0) {
    return undefined;
  }
  return { file: plan.target, why: plan.existed ? `holds none of ${KIT_NAME}'s hooks` : 'is missing' };
}

/**
 * Why none of teamrig's hooks would run in the one host a session is about to start on (T7713), for `open`. A file
 * that holds some of them, behind after an update or missing one, is no reason: refusing it would stop every session
 * of the host at each update until the owner runs the heal, so HOOK-DRIFT tells it instead. Unlike HOOK-DRIFT it plans
 * even when the host's folder is not there yet, as the session would run on the host all the same. Undefined too for a
 * host whose hooks are not a file of the person's (Claude Code loads them from the plugin) and for a run from a source
 * checkout, which has no installed plugin to plan from. Reads only.
 */
export async function missingHostHooks(runtime: CliRuntime, hostId: string, team: string): Promise<MissingHostHooks | undefined> {
  const [listed] = listedUserHooksOf(runtime, [hostId]);
  const pluginRoot = listed === undefined ? undefined : installedPluginRoot(runtime);
  if (listed === undefined || pluginRoot === undefined) {
    return undefined;
  }
  const answer = await hooksPlanOf(runtime, listed, pluginRoot, team);
  const missing = answer.ok ? hooklessOf(answer.plan) : answer.unread;
  return missing === undefined ? undefined : { listed, ...missing };
}

/**
 * HOOK-DRIFT (T5829), for `check`: each host the team lists whose hooks live in a file of the person's (Codex CLI's
 * hooks.json and config files), where `setup hooks` would write anything today: a teamrig handler missing, changed or
 * stale, or a config setting the guards need gone. Planned afresh from the files at every check, so only a heal clears
 * it, never a record a session could edit. Skipped for a run from a source checkout, which has no installed plugin to
 * plan from, and for a host whose hooks folder is not on this machine. The person's hooks file is the owner's, no one
 * session's area, so the warning goes to the lead. Reads only.
 */
export async function hookDriftWarnings(runtime: CliRuntime, hosts: readonly string[], team: string): Promise<UnownedWarning[]> {
  const pluginRoot = installedPluginRoot(runtime);
  if (pluginRoot === undefined) {
    return [];
  }
  const path = runtime.platform === 'win32' ? win32 : posix;
  const warnings: UnownedWarning[] = [];
  for (const listed of listedUserHooksOf(runtime, hosts)) {
    if ((await runtime.files.realPath(path.dirname(listed.port.file(runtime.userHome)))) === undefined) {
      continue;
    }
    warnings.push(...(await hostDrift(runtime, listed, pluginRoot, team)));
  }
  return warnings;
}
