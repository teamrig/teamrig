import { join } from 'node:path';
import { KIT_NAME } from '../../core/home.ts';
import { KIT_MARKETPLACE } from '../../kit/kit-marketplace.ts';
import { findProgram, type HostProgram } from '../../open/host-program.ts';
import { isUnsupported, type HostPlugin, type HostPorts } from '../../ports/host/index.ts';
import { runSteps } from '../../update/runner.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { pluginRootOf } from '../plugin-root.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hooksSetupLines } from './setup-hooks.ts';
import { skillsSetupLines } from './setup-skills.ts';

/**
 * `setup hosts [--yes]`: sets teamrig up in every AI CLI teamrig ships an adapter for and finds on this machine, so
 * one command serves a person whatever CLI they run. A host that loads plugins and names the steps that install one
 * (`HostPlugin.installSteps`) gets teamrig's plugin from its marketplace through its own program; a host that loads
 * none gets teamrig's hooks and skills in the person's own files, as `setup hooks` and `setup skills` put them. A host
 * whose program is not on PATH is skipped and said so; one whose sessions teamrig is not told of has no program to
 * look for, so it gets its own files all the same, and is skipped only when it keeps none. Without --yes it
 * only shows what it would run and write; a host whose setup fails is named, the others still set up, and the run
 * exits failed.
 */

/** What one host's setup came to: its lines, and whether it failed. */
export interface HostOutcome {
  readonly lines: readonly string[];
  readonly failed: boolean;
}

/** `setup hosts [--yes]`. */
export async function hosts(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const write = args.switches.has('yes');
  const team = args.common.get('team');
  let failed = false;
  for (const shipped of Object.values(runtime.shippedHosts)) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    const outcome = await hostSetup(runtime, shipped.name, ports, write, team);
    outcome.lines.forEach((line) => runtime.out.stdout(line));
    failed ||= outcome.failed;
  }
  return failed ? EXIT.failed : EXIT.ok;
}

function skipped(name: string, why: string): HostOutcome {
  return { lines: [`SKIPPED ${name}: ${why}`], failed: false };
}

/**
 * Sets teamrig up in one host: through its plugin where it installs one, else in the person's own files it keeps. A
 * host with no session launcher yet names no program to look for on PATH, so the hooks and skills it keeps in the
 * person's own files are set up all the same, and only a host that keeps none is skipped.
 */
export async function hostSetup(runtime: CliRuntime, name: string, ports: HostPorts, write: boolean, team: string | undefined): Promise<HostOutcome> {
  const presence = await hostPresence(runtime, ports);
  switch (presence.kind) {
    case 'absent':
      return skipped(name, presence.why);
    case 'own files':
      return ownFilesSetup(runtime, name, ports, write, team);
    case 'program': {
      const plugin = installingPlugin(ports);
      if (plugin !== undefined) {
        return pluginSetup(runtime, name, ports, plugin, presence.program, write);
      }
      return ownFilesSetup(runtime, name, ports, write, team);
    }
  }
}

/** The host's plugin port when its program installs teamrig's plugin, so its setup goes through it; else undefined. */
export function installingPlugin(ports: HostPorts): HostPlugin | undefined {
  const { plugin } = ports;
  return !isUnsupported(plugin) && plugin.installSteps !== undefined ? plugin : undefined;
}

/** The host's program as this machine runs it, and its name as a person types it. */
export interface FoundProgram {
  readonly found: HostProgram;
  readonly name: string;
}

/**
 * How a host is on this machine: its program found on PATH; no launcher but its own hooks file or skills folder,
 * which teamrig sets up all the same; or absent, and why.
 */
export type HostPresence =
  | { readonly kind: 'program'; readonly program: FoundProgram }
  | { readonly kind: 'own files' }
  | { readonly kind: 'absent'; readonly why: string };

/** Where `ports`' host is on this machine, as `setup hosts` and `install` find it. */
export async function hostPresence(runtime: CliRuntime, ports: HostPorts): Promise<HostPresence> {
  const { launcher } = ports;
  if (isUnsupported(launcher)) {
    if (!isUnsupported(ports.userHooks) || !isUnsupported(ports.pluginSkills)) {
      return { kind: 'own files' };
    }
    return { kind: 'absent', why: `${launcher.notice}; set it up by hand with setup hooks --host and setup skills --host where it keeps those files` };
  }
  const found = await findProgram({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, launcher.program);
  if (found.kind === 'missing') {
    return { kind: 'absent', why: `${launcher.program} is not on PATH` };
  }
  return { kind: 'program', program: { found: found.program, name: launcher.program } };
}

/** Where `file` of the host's plugins folder is; undefined when the host names no plugins folder. */
export function pluginFilePath(runtime: Pick<CliRuntime, 'userHome'>, ports: HostPorts, file: string): string | undefined {
  const folder = isUnsupported(ports.paths) ? undefined : ports.paths.pluginsFolder(runtime.userHome);
  return folder === undefined ? undefined : join(folder, file);
}

/** The text of `file` in the host's plugins folder; empty when the host names no folder or the file is not there. */
export async function pluginFileText(runtime: CliRuntime, ports: HostPorts, file: string): Promise<string> {
  const path = pluginFilePath(runtime, ports, file);
  return path === undefined ? '' : ((await runtime.files.read(path)) ?? '');
}

/** Installs teamrig's plugin through the host's own program, unless its plugin list already holds teamrig. */
async function pluginSetup(runtime: CliRuntime, name: string, ports: HostPorts, plugin: HostPlugin, program: FoundProgram, write: boolean): Promise<HostOutcome> {
  const read = (file: string): Promise<string> => pluginFileText(runtime, ports, file);
  const install = (plugin.installs(await read(plugin.listFile)) ?? []).find((each) => each.plugin === KIT_NAME);
  const runLine = (step: readonly string[]): string => [program.name, ...step].join(' ');
  if (install !== undefined) {
    const update = plugin.updateSteps(install.plugin, install.marketplace).map((step) => `  NOTE to update it: ${runLine(step)}`);
    return { lines: [`UNCHANGED ${name}: ${KIT_NAME} ${install.version} is installed`, ...update], failed: false };
  }
  const steps = plugin.installSteps?.(await read(plugin.marketplacesFile), KIT_NAME, KIT_MARKETPLACE.name, KIT_MARKETPLACE.repository) ?? [];
  const source = `from the ${KIT_MARKETPLACE.name} marketplace (${KIT_MARKETPLACE.repository})`;
  if (!write) {
    return { lines: [`PREVIEW nothing run (add --yes to run) ${name}: installs ${KIT_NAME} ${source}`, ...steps.map((step) => `  RUN ${runLine(step)}`)], failed: false };
  }
  const outcome = await runSteps({ hooks: runtime.hooks, env: runtime.env, program: program.found, name: program.name, cwd: runtime.userHome }, steps);
  if (!outcome.ok) {
    return { lines: [`FAILED ${name}: ${outcome.step}${outcome.said === '' ? '' : `: ${outcome.said.slice(0, 300)}`}`], failed: true };
  }
  return { lines: [`INSTALLED ${name}: ${KIT_NAME} ${source}; a new session runs it`], failed: false };
}

/** Puts teamrig's hooks and skills into the person's own files of a host that loads no plugin, as far as it keeps them. */
async function ownFilesSetup(runtime: CliRuntime, name: string, ports: HostPorts, write: boolean, team: string | undefined): Promise<HostOutcome> {
  const { userHooks, pluginSkills } = ports;
  if (isUnsupported(userHooks) && isUnsupported(pluginSkills)) {
    return skipped(name, 'it installs no plugin teamrig can name, and keeps no hooks file or skills folder of yours teamrig writes into');
  }
  // The hooks' lines stay when the skills then refuse, as what was written by then stays written.
  const done: string[] = [];
  try {
    const pluginRoot = pluginRootOf(runtime, 'setup hosts');
    if (!isUnsupported(userHooks)) {
      done.push(...(await hooksSetupLines(runtime, userHooks, pluginRoot, write, team)));
    }
    if (!isUnsupported(pluginSkills)) {
      done.push(...(await skillsSetupLines(runtime, pluginSkills, pluginRoot, write)));
    }
    return { lines: [`SETUP ${name}: teamrig's hooks and skills in your own files`, ...indented(done)], failed: false };
  } catch (error) {
    if (error instanceof RefusedError) {
      return { lines: [`FAILED ${name}: ${error.message}`, ...indented(done)], failed: true };
    }
    throw error;
  }
}

function indented(lines: readonly string[]): readonly string[] {
  return lines.map((line) => `  ${line}`);
}
