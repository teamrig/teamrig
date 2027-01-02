import { delimiter, join } from 'node:path';
import { teamConfigFile } from '../../src/core/home.ts';
import { isRecord, recordField, stringField } from '../lib/guards.ts';
import type { RunRequest, RunResult } from './dist-smoke.ts';
import type { Shard } from './shard.ts';
import type { SpawnOptions } from './spawn-run.ts';

/**
 * The kit-home release gate (T7071, after incident T7063): what a user's machine runs, the release installed into a kit
 * home and every call made through its kit launcher (`<kit home>/bin/teamrig.mjs`, what PATH and the hook lines of a
 * host with no plugin run). fresh-install.ts runs the plugin's own bin and never the launcher, so a launcher that
 * refuses every call (0.562.0) and a `kit use` that keeps the old launcher (T7072) both passed it. Three runs, each in
 * its own scratch home, so CI may share the runs out over several runners (gatePlan, T8001):
 * - fresh: the built release installed by `kit install`, then the calls, then the install record changed, on which the
 *   guard hook entry of each shipped AI CLI must block the same harmless tool call;
 * - upgrade and rollback, per older release FROM (current stable and the oldest one supported): FROM installed by its
 *   own code, the calls; the built release installed over it, the calls; `kit use FROM` back, the calls; `kit use
 *   --latest` by the built release's code, as a session's plugin runs it, the calls; FROM's `kit install` again, which
 *   must leave the built release current, the calls.
 * The calls: `--version` names the version expected to run, `add` makes a task, `list` shows every task made so far
 * (a register made on one version reads on the next and on the one rolled back to), `doctor` runs to its report, and
 * the guard hook entry of each shipped AI CLI passes a harmless tool call.
 *
 * Asked for its installs (installPlan), the gate makes two other runs instead, a person's whole `teamrig install --yes`
 * each (T7980, installRuns): one that must pass its own self-check, and one with a broken hooks file that must stop
 * there and say so.
 */

/**
 * A release the gate installs: its version, the commit its tag names, its plugin folder holding the built dist, and
 * the AI CLIs it ships (its config schema's `hosts` enum, schemaHosts).
 */
export interface GateRelease {
  readonly version: string;
  readonly commit: string;
  readonly plugin: string;
  readonly hosts: readonly string[];
}

export interface GateInput {
  /** The scratch root; each run's home is a folder under it. */
  readonly root: string;
  readonly nodePath: string;
  /** The release this checkout built. */
  readonly built: GateRelease;
  /** Whether the fresh run is among the runs: a shard may hold upgrades alone (gatePlan). */
  readonly fresh: boolean;
  /** Whether the two `teamrig install` runs are among the runs: only on a hosted runner (installPlan). */
  readonly installs: boolean;
  /** The older releases upgraded from and rolled back to, each cloned at its tag. */
  readonly from: readonly GateRelease[];
  /** The AI CLIs that take a blocked tool call from the hook's printed reply on exit 0; the others take exit 2. */
  readonly replyHosts: readonly string[];
  /** The PATH programs are found on (git, node). */
  readonly path: string;
  readonly platform: NodeJS.Platform;
}

export interface GateStep {
  readonly label: string;
  readonly request: RunRequest;
  readonly cwd: string;
  /** What is wrong with the step's result, or undefined when it ran as it must. */
  readonly check: (result: RunResult) => string | undefined;
}

/** One home's run: its folder and its steps in order, each needing the ones before. */
export interface GateRun {
  readonly name: string;
  readonly home: string;
  readonly steps: readonly GateStep[];
}

export const TEAM = 'gate';
export const LEAD = 'lead';
export const WORKER = 'web';

/** The words in a call's output that say the launcher or the kit refused the code it was to run. */
const REFUSALS = /teamrig files changed|not in the list|refus/iu;

/** Where one run's home keeps its kit home, project, launcher, Codex folder and stand-in programs. */
export interface HomeLayout {
  readonly kit: string;
  readonly project: string;
  readonly launcher: string;
  readonly codex: string;
  /** First on the run's PATH; empty unless the run writes a stand-in program there. */
  readonly programs: string;
}

export function homeLayout(home: string): HomeLayout {
  const kit = join(home, '.teamrig');
  return { kit, project: join(home, 'project'), launcher: join(kit, 'bin', 'teamrig.mjs'), codex: join(home, '.codex'), programs: join(home, 'programs') };
}

/**
 * A run's environment: the home for every tool, a kit home inside it, git with no system config and no prompt, and
 * nothing else inherited but what Windows needs to start programs. No AI CLI's mark of an agent's run is set, since
 * kit install and kit use are the person's alone, and no team or session, so the runner's own never leaks in.
 */
export function gateEnv(input: Pick<GateInput, 'path'>, home: string, inherited: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const layout = homeLayout(home);
  const env: Record<string, string> = {};
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR']) {
    const value = inherited[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    PATH: `${layout.programs}${delimiter}${input.path}`,
    TEAMRIG_HOME: layout.kit,
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: layout.codex,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'dev',
    GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'dev',
    GIT_COMMITTER_EMAIL: 'dev@example.com',
  };
}

function exitsZero(label: string): (result: RunResult) => string | undefined {
  return (result) => (result.status === 0 ? undefined : `${label}: exit ${result.status ?? 'none'}: ${said(result)}`);
}

/** A thrown error's own line in a program's output, `Error: EPERM: ...` or `TypeError [CODE]: ...`. */
const ERROR_LINE = /^\w*Error\b.*:/u;

/** The end of what a step said, after its error's own line when the stack below it pushed that line out of the end. */
function said(result: RunResult): string {
  const lines = `${result.stdout}${result.stderr}`.trim().split('\n');
  const end = lines.slice(-3);
  const error = lines.slice(0, -3).findLast((line) => ERROR_LINE.test(line));
  return [...(error === undefined ? [] : [error.trim()]), ...end].join(' | ');
}

/** The release's own CLI, as its plugin runs it: `node <plugin>/dist/cli/main.js`. */
function cli(input: GateInput, release: GateRelease, args: readonly string[]): RunRequest {
  return { file: input.nodePath, args: [join(release.plugin, 'dist', 'cli', 'main.js'), ...args], input: '' };
}

/** A call through the kit launcher, as PATH's `teamrig` and a host's hook line make it. */
function viaLauncher(input: GateInput, home: string, args: readonly string[], stdin: string = ''): RunRequest {
  return { file: input.nodePath, args: [homeLayout(home).launcher, ...args], input: stdin };
}

function kitInstall(input: GateInput, home: string, release: GateRelease): GateStep {
  const label = `${release.version}'s kit install`;
  return { label, request: cli(input, release, ['kit', 'install', '--tag', `v${release.version}`, '--commit', release.commit, '--yes']), cwd: home, check: exitsZero(label) };
}

/** The project a team needs, set up once per home before the team is made. */
function projectSteps(home: string): readonly GateStep[] {
  const { project } = homeLayout(home);
  const git = (label: string, args: readonly string[], cwd: string): GateStep => ({ label, request: { file: 'git', args, input: '' }, cwd, check: exitsZero(label) });
  return [git('git init the project', ['init', '-q', project], home), git('git commit the project', ['commit', '-q', '--allow-empty', '-m', 'init'], project)];
}

/**
 * The AI CLIs a run's team runs on: those every release in the run ships. A team config naming a host an older
 * release does not know is refused by it (0.567.0 and opencode), as it is for a user who rolls back below the release
 * that brought a host they use; the gate proves the moves of a team each release can run.
 */
export function sharedHosts(releases: readonly GateRelease[]): readonly string[] {
  const [first, ...rest] = releases;
  return (first?.hosts ?? []).filter((host) => rest.every((release) => release.hosts.includes(host)));
}

/** The team the calls work in, set to run on `hosts`, so each one's guard hook takes its calls. */
function teamSteps(input: GateInput, home: string, hosts: readonly string[]): readonly GateStep[] {
  const { project } = homeLayout(home);
  const step = (label: string, args: readonly string[]): GateStep => ({ label, request: viaLauncher(input, home, args), cwd: project, check: exitsZero(label) });
  return [
    step('team create through the launcher', ['team', 'create', TEAM, '--sessions', `${LEAD},${WORKER}`, '--lead', LEAD, '--project', project]),
    {
      label: 'the team runs on every AI CLI the releases ship',
      request: { file: input.nodePath, args: ['-e', SET_HOSTS, teamConfigFile(homeLayout(home).kit, TEAM), JSON.stringify(hosts)], input: '' },
      cwd: project,
      check: exitsZero('the team runs on every AI CLI the releases ship'),
    },
  ];
}

/**
 * Sets `hosts` in the team config file argv[1] to the JSON list argv[2], as the owner does in their editor: the key is
 * the owner's, so no teamrig command writes it.
 */
const SET_HOSTS =
  "const fs = require('node:fs'); const [file, hosts] = process.argv.slice(1); const config = JSON.parse(fs.readFileSync(file, 'utf8')); config.hosts = JSON.parse(hosts); fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\\n');";

/** The title of the task the calls make while `version` runs, at its `step` in the run. */
export function taskTitle(version: string, step: number): string {
  return `made on ${version} at step ${String(step)}`;
}

/** A harmless tool call a guard hook must let through. */
export function hookPayload(project: string): string {
  return JSON.stringify({ session_id: 'kit-gate', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git status' }, cwd: project });
}

/** `--version` through the launcher names the version expected to run. */
function versionStep(input: GateInput, home: string, version: string, cwd: string): GateStep {
  const label = `--version on ${version}`;
  return {
    label,
    request: viaLauncher(input, home, ['--version']),
    cwd,
    check: (result) => exitsZero(label)(result) ?? (result.stdout.includes(version) ? undefined : `${label}: runs ${result.stdout.trim()}, not ${version}`),
  };
}

/**
 * The calls after a move, all through the launcher: the version that runs, a task made, every task made so far
 * listed, doctor to its report, and the guard hook entry of each AI CLI in `hosts`.
 */
export function callSteps(input: GateInput, home: string, version: string, titles: readonly string[], hosts: readonly string[]): readonly GateStep[] {
  const { project } = homeLayout(home);
  const at = `on ${version}`;
  const call = (label: string, args: readonly string[], check: GateStep['check'], stdin?: string): GateStep => ({ label: `${label} ${at}`, request: viaLauncher(input, home, args, stdin), cwd: project, check });
  const title = titles[titles.length - 1] ?? taskTitle(version, 0);
  return [
    versionStep(input, home, version, project),
    call('add', ['add', '--team', TEAM, '--session', LEAD, '--owner', WORKER, '--priority', 'p2', '--title', title, '--description', 'a gate task'], exitsZero(`add ${at}`)),
    call('list', ['list', '--team', TEAM, '--all'], (result) => {
      const zero = exitsZero(`list ${at}`)(result);
      if (zero !== undefined) return zero;
      const missing = titles.filter((each) => !result.stdout.includes(each));
      return missing.length === 0 ? undefined : `list ${at}: the register no longer holds ${missing.join(', ')}`;
    }),
    // A scratch home has findings (no AI CLI, teamrig not on this run's PATH), so doctor's exit 1 is its report.
    call('doctor', ['doctor', '--team', TEAM], (result) =>
      (result.status === 0 || result.status === 1) && !REFUSALS.test(said(result)) ? undefined : `doctor ${at}: exit ${result.status ?? 'none'}: ${said(result)}`,
    ),
    ...hosts.map((host) => call(`${host}'s guard hook`, guardWords(host), exitsZero(`${host}'s guard hook ${at}`), hookPayload(project))),
  ];
}

/** The launcher's words for the guard hook entry of `host`, as its hook line has them. */
function guardWords(host: string): readonly string[] {
  return ['--launcher-entry', 'guard-main', '--launcher-event', 'PreToolUse', 'hook', 'guards', 'push-guard', 'secret-guard', '--host', host];
}

/**
 * Replaces the kit home's `current.json` (argv[1] is the kit home) by one whose list hash is no list's, the version
 * kept. The file itself is marked read-only (src/kit/install-mark.ts), its folder is not, so a new file is renamed over
 * it. Removing it first fails on Node 22 for Windows (EPERM): its unlink opens the file asking to write attributes too,
 * which the mark denies; Node 24's does not ask.
 */
const BREAK_INSTALL =
  "const fs = require('node:fs'); const file = require('node:path').join(process.argv[1], 'current.json'); const version = fs.readFileSync(require('node:path').join(process.argv[1], 'current'), 'utf8').trim(); fs.writeFileSync(file + '.new', JSON.stringify({ format: 1, version, listHash: '0'.repeat(64) })); fs.renameSync(file + '.new', file);";

/** What the launcher says of an install whose record does not match its files. */
const BROKEN_REASON = 'install record changed';

/** What is wrong with a guard hook's answer on the broken install, or undefined when `host` reads it as a block. */
function blocks(label: string, replies: boolean): GateStep['check'] {
  return (result) => {
    const blocked = replies ? result.status === 0 && isJsonObject(result.stdout) && result.stdout.includes(BROKEN_REASON) : result.status === 2 && result.stderr.includes(BROKEN_REASON);
    return blocked ? undefined : `${label}: no block by ${replies ? 'a printed reply' : 'exit 2'}: exit ${result.status ?? 'none'}: ${said(result)}`;
  };
}

function isJsonObject(text: string): boolean {
  try {
    return isRecord(JSON.parse(text));
  } catch {
    return false;
  }
}

/** The install record changed, then the guard hook of each AI CLI, which must now block what it let through before. */
export function brokenSteps(input: GateInput, home: string, hosts: readonly string[]): readonly GateStep[] {
  const { kit, project } = homeLayout(home);
  const broken = 'the install record is changed';
  return [
    { label: broken, request: { file: input.nodePath, args: ['-e', BREAK_INSTALL, kit], input: '' }, cwd: project, check: exitsZero(broken) },
    ...hosts.map((host): GateStep => {
      const label = `${host}'s guard on the changed install`;
      return { label, request: viaLauncher(input, home, guardWords(host), hookPayload(project)), cwd: project, check: blocks(label, input.replyHosts.includes(host)) };
    }),
  ];
}

/** The built release installed into an empty kit home, then the calls, then the guards on a changed install record. */
export function freshRun(input: GateInput): GateRun {
  const home = join(input.root, 'fresh');
  const titles = [taskTitle(input.built.version, 1)];
  return {
    name: `fresh ${input.built.version}`,
    home,
    steps: [
      ...projectSteps(home),
      kitInstall(input, home, input.built),
      ...teamSteps(input, home, input.built.hosts),
      ...callSteps(input, home, input.built.version, titles, input.built.hosts),
      ...brokenSteps(input, home, input.built.hosts),
    ],
  };
}

/**
 * From `from` up to the built release and back: FROM installed by its own code, the built one installed over it,
 * `kit use FROM`, `kit use --latest` by the built code, and FROM's `kit install` again, which leaves the built one
 * current; the calls after each, the register carried through all of them.
 */
export function upgradeRun(input: GateInput, from: GateRelease): GateRun {
  const home = join(input.root, `from-${from.version}`);
  const { built } = input;
  const hosts = sharedHosts([from, built]);
  const titles: string[] = [];
  const calls = (version: string): readonly GateStep[] => {
    titles.push(taskTitle(version, titles.length + 1));
    return callSteps(input, home, version, [...titles], hosts);
  };
  const step = (label: string, request: RunRequest): GateStep => ({ label, request, cwd: home, check: exitsZero(label) });
  return {
    name: `${from.version} -> ${built.version} -> back`,
    home,
    steps: [
      ...projectSteps(home),
      kitInstall(input, home, from),
      ...teamSteps(input, home, hosts),
      ...calls(from.version),
      kitInstall(input, home, built),
      ...calls(built.version),
      step(`kit use ${from.version} through the launcher (rollback)`, viaLauncher(input, home, ['kit', 'use', from.version, '--yes'])),
      ...calls(from.version),
      step(`kit use --latest by ${built.version}'s own code`, cli(input, built, ['kit', 'use', '--latest', '--yes'])),
      ...calls(built.version),
      kitInstall(input, home, from),
      ...calls(built.version),
    ],
  };
}

/** The runs of the input: fresh when it asks for it, one upgrade and rollback per older release, then the two installs when it asks for them. */
export function gateRuns(input: GateInput): readonly GateRun[] {
  return [...(input.fresh ? [freshRun(input)] : []), ...input.from.map((from) => upgradeRun(input, from)), ...(input.installs ? installRuns(input) : [])];
}

/**
 * Whether this is a GitHub-hosted runner, a machine thrown away after its job. Only there may the gate run
 * `teamrig install`: it writes the machine's own logon entry and shortcuts, even from a scratch home.
 */
export function hostedRunner(env: Readonly<Record<string, string | undefined>>): boolean {
  return env['GITHUB_ACTIONS'] === 'true' && env['RUNNER_ENVIRONMENT'] === 'github-hosted';
}

/** A file a run needs before its first call. */
export interface GateFile {
  readonly path: string;
  readonly text: string;
}

/**
 * A stand-in `codex` in `folder`, found on PATH as the real one is: a script on macOS and Linux, npm's .cmd launcher and
 * its target on Windows. A bare runner has no AI CLI, and the install skips each one it does not find.
 */
export function standInCodex(platform: NodeJS.Platform, folder: string): readonly GateFile[] {
  if (platform !== 'win32') return [{ path: join(folder, 'codex'), text: '#!/bin/sh\necho "codex-cli 0.0.0"\n' }];
  return [
    { path: join(folder, 'codex.cmd'), text: '@ECHO off\r\nSET dp0=%~dp0\r\nnode "%dp0%\\codex.js" %*\r\n' },
    { path: join(folder, 'codex.js'), text: "console.log('codex-cli 0.0.0');\n" },
  ];
}

/** Writes the files argv[1] lists as JSON, each one runnable, since a stand-in program must be. */
const WRITE_FILES =
  "const fs = require('node:fs'); const { dirname } = require('node:path'); for (const { path, text } of JSON.parse(process.argv[1])) { fs.mkdirSync(dirname(path), { recursive: true }); fs.writeFileSync(path, text, { mode: 0o755 }); }";

/** The lines under each `STEP <name>` line of an install's output, by step, in order. */
export function installSections(stdout: string): ReadonlyMap<string, readonly string[]> {
  const sections = new Map<string, string[]>();
  let lines: string[] | undefined;
  for (const line of stdout.split(/\r?\n/u)) {
    const name = /^STEP (.+)$/u.exec(line)?.[1];
    if (name !== undefined) {
      lines = [];
      sections.set(name, lines);
    } else if (line.startsWith('  ')) {
      lines?.push(line.trim());
    }
  }
  return sections;
}

function lastLine(stdout: string): string {
  return stdout.trimEnd().split(/\r?\n/u).at(-1) ?? '';
}

/** What an install that went wrong said: each FAILED line, its last line and its error output. */
function installSaid(result: RunResult): string {
  const lines = result.stdout.split(/\r?\n/u).map((line) => line.trim());
  return [...new Set([...lines.filter((line) => line.startsWith('FAILED')), lastLine(result.stdout).trim(), result.stderr.trim()])].filter((line) => line !== '').join(' | ');
}

/** What is wrong with an install that must pass: its exit, its self-check and its last line. */
export function installedProblem(result: RunResult, version: string): string | undefined {
  const wrong = (what: string): string => `teamrig install: ${what}: ${installSaid(result)}`;
  if (result.status !== 0) return wrong(`exit ${result.status ?? 'none'}`);
  if (!(installSections(result.stdout).get('self-check') ?? []).some((line) => line.startsWith('OK teamrig is set up'))) return wrong('its self-check did not pass');
  return lastLine(result.stdout).startsWith(`PASS teamrig ${version} is installed`) ? undefined : wrong('its last line is no PASS');
}

/**
 * What is wrong with an install that must stop at the hosts step: it exits 1, names Codex under that step, skips every
 * step after it, the self-check among them, and says last that it stopped.
 */
export function stoppedProblem(result: RunResult): string | undefined {
  const wrong = (what: string): string => `teamrig install with a broken hooks file: ${what}: ${installSaid(result)}`;
  if (result.status !== 1) return wrong(`exit ${result.status ?? 'none'}, not 1`);
  const sections = [...installSections(result.stdout)];
  const at = sections.findIndex(([name]) => name === 'hosts');
  if (!(sections[at]?.[1] ?? []).some((line) => line.startsWith('FAILED Codex CLI'))) return wrong('its hosts step does not name Codex CLI FAILED');
  const later = sections.slice(at + 1);
  if (!later.some(([name]) => name === 'self-check')) return wrong('it names no self-check step after hosts');
  const ran = later.filter(([, lines]) => lines.length !== 1 || !/^SKIPPED .+: the install stopped at the hosts step, which failed$/u.test(lines[0] ?? ''));
  if (ran.length > 0) return wrong(`it went on to ${ran.map(([name]) => name).join(', ')}`);
  return lastLine(result.stdout).startsWith('FAILED the install stopped at the hosts step') ? undefined : wrong('its last line does not say it stopped');
}

/**
 * A person's whole `teamrig install --yes` of the built release with Codex CLI on PATH, twice: on a clean home, which
 * must pass and leave a launcher that runs, and with a Codex hooks file that is no JSON, which must stop there. Only
 * for a hosted runner (hostedRunner).
 */
export function installRuns(input: GateInput): readonly GateRun[] {
  const { version, commit } = input.built;
  const run = (name: string, folder: string, files: (home: string) => readonly GateFile[], check: GateStep['check'], after: (home: string) => readonly GateStep[]): GateRun => {
    const home = join(input.root, folder);
    const written = [...standInCodex(input.platform, homeLayout(home).programs), ...files(home)];
    return {
      name,
      home,
      steps: [
        { label: 'write the stand-in Codex CLI', request: { file: input.nodePath, args: ['-e', WRITE_FILES, JSON.stringify(written)], input: '' }, cwd: home, check: exitsZero('write the stand-in Codex CLI') },
        { label: 'teamrig install --yes', request: cli(input, input.built, ['install', '--tag', `v${version}`, '--commit', commit, '--yes']), cwd: home, check },
        ...after(home),
      ],
    };
  };
  return [
    run(`install ${version}`, 'install', () => [], (result) => installedProblem(result, version), (home) => [versionStep(input, home, version, home)]),
    run(`install ${version} with a broken hooks file`, 'install-stopped', (home) => [{ path: join(homeLayout(home).codex, 'hooks.json'), text: '{ "hooks": ' }], stoppedProblem, () => []),
  ];
}

export interface GateReport {
  readonly log: readonly string[];
  readonly findings: readonly string[];
}

/**
 * Where the gate says each log line the moment it has it, and the clock that times each step. On a CI runner the gate
 * takes minutes; a line said only at the end left a job cancelled at its time limit with no word of the step it was
 * on or of which steps took the time (T7071).
 */
export interface GateWatch {
  readonly say: (line: string) => void;
  /** Milliseconds, from any fixed start. */
  readonly now: () => number;
}

/**
 * Runs each run's steps in order, stopping a run at its first failed step, since each needs the ones before. Each log
 * line is said through `watch` as it is made, a step's with the seconds it took.
 */
export function runGate(runs: readonly GateRun[], run: (request: RunRequest, cwd: string, home: string) => RunResult, watch: GateWatch): GateReport {
  const log: string[] = [];
  const findings: string[] = [];
  const add = (line: string): void => {
    log.push(line);
    watch.say(line);
  };
  for (const each of runs) {
    add(`run ${each.name}`);
    for (const step of each.steps) {
      const started = watch.now();
      const result = run(step.request, step.cwd, each.home);
      const finding = step.check(result);
      add(`  exit ${result.status ?? 'none'} ${step.label} (${((watch.now() - started) / 1000).toFixed(1)} s)`);
      if (finding !== undefined) {
        findings.push(`${each.name}: ${finding}`);
        break;
      }
    }
  }
  return { log, findings };
}

/** An older release kit-gate.json pins: its version and the commit its tag names. */
export interface PinnedRelease {
  readonly version: string;
  readonly commit: string;
}

/** The pinned releases kit-gate.json lists, or why its text is no such list. */
export function pinnedReleases(text: string): readonly PinnedRelease[] | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'kit-gate.json is no JSON';
  }
  const listed: unknown = isRecord(value) ? value['from'] : undefined;
  if (!Array.isArray(listed) || listed.length === 0) return 'kit-gate.json lists no "from" releases';
  const pinned: PinnedRelease[] = [];
  for (const entry of listed) {
    const version = isRecord(entry) ? stringField(entry, 'version') : undefined;
    const commit = isRecord(entry) ? stringField(entry, 'commit') : undefined;
    if (version === undefined || !/^\d+\.\d+\.\d+$/u.test(version) || commit === undefined || !/^[0-9a-f]{40}$/u.test(commit)) {
      return `kit-gate.json: ${JSON.stringify(entry)} is no {version: "x.y.z", commit: <40-character sha>}`;
    }
    pinned.push({ version, commit });
  }
  return pinned;
}

/** The runs one call of the gate makes: the fresh one or not, an upgrade and rollback per release in `pins`, the two installs or not. */
export interface GatePlan {
  readonly fresh: boolean;
  readonly installs: boolean;
  readonly pins: readonly PinnedRelease[];
}

/**
 * The whole gate of the built version `built`, or one shard's part of it: the runs (fresh, then each pinned release) are
 * dealt out in turn, so the shards 1 to n hold every run once whatever kit-gate.json pins. A pin equal to the built
 * version is no upgrade, so it is dropped before the runs are counted. A string refuses a shard that would run nothing,
 * as its leg would pass having proved nothing.
 */
export function gatePlan(pins: readonly PinnedRelease[], built: string, shard: Shard = { index: 1, count: 1 }): GatePlan | string {
  const mine = (at: number): boolean => at % shard.count === shard.index - 1;
  const older = pins.filter((pin) => pin.version !== built);
  const runs = older.length + 1;
  if (shard.index > runs) return `shard ${String(shard.index)}/${String(shard.count)} holds none of the ${String(runs)} runs`;
  return { fresh: mine(0), installs: false, pins: older.filter((_, at) => mine(at + 1)) };
}

/**
 * The two `teamrig install` runs alone, for a job of their own: with the other runs they pass the 20 minutes of a Windows
 * leg. A string refuses them off a hosted runner, where they would change a person's machine, and with a shard, which
 * deals out the other runs.
 */
export function installPlan(env: Readonly<Record<string, string | undefined>>, shard: string | undefined): GatePlan | string {
  if (!hostedRunner(env)) return "--installs writes this machine's own logon entry and shortcuts, so only a GitHub-hosted runner may run it";
  return shard === undefined ? { fresh: false, installs: true, pins: [] } : '--installs takes no --shard';
}

/** The line a gate that found nothing ends with: what it proved of the built release `version`, no more than it ran. */
export function passLine(version: string, plan: GatePlan, platform: NodeJS.Platform): string {
  const proved = [
    ...(plan.fresh ? ['installs'] : []),
    ...(plan.pins.length > 0 ? [`upgrades from ${plan.pins.map((pin) => pin.version).join(', ')} and rolls back`] : []),
    ...(plan.installs ? ['installs whole by teamrig install and stops at a broken hooks file'] : []),
  ];
  return `kit-gate: ${version} ${proved.join(', ')}, through the kit launcher on ${platform}`;
}

/**
 * The AI CLIs a release ships, read from its config schema's text (`config.schema.json`, its `hosts` items enum): the
 * hosts a team config may name on that release. A string says why the text names none.
 */
export function schemaHosts(text: string): readonly string[] | string {
  let schema: unknown;
  try {
    schema = JSON.parse(text);
  } catch {
    return 'config.schema.json is no JSON';
  }
  const properties = isRecord(schema) ? recordField(schema, 'properties') : undefined;
  const hosts = properties === undefined ? undefined : recordField(properties, 'hosts');
  const items = hosts === undefined ? undefined : recordField(hosts, 'items');
  const listed: unknown = items === undefined ? undefined : items['enum'];
  if (!Array.isArray(listed) || listed.length === 0) return 'config.schema.json names no hosts (properties.hosts.items.enum)';
  const named = listed.filter((each): each is string => typeof each === 'string');
  return named.length === listed.length ? named : 'config.schema.json names a host that is no string';
}

/** The user's own Path, read and written unexpanded: what kit install's PATH step writes on Windows. */
export interface UserPath {
  readonly read: () => string;
  readonly write: (value: string) => void;
}

/**
 * Writes back the user Path read before the gate, when a kit install of the run changed it; true when it wrote. With no
 * user Path to keep (no Windows), it writes nothing.
 */
export function restoreUserPath(saved: string | undefined, userPath: UserPath | undefined): boolean {
  if (saved === undefined || userPath === undefined || userPath.read() === saved) return false;
  userPath.write(saved);
  return true;
}

/** One PowerShell command run with `env`: its exit status and output. */
export type PowerShell = (command: string, env: Readonly<Record<string, string | undefined>>) => RunResult;

/** Starts a program with no shell in between and waits for its end, as spawn-run.ts's spawnRun does. */
export type Spawn = (request: RunRequest, options: SpawnOptions) => RunResult;

/**
 * PowerShell through `spawn`, with no profile and no prompt, its stdin empty so it never waits on one. It lives here,
 * not in the CLI, so the call it makes is specced on every runner, not only on Windows.
 */
export function powerShell(spawn: Spawn, cwd: string, timeout: number): PowerShell {
  return (command, env) => spawn({ file: 'powershell.exe', args: ['-NoProfile', '-NonInteractive', '-Command', command], input: '' }, { env, cwd, timeout });
}

/** Reads or writes the user's own Path on Windows, unexpanded, as kit install's PATH step writes it. */
const USER_PATH_READ = "(Get-Item 'HKCU:\\Environment').GetValue('Path', $null, 'DoNotExpandEnvironmentNames')";
const USER_PATH_WRITE = "Set-ItemProperty -Path 'HKCU:\\Environment' -Name Path -Value $env:KIT_GATE_USER_PATH -Type ExpandString";

/**
 * The user's own Path in the Windows registry, which Windows keeps apart from the process's, through `run`. The new
 * value goes in an environment variable, never in the command, so no quoting of it can break the command.
 */
export function windowsUserPath(run: PowerShell, env: Readonly<Record<string, string | undefined>>): UserPath {
  const checked = (command: string, commandEnv: Readonly<Record<string, string | undefined>>): string => {
    const result = run(command, commandEnv);
    if (result.status !== 0) throw new Error(`powershell failed (exit ${String(result.status)}): ${result.stderr.trim()}`);
    return result.stdout.replace(/\r?\n$/u, '');
  };
  return {
    read: () => checked(USER_PATH_READ, env),
    write: (value) => {
      checked(USER_PATH_WRITE, { ...env, KIT_GATE_USER_PATH: value });
    },
  };
}

/** The user Path a gate keeps: `restore` writes it back and returns the lines that report what it did. */
export interface KeptUserPath {
  readonly restore: () => readonly string[];
}

/**
 * Reads the user Path before the gate, on Windows only: elsewhere kit install's PATH step writes no user-wide Path, so
 * there is nothing to keep. The platform choice lives here, not in the CLI, so every arm is specced on any runner.
 */
export function keepUserPath(platform: NodeJS.Platform, run: PowerShell, env: Readonly<Record<string, string | undefined>>): KeptUserPath {
  if (platform !== 'win32') return { restore: () => [] };
  const userPath = windowsUserPath(run, env);
  const saved = userPath.read();
  return { restore: () => (restoreUserPath(saved, userPath) ? ['the user Path the kit installs changed is written back'] : []) };
}
