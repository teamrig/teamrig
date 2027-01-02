import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { lineHash } from '../inbox/line-hash.ts';
import { meterDearDay } from '../testing/budget-hold.ts';
import type { JsonRecord } from '../core/guards.ts';
import { CPU_READ_GAP_MS, type HostCpu } from '../delivery/cpu.ts';
import { CliHarness, KIT, USER_HOME } from '../testing/cli-harness.ts';
import { FakeHostCpu } from '../testing/fake-host-cpu.ts';
import { FakeHostMemory } from '../testing/fake-host-memory.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { SUB_TEAMS, teamConfigOf, teamHomeOf, teamInboxOf, treeHarness } from '../testing/team-tree.ts';
import { formatWakeAsk, WakeAsks } from '../wake/asks.ts';
import { EXIT } from './runtime.ts';

const NOW = Date.parse('2030-01-08T10:00:00Z');
const MINUTE = 60_000;
const ALPHA_TAB = '0123abcd-0000-4000-8000-0000000000a1';
const BRAVO_TAB = '0123abcd-0000-4000-8000-0000000000b1';
/** `lead` leads `alpha` and the sub-lead `bravo`, which leads `charlie`. */
const LED = { sessions: ['lead', 'alpha', 'bravo', 'charlie'], leads: { bravo: ['charlie'] } };

function askOf(kit: CliHarness, team: string, id: string): string | undefined {
  return kit.files.get(join(teamHomeOf(team), 'state', 'wake-asks', id, `${NOW}-0.json`));
}

function transcriptOf(tab: string): string {
  return join(USER_HOME, '.claude', 'projects', 'work-app', `${tab}.jsonl`);
}

describe('teamrig inbox add --wake now', () => {
  it("posts the line and a wake ask beside it, the cost cold for a receiver with no tab's transcript", async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', ' the api is ready ', '--wake', 'now', '--session', 'alpha']);
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [
        'POSTED to bravo; bravo is reminded at its next prompt',
        "WAKES bravo if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on app's budget line",
      ],
      stderr: [],
    });
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), '- 2030-01-08 10:00 alpha: the api is ready\n');
    assert.equal(askOf(kit, 'app', 'bravo'), formatWakeAsk({ from: 'alpha', text: 'the api is ready', at: NOW }));
  });

  it("costs a warm wake for a receiver whose latest tab wrote its transcript within messages.coldAfterMinutes", async () => {
    const kit = await treeHarness(LED);
    await kit.run(['inbox', 'read', '--session', 'bravo'], { env: { CLAUDE_CODE_SESSION_ID: BRAVO_TAB } });
    const transcripts = new MemoryTranscripts();
    transcripts.set(transcriptOf(BRAVO_TAB), '{}\n', NOW - 5 * MINUTE);
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi', '--wake', 'now', '--session', 'alpha'], { transcripts });
    assert.equal(result.stdout[1], "WAKES bravo if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 27k W for the first call, warm cache; whole turns usually cost more, on app's budget line");
  });

  it("prices the wake at today's W per percent, as the wake check does, on a day dearer than its week (T1138)", async () => {
    const kit = await treeHarness({ ...LED, budget: { weeklyLimitW: 1_000_000_000 } });
    await meterDearDay(kit, 'alpha', ALPHA_TAB);
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi', '--wake', 'now', '--session', 'alpha']);
    assert.equal(result.stdout[1], "WAKES bravo if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold, 0.04% of the week; whole turns usually cost more, on app's budget line", 'the week rate would say 0.02%');
  });

  it('lets a leader wake its group, and refuses a group to a session that leads no one, posting nothing', async () => {
    const kit = await treeHarness(LED);
    const group = await kit.run(['inbox', 'add', '--to', 'group:bravo', '--text', 'merge slot is yours', '--wake', 'now', '--session', 'bravo']);
    assert.deepEqual(group.stdout, [
      'POSTED to charlie; charlie is reminded at its next prompt',
      "WAKES charlie if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on app's budget line",
    ]);
    const member = await kit.run(['inbox', 'add', '--to', 'all', '--text', 'main is frozen', '--wake', 'now', '--session', 'alpha']);
    assert.deepEqual(
      [member.code, member.stdout],
      [EXIT.refused, ["REFUSED --wake now on a group is a leader's: alpha leads no one on app; post the line without --wake, and each receiver reads it at its next prompt"]],
    );
    assert.equal(kit.files.get(teamInboxOf('app', 'lead')), undefined, 'no line posted');
    assert.equal(askOf(kit, 'app', 'lead'), undefined, 'no ask posted');
  });

  it("lets the root lead wake sessions of the teams below it, each ask in the receiver's team, on their budget lines", async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'web/front,ui/pixel', '--text', 'new icons', '--wake', 'now', '--session', 'lead']);
    assert.deepEqual(result.stdout, [
      'POSTED to 2 sessions (web/front, ui/pixel); each is reminded at its next prompt',
      'WAKES at most 2 sessions, those whose tab is idle, within about 3 minutes (due ~10:03 UTC): about 420k W (2 cold), on the budget lines of web, ui',
      'HOST CPU 100% idle, 16000 MB free, 0 steps waiting: each woken session may queue more',
    ]);
    assert.equal(askOf(kit, 'web', 'front'), formatWakeAsk({ from: 'app/lead', text: 'new icons', at: NOW }));
    assert.equal(askOf(kit, 'ui', 'pixel'), formatWakeAsk({ from: 'app/lead', text: 'new icons', at: NOW }));
  });

  it("lets a child team's lead wake its parent lead, a sibling team's lead and the role holder above its config names (T2685)", async () => {
    const kit = await treeHarness(LED);
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], roles: { lead: 'lead', securityReviewer: 'app/alpha' } }));
    const result = await kit.run(['inbox', 'add', '--to', 'app/lead,ops/lead,app/alpha', '--text', 'p0 waits on a review', '--wake', 'now', '--session', 'lead'], {
      env: { TEAMRIG_TEAM: 'web' },
    });
    assert.equal(result.code, EXIT.ok);
    for (const [team, id] of [['app', 'lead'], ['ops', 'lead'], ['app', 'alpha']] as const) {
      assert.equal(askOf(kit, team, id), formatWakeAsk({ from: 'web/lead', text: 'p0 waits on a review', at: NOW }));
    }
  });

  it("refuses another team to a sub-lead, and a team above's other sessions to a child team's lead, posting nothing", async () => {
    const kit = await treeHarness(LED);
    const subLead = await kit.run(['inbox', 'add', '--to', 'web/front', '--text', 'hi', '--wake', 'now', '--session', 'bravo']);
    assert.deepEqual(
      [subLead.code, subLead.stdout],
      [
        EXIT.refused,
        [
          "REFUSED --wake now reaches another team only from a team lead, since a wake spends that team's budget line: a session of a team below its own, any team's lead, or a session its config names in roles; app/bravo may not wake web/front; post the line without --wake, or ask your lead to wake it",
        ],
      ],
    );
    const up = await kit.run(['inbox', 'add', '--to', 'app/alpha', '--text', 'login page done', '--wake', 'now', '--session', 'lead'], { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(up.code, EXIT.refused);
    assert.match(up.stdout.join('\n'), /web\/lead may not wake app\/alpha/);
    assert.equal(kit.files.get(teamInboxOf('web', 'front')), undefined);
    assert.equal(kit.files.get(teamInboxOf('app', 'alpha')), undefined);
    assert.equal(askOf(kit, 'app', 'alpha'), undefined);
  });

  it('posts the line with no ask to a receiver whose team turned wakes off, and says so', async () => {
    const kit = await treeHarness(LED);
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], wake: { enabled: false } }));
    const result = await kit.run(['inbox', 'add', '--to', 'web/front,ops/run', '--text', 'deploy at 18:00', '--wake', 'now', '--session', 'lead']);
    assert.deepEqual(result.stdout, [
      'POSTED to 2 sessions (web/front, ops/run); each is reminded at its next prompt',
      "WAKES ops/run if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on ops's budget line; wake.enabled is false on the team of web/front, so its line wakes no one",
    ]);
    assert.equal(kit.files.get(teamInboxOf('web', 'front')), '- 2030-01-08 10:00 app/lead: deploy at 18:00\n');
    assert.equal(askOf(kit, 'web', 'front'), undefined);
  });

  it("says when the wake comes from the receiver's team's wake.batchSeconds", async () => {
    const kit = await treeHarness(LED);
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], wake: { batchSeconds: 600 } }));
    const result = await kit.run(['inbox', 'add', '--to', 'web/front', '--text', 'deploy at 18:00', '--wake', 'now', '--session', 'lead']);
    assert.equal(result.stdout[1], "WAKES web/front if its tab is idle, within about 11 minutes (due ~10:11 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on web's budget line");
  });

  it("names the due time on the sender's team clock, not the receiver's", async () => {
    const kit = await treeHarness(LED);
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], timeZone: 'Asia/Jerusalem' }));
    const result = await kit.run(['inbox', 'add', '--to', 'web/front', '--text', 'deploy at 18:00', '--wake', 'now', '--session', 'lead']);
    assert.equal(result.stdout[1], "WAKES web/front if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on web's budget line", 'the receiver on Asia/Jerusalem reads 12:03');
  });

  it('takes only now, refusing any other value before posting', async () => {
    const kit = new CliHarness();
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi', '--wake', 'later', '--session', 'alpha']);
    assert.equal(result.code, EXIT.usage);
    assert.match(result.stderr.join('\n'), /--wake takes now, to wake each receiver as soon as its tab's wake check may, not "later"/);
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), undefined);
  });
});

/** Whether `id` of `team` holds a wake ask for `text`: found by text, since adding a blocker posts its leader or owner one too. */
async function askedFor(kit: CliHarness, team: string, id: string, text: string): Promise<boolean> {
  const asks = await new WakeAsks(kit.files, join(teamHomeOf(team), 'state', 'wake-asks')).read(id);
  return asks.some(({ ask }) => ask?.text === text);
}

describe("teamrig inbox add --wake now to several sessions says the host's load (T7734)", () => {
  const WAITER = 9003;
  const TICKET = { token: 'w1', pid: WAITER, session: 'bravo', purpose: 'heavy: test', arrivedAt: '2030-01-08T09:55:00.000Z', expiresAt: '2030-01-08T10:55:10.000Z' };
  const wakeOf = (to: string, ...when: readonly string[]): string[] => ['inbox', 'add', '--to', to, '--text', 'main is green', ...when, '--session', 'lead'];

  /** The tree with one step waiting for the host; `root` adds to app's config. */
  async function busyHarness(root: JsonRecord = {}): Promise<CliHarness> {
    const kit = await treeHarness({ ...LED, ...root });
    await kit.files.write(join(KIT, 'host.lock.queue', `${String(Date.parse(TICKET.arrivedAt)).padStart(15, '0')}-w1.json`), JSON.stringify(TICKET));
    return kit;
  }

  function waiterRuns(): FakeSessionProcesses {
    return new FakeSessionProcesses().add({ pid: WAITER, parentPid: 1, name: 'node', commandLine: 'node cli.ts queue' });
  }

  function hostLinesOf(stdout: readonly string[]): string[] {
    return stdout.filter((line) => line.startsWith('HOST '));
  }

  it('ends with its idle CPU, free memory and the steps waiting', async () => {
    const kit = await busyHarness();
    const result = await kit.run(wakeOf('alpha,bravo', '--wake', 'now'), { cpu: new FakeHostCpu(3), memory: new FakeHostMemory(9000), sessionProcesses: waiterRuns() });
    assert.equal(result.code, EXIT.ok);
    assert.equal(result.stdout.at(-1), 'HOST CPU 3% idle, 9000 MB free, 1 step waiting: each woken session may queue more');
  });

  it('reads and says nothing for a wake to one session, a --wake-by wake or a line with no wake', async () => {
    for (const argv of [wakeOf('alpha', '--wake', 'now'), wakeOf('alpha,bravo', '--wake-by', '2030-01-08 16:30'), wakeOf('alpha,bravo')]) {
      const kit = await busyHarness();
      const cpu = new FakeHostCpu(3);
      const result = await kit.run(argv, { cpu, sessionProcesses: waiterRuns() });
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(hostLinesOf(result.stdout), [], argv.join(' '));
      assert.equal(cpu.reads, 0, argv.join(' '));
    }
  });

  it('leaves the CPU unread with delivery.queue.heavyIdleCpuPct 0, which turns the CPU checks off', async () => {
    const kit = await busyHarness({ delivery: { queue: { heavyIdleCpuPct: 0 } } });
    const cpu = new FakeHostCpu(3);
    const result = await kit.run(wakeOf('alpha,bravo', '--wake', 'now'), { cpu, memory: new FakeHostMemory(9000), sessionProcesses: waiterRuns() });
    assert.deepEqual(hostLinesOf(result.stdout), ['HOST 9000 MB free, 1 step waiting: each woken session may queue more']);
    assert.equal(cpu.reads, 0);
    assert.ok(!kit.clock.sleeps.includes(CPU_READ_GAP_MS), 'no wait for a read it does not take');
  });

  it('leaves out a part whose read fails: the line and its wakes are out already', async () => {
    const kit = await busyHarness();
    const cpu: HostCpu = {
      times: () => {
        throw new Error('no CPU times here');
      },
      cores: () => 8,
    };
    const result = await kit.run(wakeOf('alpha,bravo', '--wake', 'now'), { cpu, memory: new FakeHostMemory(9000), sessionProcesses: waiterRuns() });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(hostLinesOf(result.stdout), ['HOST 9000 MB free, 1 step waiting: each woken session may queue more']);
    assert.notEqual(askOf(kit, 'app', 'alpha'), undefined);
    assert.notEqual(askOf(kit, 'app', 'bravo'), undefined);
  });
});

describe('teamrig inbox add naming blocker work (T4414, T4329)', () => {
  /** The tree with alpha's own T1 at `priority`. */
  async function withAlphaTask(priority: string): Promise<CliHarness> {
    const kit = await treeHarness(LED);
    const added = await kit.run(['add', '--title', 'Fix the outage', '--description', 'what and why', '--priority', priority, '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    return kit;
  }

  it('wakes as --wake now a line with no wake flag that names an unfinished blocker, and says so', async () => {
    const kit = await withAlphaTask('blocker');
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'T1 needs your review', '--session', 'alpha']);
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [
        'POSTED to bravo; bravo is reminded at its next prompt',
        "WAKES bravo if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on app's budget line",
      ],
      stderr: ['NOTE T1 is blocker work, so the line wakes as --wake now'],
    });
    assert.equal(askOf(kit, 'app', 'bravo'), formatWakeAsk({ from: 'alpha', text: 'T1 needs your review', at: NOW }));
  });

  it('wakes no one for a line with no wake flag that names an unfinished p0 (T4329)', async () => {
    const kit = await withAlphaTask('p0');
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'T1 needs your review', '--session', 'alpha']);
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['POSTED to bravo; bravo is reminded at its next prompt'], stderr: [] });
    assert.equal(askOf(kit, 'app', 'bravo'), undefined);
  });

  it('posts with no wake, and says why, where --wake now would be refused: another team from a member', async () => {
    const kit = await withAlphaTask('blocker');
    const result = await kit.run(['inbox', 'add', '--to', 'web/front', '--text', 'T1 freezes main', '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok);
    assert.equal(result.stderr.length, 1);
    assert.match(result.stderr[0] ?? '', /^NOTE T1 is blocker work, but the line posts with no wake: --wake now reaches another team only from a team lead/);
    assert.equal(kit.files.get(teamInboxOf('web', 'front')), '- 2030-01-08 10:00 app/alpha: T1 freezes main\n');
    assert.equal(askOf(kit, 'web', 'front'), undefined);
  });

  it('wakes no one for a line to many sessions none of whom acts on the work (T4431)', async () => {
    const kit = await withAlphaTask('blocker');
    const result = await kit.run(['inbox', 'add', '--to', 'all', '--text', 'T1 freezes main', '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['POSTED to 3 sessions (lead, bravo, charlie); each is reminded at its next prompt']);
    assert.deepEqual(result.stderr, [
      'NOTE T1 is blocker work, but the line wakes no one: none of its 3 receivers owns it or holds work it waits on, so each reads it at its next prompt',
    ]);
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), '- 2030-01-08 10:00 alpha: T1 freezes main\n');
    for (const id of ['lead', 'bravo', 'charlie']) {
      assert.equal(await askedFor(kit, 'app', id, 'T1 freezes main'), false, `no ask for ${id}`);
    }
  });

  it('wakes no one for a line naming a p1, nor for a blocker once done', async () => {
    const p1 = await withAlphaTask('p1');
    const plain = await p1.run(['inbox', 'add', '--to', 'bravo', '--text', 'T1 needs your review', '--session', 'alpha']);
    assert.deepEqual([plain.stdout, plain.stderr], [['POSTED to bravo; bravo is reminded at its next prompt'], []]);
    assert.equal(askOf(p1, 'app', 'bravo'), undefined);

    const blocker = await withAlphaTask('blocker');
    const done = await blocker.run(['set', 'T1', '--status', 'done', '--note', 'fixed', '--evidence', 'sha 1', '--skill', 'none', '--followups', 'none', '--session', 'alpha']);
    assert.equal(done.code, EXIT.ok, done.stderr.join('\n'));
    const report = await blocker.run(['inbox', 'add', '--to', 'bravo', '--text', 'T1 is done', '--session', 'alpha']);
    assert.deepEqual(report.stderr, []);
    assert.equal(askOf(blocker, 'app', 'bravo'), undefined);
  });
});

describe('teamrig inbox add --wake now on a line that asks nothing (T2538)', () => {
  const NO_ASK_NOTE = 'NOTE the line says "No reply needed" and asks nothing of its receiver, so it posts with no wake; add an Ask: to wake it';

  it('posts with no wake, and says so, a report that says "No reply needed" and asks nothing', async () => {
    const kit = await treeHarness(LED);
    const text = 'T5 merged as 1a2b3c4. No reply needed.';
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', text, '--wake', 'now', '--session', 'alpha']);
    assert.deepEqual(result, { code: EXIT.ok, stdout: ['POSTED to bravo; bravo is reminded at its next prompt'], stderr: [NO_ASK_NOTE] });
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), `- 2030-01-08 10:00 alpha: ${text}\n`);
    assert.equal(askOf(kit, 'app', 'bravo'), undefined);
  });

  it('posts with no wake, rather than refusing it, a line that asks nothing of a group from a session that leads no one', async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'all', '--text', 'T5 merged. No reply needed.', '--wake', 'now', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stderr], [EXIT.ok, [NO_ASK_NOTE]]);
    assert.equal(askOf(kit, 'app', 'lead'), undefined);
  });

  it('still wakes a line that carries an Ask: or an order beside "No reply needed"', async () => {
    for (const text of ['T5 is ready. Ask: approve head 1a2b3c4. No reply needed.', 'T5 decided. Start T6 now. No reply needed.']) {
      const kit = await treeHarness(LED);
      const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', text, '--wake', 'now', '--session', 'alpha']);
      assert.deepEqual([result.code, result.stdout.length, result.stderr], [EXIT.ok, 2, []], text);
      assert.equal(askOf(kit, 'app', 'bravo'), formatWakeAsk({ from: 'alpha', text, at: NOW }), text);
    }
  });

  it('still wakes a line that asks nothing but names an unfinished blocker', async () => {
    const kit = await treeHarness(LED);
    const added = await kit.run(['add', '--title', 'Fix the outage', '--description', 'what and why', '--priority', 'blocker', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    const text = 'T1 merged; proof at 12:00. No reply needed.';
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', text, '--wake', 'now', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stderr], [EXIT.ok, []]);
    assert.equal(await askedFor(kit, 'app', 'bravo', text), true);
  });

  it('keeps a --wake-by ask on a line that asks nothing: a timed wake fires only if the line is still unread', async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'T5 merged. No reply needed.', '--wake-by', '16:30', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stderr], [EXIT.ok, []]);
    assert.notEqual(askOf(kit, 'app', 'bravo'), undefined, 'the timed ask is posted');
  });
});

describe('teamrig inbox add naming blocker work to many sessions (T4431, T4329)', () => {
  /** A team of nine: `lead` leads the other eight. */
  const NINE = { sessions: ['lead', 'alpha', 'bravo', 'charlie', 'delta', 'echo', 'fox', 'golf', 'hotel'] };
  const RECEIVERS = NINE.sessions.filter((id) => id !== 'lead');

  async function added(kit: CliHarness, args: readonly string[]): Promise<void> {
    const result = await kit.run(['add', '--description', 'what and why', ...args, '--session', 'lead']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  }

  /** Each receiver's inbox ends with the line; an owner's also holds the add's assignment line before it. */
  function assertEachHasLine(kit: CliHarness, line: string): void {
    for (const id of RECEIVERS) {
      assert.ok(kit.files.get(teamInboxOf('app', id))?.endsWith(`- 2030-01-08 10:00 lead: ${line}\n`), `${id} has the line`);
    }
  }

  it("wakes only the blocker's owner of a line to the whole team; the others read it at their next prompt", async () => {
    const kit = await treeHarness(NINE);
    await added(kit, ['--title', 'Fix the outage', '--priority', 'blocker', '--owner', 'bravo']);
    const result = await kit.run(['inbox', 'add', '--to', 'all', '--text', 'T1 blocks the release', '--session', 'lead']);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stderr, [
      'NOTE T1 is blocker work, so the line wakes as --wake now only the receivers who act on it now, its owner and the owners of work it waits on: bravo; the other 7 read it at their next prompt',
    ]);
    assert.equal(result.stdout[1], "WAKES bravo if its tab is idle, within about 3 minutes (due ~10:03 UTC): at least about 210k W for the first call, cold; whole turns usually cost more, on app's budget line");
    assertEachHasLine(kit, 'T1 blocks the release');
    for (const id of RECEIVERS) {
      assert.equal(await askedFor(kit, 'app', id, 'T1 blocks the release'), id === 'bravo', `only bravo is asked to wake, not ${id}`);
    }
  });

  it('wakes no one for a line naming a p0 to the whole team, and adds no note (T4329)', async () => {
    const kit = await treeHarness(NINE);
    await added(kit, ['--title', 'Fix the outage', '--priority', 'p0', '--owner', 'bravo']);
    const result = await kit.run(['inbox', 'add', '--to', 'all', '--text', 'T1 blocks the release', '--session', 'lead']);
    assert.deepEqual([result.code, result.stderr], [EXIT.ok, []]);
    assert.deepEqual(result.stdout, ['POSTED to 8 sessions (alpha, bravo, charlie, delta, echo, fox, golf, hotel); each is reminded at its next prompt']);
    assertEachHasLine(kit, 'T1 blocks the release');
    for (const id of RECEIVERS) {
      assert.equal(await askedFor(kit, 'app', id, 'T1 blocks the release'), false, `no ask for ${id}`);
    }
  });
});

describe('teamrig inbox add --wake-by', () => {
  const DUE = Date.parse('2030-01-08T16:30:00Z');

  it("posts the line and a timed ask beside it, carrying the time and the line's hash, and says when it wakes", async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', ' the api is ready ', '--wake-by', '16:30', '--session', 'alpha']);
    assert.deepEqual(result.stdout, [
      'POSTED to bravo; bravo is reminded at its next prompt',
      "WAKES bravo at 16:30 UTC if it has not seen the line by then and its tab is idle: at least about 210k W for the first call, cold; whole turns usually cost more, on app's budget line",
    ]);
    const line = '- 2030-01-08 10:00 alpha: the api is ready';
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), `${line}\n`);
    assert.equal(askOf(kit, 'app', 'bravo'), formatWakeAsk({ from: 'alpha', text: 'the api is ready', at: NOW, by: { at: DUE, line: lineHash(line) } }));
  });

  it("dates a time that is not today on the team's clock, and hashes the line another team's receiver gets", async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'web/front', '--text', 'new icons', '--wake-by', '2030-01-09T07:00:00Z', '--session', 'lead']);
    assert.equal(result.stdout[1], "WAKES web/front at 01-09 07:00 UTC if it has not seen the line by then and its tab is idle: at least about 210k W for the first call, cold; whole turns usually cost more, on web's budget line");
    const by = { at: Date.parse('2030-01-09T07:00:00Z'), line: lineHash('- 2030-01-08 10:00 app/lead: new icons') };
    assert.equal(askOf(kit, 'web', 'front'), formatWakeAsk({ from: 'app/lead', text: 'new icons', at: NOW, by }));
  });

  it('reads a bare time already past today as the next one, tomorrow (T7121)', async () => {
    const kit = await treeHarness(LED);
    const result = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi', '--wake-by', '09:00', '--session', 'alpha']);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.match(result.stdout[1] ?? '', /^WAKES bravo at 01-09 09:00 UTC if it has not seen the line by then/);
    const by = { at: Date.parse('2030-01-09T09:00:00Z'), line: lineHash('- 2030-01-08 10:00 alpha: hi') };
    assert.equal(askOf(kit, 'app', 'bravo'), formatWakeAsk({ from: 'alpha', text: 'hi', at: NOW, by }));
  });

  it('costs the wake at its time: a tab warm now is cold by then', async () => {
    const kit = await treeHarness(LED);
    await kit.run(['inbox', 'read', '--session', 'bravo'], { env: { CLAUDE_CODE_SESSION_ID: BRAVO_TAB } });
    const transcripts = new MemoryTranscripts();
    transcripts.set(transcriptOf(BRAVO_TAB), '{}\n', NOW - 5 * MINUTE);
    const soon = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi', '--wake-by', '10:30', '--session', 'alpha'], { transcripts });
    const later = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi again', '--wake-by', '16:30', '--session', 'alpha'], { transcripts });
    assert.match(soon.stdout[1] ?? '', /at 10:30 UTC .*: at least about 27k W for the first call, warm cache; whole turns usually cost more,/);
    assert.match(later.stdout[1] ?? '', /at 16:30 UTC .*: at least about 210k W for the first call, cold; whole turns usually cost more,/);
  });

  it('refuses it beside --wake now, a day and time already past and one it cannot read, before posting', async () => {
    const kit = await treeHarness(LED);
    const add = (...wake: string[]) => kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'hi', ...wake, '--session', 'alpha']);
    const both = await add('--wake', 'now', '--wake-by', '16:30');
    assert.equal(both.code, EXIT.usage);
    assert.match(both.stderr.join('\n'), /--wake now and --wake-by are one or the other: --wake now wakes each receiver at once, --wake-by at a time/);
    const past = await add('--wake-by', '2030-01-08 09:00');
    assert.equal(past.code, EXIT.usage);
    assert.match(past.stderr.join('\n'), /--wake-by "2030-01-08 09:00" is past \(01-08 09:00 UTC\); --wake now wakes each receiver at once/);
    const unread = await add('--wake-by', 'soon');
    assert.equal(unread.code, EXIT.usage);
    assert.match(unread.stderr.join('\n'), /--wake-by "soon" is not a time/);
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')), undefined, 'no line posted');
    assert.equal(askOf(kit, 'app', 'bravo'), undefined, 'no ask posted');
  });

  it('holds the --wake now gate, naming --wake-by', async () => {
    const kit = await treeHarness(LED);
    const member = await kit.run(['inbox', 'add', '--to', 'all', '--text', 'main is frozen', '--wake-by', '16:30', '--session', 'alpha']);
    assert.deepEqual(
      [member.code, member.stdout],
      [EXIT.refused, ["REFUSED --wake-by on a group is a leader's: alpha leads no one on app; post the line without --wake-by, and each receiver reads it at its next prompt"]],
    );
  });
});
