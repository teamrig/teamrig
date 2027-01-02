import { delimiter, join } from 'node:path';
import { kitMarkedPaths, type InstallMark } from '../../src/kit/install-mark.ts';
import type { EndOutcome, ProcessInfo } from '../../src/open/session-processes.ts';
import { hookCommandsOf, type RunRequest, type RunResult } from './dist-smoke.ts';

/**
 * A new developer's first run, as far as it goes without Claude Code: clone the repo with no git login (what
 * `claude plugin marketplace add` does) and add the built dist (the release branch's one commit over it), put the plugin's bin folder on PATH (what Claude Code does for a tab's
 * shell), set up a new team on a new project, run start, add, list, set and inbox, then fire every hook against
 * that team. Each step names the text its output must hold, so a step that exits 0 but did nothing still fails.
 */
export interface InstallInput {
  readonly platform: NodeJS.Platform;
  /** What git clones: the repo's URL, or a `file://` URL of a checkout. */
  readonly source: string;
  /**
   * The built dist folder, copied into the clone's plugin as the release branch carries it: main does not track the
   * dist, which the release workflow builds and publishes to the release branch that installs read (T4355).
   */
  readonly dist: string;
  /** An empty folder that stands in for the developer's home; everything is written under it. */
  readonly home: string;
  /** The PATH the developer already has, which the plugin's bin folder goes in front of. */
  readonly path: string;
  readonly nodePath: string;
  /** cmd.exe, which runs the `.cmd` launcher on Windows, as cmd and PowerShell do. */
  readonly comspec: string;
}

/** Runs one program with no shell in between, in `cwd`, with the developer's environment. */
export type InstallRunner = (request: RunRequest, cwd: string) => RunResult;

export interface InstallStep {
  readonly label: string;
  readonly request: RunRequest;
  readonly cwd: string;
  /** Text the step's stdout must hold; a step without one needs only exit 0. */
  readonly expect?: string;
  /** A reading the step prints that its log line carries, so the CI log keeps the number (its first match). */
  readonly show?: RegExp;
}

export interface InstallReport {
  /** One line per step: its exit code and label. */
  readonly log: readonly string[];
  /** What went wrong, empty when nothing did. */
  readonly findings: readonly string[];
}

export const TEAM = 'demo';
export const LEAD = 'lead';
export const WORKER = 'web';
export const TASK_TITLE = 'Build the signup form';

/** The hook payloads' session id: a fresh tab, which no session has claimed. */
const SESSION_ID = '00000000-0000-4000-8000-0000000000f1';

/** Where the clone, the plugin in it and the new project go under `home`. */
export function layoutOf(home: string): { readonly clone: string; readonly plugin: string; readonly project: string } {
  const clone = join(home, 'teamrig');
  return { clone, plugin: join(clone, 'plugins', 'teamrig'), project: join(home, 'demo-project') };
}

/**
 * The inherited variable `name` under whichever case this OS spells it (Windows hands Node `Path`, Git Bash
 * `COMSPEC`), or `fallback` when it is not set.
 */
export function inheritedValue(inherited: Readonly<Record<string, string | undefined>>, name: string, fallback: string): string {
  const key = Object.keys(inherited).find((each) => each.toUpperCase() === name.toUpperCase());
  return (key === undefined ? undefined : inherited[key]) ?? fallback;
}

/** The kit home the run writes, inside the scratch home. */
export function kitHomeUnder(home: string): string {
  return join(home, '.teamrig');
}

/**
 * Removes the scratch home once the run ends. The run's session start copies teamrig into the kit home and marks that
 * install read-only to the account (src/kit/install-mark.ts), which refuses a plain removal, so the mark is lifted
 * first; the removal runs even when the lift fails, and the lift's error is then thrown.
 */
export async function removeScratchHome(home: string, mark: InstallMark, remove: (path: string) => void): Promise<void> {
  try {
    await mark.lift(kitMarkedPaths(kitHomeUnder(home)));
  } finally {
    remove(home);
  }
}

/** How long the run's hidden processes get to finish: a session start's hidden kit copy of about 1,500 files. */
export const SCRATCH_WAIT_MS = 120_000;
/** How often the processes are listed again while some still run under the scratch home. */
export const SCRATCH_POLL_MS = 500;

/** What the wait for the run's hidden processes needs from the machine (`awaitScratchProcesses`). */
export interface ScratchProcessPorts {
  /** Every running process; undefined when the system would not tell. */
  readonly list: () => Promise<readonly ProcessInfo[] | undefined>;
  /** Ends `pid` and every process it started. */
  readonly end: (pid: number) => Promise<EndOutcome>;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Hears once, at the first listing that finds any, how many processes the wait is for. */
  readonly found: (count: number) => void;
}

/** The wait's lines for the run's log, and what went wrong. */
export interface ScratchWait {
  readonly log: readonly string[];
  readonly findings: readonly string[];
}

/** A path or command line as the scratch home is matched in it: forward slashes, and lower case where Windows ignores case. */
function spelledFor(platform: NodeJS.Platform, text: string): string {
  const slashed = text.replaceAll('\\', '/');
  return platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/** The processes whose command line names a path inside `home`: what the run started and left running. */
export function processesUnder(listed: readonly ProcessInfo[], home: string, platform: NodeJS.Platform): readonly ProcessInfo[] {
  const inside = `${spelledFor(platform, home).replace(/\/+$/, '')}/`;
  return listed.filter((entry) => spelledFor(platform, entry.commandLine).includes(inside));
}

function endedText(outcome: EndOutcome): string {
  switch (outcome.kind) {
    case 'ended':
      return 'was ended';
    case 'gone':
      return 'ended by itself';
    case 'failed':
      return `could not be ended (${outcome.error})`;
  }
}

/**
 * Waits for the processes the run left running under the scratch home before it is removed: a session start copies
 * the client into the kit home in a hidden `kit self-install` it never waits on (T7060, #3399), and Windows refuses
 * removing a folder another process still writes (T7129, ENOTEMPTY). Past `limitMs` each one left is ended and named
 * as a finding, as a copy that long is itself a fault; a listing the system refuses is a log line, not a finding.
 */
export async function awaitScratchProcesses(
  home: string,
  platform: NodeJS.Platform,
  ports: ScratchProcessPorts,
  limitMs: number = SCRATCH_WAIT_MS,
  pollMs: number = SCRATCH_POLL_MS,
): Promise<ScratchWait> {
  const started = ports.now();
  let most = 0;
  for (;;) {
    const listed = await ports.list();
    if (listed === undefined) {
      return { log: ['the processes could not be listed, so none under the scratch home was waited for'], findings: [] };
    }
    const left = processesUnder(listed, home, platform);
    const waited = ports.now() - started;
    if (most === 0 && left.length > 0) {
      ports.found(left.length);
    }
    most = Math.max(most, left.length);
    if (left.length === 0) {
      return { log: most === 0 ? [] : [`waited ${Math.round(waited / 1000)} s for ${most} hidden process(es) under the scratch home`], findings: [] };
    }
    if (waited >= limitMs) {
      const findings: string[] = [];
      for (const entry of left) {
        findings.push(`a hidden process still ran under the scratch home after ${Math.round(limitMs / 1000)} s and ${endedText(await ports.end(entry.pid))}: pid ${entry.pid} ${entry.commandLine}`);
      }
      return { log: [], findings };
    }
    await ports.sleep(pollMs);
  }
}

/**
 * The developer's environment: the scratch home for every tool, git with no system config and no login
 * prompt, a commit identity, and the plugin's bin folder first on PATH. Every other variable is left out, so
 * the runner's own kit home or team never leaks in.
 */
export function installEnv(input: InstallInput, inherited: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const env: Record<string, string> = {};
  // Windows needs these to start programs at all; neither names the developer's kit or team.
  for (const key of ['SystemRoot', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR']) {
    const value = inherited[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    HOME: input.home,
    USERPROFILE: input.home,
    PATH: [join(layoutOf(input.home).plugin, 'bin'), input.path].join(delimiter),
    TEAMRIG_HOME: kitHomeUnder(input.home),
    TEAMRIG_TEAM: TEAM,
    TEAMRIG_SESSION: LEAD,
    CLAUDE_CONFIG_DIR: join(input.home, '.claude'),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'dev',
    GIT_AUTHOR_EMAIL: 'dev@example.com',
    GIT_COMMITTER_NAME: 'dev',
    GIT_COMMITTER_EMAIL: 'dev@example.com',
  };
}

/** An argument cmd.exe takes as written: quoted when it holds a space or comma, refused when it holds a character cmd reads. */
export function cmdArg(arg: string): string {
  if (!/^[\w\-.,:\\/=@~+ ]*$/.test(arg)) {
    throw new Error(`fresh-install: ${JSON.stringify(arg)} holds a character cmd.exe would read`);
  }
  return arg === '' || /[ ,]/.test(arg) ? `"${arg}"` : arg;
}

/**
 * A bare `teamrig`, found on the PATH as a developer's shell finds it: the POSIX launcher directly, the `.cmd`
 * one through cmd.exe on Windows, since Node starts no `.cmd` file without a shell.
 */
export function teamrigRequest(input: InstallInput, args: readonly string[]): RunRequest {
  if (input.platform !== 'win32') {
    return { file: 'teamrig', args, input: '' };
  }
  const line = ['teamrig', ...args.map(cmdArg)].join(' ');
  return { file: input.comspec, args: ['/d', '/s', '/c', `"${line}"`], input: '', verbatim: true };
}

function git(args: readonly string[]): RunRequest {
  return { file: 'git', args, input: '' };
}

/** Copies the folder `from` to `to` with this Node, so the step runs as every other one does, with no shell. */
const COPY_FOLDER = "require('node:fs').cpSync(process.argv[1], process.argv[2], { recursive: true })";

/**
 * Turns the host's CPU ceiling off in the scratch team's config file: a busy host would hold the queued step past the
 * time limit the run gives each step (#3839). It writes the file itself, as `config set` leaves the key to the owner.
 */
const CPU_WAIT_OFF = [
  "const { readFileSync, writeFileSync } = require('node:fs')",
  'const path = process.argv[1]',
  "const config = JSON.parse(readFileSync(path, 'utf8'))",
  'writeFileSync(path, JSON.stringify({ ...config, host: { ...config.host, cpuMaxPct: 100 } }, null, 2))',
].join(';');

/** Every step of the first run but the hooks, which hooks.json in the clone names. */
export function installSteps(input: InstallInput): readonly InstallStep[] {
  const { clone, plugin, project } = layoutOf(input.home);
  const teamrig = (label: string, args: readonly string[], expect: string): InstallStep => ({
    label,
    request: teamrigRequest(input, args),
    cwd: project,
    expect,
  });
  return [
    { label: 'git clone, no login', request: git(['clone', '-q', '--depth', '1', input.source, clone]), cwd: input.home },
    {
      label: 'copy in the built dist, as the release branch carries it',
      request: { file: input.nodePath, args: ['-e', COPY_FOLDER, input.dist, join(plugin, 'dist')], input: '' },
      cwd: input.home,
    },
    { label: 'teamrig --version, bare on the PATH', request: teamrigRequest(input, ['--version']), cwd: input.home, expect: 'teamrig ' },
    { label: 'git init the project', request: git(['init', '-q', project]), cwd: input.home },
    // A new project holds no file yet, and team create needs a first commit to cut worktrees from.
    { label: 'git commit the project', request: git(['commit', '-q', '--allow-empty', '-m', 'init']), cwd: project },
    teamrig('team create', ['team', 'create', TEAM, '--sessions', `${LEAD},${WORKER}`, '--project', project], 'ADDED T1 Set up the team'),
    {
      label: "turn the queue's CPU wait off",
      request: { file: input.nodePath, args: ['-e', CPU_WAIT_OFF, join(kitHomeUnder(input.home), 'teams', TEAM, 'config.json')], input: '' },
      cwd: project,
    },
    teamrig('start', ['start', '--session', LEAD], `START ${LEAD}`),
    teamrig(
      'add',
      ['add', '--session', LEAD, '--owner', WORKER, '--priority', 'p1', '--title', TASK_TITLE, '--description', 'A form for new users, so they can sign up'],
      `ADDED T2 open, p1, owner ${WORKER}`,
    ),
    teamrig('list', ['list'], `T2 open, Improvements`),
    teamrig('set', ['set', 'T2', '--session', WORKER, '--status', 'in-progress', '--note', 'started'], 'SET T2 in-progress'),
    teamrig('inbox read', ['inbox', 'read', '--session', WORKER], `T2 is yours (p1): ${TASK_TITLE}`),
    // The free memory the queue's gate reads: on macOS from vm_stat's reclaimable pages, not only its free ones (T2634).
    { ...teamrig('sessions, the host memory the queue reads', ['sessions'], 'MB free'), show: /host: \d+ MB free/ },
    // A first queued step: the queue admits it on the host's memory, runs it and records its end.
    teamrig('queue a first step', ['queue', '--session', WORKER, '--what', 'first step', '--small', '--', 'git', '--version'], 'DONE exit 0'),
  ];
}

/** The step's log line: its exit code and label, then the reading it prints when it names one. */
function logLine(step: InstallStep, result: RunResult): string {
  const shown = step.show === undefined ? null : step.show.exec(result.stdout);
  return `exit ${result.status ?? 'none'} ${step.label}${shown === null ? '' : `: ${shown[0]}`}`;
}

/** What is wrong with a step's result, or undefined when it ran as expected. */
function stepFinding(step: InstallStep, result: RunResult): string | undefined {
  if (result.status !== 0) {
    const said = `${result.stdout}${result.stderr}`.trim();
    return `${step.label}: exit ${result.status ?? 'none'}${said === '' ? '' : `: ${said}`}`;
  }
  if (step.expect !== undefined && !result.stdout.includes(step.expect)) {
    return `${step.label}: expected ${JSON.stringify(step.expect)} in its output, got ${JSON.stringify(result.stdout.trim())}`;
  }
  return undefined;
}

/** A tool call from a fresh tab in the new project, which every hook event reads its own fields from. */
function hookPayload(event: string, project: string): string {
  return JSON.stringify({
    session_id: SESSION_ID,
    transcript_path: join(project, 'transcript.jsonl'),
    cwd: project,
    hook_event_name: event,
    tool_name: 'Bash',
    tool_input: { command: 'git status' },
    tool_response: { stdout: '', stderr: '', exitCode: 0 },
    prompt: 'hello',
    source: 'startup',
    stop_hook_active: false,
  });
}

/**
 * Runs the first run step by step and stops at the first failed one, since each needs the one before; then,
 * with the team set up, fires every hook of the cloned plugin in the new project, each of which must exit 0.
 * `stretchLimit` first gives the clone's guards the smokes' longer limit (guard-limit.ts), or says why it cannot.
 */
export function freshInstall(
  input: InstallInput,
  run: InstallRunner,
  readManifest: (plugin: string) => unknown,
  stretchLimit: (plugin: string) => string | undefined,
): InstallReport {
  const log: string[] = [];
  for (const step of installSteps(input)) {
    const result = run(step.request, step.cwd);
    log.push(logLine(step, result));
    const finding = stepFinding(step, result);
    if (finding !== undefined) {
      return { log, findings: [finding] };
    }
  }
  const { plugin, project } = layoutOf(input.home);
  const { commands, findings } = hookCommandsOf(readManifest(plugin), plugin);
  const limit = stretchLimit(plugin);
  if (limit !== undefined) {
    findings.push(limit);
  }
  for (const { event, args } of commands) {
    const step: InstallStep = { label: `${event} hook (${args.slice(1).join(' ')})`, request: { file: input.nodePath, args, input: hookPayload(event, project) }, cwd: project };
    const result = run(step.request, step.cwd);
    log.push(`exit ${result.status ?? 'none'} ${step.label}`);
    const finding = stepFinding(step, result);
    if (finding !== undefined) {
      findings.push(finding);
    }
  }
  return { log, findings };
}
