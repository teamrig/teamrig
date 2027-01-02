import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SHELL_RECHECK_MS } from '../open/end-tab.ts';
import type { ProcessInfo } from '../open/session-processes.ts';
import { keepShellArgv } from '../open/tab-shell.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { testSessionProcess } from '../testing/host.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { shippedTranscripts } from '../testing/shipped-transcripts.ts';
import { RestoreRegistry, restoreSessionsDir } from '../restore/registry.ts';
import type { EffortLevel } from '../config/types.ts';
import type { Files } from '../core/files.ts';
import { askFileOf, holdWhyFileOf, outcomeFileOf, type ClearMode } from '../mod/clear-hand.ts';
import { ClearAsks, type ClearAsk, type PostedClearAsk } from './clear-asks.ts';
import type { HelpersHold } from './helper-hold.ts';
import { takeLate } from './late-take.ts';
import { CLAIM_WAIT_MS, CLAIMED_NO_CLEAR, CLEAR_TAKEN_WAIT_MS, GIVE_UP_MS, LOOKUP_FAILED, NO_HOLD_REASON, personHoldOf, restartMayAct, restartStillActs, runRestart, SILENT_MOD, type RestartDeps, type RestartPlan, type RestartResult, type TabOpening } from './restart.ts';
import type { RestoreEntry } from '../restore/entry.ts';
import type { PromptOrigin, RefreshState, RestartRequest } from './state.ts';
import { RefreshStore } from './store.ts';

const PATHS = { refresh: join('/', 'team', 'state', 'refresh'), handover: join('/', 'team', 'handover') };
const START = Date.parse('2030-01-08T10:00:00.000Z');
const AT = '2030-01-08T09:59:59.000Z';
const SESSION = '6f1c2d3e-4a5b-4c6d-8e7f-001122334455';
const TRANSCRIPT = '/claude/projects/p/session.jsonl';
const DELAY_MS = 15_000;
const CLAUDE: ProcessInfo = { pid: 4100, parentPid: 4000, name: 'claude.exe', commandLine: `claude --resume ${SESSION}` };
const TAB_SHELL: ProcessInfo = { pid: 4000, parentPid: 1, name: 'powershell.exe', commandLine: `powershell -NoExit -Command claude --resume ${SESSION}` };
const ASK_DIR = '/kit/clear-asks';
/** Why the tab's mod holds an ask while its session runs a helper. */
const LIVE_HELPER = '1 agent of this session still live';
/** What a give-up says of a session that stayed busy. */
const BUSY_HOUR = 'it stayed busy for 60 minutes';
const PLAN: RestartPlan = {
  team: 'app',
  id: 'alpha',
  at: AT,
  delayMs: DELAY_MS,
  endCommand: ['node', 'tracker.cjs', 'end'],
  endEnv: { PATH: '/bin' },
  fallbackCwd: '/project',
  hold: { countdownMs: 20_000, afterActivityMs: 300_000 },
  helperCap: { maxMs: 0, action: 'ask' },
  refresh: { enabled: true },
  readBeforeEdit: 'Read a file before you edit it.',
};

/** A model reply's line, as Claude Code writes one. */
const REPLY = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } });
/** What Claude Code writes once a turn has ended. */
const TURN_END =JSON.stringify({ type: 'system', subtype: 'turn_duration' });

/** A background command's start and its end, as Claude Code writes them to the transcript. */
const BACKGROUND_START = [
  JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_bash', name: 'Bash', input: {} }] } }),
  JSON.stringify({
    type: 'user',
    timestamp: new Date(START).toISOString(),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_bash', content: 'started' }] },
    toolUseResult: { stdout: '', backgroundTaskId: 'b1' },
  }),
];
const BACKGROUND_END = JSON.stringify({
  type: 'queue-operation',
  operation: 'enqueue',
  content: '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>toolu_bash</tool-use-id>\n<status>completed</status>\n</task-notification>',
});

interface WorldOptions {
  readonly platform?: NodeJS.Platform;
  /** The running processes; default Claude Code in a PowerShell tab that resumed it. */
  readonly running?: readonly ProcessInfo[];
  readonly transcript?: string;
}

/** The session a /clear of SESSION started in the same process. */
const CLEARED_SESSION = '6f1c2d3e-4a5b-4c6d-8e7f-0011223344aa';
/** A session of the same process from before the restart's request. */
const CLEARED_TRANSCRIPT = '/claude/projects/p/cleared.jsonl';
const OLDER_SESSION = '6f1c2d3e-4a5b-4c6d-8e7f-0011223344bb';
// Each session's handover sits in a folder of its own.
const HANDOVER = join(PATHS.handover, 'alpha', 'alpha.md');

/** A store whose first late-take claim lets another taker run first, as one at the same moment would. */
class BesideTaker extends RefreshStore {
  private ran = false;
  private readonly other: () => Promise<void>;

  constructor(files: Files, paths: typeof PATHS, other: () => Promise<void>) {
    super(files, paths);
    this.other = other;
  }

  override async claimLateTake(id: string, readyAt: string): Promise<boolean> {
    if (!this.ran) {
      this.ran = true;
      await this.other();
    }
    return super.claimLateTake(id, readyAt);
  }
}

/** The session's entry in the restore registry, as its tracker left it in a turn. */
function restoreEntry(): RestoreEntry {
  return {
    hostSession: SESSION,
    projectDir: '/project',
    transcriptPath: TRANSCRIPT,
    entrypoint: 'cli',
    sessionKind: undefined,
    pid: CLAUDE.pid,
    team: 'app',
    session: 'alpha',
    state: 'ready',
    createdAt: START,
    updatedAt: START,
    restoreAttempts: 0,
    restoredAt: undefined,
    endedAt: undefined,
    endReason: undefined,
  };
}

class World {
  readonly files: MemoryFiles;
  readonly store: RefreshStore;
  readonly asks: ClearAsks;
  readonly processes = new FakeSessionProcesses();
  readonly clock = new FakeClock(START);
  readonly deps: RestartDeps;
  /** When each new tab opened, in ms. */
  readonly opened: number[] = [];
  opening: TabOpening = { kind: 'opened' };
  /** Why each next look finds no CPU room for a new tab, first look first; then there is room. */
  tabHolds: string[] = [];
  /** How often the restart asked for room for a new tab. */
  tabLooks = 0;
  /** Writes a transcript line during every wait, as a session at work. */
  busy = false;
  /** The effort level the team config starts the session on; undefined: it sets none. */
  launchEffort: EffortLevel | undefined = undefined;
  /** Each line to the leader about helpers that hold the restart past the cap, and when it was posted. */
  readonly told: (HelpersHold & { readonly at: number })[] = [];
  /** Why the next line to the leader is refused; undefined: it is posted. */
  tellProblem: string | undefined;
  /** The ask the tab's mod claimed. */
  claimed: ClearAsk | undefined;
  /** That ask's file as the restart wrote it, with what only the mod reads. */
  posted: unknown;
  private readonly actions = new Map<number, () => Promise<void>>();
  private sleeps = 0;

  constructor(options: WorldOptions = {}) {
    this.files = new MemoryFiles({ [TRANSCRIPT]: options.transcript ?? `${REPLY}\n${TURN_END}\n` });
    this.store = new RefreshStore(this.files, PATHS);
    this.asks = new ClearAsks(this.files, ASK_DIR);
    (options.running ?? [TAB_SHELL, CLAUDE]).forEach((info) => this.processes.add(info));
    this.deps = {
      store: this.store,
      files: this.files,
      reader: shippedTranscripts(),
      asks: this.asks,
      restore: new RestoreRegistry(this.files, restoreSessionsDir(join('/', 'kit'))),
      processes: this.processes,
      isSessionProcess: testSessionProcess,
      clock: this.clock,
      sleep: async (ms) => {
        this.sleeps += 1;
        await this.actions.get(this.sleeps)?.();
        if (this.busy) {
          await this.files.append(TRANSCRIPT, `${JSON.stringify({ type: 'assistant', n: this.sleeps, message: { role: 'assistant', content: [] } })}\n`);
        }
        await this.clock.sleep(ms);
      },
      platform: options.platform ?? 'win32',
      hostPrograms: ['claude'],
      tabHold: async () => {
        this.tabLooks += 1;
        return this.tabHolds.shift();
      },
      openTab: async () => {
        this.opened.push(this.clock.now());
        return this.opening;
      },
      launchEffort: async () => this.launchEffort,
      tellLeader: async (hold) => {
        this.told.push({ ...hold, at: this.clock.now() });
        const problem = this.tellProblem;
        this.tellProblem = undefined;
        return problem;
      },
      wake: async (prompt) => {
        this.woken.push(prompt);
      },
      lateNote: async (ready, fresh) => {
        this.lateNotes.push({ ready, fresh });
        return this.lateLines;
      },
    };
  }

  /** The prompts the runner posted the session as wake asks. */
  readonly woken: string[] = [];
  /** What a late take asked the rest of the start note for, and the lines it gets. */
  readonly lateNotes: { ready: RefreshState; fresh: string | undefined }[] = [];
  lateLines: readonly string[] = [];

  /** The tab's mod at work: claims the posted ask, as `hook clear-claim` does, and runs its /clear. */
  async claimAsk(): Promise<void> {
    this.claimed = await this.asks.ask(SESSION);
    assert.ok(this.claimed, 'an ask is posted');
    this.posted = JSON.parse(this.files.get(askFileOf(ASK_DIR, SESSION) ?? '') ?? '');
    assert.equal(await this.asks.claim(SESSION), true);
    await this.store.clearRestart('alpha');
    await this.sessionStarts();
  }

  /** The SessionStart `clear` hook of the session a /clear started: it takes the refresh. */
  async sessionStarts(): Promise<void> {
    await this.store.setState('alpha', { phase: 'refreshed', task: 'T3', at: AT });
  }

  /** The tab's mod while Claude Code lists a live helper: holds the posted ask, as `hook clear-claim --hold` does. */
  async holdAsk(): Promise<void> {
    assert.ok(await this.asks.ask(SESSION), 'an ask is posted');
    assert.equal(await this.asks.hold(SESSION, LIVE_HELPER), true);
  }

  /** The ask, its outcome and a hold's reason are gone once the runner is done. */
  asksClosed(): boolean {
    return [askFileOf, outcomeFileOf, holdWhyFileOf].every((fileOf) => this.files.get(fileOf(ASK_DIR, SESSION) ?? '') === undefined);
  }

  /** Runs `action` during the `n`th wait (1: the settle, 2: the first quiet window, 3 on: the waits for the tab's claim). */
  onSleep(n: number, action: () => Promise<void>): this {
    this.actions.set(n, action);
    return this;
  }

  /** The Stop hook's work: the session waits for a fresh start and asked for this restart. */
  async arm(overrides: Partial<RestartRequest> = {}): Promise<this> {
    await this.store.setState('alpha', { phase: 'ready', task: 'T3', at: AT, tokens: null, noticed: true, transcript: null, claudePid: null });
    await this.store.setRestart('alpha', {
      phase: 'pending',
      at: AT,
      pid: CLAUDE.pid,
      hostSession: SESSION,
      transcript: TRANSCRIPT,
      cwd: '/project/sub',
      supervised: true,
      effort: null,
      ...overrides,
    });
    return this;
  }
}

/** Session processes during whose look at a process the user types: the prompt hook clears the request. */
class TypedWhileLooking extends FakeSessionProcesses {
  private readonly typed: () => Promise<void>;

  constructor(typed: () => Promise<void>) {
    super();
    this.typed = typed;
  }

  override async describe(pid: number): Promise<ProcessInfo | undefined> {
    await this.typed();
    return super.describe(pid);
  }
}

describe('restartMayAct', () => {
  const request: RestartRequest = { phase: 'pending', at: AT, pid: CLAUDE.pid, hostSession: SESSION, transcript: TRANSCRIPT, cwd: null, supervised: false, effort: null };
  const asked = Date.parse(AT);

  it('holds for a request through the give-up and its last round, never for none or an older one', () => {
    assert.equal(restartMayAct(request, asked + GIVE_UP_MS), true);
    assert.equal(restartMayAct({ ...request, phase: 'ending' }, asked), true);
    assert.equal(restartMayAct(request, asked + GIVE_UP_MS + 10 * 60_000), false);
    assert.equal(restartMayAct(undefined, asked), false);
  });
});

describe('personHoldOf', () => {
  it("turns the team's countdown seconds and activity minutes into the ask's ms", () => {
    assert.deepEqual(personHoldOf({ countdownSeconds: 20, holdAfterActivityMinutes: 5 }), PLAN.hold);
    assert.deepEqual(personHoldOf({ countdownSeconds: 0, holdAfterActivityMinutes: 0 }), { countdownMs: 0, afterActivityMs: 0 }, 'both off');
  });
});

describe('runRestart', () => {
  it('ends a supervised session once it was quiet for the whole delay, leaves the request ending for launch, and runs the end command', async () => {
    const world = await new World().arm();
    const result = await runRestart(world.deps, PLAN);
    assert.deepEqual(result, { kind: 'restarted', where: 'same tab', endCommand: { kind: 'done' } });
    assert.equal(world.clock.now() - START, DELAY_MS + CLAIM_WAIT_MS, 'the tab had the whole wait to claim the ask');
    assert.ok(world.asksClosed());
    assert.deepEqual(world.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
    assert.equal(world.processes.alive(TAB_SHELL.pid), true);
    assert.deepEqual(world.opened, []);
    assert.equal((await world.store.restart('alpha'))?.phase, 'ending');
    const [fed] = world.processes.fed;
    assert.ok(fed);
    assert.deepEqual([fed.command, fed.args, fed.cwd, fed.env], ['node', ['tracker.cjs', 'end'], '/project/sub', { PATH: '/bin' }]);
    assert.deepEqual(JSON.parse(fed.input), { session_id: SESSION, transcript_path: TRANSCRIPT, cwd: '/project/sub', hook_event_name: 'SessionEnd', reason: 'clear' });
  });

  it('takes the ended session out of the restore registry, as its skipped SessionEnd hook would', async () => {
    for (const supervised of [true, false]) {
      const world = await new World().arm({ supervised });
      await world.deps.restore.write(restoreEntry());
      assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
      assert.equal(await world.deps.restore.read(SESSION), undefined);
    }
  });

  it('keeps the session in the restore registry when no restart happened', async () => {
    const world = await new World().arm({ supervised: false });
    world.opening = { kind: 'none', reasons: ['no terminal'] };
    await world.deps.restore.write(restoreEntry());
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'failed');
    assert.equal((await world.deps.restore.read(SESSION))?.hostSession, SESSION);
  });

  it('says the focus did not come back when the new tab took it (T6723)', async () => {
    const world = await new World().arm({ supervised: false });
    world.opening = { kind: 'opened', focusLost: true };
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'restarted', where: 'new tab', endCommand: { kind: 'done' }, focusLost: true });
  });

  it('opens the fresh tab first, then closes the old one by ending the shell it runs in (Windows)', async () => {
    const world = await new World().arm({ supervised: false });
    const tabsWhenEnded: number[] = [];
    world.processes.whenEnded(() => tabsWhenEnded.push(world.opened.length));
    const result = await runRestart(world.deps, PLAN);
    assert.deepEqual(result, { kind: 'restarted', where: 'new tab', endCommand: { kind: 'done' } });
    assert.deepEqual(world.processes.ends, [{ pid: TAB_SHELL.pid, how: 'ask' }]);
    assert.deepEqual(tabsWhenEnded, [1, 1]);
    assert.equal(world.processes.alive(CLAUDE.pid), false);
    assert.equal(await world.store.restart('alpha'), undefined);
    assert.equal(world.processes.fed.length, 1);
  });

  it('ends Claude Code itself off Windows, or when its parent is not a shell started for it', async () => {
    const linux = await new World({ platform: 'linux' }).arm({ supervised: false });
    await runRestart(linux.deps, PLAN);
    assert.deepEqual(linux.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
    assert.equal(linux.processes.alive(TAB_SHELL.pid), true);
    const terminal: ProcessInfo = { pid: 4000, parentPid: 1, name: 'WindowsTerminal.exe', commandLine: 'wt' };
    const windows = await new World({ running: [terminal, CLAUDE] }).arm({ supervised: false });
    await runRestart(windows.deps, PLAN);
    assert.deepEqual(windows.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
    assert.equal(windows.processes.alive(terminal.pid), true);
  });

  describe('a tab open.tabShell keeps open (T7481)', () => {
    const LAUNCH = ['node', '/kit/bin/session-launch.mjs', 'launch', 'alpha', '--team', 'app'];
    const LAUNCHER: ProcessInfo = { pid: 4000, parentPid: 3900, name: 'node.exe', commandLine: LAUNCH.join(' ') };
    const keepOf = (shell: 'powershell' | 'bash'): ProcessInfo => ({ pid: 3900, parentPid: 1, name: shell === 'powershell' ? 'powershell.exe' : 'bash', commandLine: keepShellArgv(shell, LAUNCH).join(' ') });

    for (const [platform, shell] of [['win32', 'powershell'], ['linux', 'bash']] as const) {
      it(`on ${platform} a restart into a new tab ends the old tab's keep-shell, so that tab closes`, async () => {
        const keep = keepOf(shell);
        const world = await new World({ platform, running: [keep, LAUNCHER, CLAUDE] }).arm({ supervised: false });
        assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'restarted', where: 'new tab', endCommand: { kind: 'done' } });
        assert.deepEqual(world.processes.ends, [{ pid: keep.pid, how: 'ask' }]);
        assert.deepEqual([keep.pid, LAUNCHER.pid, CLAUDE.pid].map((pid) => world.processes.alive(pid)), [false, false, false]);
      });

      it(`on ${platform} a supervised restart in the same tab keeps the keep-shell: the launcher starts the fresh session there`, async () => {
        const keep = keepOf(shell);
        const world = await new World({ platform, running: [keep, LAUNCHER, CLAUDE] }).arm();
        assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
        assert.deepEqual(world.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
        assert.deepEqual([keep.pid, LAUNCHER.pid].map((pid) => world.processes.alive(pid)), [true, true]);
      });
    }
  });

  it('ends nothing when no new tab opens, and says why', async () => {
    const world = await new World().arm({ supervised: false });
    world.opening = { kind: 'none', reasons: ['no terminal found', 'tmux is not running'] };
    const result = await runRestart(world.deps, PLAN);
    assert.deepEqual(result, { kind: 'failed', why: 'no new tab opened (no terminal found; tmux is not running)' });
    assert.deepEqual(world.processes.ends, []);
    assert.equal(world.processes.alive(CLAUDE.pid), true);
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('stops without acting once the user typed (the request is gone) or a later restart replaced it', async () => {
    const typed = await new World().arm();
    typed.onSleep(2, () => typed.store.clearRestart('alpha'));
    assert.deepEqual(await runRestart(typed.deps, PLAN), { kind: 'cancelled', why: 'the restart was cancelled or replaced' });
    assert.deepEqual(typed.processes.ends, []);
    const replaced = await new World().arm();
    const later = { phase: 'pending', at: '2030-01-08T10:00:05.000Z', pid: CLAUDE.pid, hostSession: SESSION, transcript: TRANSCRIPT, cwd: null, supervised: true, effort: null } as const;
    replaced.onSleep(2, () => replaced.store.setRestart('alpha', later));
    assert.equal((await runRestart(replaced.deps, PLAN)).kind, 'cancelled');
    assert.deepEqual(replaced.processes.ends, []);
    assert.deepEqual(await replaced.store.restart('alpha'), later);
  });

  // #706: the cancel row said only "cancelled or replaced", whoever sent the prompt.
  it('names where the prompt that cancelled it came from, as the prompt hook recorded it for its request', async () => {
    const origins: readonly PromptOrigin[] = [{ kind: 'person' }, { kind: 'wake' }, { kind: 'peer', from: 'lead' }, { kind: 'peer', from: null }, { kind: 'unknown' }];
    const whys = [
      'a person typed, so the restart was cancelled',
      "teamrig's wake of the tab arrived, so the restart was cancelled",
      'a message from lead arrived, so the restart was cancelled',
      "a peer's message arrived, so the restart was cancelled",
      'a prompt teamrig could not trace arrived, so the restart was cancelled',
    ];
    for (const [index, origin] of origins.entries()) {
      const world = await new World().arm();
      world.onSleep(2, async () => {
        await world.store.setCancel('alpha', { at: AT, origin });
        await world.store.clearRestart('alpha');
      });
      assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cancelled', why: whys[index], by: origin });
      assert.equal(await world.store.takeCancel('alpha', AT), undefined, 'the record is spent');
    }
    const older = await new World().arm();
    older.onSleep(2, async () => {
      await older.store.setCancel('alpha', { at: '2030-01-08T09:00:00.000Z', origin: { kind: 'wake' } });
      await older.store.clearRestart('alpha');
    });
    assert.deepEqual(await runRestart(older.deps, PLAN), { kind: 'cancelled', why: 'the restart was cancelled or replaced' }, "another request's record is not this one's");
    assert.deepEqual(await older.store.takeCancel('alpha', '2030-01-08T09:00:00.000Z'), { at: '2030-01-08T09:00:00.000Z', origin: { kind: 'wake' } }, 'and stays for its own runner');
  });

  it('stops without ending anything when the user types while it looks at the process', async () => {
    const world = await new World().arm();
    const typing = new TypedWhileLooking(() => world.store.clearRestart('alpha'));
    typing.add(TAB_SHELL).add(CLAUDE);
    assert.deepEqual(await runRestart({ ...world.deps, processes: typing }, PLAN), { kind: 'cancelled', why: 'the restart was cancelled or replaced' });
    assert.deepEqual([typing.ends, typing.fed], [[], []]);
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('does nothing when no restart is pending', async () => {
    const world = new World();
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cancelled', why: 'no restart is pending' });
    assert.deepEqual(world.processes.ends, []);
  });

  it('cancels and clears the request when the session was refreshed by hand meanwhile', async () => {
    const world = await new World().arm();
    world.onSleep(2, () => world.store.setState('alpha', { phase: 'refreshed', task: 'T3', at: AT }));
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cancelled', why: 'the session was refreshed another way' });
    assert.deepEqual(world.processes.ends, []);
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('waits while the transcript grows, and restarts after a whole quiet delay', async () => {
    const world = await new World().arm();
    world.onSleep(2, () => world.files.append(TRANSCRIPT, `${REPLY}\n${TURN_END}\n`));
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
    assert.equal(world.clock.now() - START, 2 * DELAY_MS + CLAIM_WAIT_MS);
  });

  it('waits while background work runs, even with the transcript quiet', async () => {
    const world = await new World({ transcript: `${[...BACKGROUND_START, TURN_END].join('\n')}\n` }).arm();
    world.onSleep(4, () => world.files.append(TRANSCRIPT, `${BACKGROUND_END}\n`));
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
    assert.equal(world.clock.now() - START, 4 * DELAY_MS + CLAIM_WAIT_MS);
  });

  it('waits while a turn runs, even with the transcript quiet, as during a long foreground command', async () => {
    const command = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_long', name: 'Bash', input: {} }] } });
    const world = await new World({ transcript: `${command}\n` }).arm();
    const result = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_long', content: 'done' }] } });
    world.onSleep(4, () => world.files.append(TRANSCRIPT, `${result}\n${REPLY}\n${TURN_END}\n`));
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
    assert.equal(world.clock.now() - START, 4 * DELAY_MS + CLAIM_WAIT_MS);
  });

  it('gives up after an hour of work, keeping the context', async () => {
    const world = await new World().arm();
    world.busy = true;
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'failed', why: 'it stayed busy for 60 minutes' });
    assert.ok(world.clock.now() - START >= GIVE_UP_MS);
    assert.deepEqual(world.processes.ends, []);
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('refuses to end a process that is not Claude Code, Node.js running a script under a .claude folder too (T4891 N1)', async () => {
    const notepad: ProcessInfo = { ...CLAUDE, name: 'notepad.exe', commandLine: 'notepad' };
    const other = await new World({ running: [notepad] }).arm();
    assert.deepEqual(await runRestart(other.deps, PLAN), { kind: 'failed', why: 'process 4100 is notepad.exe, not Claude Code' });
    assert.deepEqual(other.processes.ends, []);
    const node: ProcessInfo = { ...CLAUDE, name: 'node.exe', commandLine: 'node C:\\Users\\me\\.claude\\hooks\\notify.mjs' };
    const script = await new World({ running: [node] }).arm();
    assert.deepEqual(await runRestart(script.deps, PLAN), { kind: 'failed', why: 'process 4100 is node.exe, not Claude Code' });
    assert.deepEqual(script.processes.ends, []);
  });

  it("ends the program the hosts call a session's, whatever its name, and none that no host does", async () => {
    const desk: ProcessInfo = { ...CLAUDE, name: 'agent-desk', commandLine: 'agent-desk' };
    const told = await new World({ running: [desk] }).arm();
    assert.equal((await runRestart({ ...told.deps, isSessionProcess: (process) => process.name === desk.name }, PLAN)).kind, 'restarted');
    const untold = await new World({ running: [desk] }).arm();
    assert.deepEqual(await runRestart(untold.deps, PLAN), { kind: 'failed', why: 'process 4100 is agent-desk, not Claude Code' });
    assert.deepEqual(untold.processes.ends, []);
  });

  it('cancels when its Claude Code has already ended', async () => {
    const world = await new World({ running: [] }).arm();
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cancelled', why: 'its Claude Code has already ended' });
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('looks again after the next quiet window when the system would not describe its running Claude Code (T980)', async () => {
    const world = await new World().arm();
    world.processes.failLookups(1);
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'restarted', where: 'same tab', endCommand: { kind: 'done' } });
    assert.equal(world.clock.now() - START, 2 * DELAY_MS + CLAIM_WAIT_MS, 'one more quiet window before the second look');
    assert.deepEqual(world.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
  });

  it('gives up at the hour, ending nothing, when every look at its running Claude Code fails', async () => {
    const world = await new World().arm();
    world.processes.failLookups(Number.POSITIVE_INFINITY);
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'failed', why: `${BUSY_HOUR} (${LOOKUP_FAILED} ${CLAUDE.pid})` });
    const ran = world.clock.now() - START;
    assert.ok(ran >= GIVE_UP_MS && ran < GIVE_UP_MS + DELAY_MS, `gave up at ${ran} ms`);
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('forces an end the process ignores, and fails when ending fails', async () => {
    const lingering = await new World().arm();
    lingering.processes.linger(CLAUDE.pid);
    assert.equal((await runRestart(lingering.deps, PLAN)).kind, 'restarted');
    assert.deepEqual(lingering.processes.ends, [
      { pid: CLAUDE.pid, how: 'ask' },
      { pid: CLAUDE.pid, how: 'force' },
    ]);
    const refused = await new World().arm();
    refused.processes.failEnd(CLAUDE.pid, 'access denied');
    assert.deepEqual(await runRestart(refused.deps, PLAN), { kind: 'failed', why: 'could not end process 4100: access denied' });
    assert.equal(await refused.store.restart('alpha'), undefined);
  });

  it('runs no end command when none is set, and passes on how a set one went', async () => {
    const none = await new World().arm();
    assert.deepEqual(await runRestart(none.deps, { ...PLAN, endCommand: [] }), { kind: 'restarted', where: 'same tab', endCommand: undefined });
    assert.deepEqual(none.processes.fed, []);
    const failing = await new World().arm({ cwd: null });
    failing.processes.onFeed('node', { kind: 'failed', error: 'exit code 1' });
    const result = await runRestart(failing.deps, PLAN);
    assert.deepEqual(result, { kind: 'restarted', where: 'same tab', endCommand: { kind: 'failed', error: 'exit code 1' } });
    assert.equal(failing.processes.fed[0]?.cwd, '/project');
  });

  it('fails without a transcript, since it cannot tell when the session is idle', async () => {
    const world = await new World().arm({ transcript: null });
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'failed');
    assert.deepEqual(world.processes.ends, []);
    assert.equal(await world.store.restart('alpha'), undefined);
  });
});

/** Asks whose claim lands between the runner's last look and its withdraw; `ranClear` is the /clear it then runs. */
class ClaimedAtWithdraw extends ClearAsks {
  private readonly ranClear: () => Promise<void>;

  constructor(files: Files, dir: string, ranClear: () => Promise<void>) {
    super(files, dir);
    this.ranClear = ranClear;
  }

  override async withdraw(hostSession: string): Promise<boolean> {
    await this.claim(hostSession);
    await this.ranClear();
    return super.withdraw(hostSession);
  }
}

describe("runRestart through the tab's mod", () => {
  it('leaves the session to its tab once the mod claims the ask: nothing is ended, opened or run', async () => {
    const world = await new World().arm();
    world.onSleep(3, () => world.claimAsk());
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cleared' });
    assert.deepEqual(world.claimed, { team: 'app', id: 'alpha', at: AT, askedAt: new Date(START + DELAY_MS).toISOString(), mode: 'clear' });
    assert.deepEqual(world.posted, { ...world.claimed, hold: PLAN.hold, askEveryMs: DELAY_MS, givesUpAt: START + GIVE_UP_MS }, "the file carries the plan's hold and delay and the run's hour, for the tab's mod");
    assert.deepEqual([world.processes.ends, world.opened, world.processes.fed], [[], [], []]);
    assert.equal(await world.store.restart('alpha'), undefined);
    assert.equal((await world.store.state('alpha'))?.phase, 'refreshed', 'the SessionStart clear hook took the refresh');
    assert.ok(world.asksClosed());
  });

  it('clears the request itself when the claim won but stopped before clearing it', async () => {
    const world = await new World().arm();
    world.onSleep(3, async () => {
      await world.asks.claim(SESSION);
      await world.sessionStarts();
    });
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cleared' });
    assert.equal(await world.store.restart('alpha'), undefined);
  });

  it('fails, so the session is told to type /clear, when the tab claimed the /clear but no new session took the refresh (#1819)', async () => {
    const world = await new World().arm();
    // `hook clear-claim` stopped after writing `taken`, before the hand read it: no /clear ran.
    world.onSleep(3, async () => {
      await world.asks.claim(SESSION);
    });
    const started = world.clock.now();
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'failed', why: CLAIMED_NO_CLEAR });
    assert.ok(world.clock.now() - started >= CLEAR_TAKEN_WAIT_MS, 'it waited for the new session first');
    assert.equal(await world.store.restart('alpha'), undefined);
    assert.equal((await world.store.state('alpha'))?.phase, 'ready');
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
    assert.ok(world.asksClosed());
  });

  it('takes the refresh late and wakes the session a claimed /clear started, when its SessionStart hook did not take it (#2999)', async () => {
    const world = await new World().arm();
    // The /clear ran, so its process tracks a new session; the SessionStart hook that takes the refresh ran past its limit.
    world.onSleep(3, async () => {
      await world.asks.claim(SESSION);
      await world.deps.restore.write(restoreEntry());
      await world.deps.restore.write({ ...restoreEntry(), hostSession: CLEARED_SESSION, transcriptPath: CLEARED_TRANSCRIPT, createdAt: world.clock.now(), updatedAt: world.clock.now() });
    });
    const ready = await world.store.state('alpha');
    world.lateLines = ['Make these scheduled jobs again: CronCreate every 30 minutes.'];
    const started = world.clock.now();
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cleared' });
    assert.ok(world.clock.now() - started >= CLEAR_TAKEN_WAIT_MS, 'it waited for the take first');
    assert.equal((await world.store.state('alpha'))?.phase, 'refreshed');
    assert.deepEqual(world.lateNotes, [{ ready, fresh: CLEARED_TRANSCRIPT }], "the rest of the note, read for the cleared session's transcript");
    assert.deepEqual(world.woken, [
      `You were started fresh after your context refresh at T3: read your handover ${HANDOVER} now, take over what the SessionStart note lists, then carry on with its next steps. Read a file before you edit it. Your SessionStart hook ran out of time, so the rest of its note is in ${join(PATHS.handover, 'alpha.start.md')}: read it after your handover.`,
    ]);
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
    assert.ok(world.asksClosed());
  });

  it('logs the clear but wakes nothing itself when the wake beside the start took the refresh late first (#2999)', async () => {
    const world = await new World().arm();
    world.onSleep(3, async () => {
      await world.asks.claim(SESSION);
      await world.deps.restore.write({ ...restoreEntry(), hostSession: CLEARED_SESSION, createdAt: world.clock.now(), updatedAt: world.clock.now() });
    });
    // Both late takers fire: `hook refresh-wake` takes the refresh between the runner's look and its claim.
    const beside: (string | undefined)[] = [];
    const store = new BesideTaker(world.files, PATHS, async () => {
      beside.push(await takeLate(world.store, 'alpha', new Date(world.clock.now()).toISOString(), { enabled: true }, async () => [], undefined));
    });
    assert.deepEqual(await runRestart({ ...world.deps, store }, PLAN), { kind: 'cleared' });
    assert.equal(beside.length, 1);
    assert.match(beside[0] ?? '', /^You were started fresh after your context refresh at T3/, 'the wake beside the start took it and wakes');
    assert.deepEqual(world.woken, [], 'the runner wakes no second time');
    assert.equal((await world.store.state('alpha'))?.phase, 'refreshed');
  });

  it("still fails when the registry's newer session is another process's, or one from before the request (#2999)", async () => {
    const world = await new World().arm();
    world.onSleep(3, async () => {
      await world.asks.claim(SESSION);
      await world.deps.restore.write(restoreEntry());
      await world.deps.restore.write({ ...restoreEntry(), hostSession: CLEARED_SESSION, pid: 9999, createdAt: world.clock.now() });
      await world.deps.restore.write({ ...restoreEntry(), hostSession: OLDER_SESSION, createdAt: Date.parse(AT) - 60_000 });
    });
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'failed', why: CLAIMED_NO_CLEAR });
    assert.equal((await world.store.state('alpha'))?.phase, 'ready');
    assert.deepEqual(world.woken, []);
  });

  it("still fails when the process's newer session is bound to another team session (#2999)", async () => {
    const world = await new World().arm();
    world.onSleep(3, async () => {
      await world.asks.claim(SESSION);
      await world.deps.restore.write(restoreEntry());
      await world.deps.restore.write({ ...restoreEntry(), hostSession: CLEARED_SESSION, session: 'beta', createdAt: world.clock.now(), updatedAt: world.clock.now() });
    });
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'failed', why: CLAIMED_NO_CLEAR });
    assert.equal((await world.store.state('alpha'))?.phase, 'ready');
    assert.deepEqual(world.woken, []);
  });

  it("counts a claim that lands just before its withdraw as the tab's", async () => {
    const world = await new World().arm();
    const asks = new ClaimedAtWithdraw(world.files, ASK_DIR, () => world.sessionStarts());
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'cleared' });
    assert.deepEqual(world.processes.ends, []);
    assert.equal(await world.store.restart('alpha'), undefined);
    assert.ok(world.asksClosed());
  });

  it('stops without acting when the user types while it waits for the claim', async () => {
    const world = await new World().arm();
    world.onSleep(5, () => world.store.clearRestart('alpha'));
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cancelled', why: 'the restart was cancelled or replaced' });
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
    assert.ok(world.clock.now() - START < DELAY_MS + CLAIM_WAIT_MS, 'it stopped at once');
    assert.ok(world.asksClosed());
  });

  it('waits for quiet and asks again when a turn ran while it waited for the claim', async () => {
    const command = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_wake', name: 'Bash', input: {} }] } });
    const result = JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_wake', content: 'done' }] } });
    const world = await new World().arm();
    // Waits 3-22 are for the first claim; 23 settles, 24 and 25 are quiet windows; 26 is for the second claim.
    world.onSleep(3, () => world.files.append(TRANSCRIPT, `${command}
`));
    world.onSleep(24, () => world.files.append(TRANSCRIPT, `${result}
${REPLY}
${TURN_END}
`));
    world.onSleep(26, () => world.claimAsk());
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cleared' });
    assert.equal(world.claimed?.askedAt, new Date(START + DELAY_MS + CLAIM_WAIT_MS + 2 * DELAY_MS).toISOString(), 'the second ask');
    assert.deepEqual(world.processes.ends, []);
  });

  it('ends the session with no ask when its session id cannot name a file', async () => {
    const world = await new World().arm({ hostSession: '../escape' });
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
    assert.equal(world.clock.now() - START, DELAY_MS, 'no wait for a claim');
  });
});

/**
 * Asks the tab's mod claims as soon as they are posted, as `hook clear-claim` does: an `end` ask with `--end`, else
 * for its /clear, which clears the request (`cleared` runs). An older mod (`withEnd` false) never passes `--end`.
 */
class ClaimedByMod extends ClearAsks {
  /** The mode of each ask posted, in order. */
  readonly modes: ClearMode[] = [];
  private readonly withEnd: boolean;
  private readonly cleared: () => Promise<void>;

  constructor(files: Files, dir: string, withEnd: boolean, cleared: () => Promise<void>) {
    super(files, dir);
    this.withEnd = withEnd;
    this.cleared = cleared;
  }

  override async post(hostSession: string, ask: PostedClearAsk): Promise<void> {
    await super.post(hostSession, ask);
    this.modes.push(ask.mode);
    if (ask.mode === 'end' && this.withEnd) {
      assert.equal(await this.claimEnd(hostSession), true);
      return;
    }
    assert.equal(await this.claim(hostSession), true);
    await this.cleared();
  }
}

/** The transcript lines of a `/effort <level>` the user typed at `at`, and Claude Code's reply. */
function typedEffort(at: string, level: EffortLevel): string {
  const uuid = `effort-${at}`;
  const entry = { type: 'user', isSidechain: false, sessionId: SESSION, timestamp: at };
  return [
    JSON.stringify({ ...entry, uuid, message: { role: 'user', content: `<command-name>/effort</command-name>\n<command-args>${level}</command-args>` } }),
    JSON.stringify({ ...entry, uuid: `${uuid}-reply`, parentUuid: uuid, message: { role: 'user', content: `<local-command-stdout>Set effort level to ${level}</local-command-stdout>` } }),
  ].join('\n');
}

/** A quiet transcript in which the user typed `/effort <level>` at `at`. */
function transcriptTyped(at: string, level: EffortLevel): string {
  return `${typedEffort(at, level)}\n${REPLY}\n${TURN_END}\n`;
}

describe("runRestart when the session runs at another effort level than its config's", () => {
  /** A world whose last turn ran at `running` and whose config starts the session at `wanted`, its tab's mod claiming each ask. */
  async function worldOf(running: EffortLevel | null, wanted: EffortLevel | undefined, options: WorldOptions & { readonly supervised?: boolean; readonly withEnd?: boolean } = {}): Promise<{ readonly world: World; readonly asks: ClaimedByMod }> {
    const world = await new World(options).arm({ effort: running, supervised: options.supervised ?? true });
    world.launchEffort = wanted;
    const asks = new ClaimedByMod(world.files, ASK_DIR, options.withEnd ?? true, async () => {
      await world.store.clearRestart('alpha');
      await world.sessionStarts();
    });
    return { world, asks };
  }

  it("asks the tab to end the session, and once claimed ends it for launch to start it at the config's level", async () => {
    const { world, asks } = await worldOf('xhigh', 'medium');
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'restarted', where: 'same tab', endCommand: { kind: 'done' } });
    assert.deepEqual(asks.modes, ['end']);
    assert.deepEqual(world.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
    assert.equal((await world.store.restart('alpha'))?.phase, 'ending', 'launch starts it again');
    assert.equal(world.clock.now() - START, DELAY_MS + 500, 'ended at the claim, not after the whole wait for one');
    assert.ok(world.asksClosed());
  });

  it('opens a new tab before it ends a session not under launch', async () => {
    const { world, asks } = await worldOf('xhigh', 'medium', { supervised: false });
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'restarted', where: 'new tab', endCommand: { kind: 'done' } });
    assert.equal(world.opened.length, 1);
  });

  it('opens no new tab and ends nothing while the host is full, then goes on once it has room (T8427)', async () => {
    const { world, asks } = await worldOf('xhigh', 'medium', { supervised: false });
    world.tabHolds = ['host CPU 100% busy', 'host CPU 100% busy'];
    const started = world.clock.now();
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'restarted', where: 'new tab', endCommand: { kind: 'done' } });
    assert.deepEqual([world.tabLooks, asks.modes, world.opened.length], [3, ['end'], 1], 'its tab is asked to end only once there is room');
    assert.ok((world.opened[0] ?? 0) - started >= 3 * DELAY_MS, 'each look follows a whole quiet window');
  });

  it('gives up at the hour when the host stays full, keeping the session and naming the host (T8427)', async () => {
    const { world, asks } = await worldOf('xhigh', 'medium', { supervised: false });
    world.tabHolds = Array<string>(1000).fill('host CPU 100% busy');
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'failed', why: 'it stayed busy for 60 minutes (host CPU 100% busy)' });
    assert.deepEqual([asks.modes, world.opened, world.processes.ends], [[], [], []]);
  });

  it('asks for no room when launch starts the session again in its own tab (T8427)', async () => {
    const { world, asks } = await worldOf('xhigh', 'medium');
    world.tabHolds = ['host CPU 100% busy'];
    assert.equal((await runRestart({ ...world.deps, asks }, PLAN)).kind, 'restarted');
    assert.equal(world.tabLooks, 0);
  });

  it('asks for a /clear when the levels match, or either is unknown', async () => {
    for (const [running, wanted] of [['medium', 'medium'], [null, 'medium'], ['xhigh', undefined]] as const) {
      const { world, asks } = await worldOf(running, wanted);
      assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'cleared' }, `${running} against ${wanted}`);
      assert.deepEqual([asks.modes, world.processes.ends], [['clear'], []]);
    }
  });

  it('takes the level of a /effort typed after the request as the running one, and not one typed before it', async () => {
    const after = new Date(Date.parse(AT) + 1_000).toISOString();
    const typed = await worldOf('xhigh', 'medium', { transcript: transcriptTyped(after, 'medium') });
    assert.deepEqual(await runRestart({ ...typed.world.deps, asks: typed.asks }, PLAN), { kind: 'cleared' });
    assert.deepEqual(typed.asks.modes, ['clear']);
    const before = new Date(Date.parse(AT) - 60_000).toISOString();
    const older = await worldOf('xhigh', 'medium', { transcript: transcriptTyped(before, 'medium') });
    assert.equal((await runRestart({ ...older.world.deps, asks: older.asks }, PLAN)).kind, 'restarted');
    assert.deepEqual(older.asks.modes, ['end'], 'the turn after it ran at the request level');
  });

  it('asks for a /clear, which keeps them, while Claude Code runs a background shell', async () => {
    const shell: ProcessInfo = { pid: 4200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c "npm run nightly"' };
    const { world, asks } = await worldOf('xhigh', 'medium', { running: [TAB_SHELL, CLAUDE, shell] });
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'cleared' });
    assert.deepEqual([asks.modes, world.processes.ends], [['clear'], []]);
  });

  it("counts an older mod's claim of an end ask as its /clear: nothing is ended", async () => {
    const { world, asks } = await worldOf('xhigh', 'medium', { withEnd: false });
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'cleared' });
    assert.deepEqual([asks.modes, world.processes.ends, world.opened], [['end'], [], []]);
    assert.equal(await world.store.restart('alpha'), undefined);
  });
});

/** Asks the tab's mod holds as soon as they are posted, for `why` (undefined: an older mod's hold, with none). */
class HeldByTab extends ClearAsks {
  readonly posted: PostedClearAsk[] = [];
  private readonly why: string | undefined;

  constructor(files: Files, dir: string, why: string | undefined) {
    super(files, dir);
    this.why = why;
  }

  override async post(hostSession: string, ask: PostedClearAsk): Promise<void> {
    this.posted.push(ask);
    await super.post(hostSession, ask);
    await this.hold(hostSession, this.why);
  }
}

/** Asks whose first hold lands between the runner's last look and its withdraw; later asks go unanswered. */
class HeldAtFirstWithdraw extends ClearAsks {
  withdraws = 0;

  override async withdraw(hostSession: string): Promise<boolean> {
    this.withdraws += 1;
    if (this.withdraws === 1) {
      await this.hold(hostSession, LIVE_HELPER);
    }
    return super.withdraw(hostSession);
  }
}

describe('runRestart while the tab holds its ask (a helper still runs)', () => {
  it('ends nothing on a held answer, though the transcript looks idle, and clears once the tab claims a later ask', async () => {
    const world = await new World().arm({ supervised: false });
    // Wait 3 is the first look for the tab's answer; 4 settles, 5 is the quiet window; 6 is the look for the second answer.
    world.onSleep(3, () => world.holdAsk());
    world.onSleep(6, () => world.claimAsk());
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cleared' });
    assert.equal(world.claimed?.askedAt, new Date(START + 2 * DELAY_MS + 500).toISOString(), 'the second ask, a whole quiet delay after the hold');
    assert.deepEqual([world.processes.ends, world.opened, world.processes.fed], [[], [], []]);
    assert.ok(world.asksClosed());
  });

  // #2996: a wake sent through the held restart leaves the request pending, so the turn it starts only delays the restart.
  it('acts once a turn woken through its held ask ends: it waits a whole quiet delay after that turn and asks again', async () => {
    const woken = JSON.stringify({ type: 'user', message: { role: 'user', content: 'New work was handed to you: T1.' } });
    const world = await new World().arm({ supervised: false });
    // Wait 3 is the first look for the tab's answer; 4 settles, 5 is a quiet window the woken turn runs in, 6 the next.
    world.onSleep(3, () => world.holdAsk());
    world.onSleep(5, () => world.files.append(TRANSCRIPT, `${woken}\n${REPLY}\n${TURN_END}\n`));
    world.onSleep(7, () => world.claimAsk());
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cleared' });
    assert.equal(world.claimed?.askedAt, new Date(START + 3 * DELAY_MS + 500).toISOString(), 'asked again a whole quiet delay after the woken turn');
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
  });

  it('keeps the request pending between held rounds, so a prompt typed then still cancels', async () => {
    const world = await new World().arm();
    world.onSleep(3, () => world.holdAsk());
    world.onSleep(5, () => world.store.clearRestart('alpha'));
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'cancelled', why: 'the restart was cancelled or replaced' });
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
  });

  it('counts a hold that lands just before its withdraw as the tab\'s: nothing is ended that round', async () => {
    const world = await new World().arm();
    const asks = new HeldAtFirstWithdraw(world.files, ASK_DIR);
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'failed', why: `${BUSY_HOUR} (${SILENT_MOD})` });
    assert.ok(asks.withdraws >= 2, 'the held round asked again');
    assert.deepEqual(world.processes.ends, []);
  });

  it('never ends a tab whose mod held an ask and then fell silent, as after a /reload-plugins (T2544): it gives up at the hour', async () => {
    const world = await new World().arm({ supervised: false });
    // Wait 3 is the first look for the tab's answer: held for the person; every later ask goes unanswered.
    world.onSleep(3, () => world.holdAsk());
    assert.deepEqual(await runRestart(world.deps, PLAN), { kind: 'failed', why: `${BUSY_HOUR} (${SILENT_MOD})` });
    assert.deepEqual([world.processes.ends, world.opened, world.processes.fed], [[], [], []]);
    assert.equal(await world.store.restart('alpha'), undefined);
    assert.ok(world.asksClosed());
  });

  it('gives up after an hour of held asks the way it does for a busy session: nothing ended, the context kept', async () => {
    const world = await new World().arm({ supervised: false });
    const asks = new HeldByTab(world.files, ASK_DIR, LIVE_HELPER);
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'failed', why: `${BUSY_HOUR} (its tab last held the /clear: ${LIVE_HELPER})` });
    const ran = world.clock.now() - START;
    assert.ok(ran >= GIVE_UP_MS && ran < GIVE_UP_MS + DELAY_MS + CLAIM_WAIT_MS, `gave up at ${ran} ms`);
    assert.deepEqual([world.processes.ends, world.opened, world.processes.fed], [[], [], []]);
    assert.equal(await world.store.restart('alpha'), undefined);
    assert.ok(world.asksClosed());
  });

  it('names the same give-up time in every ask of the run, which its last held ask reaches', async () => {
    const world = await new World().arm({ supervised: false });
    const asks = new HeldByTab(world.files, ASK_DIR, LIVE_HELPER);
    await runRestart({ ...world.deps, asks }, PLAN);
    assert.ok(asks.posted.length > 1);
    assert.deepEqual([...new Set(asks.posted.map((ask) => ask.givesUpAt))], [START + GIVE_UP_MS]);
    assert.ok(Date.parse(asks.posted.at(-1)?.askedAt ?? '') >= START + GIVE_UP_MS - 500, 'the mod tells a give-up by it');
  });

  it("names the hold of a mod that gave no reason (an older one's) when it gives up", async () => {
    const world = await new World().arm({ supervised: false });
    const asks = new HeldByTab(world.files, ASK_DIR, undefined);
    assert.deepEqual(await runRestart({ ...world.deps, asks }, PLAN), { kind: 'failed', why: `${BUSY_HOUR} (its tab last held the /clear: ${NO_HOLD_REASON})` });
    assert.deepEqual(world.processes.ends, []);
  });

  it('counts the hour from the run\'s start across held rounds, not from each round', async () => {
    const world = await new World().arm();
    const asks = new HeldByTab(world.files, ASK_DIR, LIVE_HELPER);
    // Held for 50 minutes, then busy: still gives up at the hour.
    let held = true;
    const busyAfter = START + 50 * 60_000;
    const deps: RestartDeps = {
      ...world.deps,
      asks,
      sleep: async (ms) => {
        if (held && world.clock.now() >= busyAfter) {
          held = false;
          world.busy = true;
        }
        await world.deps.sleep(ms);
      },
    };
    assert.deepEqual(await runRestart(deps, PLAN), { kind: 'failed', why: BUSY_HOUR }, 'busy at the hour, not held: no hold reason');
    assert.ok(world.clock.now() - START < GIVE_UP_MS + 2 * DELAY_MS);
    assert.deepEqual(world.processes.ends, []);
  });
});

const MINUTE = 60_000;

/** What the tab says of an ask: helpers hold it, since when unless it could not list them, or something else does; undefined: nothing. */
type TabHold = { readonly why: string; readonly since?: number } | undefined;

/** Asks answered as they are posted, as the tab's mod does: held for what `holds` says, unless the ask's cap on helpers passed, else a /clear. */
class AnsweredByTab extends ClearAsks {
  readonly posted: PostedClearAsk[] = [];
  private readonly world: World;
  private readonly holds: (now: number) => TabHold;

  constructor(world: World, holds: (now: number) => TabHold) {
    super(world.files, ASK_DIR);
    this.world = world;
    this.holds = holds;
  }

  override async post(hostSession: string, ask: PostedClearAsk): Promise<void> {
    this.posted.push(ask);
    await super.post(hostSession, ask);
    const now = this.world.clock.now();
    const hold = this.holds(now);
    const { since } = hold ?? {};
    const past = ask.mode === 'clear' && since !== undefined && ask.helperHoldMaxMs !== undefined && now - since >= ask.helperHoldMaxMs;
    if (hold === undefined || past) {
      await this.world.claimAsk();
      return;
    }
    await this.hold(hostSession, hold.why, ask.helpersSince === true ? since : undefined);
  }
}

describe('runRestart under a cap on a hold by helpers', () => {
  const CAP_MS = 120 * MINUTE;
  const ASKS: RestartPlan = { ...PLAN, helperCap: { maxMs: CAP_MS, action: 'ask' } };
  const CLEARS: RestartPlan = { ...PLAN, helperCap: { maxMs: CAP_MS, action: 'clear' } };
  const SINCE = START + DELAY_MS;
  const HELPER: HelpersHold = { why: LIVE_HELPER, since: SINCE };

  /** A run whose tab holds for a helper from the first ask until `until`. */
  async function heldRun(plan: RestartPlan, until = Number.POSITIVE_INFINITY): Promise<{ readonly world: World; readonly asks: AnsweredByTab; readonly result: RestartResult }> {
    const world = await new World().arm();
    const asks = new AnsweredByTab(world, (now) => (now < until ? HELPER : undefined));
    return { world, asks, result: await runRestart({ ...world.deps, asks }, plan) };
  }

  /** The shortest and the longest time between two asks posted from `from` to `to`, in ms. */
  function gaps(asks: AnsweredByTab, from: number, to: number): readonly [number, number] {
    const times = asks.posted.map((ask) => Date.parse(ask.askedAt)).filter((time) => time >= from && time <= to);
    const between = times.slice(1).map((time, i) => time - (times[i] ?? time));
    return [Math.min(...between), Math.max(...between)];
  }

  it('tells the leader once past the cap, runs no /clear, and refreshes once the helper ends hours later', async () => {
    const end = START + 5 * 60 * MINUTE;
    const { world, asks, result } = await heldRun(ASKS, end);
    assert.deepEqual(result, { kind: 'cleared' });
    assert.ok(Date.parse(world.claimed?.askedAt ?? '') >= end, 'not before the helper ended');
    assert.deepEqual(world.told.map(({ since, why }) => ({ since, why })), [HELPER]);
    const [told] = world.told;
    assert.ok(told !== undefined && told.at >= SINCE + CAP_MS && told.at < SINCE + CAP_MS + 2 * MINUTE, `told at ${told?.at}`);
    assert.ok(asks.posted.every((ask) => ask.helpersSince === true && ask.helperHoldMaxMs === undefined));
    assert.deepEqual([world.processes.ends, world.opened], [[], []]);
    assert.equal(await world.store.hold('alpha'), undefined, 'its record goes with it');
  });

  it('asks at the quiet delay in its first hour, once a minute up to the cap and every 5 minutes once the leader was told', async () => {
    const { asks } = await heldRun(ASKS, START + 5 * 60 * MINUTE);
    assert.deepEqual(gaps(asks, START, START + 59 * MINUTE), [DELAY_MS + 500, DELAY_MS + 500]);
    assert.deepEqual(gaps(asks, START + 62 * MINUTE, SINCE + CAP_MS - 2 * MINUTE), [MINUTE + 500, MINUTE + 500]);
    assert.deepEqual(gaps(asks, SINCE + CAP_MS + 2 * MINUTE, START + 5 * 60 * MINUTE), [5 * MINUTE + 500, 5 * MINUTE + 500]);
    assert.deepEqual([...new Set(asks.posted.map((ask) => ask.askEveryMs))], [DELAY_MS, MINUTE, 5 * MINUTE], 'each ask says its interval, for the band');
  });

  it('tells no second time in the run that takes over from one that died', async () => {
    const world = await new World().arm();
    await world.store.setHold('alpha', { at: '2030-01-08T07:00:00.000Z', hostSession: SESSION, aliveUntil: AT, helpers: HELPER, toldOf: SINCE });
    const asks = new AnsweredByTab(world, (now) => (now < START + 4 * 60 * MINUTE ? HELPER : undefined));
    assert.deepEqual(await runRestart({ ...world.deps, asks }, ASKS), { kind: 'cleared' });
    assert.deepEqual(world.told, []);
  });

  it('tells again at the next ask when the line could not be posted', async () => {
    const world = await new World().arm();
    world.tellProblem = 'no inbox';
    const asks = new AnsweredByTab(world, (now) => (now < START + 4 * 60 * MINUTE ? HELPER : undefined));
    await runRestart({ ...world.deps, asks }, ASKS);
    assert.equal(world.told.length, 2);
  });

  it('runs the /clear through the helper once the cap passed and not before, where the team chose so, telling nobody', async () => {
    const { world, asks, result } = await heldRun(CLEARS);
    assert.deepEqual(result, { kind: 'cleared' });
    const cleared = Date.parse(world.claimed?.askedAt ?? '');
    assert.ok(cleared >= SINCE + CAP_MS && cleared < SINCE + CAP_MS + 2 * MINUTE, `cleared at ${cleared}`);
    assert.ok(asks.posted.every((ask) => ask.helperHoldMaxMs === CAP_MS));
    assert.deepEqual([world.told, world.processes.ends], [[], []]);
    assert.equal((await world.store.state('alpha'))?.phase, 'refreshed', 'the fresh session reads the handover');
  });

  it('asks for a /clear past the cap, never an end, though the session starts at another effort level', async () => {
    const world = await new World().arm({ effort: 'xhigh' });
    world.launchEffort = 'medium';
    const asks = new AnsweredByTab(world, () => HELPER);
    assert.deepEqual(await runRestart({ ...world.deps, asks }, CLEARS), { kind: 'cleared' });
    assert.deepEqual([asks.posted[0]?.mode, asks.posted.at(-1)?.mode], ['end', 'clear']);
    assert.deepEqual(world.processes.ends, []);
  });

  it('works for a cap shorter than the hour', async () => {
    const cap = 10 * MINUTE;
    const told = await heldRun({ ...PLAN, helperCap: { maxMs: cap, action: 'ask' } }, START + 30 * MINUTE);
    assert.deepEqual([told.result.kind, told.world.told.length], ['cleared', 1]);
    assert.ok((told.world.told[0]?.at ?? 0) < SINCE + cap + MINUTE);
    const cleared = await heldRun({ ...PLAN, helperCap: { maxMs: cap, action: 'clear' } });
    assert.equal(cleared.result.kind, 'cleared');
    assert.ok(cleared.world.clock.now() < SINCE + cap + MINUTE);
  });

  it('refreshes as ever, telling nobody, when the helper ends right before the cap', async () => {
    const { world, result } = await heldRun(ASKS, SINCE + CAP_MS - 90_000);
    assert.deepEqual([result, world.told], [{ kind: 'cleared' }, []]);
  });

  it('with no cap gives up at the hour as before it: no line, no /clear and no record', async () => {
    const { world, asks, result } = await heldRun(PLAN);
    assert.deepEqual(result, { kind: 'failed', why: `${BUSY_HOUR} (its tab last held the /clear: ${LIVE_HELPER})` });
    assert.deepEqual([world.told, world.claimed, await world.store.hold('alpha')], [[], undefined, undefined]);
    assert.ok(asks.posted.every((ask) => ask.helpersSince === undefined && ask.helperHoldMaxMs === undefined && ask.askEveryMs === DELAY_MS));
  });

  it('counts a list of helpers that failed towards the hour and never the cap', async () => {
    for (const plan of [ASKS, CLEARS]) {
      const world = await new World().arm();
      const asks = new AnsweredByTab(world, () => ({ why: 'Claude Code would not list its agents' }));
      const result = await runRestart({ ...world.deps, asks }, plan);
      assert.deepEqual(result, { kind: 'failed', why: `${BUSY_HOUR} (its tab last held the /clear: Claude Code would not list its agents)` });
      assert.deepEqual([world.told, world.claimed], [[], undefined], plan.helperCap.action);
    }
  });

  it('types nothing and tells nobody at the cap while a draft holds the /clear', async () => {
    const draftAtCap = (now: number): TabHold => (now < SINCE + CAP_MS - 2 * MINUTE ? HELPER : { why: 'the prompt box holds an unsent draft' });
    for (const plan of [ASKS, CLEARS]) {
      const world = await new World().arm();
      const asks = new AnsweredByTab(world, draftAtCap);
      assert.equal((await runRestart({ ...world.deps, asks }, plan)).kind, 'failed');
      assert.deepEqual([world.told, world.claimed, world.processes.ends], [[], undefined, []], plan.helperCap.action);
    }
  });

  it("does not count the time helpers held it towards the hour, which plain work then uses up", async () => {
    const world = await new World().arm();
    const heldUntil = START + 90 * MINUTE;
    const asks = new AnsweredByTab(world, () => HELPER);
    const sleep = async (ms: number): Promise<void> => {
      world.busy = world.clock.now() >= heldUntil;
      await world.deps.sleep(ms);
    };
    assert.deepEqual(await runRestart({ ...world.deps, asks, sleep }, ASKS), { kind: 'failed', why: BUSY_HOUR });
    const ran = world.clock.now() - START;
    assert.ok(ran >= 149 * MINUTE && ran <= 152 * MINUTE, `gave up at ${ran / MINUTE} min`);
  });

  it('stops a day after it started, or an hour past a cap as long, with the hold as its reason', async () => {
    const day = 24 * 60;
    for (const { capMinutes, lastMinutes } of [
      { capMinutes: 120, lastMinutes: day },
      { capMinutes: day, lastMinutes: day + 60 },
    ]) {
      const { world, result } = await heldRun({ ...PLAN, helperCap: { maxMs: capMinutes * MINUTE, action: 'ask' } });
      assert.deepEqual(result, { kind: 'failed', why: `it stayed busy for ${lastMinutes} minutes (its tab last held the /clear: ${LIVE_HELPER})` });
      assert.equal(world.told.length, 1);
      assert.deepEqual([await world.store.restart('alpha'), await world.store.hold('alpha')], [undefined, undefined]);
    }
  });

  it('counts as acting at every wait of a run its helpers hold, at the longest quiet delay too, and no more once it stops', async () => {
    for (const delayMs of [DELAY_MS, 10 * MINUTE]) {
      const world = await new World().arm();
      const asks = new AnsweredByTab(world, () => HELPER);
      const died = new Error('the computer went down');
      const sleep = async (ms: number): Promise<void> => {
        if (world.clock.now() > START + 6 * 60 * MINUTE) {
          throw died;
        }
        await world.deps.sleep(ms);
        const request = await world.store.restart('alpha');
        assert.ok(await restartStillActs(world.store, 'alpha', request, world.clock.now()), `alive after ${ms} ms at ${world.clock.now() - START}`);
      };
      await assert.rejects(runRestart({ ...world.deps, asks, sleep }, { ...ASKS, delayMs }), died);
      assert.equal(await restartStillActs(world.store, 'alpha', await world.store.restart('alpha'), world.clock.now()), false);
    }
  });
});

describe('runRestart with shells under its Claude Code', () => {
  /** A background command's shell, as Claude Code starts it: ending Claude Code's tree would end it. */
  const SHELL: ProcessInfo = { pid: 4200, parentPid: CLAUDE.pid, name: 'bash.exe', commandLine: 'bash -c "source snapshot.sh && npm run nightly"' };
  const UNLISTED = { kind: 'failed', why: 'teamrig could not list what its AI CLI (4100) runs' };

  it('ends nothing while Claude Code runs a background shell, in its own tab or not, and says why', async () => {
    for (const supervised of [true, false]) {
      const world = await new World({ running: [TAB_SHELL, CLAUDE, SHELL] }).arm({ supervised });
      const result = await runRestart(world.deps, PLAN);
      assert.deepEqual(result, { kind: 'failed', why: 'ending its AI CLI would also end the background shells it runs (pid 4200)' });
      assert.equal(world.clock.now() - START, DELAY_MS + CLAIM_WAIT_MS + SHELL_RECHECK_MS, 'it looked twice');
      assert.deepEqual(world.processes.ends, []);
      assert.deepEqual(world.opened, [], 'no new tab either');
      assert.deepEqual(world.processes.fed, []);
      assert.equal(await world.store.restart('alpha'), undefined);
    }
    const login: ProcessInfo = { pid: 4200, parentPid: CLAUDE.pid, name: '-zsh', commandLine: '-zsh' };
    const linux = await new World({ platform: 'linux', running: [TAB_SHELL, CLAUDE, login] }).arm();
    assert.equal((await runRestart(linux.deps, PLAN)).kind, 'failed');
  });

  it('ends the session when the shell it saw is gone a moment later, as a status line command, even with a new one', async () => {
    const world = await new World({ running: [TAB_SHELL, CLAUDE, SHELL] }).arm();
    // Waits 3-22 are for the claim; 23 is the second look.
    world.onSleep(23, async () => {
      world.processes.exit(SHELL.pid).add({ ...SHELL, pid: 4300 });
    });
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
    assert.deepEqual(world.processes.ends, [{ pid: CLAUDE.pid, how: 'ask' }]);
  });

  it('stops without ending anything when the user types during the second look', async () => {
    const world = await new World({ running: [TAB_SHELL, CLAUDE, SHELL] }).arm();
    world.onSleep(23, async () => {
      world.processes.exit(SHELL.pid);
      await world.store.clearRestart('alpha');
    });
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'cancelled');
    assert.deepEqual(world.processes.ends, []);
  });

  it('ends nothing when the system will not list what Claude Code runs, at either look', async () => {
    const hidden = await new World().arm();
    hidden.processes.hideChildren();
    assert.deepEqual(await runRestart(hidden.deps, PLAN), UNLISTED);
    assert.deepEqual(hidden.processes.ends, []);
    const later = await new World({ running: [TAB_SHELL, CLAUDE, SHELL] }).arm();
    later.onSleep(23, async () => {
      later.processes.hideChildren();
    });
    assert.deepEqual(await runRestart(later.deps, PLAN), UNLISTED);
    assert.deepEqual(later.processes.ends, []);
  });

  it('is not held by what is no command shell: an MCP server, cmd, or a shell another child started', async () => {
    const mcp: ProcessInfo = { pid: 4201, parentPid: CLAUDE.pid, name: 'node.exe', commandLine: 'node mcp.js' };
    const cmd: ProcessInfo = { pid: 4202, parentPid: CLAUDE.pid, name: 'cmd.exe', commandLine: 'cmd /c npx server' };
    const deeper: ProcessInfo = { pid: 4203, parentPid: mcp.pid, name: 'bash.exe', commandLine: 'bash' };
    const world = await new World({ running: [TAB_SHELL, CLAUDE, mcp, cmd, deeper] }).arm();
    assert.equal((await runRestart(world.deps, PLAN)).kind, 'restarted');
    assert.equal(world.clock.now() - START, DELAY_MS + CLAIM_WAIT_MS, 'no second look');
  });
});
