import { differing, named, shortSha, terminalHostsDir } from '../../composition/terminal-host-pins.ts';
import type { HostServes, HostVersion } from '../../composition/terminal-host-repin.ts';
import type { PinnedHost, TerminalHostPin } from '../../config/types.ts';
import { errorMessage, isRecord, type JsonRecord } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { printable } from '../../core/printable.ts';
import { SECRET_ENV_LIMITS } from '../../core/secret-env-limits.ts';
import { takenSecretEnv, type ReliedVariables, type SecretEnvDrop } from '../../core/secret-env.ts';
import { INTERFACE_MAJOR } from '../../interface/version.ts';
import { onePositional, UsageError, type ParsedArgs } from '../args.ts';
import { checkedNextConfig, checkedWholeConfig, configFileJson, configLockOf, findTeam, openKit, requireConfig, type Kit } from '../kit.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { neededVariablesOf } from '../secret-env.ts';
import { refuseUnlessOwner } from './owner.ts';

/** The backup name of a config before `owner pin` changed a pin. */
export const PIN_BACKUP_NAME = 'config.owner-pin';

/** Which way a pin moves: to the host's files as they are now, or back to the pin before. */
type Move = 'new' | 'back';

/**
 * The pin a call would write, beside the one it takes the place of. A new pin's `next` holds no requests and no secret
 * variables until the host answered (`settled`); a pin put back holds its own.
 */
interface Plan {
  readonly name: string;
  readonly move: Move;
  readonly before: HostVersion;
  readonly after: HostVersion;
  readonly next: TerminalHostPin;
  /** The host's own files are the pinned ones already: only another list, of requests or of secret variables, is worth a pin. */
  readonly sameFiles: boolean;
}

/** What the host's `secretEnv` came to: the names taken, and what was dropped of it, one part a reason. */
interface Listed {
  readonly names: readonly string[];
  readonly drops: readonly string[];
}

/** The most dropped names a line shows, and the most characters it shows of one: they are the host's own text. */
const SHOWN_NAMES = 5;
const SHOWN_NAME_LENGTH = 40;

const DROP_REASONS: readonly (readonly [SecretEnvDrop, string])[] = [
  ['name', `no variable name of at most ${SECRET_ENV_LIMITS.nameLength} letters, digits and _`],
  ['needed', `the system, ${KIT_NAME} or an AI CLI needs it`],
  ['count', `past the ${SECRET_ENV_LIMITS.names} a host may list`],
];

function entryOf(file: JsonRecord, name: string): unknown {
  const hosts = file['terminalHosts'];
  return isRecord(hosts) && Object.hasOwn(hosts, name) ? hosts[name] : undefined;
}

/** The program a pin names and how it runs, without the variables it keeps secret. */
function programOf(pin: PinnedHost): PinnedHost {
  return 'path' in pin ? { path: pin.path, sha256: pin.sha256, args: pin.args } : { manifest: pin.manifest, sha256: pin.sha256, args: pin.args };
}

function secretEnvOf(pin: PinnedHost): readonly string[] {
  return pin.secretEnv ?? [];
}

/** What a pin names, without its staged copy or the pin before. */
function plain(pin: PinnedHost): PinnedHost {
  const secretEnv = secretEnvOf(pin);
  return { ...programOf(pin), ...(pin.serves === undefined ? {} : { serves: pin.serves }), ...(secretEnv.length === 0 ? {} : { secretEnv }) };
}

/** Whether two pins keep the same requests, in any order; one that keeps no list is like none that does. */
function sameServes(one: PinnedHost, other: PinnedHost): boolean {
  const key = (pin: PinnedHost): string | undefined => pin.serves === undefined ? undefined : [...pin.serves].sort().join(' ');
  return key(one) === key(other);
}

function namedRequests(requests: readonly string[]): string {
  return requests.length === 0 ? 'nothing' : requests.join(' ');
}

/** Whether two lists name the same variables, in any order and case. */
function sameNames(one: readonly string[], other: readonly string[]): boolean {
  const key = (names: readonly string[]): string => [...new Set(names.map((name) => name.toUpperCase()))].sort().join(' ');
  return key(one) === key(other);
}

/** A name the host gave as a line shows it: quoted, cut short, no character of it unseen. */
function shownName(name: string): string {
  return printable(JSON.stringify(name.length > SHOWN_NAME_LENGTH ? `${name.slice(0, SHOWN_NAME_LENGTH)}...` : name));
}

function listedOf(serves: HostServes, relied: ReliedVariables): Listed {
  if (serves.kind === 'failed') {
    return { names: [], drops: [] };
  }
  const { taken, dropped } = takenSecretEnv(serves.secretEnv ?? [], relied);
  const drops = DROP_REASONS.flatMap(([why, reason]) => {
    const names = dropped.filter((drop) => drop.why === why).map((drop) => drop.name);
    if (names.length === 0) {
      return [];
    }
    const more = names.length > SHOWN_NAMES ? ` and ${names.length - SHOWN_NAMES} more` : '';
    return [`${names.slice(0, SHOWN_NAMES).map(shownName).join(', ')}${more}: ${reason}`];
  });
  return { names: taken, drops: [...drops, ...(serves.secretEnvUnread === undefined ? [] : [serves.secretEnvUnread])] };
}

/**
 * The plan with what its pin keeps of the host's answer, the requests it serves and the variables it holds secret: a
 * new pin's as the host answers now, a pin put back its own. One put back that kept no requests takes its copy's.
 */
function settled(plan: Plan, serves: HostServes, listed: Listed): Plan {
  if (serves.kind === 'failed') {
    return plan;
  }
  if (plan.move === 'back') {
    return { ...plan, next: { ...plan.next, serves: plan.next.serves ?? serves.requests } };
  }
  return { ...plan, next: { ...plan.next, serves: serves.requests, ...(listed.names.length === 0 ? {} : { secretEnv: listed.names }) } };
}

/** A version as a line names it: its version text and its manifest's hash, or a one-file host's hash. */
function shown(version: HostVersion): string {
  const { pin } = version;
  return 'path' in pin ? `sha256 ${shortSha(pin.sha256)}` : `${version.version ?? 'version unknown'}  manifest ${shortSha(pin.sha256)}`;
}

function filesLine(before: HostVersion, after: HostVersion): string | undefined {
  if (after.files === undefined) {
    return undefined;
  }
  if (before.files === undefined) {
    return `${after.files.size} listed; no copy of the pinned version is kept to compare`;
  }
  const paths = differing(before.files, after.files);
  const count = (is: (was: boolean, now: boolean) => boolean): number => paths.filter((path) => is(before.files?.has(path) === true, after.files?.has(path) === true)).length;
  const counts = `${count((was, now) => was && now)} changed, ${count((was, now) => !was && now)} added, ${count((was, now) => was && !now)} removed`;
  return paths.length === 0 ? counts : `${counts} (${named(paths)})`;
}

/**
 * The variables teamrig leaves out of the team's commands it starts once the pin is written, beside the pinned ones
 * where they differ, and what it dropped of the host's list. A pin put back keeps its own list, so there a line says
 * what the copy asks for now, where that is not the same.
 */
function secretEnvLines(plan: Plan, listed: Listed): string[] {
  const [was, now] = [secretEnvOf(plan.before.pin), secretEnvOf(plan.next)];
  const said = (names: readonly string[]): string => (names.length === 0 ? 'nothing' : names.join(' '));
  const lines = was.length === 0 && now.length === 0 ? [] : [`  hides   ${said(now)}${sameNames(was, now) ? '' : ` (pinned: ${said(was)})`}`];
  if (plan.move === 'new') {
    return [...lines, ...listed.drops.map((drop) => `  drops   ${drop}`)];
  }
  return sameNames(now, listed.names) ? lines : [...lines, `  asks    ${said(listed.names)}; the pin before goes back with its own list`];
}

/** The comparison every form shows, the same either way round. */
function compareLines(plan: Plan, serves: HostServes, listed: Listed): string[] {
  const files = filesLine(plan.before, plan.after);
  const lines = [plan.name, `  pinned  ${shown(plan.before)}`, `  ${plan.move === 'new' ? 'new   ' : 'back  '}  ${shown(plan.after)}`];
  if (files !== undefined) {
    lines.push(`  files   ${files}`);
  }
  lines.push(plan.move === 'new' ? '  ran the new version once, for its capabilities' : '  ran the kept copy once, for its capabilities');
  if (serves.kind === 'failed') {
    lines.push(`  failed  ${serves.why}`);
    return lines;
  }
  const interfaces = serves.interfaces.length === 0 ? 'no interface' : `interface ${serves.interfaces.join(', ')}`;
  lines.push(`  speaks  ${interfaces}; ${KIT_NAME} needs ${INTERFACE_MAJOR}.x: ${serves.compatible ? 'compatible' : 'incompatible'}`);
  const { pin: was } = plan.before;
  const pinned = was.serves === undefined || sameServes(was, { ...was, serves: serves.requests }) ? '' : ` (pinned: ${namedRequests(was.serves)})`;
  lines.push(`  serves  ${namedRequests(serves.requests)}${pinned}`);
  return [...lines, ...secretEnvLines(plan, listed)];
}

async function planNew(runtime: CliRuntime, dir: string, name: string, pin: TerminalHostPin): Promise<Plan> {
  const found = await runtime.terminalHosts.found(programOf(pin));
  if (found.kind === 'refused') {
    throw new RefusedError(`${name} cannot be pinned: ${found.why}`);
  }
  const after = found.version;
  const sameVersion = after.pin.sha256 === pin.sha256;
  // The same version again, from the host's own folder or with another list: the pin before it stays the one to go back to.
  const previous = sameVersion ? pin.previous : plain(pin);
  return {
    name,
    move: 'new',
    before: await runtime.terminalHosts.pinned(dir, plain(pin)),
    after,
    next: { ...after.pin, ...(previous === undefined ? {} : { previous }) },
    sameFiles: sameVersion && pin.staged !== true,
  };
}

async function planBack(runtime: CliRuntime, dir: string, name: string, pin: TerminalHostPin): Promise<Plan> {
  const { previous } = pin;
  if (previous === undefined) {
    throw new RefusedError(`${name} has no pin before this one to go back to`);
  }
  const { terminalHosts } = runtime;
  return {
    name,
    move: 'back',
    before: await terminalHosts.pinned(dir, plain(pin)),
    after: await terminalHosts.pinned(dir, previous),
    next: { ...previous, staged: true, previous: plain(pin) },
    sameFiles: false,
  };
}

/** Why a version that answered so is not pinned, or undefined. */
function pinRefusal(plan: Plan, serves: HostServes): string | undefined {
  if (serves.kind === 'failed') {
    return `${plan.name} is not pinned: ${plan.move === 'new' ? 'the new version' : 'the kept copy'} did not answer for its capabilities`;
  }
  if (!serves.compatible) {
    return `${plan.name} is not pinned: it speaks no interface of ${INTERFACE_MAJOR}.x`;
  }
  const nothingNew = plan.sameFiles && sameServes(plan.before.pin, plan.next) && sameNames(secretEnvOf(plan.before.pin), secretEnvOf(plan.next));
  return nothingNew ? `${plan.name} is pinned to its files as they are now (${shown(plan.after)}); nothing to pin` : undefined;
}

/** The pin as the config file holds it: no empty list of arguments or of secret variables. */
function pinJson(pin: PinnedHost): JsonRecord {
  const { args, serves, secretEnv, ...named } = plain(pin);
  return {
    ...named,
    ...(args.length === 0 ? {} : { args: [...args] }),
    ...(serves === undefined ? {} : { serves: [...serves] }),
    ...(secretEnv === undefined ? {} : { secretEnv: [...secretEnv] }),
  };
}

function entryJson(pin: TerminalHostPin): JsonRecord {
  return { ...pinJson(pin), ...(pin.staged === true ? { staged: true } : {}), ...(pin.previous === undefined ? {} : { previous: pinJson(pin.previous) }) };
}

/** Every sha256 the pins name, now and before: the copies a team keeps. */
function keptShas(pins: Readonly<Record<string, TerminalHostPin>>): ReadonlySet<string> {
  return new Set(Object.values(pins).flatMap((pin) => [pin.sha256, ...(pin.previous === undefined ? [] : [pin.previous.sha256])]));
}

/** Writes the planned pin, if the entry is still the one the plan was made on; the backup's path. */
async function writePin(runtime: CliRuntime, kit: Kit, dir: string, plan: Plan, seen: unknown): Promise<string> {
  return configLockOf(runtime, kit, requireConfig(kit, runtime, 'write')).run(async (writer) => {
    const file = await configFileJson(runtime, kit.load.path);
    if (JSON.stringify(entryOf(file, plan.name)) !== JSON.stringify(seen)) {
      throw new RefusedError(`terminalHosts.${plan.name} changed while this ran; run it again`);
    }
    const hosts = isRecord(file['terminalHosts']) ? file['terminalHosts'] : {};
    const next = { ...file, terminalHosts: { ...hosts, [plan.name]: entryJson(plan.next) } };
    const { terminalHosts } = checkedNextConfig(next, runtime.userHome);
    const backup = await writer.write(next, PIN_BACKUP_NAME);
    try {
      await runtime.terminalHosts.prune(dir, keptShas(terminalHosts));
    } catch (error) {
      runtime.out.stderr(`WARN the copies no pin names were not all removed from ${dir}: ${errorMessage(error)}`);
    }
    return backup;
  });
}

/**
 * `owner pin <host> [--preview] [--rollback]` (#2282): the owner pins an outside terminal host to its files as they are
 * now, or with `--rollback` back to the pin before. Both show the pinned and the other version, run that one once for
 * its capabilities on the rules of a pinned run, and refuse one that does not answer or speaks no interface of
 * teamrig's major; with `--preview` nothing is pinned. The requests the version serves and the variables it says hold a
 * secret of its own (core/secret-env.ts) are shown and kept with the pin; files already pinned are pinned again only
 * for another such list. A pin replaced is kept as `previous` with its own lists, its copy in the team's folder, so
 * going back needs no file of the host's; copies no pin names are removed. Every form is the owner's alone (`refuseUnlessOwner`), the preview too,
 * as it runs code the owner has not pinned.
 */
export async function ownerPin(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  refuseUnlessOwner(runtime, 'pin');
  const name = onePositional(args, 'host');
  const back = args.switches.has('rollback');
  const preview = args.switches.has('preview');
  const { team } = await findTeam(runtime);
  const kit = await openKit(runtime, team);
  const file = await configFileJson(runtime, kit.load.path);
  const pins = checkedWholeConfig(file, runtime.userHome).terminalHosts;
  const pin = Object.hasOwn(pins, name) ? pins[name] : undefined;
  if (pin === undefined) {
    const known = Object.keys(pins);
    throw new UsageError(`"${name}" is no host in terminalHosts; ${known.length === 0 ? 'the team pins none' : `one of: ${known.join(', ')}`}`);
  }
  const dir = terminalHostsDir(kit.paths.kitHome, team);
  const planned = await (back ? planBack : planNew)(runtime, dir, name, pin);
  const serves = await runtime.terminalHosts.serves(dir, planned.next);
  const listed = listedOf(serves, await neededVariablesOf(runtime));
  const plan = settled(planned, serves, listed);
  compareLines(plan, serves, listed).forEach((line) => runtime.out.stdout(line));
  const refusal = pinRefusal(plan, serves);
  if (refusal !== undefined) {
    throw new RefusedError(refusal);
  }
  const target = plan.after.version ?? shown(plan.after);
  if (preview) {
    runtime.out.stdout(`PREVIEW nothing pinned; run \`${KIT_NAME} owner pin ${name}${back ? ' --rollback' : ''}\` to ${back ? 'go back to' : 'pin'} ${target}.`);
    return EXIT.ok;
  }
  const backup = await writePin(runtime, kit, dir, plan, entryOf(file, name));
  runtime.out.stdout(`PINNED ${name} ${target}${back ? ', the pin before' : ''}; the old config is at ${backup}`);
  return EXIT.ok;
}
