import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import type { HostSource } from '../composition/host-ports.ts';
import type { JsonRecord } from '../core/guards.ts';
import { indexMarks, readMarks } from '../inbox/marks.ts';
import { HOOKS_ONLY_HOST, hostNaming, hostTelling, NO_SESSION_HOST } from '../testing/host.ts';
import { APP, CLAUDE_SESSION, CliHarness, contextOf, RENAMES_PATH, TEAM, TEAM_HOME, titledPromptOf, USER_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { formatRefreshState } from '../refresh/state.ts';
import { FakeSessionProcesses } from '../testing/fake-session-processes.ts';
import { teamHomeOf, treeHarness } from '../testing/team-tree.ts';
import { EXIT } from './runtime.ts';

const MARKS_PATH = join(TEAM_HOME, 'state', 'inbox-marks.jsonl');
const HINTS_PATH = join(TEAM_HOME, 'state', 'bind-hints.jsonl');
const SHOWN_PATH = join(TEAM_HOME, 'state', 'inbox-shown.jsonl');
const WEB_PROJECT = resolve('/', 'work', 'web');
const AS_CLAUDE = { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION };

function prompt(fields: JsonRecord = {}): string {
  return JSON.stringify({ cwd: APP, session_id: CLAUDE_SESSION, ...fields });
}

describe('runCli: a hand-started tab binds itself by its Claude Code title (T302)', () => {
  it('binds a tab titled by its id, renames nothing, marks nothing read, and shows its lines', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'T7 is yours', '--session', 'lead']);
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'alpha' }) });
    assert.equal(result.code, EXIT.ok);
    const [bound, lines, ...rest] = (result.stdout[0] ?? '').split('\nINBOX ');
    assert.equal(bound, 'teamrig: this tab is now the `alpha` session of team app (name `app-alpha`), from its Claude Code title; nothing was marked read.');
    assert.match(lines ?? '', /^alpha, new in .*\n- 2030-01-08 10:00 UTC lead: T7 is yours$/);
    assert.deepEqual([rest.length, result.stdout.length], [0, 1], 'one reply: the bind line, then the inbox lines');
    assert.equal(await kit.files.read(RENAMES_PATH), undefined);
    assert.match((await kit.run(['inbox', 'status', '--session', 'alpha'])).stdout[0] ?? '', /^alpha 1 unread .*\(read to line 0 of 1 at 01-08 10:00 UTC\)$/);

    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'alpha' }) })).stdout, []);
    assert.ok(contextOf(await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'resume' }) })).includes('You are the `alpha` session of team `app`'));
  });

  it('binds at SessionStart by the current name, keeping the read position, and says so', async () => {
    const kit = new CliHarness({ ...TEAM, names: { lead: 'captain' } });
    await kit.run(['inbox', 'add', '--to', 'lead', '--text', 'old news', '--session', 'alpha']);
    await kit.run(['inbox', 'read', '--session', 'lead'], { env: { CLAUDE_CODE_SESSION_ID: '9f8e7d6c-1111-2222-3333-444455556666' } });
    const text = contextOf(await kit.run(['hook', 'session-start'], { stdin: prompt({ session_title: 'captain', source: 'startup' }) }));
    assert.ok(text.includes('You are the `lead` session of team `app` (name `captain`, roles: lead).'), text);
    assert.ok(text.includes('This tab was bound to the `lead` session from its Claude Code title; nothing was marked read.'), text);
    assert.match((await kit.run(['inbox', 'status', '--session', 'lead'])).stdout[0] ?? '', /^lead 0 unread \(read to line 1 of 1/);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'captain' }) })).stdout, []);
  });

  it("binds by the title in the tab's transcript, which a host that keeps none it can read does not give", async () => {
    const kit = new CliHarness();
    const path = join(USER_HOME, '.claude', 'projects', 'work-app', `${CLAUDE_SESSION}.jsonl`);
    await kit.files.write(path, `${JSON.stringify({ type: 'custom-title', customTitle: 'alpha' })}\n`);
    const bare: HostSource = HOOKS_ONLY_HOST;
    const unread = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ transcript_path: path }), host: bare });
    assert.match(unread.stdout[0] ?? '', /^teamrig: this tab is not bound to a session of team app\./);
    const read = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ transcript_path: path }) });
    assert.match(read.stdout[0] ?? '', /^teamrig: this tab is now the `alpha` session of team app /);
  });

  it('says once per reason how to bind a tab it cannot bind, until a rename binds it', async () => {
    const kit = new CliHarness();
    const untitled = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() });
    assert.deepEqual(untitled.stdout, [
      "teamrig: this tab is not bound to a session of team app. To bind it, /rename the tab to its session's id or name, or run `teamrig inbox read --session <id>` (ids: lead, alpha, bravo).",
    ]);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() })).stdout, []);
    const unmatched = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'Fix it' }) });
    assert.match(unmatched.stdout[0] ?? '', /^teamrig: this tab's title "Fix it" names no session of team app, so it is not bound\./);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'Fix it' }) })).stdout, []);
    assert.equal((await kit.files.read(HINTS_PATH))?.trim().split('\n').length, 2);

    const bound = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'app-bravo' }) });
    assert.deepEqual(bound.stdout, ['teamrig: this tab is now the `bravo` session of team app (name `app-bravo`), from its Claude Code title; nothing was marked read.']);
  });

  it('binds nothing when the title names a session of another team of the tree too', async () => {
    const kit = await treeHarness();
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'lead' }) });
    assert.match(result.stdout[0] ?? '', /title "lead" names app\/lead and ops\/lead and ui\/lead and web\/lead, so it is not bound\. To bind it, \/rename the tab to the session's name/);
    assert.equal(await kit.files.read(MARKS_PATH), undefined);
    assert.match((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'front' }) })).stdout[0] ?? '', /"front" names no session of team app/);
    assert.match((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'app-lead' }) })).stdout[0] ?? '', /now the `lead` session of team app/);
  });

  it('never binds over $TEAMRIG_SESSION or an inbox read', async () => {
    const kit = new CliHarness();
    await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'bravo' }), env: { TEAMRIG_SESSION: 'alpha' } });
    assert.equal(await kit.files.read(MARKS_PATH), undefined);
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: AS_CLAUDE });
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'lead' }) });
    assert.ok(!result.stdout.some((line) => line.includes('this tab is now')), result.stdout.join('\n'));
    assert.equal((await kit.files.read(MARKS_PATH))?.trim().split('\n').length, 1);
  });

  it('says the tab could not be bound, and answers, when the mark cannot be written', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('append', MARKS_PATH, systemError('EACCES', 'EACCES: permission denied'));
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'alpha' }), files });
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, ['teamrig: this tab could not be bound by its title (EACCES: permission denied); the next prompt tries again.']]);
    const start = await kit.run(['hook', 'session-start'], { stdin: prompt({ session_title: 'alpha' }), files });
    assert.ok(contextOf(start).includes('No session is set'));
  });

  it('marks read, without printing again, the lines the prompt hook already showed the tab', async () => {
    const kit = new CliHarness();
    const env = { TEAMRIG_SESSION: 'bravo', ...AS_CLAUDE };
    for (const text of ['first', 'second']) {
      await kit.run(['inbox', 'add', '--to', 'bravo', '--text', text, '--session', 'lead']);
    }
    // Titled as Claude Code passes back the title the hook gave the tab, so the lines come as plain text.
    const titled = prompt({ session_title: 'app-bravo' });
    assert.match((await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout[0] ?? '', /lead: first\n.*lead: second$/);
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'third', '--session', 'lead']);
    const read = await kit.run(['inbox', 'read'], { env });
    assert.deepEqual(read.stdout, [
      '- 2030-01-08 10:00 UTC lead: third',
      'READ bravo: 1 new line, shown above, and 2 the prompt hook showed this session, now marked read too; new ones are shown at your next prompt',
    ]);
  });

  it('shows again after a compaction an unread line shown before it, never a read one (T4228)', async () => {
    const kit = new CliHarness();
    const env = { TEAMRIG_SESSION: 'bravo', ...AS_CLAUDE };
    const titled = prompt({ session_title: 'app-bravo' });
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'read before', '--session', 'lead']);
    await kit.run(['inbox', 'read'], { env });
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'shown before', '--session', 'lead']);
    assert.match((await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout[0] ?? '', /lead: shown before$/);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout, []);

    await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'compact' }), env });
    const after = (await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout;
    assert.equal(after.length, 1);
    assert.match(after[0] ?? '', /^INBOX bravo, new in .*\n- 2030-01-08 10:00 UTC lead: shown before$/);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout, []);
  });

  it('leaves the shown lines shown at a resume, which keeps the turns that showed them', async () => {
    const kit = new CliHarness();
    const env = { TEAMRIG_SESSION: 'bravo', ...AS_CLAUDE };
    const titled = prompt({ session_title: 'app-bravo' });
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'shown before', '--session', 'lead']);
    await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env });
    await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'resume' }), env });
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout, []);
  });

  it('still starts a compacted session when its shown mark cannot be written, the lines staying shown', async () => {
    const kit = new CliHarness();
    const env = { TEAMRIG_SESSION: 'bravo', ...AS_CLAUDE };
    const titled = prompt({ session_title: 'app-bravo' });
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'shown before', '--session', 'lead']);
    await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env });
    const files = new FaultyFiles(kit.files).fail('append', SHOWN_PATH, systemError('EACCES', 'EACCES: permission denied'));
    const start = await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'compact' }), env, files });
    assert.equal(start.code, EXIT.ok);
    assert.ok(contextOf(start).includes('bravo'), contextOf(start));
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env })).stdout, []);
  });
});

describe('runCli: a tab $TEAMRIG_SESSION names is bound as it starts (T2130)', () => {
  const AS_NAMED = { TEAMRIG_SESSION: 'alpha' };
  const OLD_TAB = '9f8e7d6c-1111-2222-3333-444455556666';

  async function areaOfTab(kit: CliHarness): Promise<string | undefined> {
    return indexMarks(readMarks((await kit.files.read(MARKS_PATH)) ?? '').marks).areaBySession.get(CLAUDE_SESSION);
  }

  it('ties the Claude Code session a /clear starts to the session, marking nothing read', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'old news', '--session', 'lead']);
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: { CLAUDE_CODE_SESSION_ID: OLD_TAB } });
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'T7 is yours', '--session', 'lead']);
    const start = await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'clear' }), env: AS_NAMED });
    assert.equal(start.code, EXIT.ok);
    assert.equal(await areaOfTab(kit), 'alpha');
    assert.match((await kit.run(['inbox', 'status', '--session', 'alpha'])).stdout[0] ?? '', /^alpha 1 unread .*\(read to line 1 of 2 /);
  });

  it('ties a first start too, and writes one mark however often the tab starts', async () => {
    const kit = new CliHarness();
    for (const source of ['startup', 'compact', 'resume']) {
      await kit.run(['hook', 'session-start'], { stdin: prompt({ source }), env: AS_NAMED });
    }
    assert.equal(await areaOfTab(kit), 'alpha');
    assert.equal((await kit.files.read(MARKS_PATH))?.trim().split('\n').length, 1);
  });

  it('leaves a tab that read its inbox as another session on that mark', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'bravo'], { env: AS_CLAUDE });
    await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'clear' }), env: AS_NAMED });
    assert.equal(await areaOfTab(kit), 'bravo');
    assert.equal((await kit.files.read(MARKS_PATH))?.trim().split('\n').length, 1);
  });

  it('binds nothing for a name off the roster or a start with no Claude Code session', async () => {
    const kit = new CliHarness();
    await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'clear' }), env: { TEAMRIG_SESSION: 'nobody' } });
    await kit.run(['hook', 'session-start'], { stdin: JSON.stringify({ cwd: APP, source: 'clear' }), env: AS_NAMED });
    assert.equal(await kit.files.read(MARKS_PATH), undefined);
  });

  it('says so, and still starts the session, when the mark cannot be written', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('append', MARKS_PATH, systemError('EACCES', 'EACCES: permission denied'));
    const start = await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'clear' }), env: AS_NAMED, files });
    assert.equal(start.code, EXIT.ok);
    assert.ok(contextOf(start).includes('You are the `alpha` session of team `app`'));
    assert.ok(start.stdout.join('\n').includes('teamrig could not bind this tab to the `alpha` session (EACCES: permission denied); its first `inbox read` does.'), start.stdout.join('\n'));
  });
});

describe('runCli: the prompt hook titles a bound tab after its session (T407)', () => {
  it('titles a tab bound by inbox read, renaming nothing, until Claude Code passes the title back', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: AS_CLAUDE });
    assert.deepEqual(titledPromptOf(await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() })), { title: 'app-alpha', context: undefined });
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'T7 is yours', '--session', 'lead']);
    const titled = titledPromptOf(await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() }));
    assert.equal(titled.title, 'app-alpha');
    assert.match(titled.context ?? '', /^INBOX alpha, new in .*\n- 2030-01-08 10:00 UTC lead: T7 is yours$/);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'app-alpha' }) })).stdout, []);
    assert.equal(await kit.files.read(RENAMES_PATH), undefined);
  });

  it('still answers, naming the failure and the read, when the shown mark cannot be written (T6110)', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: AS_CLAUDE });
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'T7 is yours', '--session', 'lead']);
    const files = new FaultyFiles(kit.files).fail('append', SHOWN_PATH, systemError('EPERM', 'EPERM: operation not permitted'));
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt(), files });
    assert.equal(result.code, EXIT.ok);
    const titled = titledPromptOf(result);
    assert.equal(titled.title, 'app-alpha');
    assert.equal(titled.context, 'teamrig could not show your new inbox lines (EPERM: operation not permitted); `teamrig inbox read --session alpha` prints them.');
    assert.match(titledPromptOf(await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() })).context ?? '', /^INBOX alpha, new in .*\n- 2030-01-08 10:00 UTC lead: T7 is yours$/);
  });

  it("titles a tab $TEAMRIG_SESSION names by the session's current name", async () => {
    const kit = new CliHarness({ ...TEAM, names: { lead: 'captain' } });
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt(), env: { TEAMRIG_SESSION: 'lead' } });
    assert.equal(titledPromptOf(result).title, 'captain');
  });

  it('binds the Claude Code session a /clear starts by the title the tab kept', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'bravo'], { env: AS_CLAUDE });
    assert.equal(titledPromptOf(await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() })).title, 'app-bravo');
    const cleared = prompt({ session_id: '9f8e7d6c-1111-2222-3333-444455556666', source: 'clear', session_title: 'app-bravo' });
    const text = contextOf(await kit.run(['hook', 'session-start'], { stdin: cleared }));
    assert.ok(text.includes('This tab was bound to the `bravo` session from its Claude Code title; nothing was marked read.'), text);
    assert.ok(text.includes('You are the `bravo` session of team `app`'), text);
  });

  it('gives a forked tab its name back over the title its host gave the fork, and keeps a later rename (T6890)', async () => {
    const kit = new CliHarness();
    const env = { TEAMRIG_SESSION: 'alpha' };
    const fork = { session_id: '9f8e7d6c-1111-2222-3333-444455556666', session_title: 'Fix the build (Branch)' };
    const text = contextOf(await kit.run(['hook', 'session-start'], { stdin: prompt({ ...fork, source: 'fork' }), env }));
    assert.ok(text.includes('You are the `alpha` session of team `app` (name `app-alpha`)'), text);
    assert.ok(!text.includes('renamed'), text);
    assert.equal(titledPromptOf(await kit.run(['hook', 'inbox-reminder'], { stdin: prompt(fork), env })).title, 'app-alpha');
    assert.equal(await kit.files.read(RENAMES_PATH), undefined);
    const renamed = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ ...fork, session_title: 'scout' }), env });
    assert.deepEqual(renamed.stdout, ["teamrig: this session's team name is now `scout` (was `app-alpha`), from its Claude Code title; the old name still finds it."]);
  });

  it("still reads the title a resumed tab starts with as its person's (T6890)", async () => {
    const kit = new CliHarness();
    const text = contextOf(await kit.run(['hook', 'session-start'], { stdin: prompt({ source: 'resume', session_title: 'scout' }), env: { TEAMRIG_SESSION: 'alpha' } }));
    assert.ok(text.includes('its team name is now `scout`'), text);
  });

  it('never titles a tab with a title, one with no session, or one whose title it cannot read', async () => {
    const kit = new CliHarness();
    const env = { TEAMRIG_SESSION: 'alpha' };
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'alpha' }), env })).stdout, []);
    const unbound = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() });
    assert.equal(unbound.stdout.length, 1);
    assert.match(unbound.stdout[0] ?? '', /^teamrig: this tab is not bound to a session of team app\./);
    const transcript = join(TEAM_HOME, 'transcript.jsonl');
    const files = new FaultyFiles(kit.files).fail('readTail', transcript, systemError('EACCES', 'EACCES: permission denied'));
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ transcript_path: transcript }), env, files })).stdout, []);
  });
});

describe('runCli: a session hook reads the team of the folder the session started in', () => {
  it('keeps the team of $CLAUDE_PROJECT_DIR when the session moved into another team\'s project', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(WEB_PROJECT, '.teamrig.json'), '{"team": "web"}');
    const moved = prompt({ cwd: WEB_PROJECT, session_title: 'app-alpha' });
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: moved, cwd: WEB_PROJECT, env: { CLAUDE_PROJECT_DIR: APP } });
    assert.match(result.stdout[0] ?? '', /now the `alpha` session of team app/);
    const start = await kit.run(['hook', 'session-start'], { stdin: moved, cwd: WEB_PROJECT, env: { CLAUDE_PROJECT_DIR: APP } });
    assert.ok(contextOf(start).includes('You are the `alpha` session of team `app`'));

    const fresh = await treeHarness();
    await fresh.files.write(join(WEB_PROJECT, '.teamrig.json'), '{"team": "web"}');
    const unset = await fresh.run(['hook', 'inbox-reminder'], { stdin: moved, cwd: WEB_PROJECT });
    assert.match(unset.stdout[0] ?? '', /"app-alpha" names no session of team web/, 'without the start folder, the payload folder decides');
  });

  it('takes the start folder from the running host, whatever variable of another host the environment holds', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(WEB_PROJECT, '.teamrig.json'), '{"team": "web"}');
    const moved = prompt({ cwd: WEB_PROJECT, session_title: 'app-alpha' });
    const told = await kit.run(['hook', 'inbox-reminder'], { stdin: moved, cwd: WEB_PROJECT, env: { CLAUDE_PROJECT_DIR: WEB_PROJECT }, host: hostTelling({ projectDir: APP }) });
    assert.match(told.stdout[0] ?? '', /now the `alpha` session of team app/);

    const fresh = await treeHarness();
    await fresh.files.write(join(WEB_PROJECT, '.teamrig.json'), '{"team": "web"}');
    const untold = await fresh.run(['hook', 'inbox-reminder'], { stdin: moved, cwd: WEB_PROJECT, env: { CLAUDE_PROJECT_DIR: APP }, host: NO_SESSION_HOST });
    assert.match(untold.stdout[0] ?? '', /"app-alpha" names no session of team web/, 'a host telling no start folder leaves the payload folder to decide');
  });
});

// The event's folder picks the hook's team where neither $TEAMRIG_TEAM nor the start folder does, and a tool call moves
// it: a tab bound in app then reaches web's binders, which look it up in every team of the kit home.
describe('runCli: a hook binds a tab bound in one team in no other (T3127)', () => {
  const WEB_MARKS = join(teamHomeOf('web'), 'state', 'inbox-marks.jsonl');
  const ELSEWHERE = "teamrig: this tab is app's alpha: a tab bound in one team binds in no other team, so it is bound to no session of team web.";
  const IN_WEB = (fields: JsonRecord): string => prompt({ cwd: WEB_PROJECT, ...fields });
  const UNDER_CLAUDE = (): FakeSessionProcesses =>
    new FakeSessionProcesses(7000).add({ pid: 7000, parentPid: 6900, name: 'bash.exe', commandLine: 'bash' }).add({ pid: 6900, parentPid: 1, name: 'claude.exe', commandLine: 'claude' });

  /** The tree with web's project pointer, and the tab bound in app as alpha when `bound`. */
  async function treeTab(bound: boolean): Promise<CliHarness> {
    const kit = await treeHarness();
    await kit.files.write(join(WEB_PROJECT, '.teamrig.json'), '{"team": "web"}');
    if (bound) {
      assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'], { env: AS_CLAUDE })).code, EXIT.ok);
    }
    return kit;
  }

  async function webAreaOfTab(kit: CliHarness): Promise<string | undefined> {
    return indexMarks(readMarks((await kit.files.read(WEB_MARKS)) ?? '').marks).areaBySession.get(CLAUDE_SESSION);
  }

  it('binds by its title in no other team, says why, and leaves its writes there refused', async () => {
    const kit = await treeTab(true);
    const result = await kit.run(['hook', 'inbox-reminder'], { stdin: IN_WEB({ session_title: 'front' }), cwd: WEB_PROJECT });
    assert.deepEqual(result.stdout, [ELSEWHERE]);
    assert.equal(await webAreaOfTab(kit), undefined);
    const write = await kit.run(['inbox', 'add', '--to', 'lead', '--text', 'front is ready', '--session', 'front'], { env: { ...AS_CLAUDE, TEAMRIG_TEAM: 'web' } });
    assert.equal(write.code, EXIT.refused);

    const plain = await treeTab(false);
    assert.match((await plain.run(['hook', 'inbox-reminder'], { stdin: IN_WEB({ session_title: 'front' }), cwd: WEB_PROJECT })).stdout[0] ?? '', /now the `front` session of team web/);
  });

  it('binds by $TEAMRIG_SESSION at a start in no other team', async () => {
    const kit = await treeTab(true);
    const start = await kit.run(['hook', 'session-start'], { stdin: IN_WEB({ source: 'startup' }), cwd: WEB_PROJECT, env: { TEAMRIG_SESSION: 'front' } });
    assert.equal(start.code, EXIT.ok);
    assert.ok(start.stdout.join('\n').includes(ELSEWHERE), start.stdout.join('\n'));
    assert.equal(await webAreaOfTab(kit), undefined);

    const plain = await treeTab(false);
    await plain.run(['hook', 'session-start'], { stdin: IN_WEB({ source: 'startup' }), cwd: WEB_PROJECT, env: { TEAMRIG_SESSION: 'front' } });
    assert.equal(await webAreaOfTab(plain), 'front');
  });

  it('binds by the process a session refreshed in, after a /clear, in no other team', async () => {
    const ready = formatRefreshState({ phase: 'ready', task: null, at: '2030-01-08T09:59:00.000Z', tokens: null, noticed: true, transcript: null, claudePid: 6900 });
    const cleared = IN_WEB({ source: 'clear', session_title: 'release checks' });
    const kit = await treeTab(true);
    await kit.files.write(join(teamHomeOf('web'), 'state', 'refresh', 'front.json'), ready);
    const start = await kit.run(['hook', 'session-start'], { stdin: cleared, cwd: WEB_PROJECT, sessionProcesses: UNDER_CLAUDE() });
    assert.ok(contextOf(start).includes(ELSEWHERE), contextOf(start));
    assert.equal(await webAreaOfTab(kit), undefined);

    const plain = await treeTab(false);
    await plain.files.write(join(teamHomeOf('web'), 'state', 'refresh', 'front.json'), ready);
    await plain.run(['hook', 'session-start'], { stdin: cleared, cwd: WEB_PROJECT, sessionProcesses: UNDER_CLAUDE() });
    assert.equal(await webAreaOfTab(plain), 'front');
  });
});

describe('runCli: the prompt hook archives its dedup records older than a week (T336)', () => {
  const ENDED_TAB = '11111111-2222-3333-4444-555555555555';
  const WEEKS_AGO = '2029-12-20T10:00:00.000Z';

  function archiveOf(name: string): string {
    return join(TEAM_HOME, 'state', 'archive', `${name}-20300108.jsonl`);
  }

  it("moves an ended tab's bind hint to the archive when it gives a new one, and frees the log's lock", async () => {
    const kit = new CliHarness();
    const old = `${JSON.stringify({ v: 1, claudeSession: ENDED_TAB, reason: 'untitled', at: WEEKS_AGO })}
`;
    await kit.files.write(HINTS_PATH, old);
    assert.equal((await kit.run(['hook', 'inbox-reminder'], { stdin: prompt() })).stdout.length, 1);
    assert.equal(await kit.files.read(archiveOf('bind-hints')), old);
    const live = (await kit.files.read(HINTS_PATH)) ?? '';
    assert.deepEqual([live.includes(ENDED_TAB), live.includes(CLAUDE_SESSION)], [false, true]);
    assert.equal(await kit.files.read(join(TEAM_HOME, 'state', 'bind-hints.lock')), undefined);
  });

  it("moves an ended tab's shown marks to the archive when it shows new lines", async () => {
    const kit = new CliHarness();
    const old = `${JSON.stringify({ v: 1, area: 'alpha', line: 1, at: WEEKS_AGO, claudeSession: ENDED_TAB, lastLineHash: null })}
`;
    await kit.files.write(SHOWN_PATH, old);
    await kit.run(['inbox', 'add', '--to', 'alpha', '--text', 'T7 is yours', '--session', 'lead']);
    const shown = await kit.run(['hook', 'inbox-reminder'], { stdin: prompt({ session_title: 'alpha' }) });
    assert.match(shown.stdout[0] ?? '', /lead: T7 is yours$/);
    assert.equal(await kit.files.read(archiveOf('inbox-shown')), old);
    const live = (await kit.files.read(SHOWN_PATH)) ?? '';
    assert.deepEqual([live.includes(ENDED_TAB), live.includes(CLAUDE_SESSION)], [false, true]);
  });
});

describe('runCli: a tool call cannot move its tab to another session by reading its inbox (T3081)', () => {
  const UNDER_CLAUDE = { ...AS_CLAUDE, CLAUDECODE: '1' };

  async function marks(kit: CliHarness): Promise<string> {
    return (await kit.files.read(MARKS_PATH)) ?? '';
  }

  it('binds a tab once, refuses a read as another session, and leaves the guards reading the tab as its own', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'T9 is yours', '--session', 'lead']);
    assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'], { env: UNDER_CLAUDE })).code, EXIT.ok, 'the first binding');
    const bound = await marks(kit);
    const taken = await kit.run(['inbox', 'read', '--session', 'bravo'], { env: UNDER_CLAUDE });
    assert.equal(taken.code, EXIT.refused);
    assert.equal(
      taken.stdout.join('\n'),
      "REFUSED teamrig inbox read --session bravo would make this tab, the alpha session, the bravo session: a tab keeps the session it was bound to, which the guards read as who runs a command, so a tool call, a script or a hook (CLAUDECODE is set) cannot move it. Read alpha's inbox here; to move the tab, the person types /teamrig inbox read --session bravo in it, or bravo runs in its own tab.",
    );
    assert.equal(await marks(kit), bound, 'no mark written');
    assert.match((await kit.run(['inbox', 'status', '--session', 'bravo'])).stdout[0] ?? '', /^bravo 1 unread /, "bravo's line stays unread");
    assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'], { env: UNDER_CLAUDE })).code, EXIT.ok, 'its own inbox');
    const approve = JSON.stringify({ cwd: APP, session_id: CLAUDE_SESSION, tool_name: 'Bash', tool_input: { command: 'teamrig exec approve R1 --session bravo' } });
    assert.match((await kit.run(['hook', 'exec-guard'], { stdin: approve })).stdout.join('\n'), /"permissionDecision":"deny"/);
  });

  it("keeps a bound tab where it is on a host that tells no agent's run from the person's, with the host's reason", async () => {
    const kit = new CliHarness();
    const untold = { env: AS_CLAUDE, host: hostNaming({ marks: [], identity: [] }, { sessionId: CLAUDE_SESSION }) };
    assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'], untold)).code, EXIT.ok, 'the first binding');
    const bound = await marks(kit);
    const taken = await kit.run(['inbox', 'read', '--session', 'bravo'], untold);
    assert.equal(taken.code, EXIT.refused);
    assert.equal(
      taken.stdout.join('\n'),
      "REFUSED teamrig inbox read --session bravo in this tab, the alpha session, which it would make the bravo session, is for the person alone, so it is refused on a host where an agent's run cannot be told from theirs (its session launcher names no mark of an agent's run); the host's adapter must name a mark of an agent's run in its declaration's sessionVariables.marks and fill its session launcher port",
    );
    assert.equal(await marks(kit), bound, 'no mark written');
    assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'], untold)).code, EXIT.ok, 'its own inbox');
    const marked = await kit.run(['inbox', 'read', '--session', 'bravo'], { ...untold, env: UNDER_CLAUDE });
    assert.match(marked.stdout.join('\n'), /^REFUSED teamrig inbox read --session bravo would make this tab, .* \(CLAUDECODE is set\) cannot move it\./);
  });

  it('lets the person move the tab, and a restarted tab bind afresh', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: UNDER_CLAUDE });
    assert.equal((await kit.run(['inbox', 'read', '--session', 'bravo'], { env: AS_CLAUDE })).code, EXIT.ok, 'typed by the person');
    assert.equal(indexMarks(readMarks(await marks(kit)).marks).areaBySession.get(CLAUDE_SESSION), 'bravo');
    const restarted = { CLAUDE_CODE_SESSION_ID: '9f8e7d6c-1111-2222-3333-444455556666', CLAUDECODE: '1' };
    assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'], { env: restarted })).code, EXIT.ok, 'a new Claude Code session');
  });

  it('refuses a start as another session too, as its inbox read binds the tab', async () => {
    const kit = new CliHarness();
    await kit.run(['inbox', 'read', '--session', 'alpha'], { env: UNDER_CLAUDE });
    const bound = await marks(kit);
    assert.equal((await kit.run(['start', '--session', 'bravo'], { env: UNDER_CLAUDE })).code, EXIT.refused);
    assert.equal(await marks(kit), bound);
    assert.equal((await kit.run(['start', '--session', 'alpha'], { env: UNDER_CLAUDE })).code, EXIT.ok);
  });
});
