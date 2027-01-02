import { join } from 'node:path';
import { isRecord, stringField } from '../../core/guards.ts';
import { resolveKitHome } from '../../core/home.ts';
import { findProgram } from '../../open/host-program.ts';
import { isUnsupported, type HostPlugin } from '../../ports/host/index.ts';
import { UpdateCheck, type UpdateNotice, type UpdatePaths } from '../../update/check.ts';
import { applyUpdate, hookGit } from '../../update/runner.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { hostOf, launcherIfTold, pathsIfKnown } from '../host.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { parseJson } from './hook-input.ts';

/**
 * What the `hook update-*` commands answer the plugin's mod (src/mod/update-hand.ts), one JSON line: the updates to
 * tell of, a dismissal or an update done, or why a request was not carried out.
 */
export type UpdateAnswer =
  | { readonly kind: 'notices'; readonly notices: readonly UpdateNotice[] }
  | { readonly kind: 'dismissed' }
  | { readonly kind: 'applied'; readonly plugin: string; readonly version: string }
  | { readonly kind: 'failed'; readonly why: string };

/** The most of a failed step's own words an answer carries: a failed clone names its folder before its reason. */
const MAX_WHY_CHARS = 600;

function answer(runtime: CliRuntime, value: UpdateAnswer): ExitCode {
  runtime.out.stdout(JSON.stringify(value));
  return EXIT.ok;
}

/** The host's plugins folder and the kit home's updates folder; undefined on a host whose plugins folder teamrig does not know. */
export function updatePathsOf(runtime: CliRuntime): UpdatePaths | undefined {
  const pluginsFolder = pathsIfKnown(runtime)?.pluginsFolder(runtime.userHome);
  return pluginsFolder === undefined ? undefined : { pluginsFolder, updatesFolder: join(resolveKitHome(runtime.env, runtime.userHome), 'updates') };
}

/** Why a plugin store's check cannot run: teamrig knows none of the host's folders, so not where its plugins are. */
const NO_PLUGINS_FOLDER = 'teamrig knows no folder of this host, so not where its plugins are';

/** The update check of the host's plugin store; undefined where its plugins folder is unknown. */
function checkOf(runtime: CliRuntime, plugin: HostPlugin): UpdateCheck | undefined {
  const paths = updatePathsOf(runtime);
  return paths === undefined ? undefined : new UpdateCheck({ files: runtime.files, git: hookGit(runtime.hooks, runtime.env), paths, plugin, now: () => runtime.clock.now() });
}

/** The `plugin` a request on stdin names; undefined when stdin is not JSON or names none. */
function pluginRequested(stdin: string): string | undefined {
  const payload = parseJson(stdin);
  return isRecord(payload) ? stringField(payload, 'plugin') : undefined;
}

/**
 * `hook update-check`, run by the mod's UpdateHand in every interactive tab (T2466): the newer teamrig and
 * teamrig-pane versions published than the ones installed. The network is asked at most every CHECK_EVERY_MS across
 * the machine; every other run reads the kept answer.
 */
export async function updateCheck(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  // A host that keeps no plugin store installs nothing teamrig can update: no band to show, and no error in a tab.
  const { plugin } = hostOf(runtime);
  const check = isUnsupported(plugin) ? undefined : checkOf(runtime, plugin);
  return answer(runtime, { kind: 'notices', notices: check === undefined ? [] : await check.notices() });
}

/** `hook update-dismiss`, stdin `{"plugin", "version"}`: hides that plugin's update band until a newer version is out. */
export async function updateDismiss(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const payload = parseJson(await runtime.readStdin());
  const plugin = isRecord(payload) ? stringField(payload, 'plugin') : undefined;
  const version = isRecord(payload) ? stringField(payload, 'version') : undefined;
  if (plugin === undefined || version === undefined) {
    return answer(runtime, { kind: 'failed', why: 'stdin names no plugin and version' });
  }
  const store = hostOf(runtime).plugin;
  if (isUnsupported(store)) {
    return answer(runtime, { kind: 'failed', why: store.notice });
  }
  const check = checkOf(runtime, store);
  if (check === undefined) {
    return answer(runtime, { kind: 'failed', why: NO_PLUGINS_FOLDER });
  }
  await check.dismiss(plugin, version);
  return answer(runtime, { kind: 'dismissed' });
}

/**
 * `hook update-apply`, stdin `{"plugin"}`: updates that plugin through Claude Code's own `plugin` commands, when the
 * kept check tells of a newer version for it; a plugin it does not tell of is refused, so the mod can update nothing
 * but a tracked install. The tab runs the new version once it reloads its plugins.
 */
export async function updateApply(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const plugin = pluginRequested(await runtime.readStdin());
  const store = hostOf(runtime).plugin;
  if (isUnsupported(store)) {
    return answer(runtime, { kind: 'failed', why: store.notice });
  }
  const check = checkOf(runtime, store);
  if (check === undefined) {
    return answer(runtime, { kind: 'failed', why: NO_PLUGINS_FOLDER });
  }
  const notice = (await check.notices()).find((each) => each.plugin === plugin);
  if (notice === undefined) {
    return answer(runtime, { kind: 'failed', why: `no newer ${plugin ?? 'plugin'} is published` });
  }
  // The update runs the host's own program, which the host names: a host telling nothing of its sessions names none.
  const launcher = launcherIfTold(runtime);
  if (launcher === undefined) {
    return answer(runtime, { kind: 'failed', why: 'the host names no program to update a plugin with' });
  }
  const claude = await findProgram({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, launcher.program);
  if (claude.kind === 'missing') {
    return answer(runtime, { kind: 'failed', why: 'Claude Code is not on PATH' });
  }
  const outcome = await applyUpdate({ hooks: runtime.hooks, env: runtime.env, program: claude.program, name: launcher.program, cwd: runtime.userHome, plugin: store }, notice.plugin, notice.marketplace);
  if (!outcome.ok) {
    // The reason before the step: the band shows only the first words of it (src/mod/update-hand.ts).
    const why = outcome.said === '' ? `${outcome.step} failed` : `${outcome.said.slice(0, MAX_WHY_CHARS)} (${outcome.step})`;
    return answer(runtime, { kind: 'failed', why });
  }
  return answer(runtime, { kind: 'applied', plugin: notice.plugin, version: notice.newest });
}
