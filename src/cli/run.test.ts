import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { CONFIG_MIGRATIONS, type ConfigFormat } from '../config/migrate.ts';
import { CONFIG_VERSION } from '../config/types.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { FakePackageRegistry } from '../testing/fake-package-registry.ts';
import { KEPT_PUSH_RULE, keptPushLineOf, teamHomeOf, teamInboxOf, treeHarness } from '../testing/team-tree.ts';
import { isRecord, type JsonRecord } from '../core/guards.ts';
import { ENV } from '../core/home.ts';
import { CLIENT_MANIFEST, clientFileHash, clientManifestText, clientRootOf } from '../exec/client-integrity.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { configChangedMeanwhile, hired } from '../testing/config-race.ts';
import { KIT_VERSION } from '../core/version.ts';
import { ASK_REFUSED_NOTE } from '../hooks/permission.ts';
import { APP, bash, CLAUDE_SESSION, CliHarness, CONFIG_PATH, contextOf, decisionOf, EVENTS_PATH, KIT, noticeOf, OVERSEEN_TEAM, POINTER, SET_UP_TEAM, reasonOf, SKILLS_DIR, TEAM, TEAM_HOME, USER_HOME, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { probeOf } from '../testing/fake-checkout.ts';
import { HOOKS_ONLY_HOST, hostTelling, NO_PATHS_HOST, NO_SESSION_HOST, SHIPPED_HOST, shippedHost } from '../testing/host.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { isUnsupported } from '../ports/host/index.ts';
import { antigravityUserHooks } from '../adapters/hosts/antigravity-cli/user-hooks.ts';
import { codexUserHooks } from '../adapters/hosts/codex-cli/user-hooks.ts';
import { codexPluginSkills } from '../adapters/hosts/codex-cli/plugin-skills.ts';
import { cutLineMessage } from './cmd-shim.ts';
import { FULL_HELP_POINTER } from './help.ts';
import { SHORT_FORM_CHARS } from './reports.ts';
import { COMMAND_HELP, USAGE } from './run.ts';
import { EXIT } from './runtime.ts';

/** A release one config version ahead of this one, reached by a last step that changes only the version. */
const NEXT_FORMAT: ConfigFormat = {
  version: CONFIG_VERSION + 1,
  migrations: [...CONFIG_MIGRATIONS, { from: CONFIG_VERSION, firstRelease: '9.0.0', apply: (config) => ({ config, changes: ['added a flag'] }) }],
};
/** The team roster in this release's config format, so nothing is pending a migration. */
const CURRENT_TEAM: JsonRecord = { ...TEAM, configVersion: CONFIG_VERSION };

describe('runCli: commits check', () => {
  const stat = (letter: string, lines: number, body = '') => ({
    sha: letter.repeat(40),
    subject: `Change ${letter}`,
    body,
    files: [{ path: 'src/a.ts', added: lines, deleted: 0 }],
  });

  it('passes a range within the rule, reading HEAD by default', async () => {
    const kit = new CliHarness();
    const ranges: string[] = [];
    const commitLog = {
      between: (dir: string, base: string, tip: string) => {
        ranges.push(`${dir} ${base}..${tip}`);
        return { kind: 'listed', commits: [stat('a', 10), stat('b', 900, 'Large-commit: generated')] } as const;
      },
    };
    const result = await kit.run(['commits', 'check', '--base', 'origin/main'], { commitLog });
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['OK 2 commit(s) in origin/main..HEAD, none over 400 non-test lines or 15 files without a reason']);
    assert.deepEqual(ranges, [`${APP} origin/main..HEAD`]);
  });

  it("refuses a range with a large commit, by the team's bounds", async () => {
    const kit = new CliHarness({ ...TEAM, commits: { maxLines: 100 } });
    const result = await kit.run(['commits', 'check', '--base', 'main', '--tip', 'feature'], { commitLog: { between: () => ({ kind: 'listed', commits: [stat('c', 101)] }) } });
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout.join('\n'), /^REFUSED 1 commit\(s\) go over 100 changed non-test lines .*ccccccc "Change c" \(101 line\(s\), 1 file\(s\)\)/);
  });

  it('fails when git cannot list the range, and needs --base', async () => {
    const kit = new CliHarness();
    const failed = await kit.run(['commits', 'check', '--base', 'nope'], { commitLog: { between: () => ({ kind: 'refused' }) } });
    assert.equal(failed.code, EXIT.failed);
    assert.match(failed.stderr.join('\n'), /git cannot list the commits in nope\.\.HEAD/);
    const slow = await kit.run(['commits', 'check', '--base', 'main'], { commitLog: { between: () => ({ kind: 'unanswered', reason: 'stopped by SIGTERM' }) } });
    assert.equal(slow.code, EXIT.failed);
    assert.match(slow.stderr.join('\n'), /git gave no answer listing the commits in main\.\.HEAD from .* \(stopped by SIGTERM\); run it again once git answers/);
    assert.equal((await kit.run(['commits', 'check'])).code, EXIT.usage);
  });
});

describe('runCli: help, version and usage errors', () => {
  it('prints the usage for help, and exits 64 with no command', async () => {
    const kit = new CliHarness();
    const help = await kit.run(['--help']);
    assert.equal(help.code, EXIT.ok);
    assert.match(help.stdout.join('\n'), /^teamrig <command>/);
    assert.equal((await kit.run([])).code, EXIT.usage);
  });

  it('writes every environment variable it names as $NAME, as the rest of teamrig does', async () => {
    const help = (await new CliHarness().run(['--help'])).stdout.join('\n');
    for (const name of [ENV.home, ENV.team, ENV.session, 'CLAUDE_PROJECT_DIR']) assert.ok(help.includes(`$${name}`), `the help names $${name}`);
    for (const name of [...Object.values(ENV), 'CLAUDE_PROJECT_DIR']) {
      assert.doesNotMatch(help, new RegExp(`(^|[^$])\\b${name}\\b`), `every ${name} in the help has its $`);
    }
  });

  it('prints the version', async () => {
    assert.deepEqual((await new CliHarness().run(['--version'])).stdout, [`teamrig ${KIT_VERSION}`]);
  });

  it("exits 64 with the reason and only the command's usage on a line it cannot read", async () => {
    const kit = new CliHarness();
    const result = await kit.run(['add', '--titel', 'x', '--session', 'alpha']);
    assert.equal(result.code, EXIT.usage);
    assert.deepEqual(result.stderr, [`add takes no --titel\n\n${COMMAND_HELP.forCommand('add')}`]);
    assert.match(result.stderr.join('\n'), /^add takes no --titel\n\nteamrig <command>.*\n {2}add --title /);

    const done = await kit.run(['set', 'T1', 'done', '--session', 'alpha']);
    const head = USAGE.split('\n')[0] ?? '';
    const setLines = [
      '  set <id> --status open|in-progress|verifying|waiting|done|dropped [--note "<what/why>"] [--evidence <proof>]',
      '      [--skill <name>|none] [--followups T<id>,...|none] [--waits decision:<who>,approval:<who>,task:T<id>,time:<date>|none]',
      '      [--question ".." --options "<a> | <b>" --recommend ".." --default ".." --why-ask ".." --gate ".." --affects ".." --commit <sha>]',
      '      [--proof "<what proves it>"] [--watch "<what a sighting shows>"] [--met "<what shows it>"] [--due <date>]',
      '      [--ask <session> --text "<the work>"] [--one-commit] [--run <path>] [--security] [--drop-approval]',
      '      [--cause ".." --how ".." --prevent ".." --harden ".." --missed-test ".." --missed-monitor ".." --missed-log ".."]',
      '      verifying needs --proof: what will prove the shipped change works; --due sets the date to verify by',
      '      --watch (with done only, and evidence given or kept): a change tests or a dry run proved, whose live',
      '      proof is a sighting to come; verify lists it until you set it done again without --watch, or reopen it',
      "      a start that a verifying task it needs holds goes through with --met: what shows that task's proof",
      '      exists; its owner gets an inbox line to set it done or reopen it',
      '      the WIP rule (priorities.startHold) holds a start of work outside the Roadmap and Maintenance classes while its',
      '      owner holds Roadmap work that can move, or once its class has spent its share (priorities.allocation):',
      "      while its owner holds work under its class's share that can move (priorities.allocationPolicy",
      '      work-conserving), or until the week resets (fixed); and any start past priorities.startHold.maxInProgress tasks',
      '      in progress;',
      '      the share holds no task another session waits on, and nothing holds a reopen of a verifying or done',
      '      task; --one-commit starts a one-commit fix all the same, and show keeps the mark on its status line',
      '      verifying and done need --followups: the tasks the work leaves (a finding, a next step), or none',
      '      (register.requireFollowupsOn); show lists them',
      "      waiting needs --waits: the lead's or the owner's decision or approval, a task to finish first",
      '      (only once started) or a time; check flags it READY once its tasks finished and its time passed',
      "      --ask (with waiting only): adds the work as that session's task and waits on it; --due is then the",
      "      asked task's due date",
      '      a task your leader approved keeps the approval only to verifying, done or dropped, or waiting on it',
      "      again, alone or behind a task, a time or another person's step, with a note naming no new head; any",
      '      other set is refused, since a merge on it would be: record progress with update --note, or give the',
      '      approval up for a new ask with --drop-approval',
      '      verifying needs --waits for when its proof runs: a time, or a task in progress or verifying, or an open one of your own (the',
      "      owner's approval may stand beside one); set verifying again without --waits keeps them, --waits none clears them",
      "      a wait on the owner's decision or approval needs a card the owner decides from alone",
      '      (register.requireDecisionCard): --question "<what is decided>" --options "<a, its numbers> | <b>"',
      '      --recommend "<which, and why>" --default "<what happens with no answer>"; each part at least 3 words',
      '      besides task ids; a later set changes one part alone',
      '      a task the owner ordered asks the owner only with --why-ask "<how the order must change, what new it',
      '      needs, or why only the owner can see the result>"; check flags it OWNER-ORDERED without one',
      "      a wait on the owner's decision names what makes it the owner's: --gate \"<an owner gate (ownerGates)",
      "      or business>\"; any other question is yours or your leader's: decide it, or wait on your leader;",
      '      check flags it UNGATED without one',
      '      a card asking the owner about a test, measure or proof (a back-test, trial, dry run, benchmark) asks',
      '      only with --affects "<the approved number it changes, the money it spends or the data it writes>":',
      '      one of approved work that does none of those goes ahead, and you tell your leader; check flags it',
      '      OWNER-PROOF without one',
      "      --commit <sha> (with a wait on the owner's approval only): the full 40-hex commit the approval covers,",
      "      lower-cased; the card prints it, and drops it once no wait is on the owner's approval",
      "      --run <path> (with a wait on the owner's decision or approval): the hand step file the owner runs,",
      '      refused unless an audit (teamrig audit) pins it at its sha256 now; the card prints its run line',
      '      a card on a gate in securityGates (permissions by default), or marked --security, reaches the owner',
      "      only with the security verdict on it (teamrig audit --verdict): set it on your leader's wait first,",
      '      then move the wait to the owner with the card unchanged; the card prints the verdict; check flags',
      '      SECURITY-UNREVIEWED an owner card naming a guard, permission, secret or the like with no verdict',
      '      a bug gives its review (register.review): --cause "<the root cause, at its source>"',
      '      --how "<the change or assumption that let it in>" --prevent "<what stops it coming back>", and',
      '      --missed-test, --missed-monitor and --missed-log "<a follow-up task that adds it, or why none can catch it>";',
      '      a critical one (--critical, or an owner in criticalOwners) --harden "<past the direct guard>" too;',
      '      each part at least 3 words besides task ids, kept across sets; tasks a missed part names join',
      '      --followups; verifying and done need every part (requireOn; mode refuse, warn or off)',
    ];
    assert.deepEqual([done.code, done.stderr], [EXIT.usage, [['unexpected "done"', '', head, ...setLines, FULL_HELP_POINTER].join('\n')]]);
    assert.equal((done.stderr[0] ?? '').length < USAGE.length / 5, true, 'a fifth of the full help at most');

    const status = await kit.run(['set', 'T1', '--status', 'in_progress', '--session', 'alpha']);
    assert.match(status.stderr[0] ?? '', /^--status "in_progress" is not open\|.*\n\nteamrig <command>.*\n {2}set <id> --status /);

    const group = await kit.run(['inbox']);
    assert.deepEqual([group.code, group.stderr], [EXIT.usage, [`inbox read|status|add\n\n${COMMAND_HELP.forCommand('inbox')}`]]);
    const unknown = await kit.run(['frob']);
    assert.match(unknown.stderr[0] ?? '', /^unknown command "frob"\n\nteamrig <command>.*\nCommands: add, set, update, refs, sweep, approve, audit, list, show, check, plan, trim, verify, stats, report, case, goal, files, result, inbox, replies, overview, exec, team, /);
  });

  it("prints one command's help for <command> --help or -h, or a group's, and exits 0", async () => {
    const kit = new CliHarness();
    const add = await kit.run(['add', '--help']);
    assert.deepEqual([add.code, add.stdout, add.stderr], [EXIT.ok, [COMMAND_HELP.forCommand('add')], []]);
    assert.match(add.stdout[0] ?? '', /\n {2}add --title .*\n(?: {6}\[.*\n)+ {6}--priority: .*\n {6}\S.*\n {6}--description: .*\n(?: {6}(?!--)\S.*\n)+ {6}--after:.*\n {6}--size: .*\n {6}\S.*\n {6}--type: .*\n(?: {6}\S.*\n)+ {2}add --team /);
    assert.match(add.stdout[0] ?? '', / \[--goals a,b\|none\]\n/, "add's usage names --goals none, which add takes (T1730)");
    assert.deepEqual((await kit.run(['set', 'T1', '-h'])).stdout, [COMMAND_HELP.forCommand('set')]);
    const inbox = await kit.run(['inbox', '--help']);
    assert.deepEqual(
      (inbox.stdout[0] ?? '')
        .split('\n')
        .filter((line) => /^ {2}\S/.test(line))
        .map((line) => line.trim().split(' ').slice(0, 2).join(' ')),
      ['inbox read', 'inbox status', 'inbox add'],
    );
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
  });

  it("open's help names --terminal print and says open takes no --session (teamrig/teamrig#1307)", async () => {
    const open = (await new CliHarness().run(['open', '--help'])).stdout.join('\n');
    assert.match(open, /it takes no --session/);
    assert.match(open, /--terminal print opens no tab\s+and prints the command to run/);
    assert.doesNotMatch(open, /with no terminal it prints the command/);
  });

  it('gives every command its own lines in the help, and states the short form limit there', () => {
    assert.deepEqual(COMMAND_HELP.undocumented(), []);
    assert.ok(USAGE.includes(`within ${SHORT_FORM_CHARS.toLocaleString('en-US')} characters`));
    assert.match(USAGE, /\nOne command's help: teamrig <command> --help\.$/);
  });

  it('names the blocker level wherever add and update take --priority (T4329)', () => {
    const lines = USAGE.split('\n').filter((line) => /^ {2}(add|update) /.test(line) && line.includes('--priority'));
    assert.equal(lines.length, 3);
    for (const line of lines) {
      assert.match(line, /--priority p<n>\|blocker/);
    }
    assert.match(USAGE, /--priority: p0 \(urgent, right now\), a level of register\.priorities, or blocker, above p0/);
  });

  it('refuses the renamed --tier on any command and a priority in the old spelling, writing nothing', async () => {
    const kit = new CliHarness();
    /** A usage error prints its reason, then the usage. */
    const reasonOf = (result: CliResult): string | undefined => result.stderr[0]?.split('\n')[0];
    for (const argv of [
      ['add', '--title', 'x', '--description', 'what and why', '--tier', '2', '--session', 'alpha'],
      ['list', '--tier', '1,2', '--session', 'alpha'],
      ['show', 'T1', '--tier', '2', '--session', 'alpha'],
    ]) {
      const result = await kit.run(argv);
      assert.equal(result.code, EXIT.usage, argv.join(' '));
      assert.equal(reasonOf(result), '--tier was renamed: use --priority', argv.join(' '));
    }
    const oldSpelling = await kit.run(['add', '--title', 'x', '--description', 'what and why', '--priority', 't2', '--session', 'alpha']);
    assert.deepEqual([oldSpelling.code, reasonOf(oldSpelling)], [EXIT.usage, 'priority "t2" is the old tier spelling: write p2']);
    const bare = await kit.run(['update', 'T1', '--priority', '3', '--session', 'alpha']);
    assert.deepEqual([bare.code, reasonOf(bare)], [EXIT.usage, 'priority "3" is not p<n>: write p3']);
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
  });

  it('refuses gh sync and gh migrate with their new group, issue, running neither, though gh is a command now', async () => {
    const kit = new CliHarness();
    for (const [argv, line] of [
      [['gh', 'sync', '--yes'], 'gh sync was renamed: use issue sync'],
      [['gh', 'migrate', 'rows.jsonl', '--yes'], 'gh migrate was renamed: use issue migrate'],
    ] as const) {
      const result = await kit.run(argv);
      assert.equal(result.code, EXIT.usage, argv.join(' '));
      assert.equal(result.stderr[0]?.split('\n')[0], line, argv.join(' '));
    }
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
  });
});

describe('runCli: a command line cmd.exe cut at a line break', () => {
  /** The line PowerShell 5.1 hands cmd.exe for the shim, of which cmd passed the CLI only the first line. */
  const ADD_LINE = 'C:\\WINDOWS\\system32\\cmd.exe /c ""C:\\kit\\bin\\teamrig.cmd" add --title "Ship it" --description "line one\nline two\nline three" --priority p2 --session alpha"';

  it('runs the arguments rebuilt from the line, every line and the flags after it kept', async () => {
    const kit = new CliHarness();
    const added = await kit.run(['add', '--title', 'Ship it', '--description', 'line one'], { cmdShimLine: ADD_LINE });
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.match(added.stdout[0] ?? '', /^ADDED T1 open, p2, owner alpha,/);
    const shown = await kit.run(['show', 'T1', '--session', 'alpha']);
    assert.match(shown.stdout.join('\n'), /description: line one\n {2}line two\n {2}line three\n/);
  });

  it('refuses a cut line it cannot read back, with the ways to run it whole, and runs nothing', async () => {
    const kit = new CliHarness();
    const result = await kit.run(['version'], { cmdShimLine: ADD_LINE });
    assert.deepEqual([result.code, result.stdout, result.stderr], [EXIT.usage, [], [cutLineMessage('/opt/teamrig/dist/cli/main.js')]]);
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
  });
});

describe('runCli: the task register', () => {
  it('adds, lists, sets and shows a task', async () => {
    const kit = new CliHarness();
    const added = await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
    assert.match(added.stdout[0] ?? '', /^ADDED T1 open, p2, owner alpha, from \S+ \| /);

    const listed = await kit.run(['list'], { env: { TEAMRIG_SESSION: 'alpha' } });
    assert.deepEqual([listed.code, listed.stdout], [EXIT.ok, ['LIST 1 task(s) (short rows; --all for every field)', 'T1 open, Improvements, score 3.33, p2, owner alpha | Ship the CLI']]);
    const full = await kit.run(['list', '--all'], { env: { TEAMRIG_SESSION: 'alpha' } });
    assert.match(full.stdout.join('\n'), /^T1 open, Improvements, score 3\.33, p2, owner alpha, from \S+ \| Ship the CLI$/);

    const set = await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'alpha']);
    assert.equal(set.code, EXIT.ok, set.stdout.join('\n'));
    assert.match(set.stdout[0] ?? '', /^SET T1 in-progress, p2, owner alpha,/);

    const shown = await kit.run(['show', 'T1', '--session', 'alpha']);
    assert.equal(shown.code, EXIT.ok);
    assert.match(shown.stdout.join('\n'), /Ship the CLI/);
  });

  it('exits 2 with REFUSED when a team rule refuses a write', async () => {
    const kit = new CliHarness();
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    const notOwner = await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'bravo']);
    assert.equal(notOwner.code, EXIT.refused);
    assert.deepEqual(notOwner.stdout, ['REFUSED only the owner (alpha) sets the status of T1']);

    const noSkill = await kit.run(['set', 'T1', '--status', 'done', '--note', 'shipped', '--evidence', 'abc123', '--session', 'alpha']);
    assert.equal(noSkill.code, EXIT.refused);
    assert.match(noSkill.stdout[0] ?? '', /^REFUSED done needs --skill/);

    const done = await kit.run(['set', 'T1', '--status', 'done', '--note', 'shipped', '--evidence', 'abc123', '--skill', 'none', '--followups', 'none', '--session', 'alpha']);
    assert.equal(done.code, EXIT.ok, done.stdout.join('\n'));
  });

  it('refuses everything without a team config', async () => {
    const result = await new CliHarness(null).run(['list', '--session', 'alpha']);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /^REFUSED no team config at /);
  });

  it('reads through a config with a problem on a permissions key but refuses to write through it', async () => {
    const kit = new CliHarness({ ...TEAM, pushGuard: { protectedBranches: 'main' } });
    const listed = await kit.run(['list', '--session', 'alpha']);
    assert.equal(listed.code, EXIT.ok);
    assert.match(listed.stderr[0] ?? '', /^WARN config: 1 problem\(s\), defaults used \(first: pushGuard.protectedBranches/);

    const added = await kit.run(['add', '--title', 'x', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    assert.equal(added.code, EXIT.refused);
    assert.match(added.stdout[0] ?? '', /^REFUSED the team config has 1 problem\(s\) on a permissions key \(first: pushGuard.protectedBranches/);
  });

  it('writes through a config whose only problem is a resource key, warning that it reads as its default (#3768)', async () => {
    const kit = new CliHarness({ ...TEAM, open: { headroom: { closeIdleMinutes: 0 } } });
    const added = await kit.run(['add', '--title', 'x', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    assert.match(added.stderr[0] ?? '', /^WARN config: 1 problem\(s\), defaults used \(first: open.headroom.closeIdleMinutes/);
  });

  it('reads a config from a newer teamrig best-effort but never writes through it', async () => {
    const kit = new CliHarness({ ...TEAM, configVersion: 99 });
    const listed = await kit.run(['list', '--session', 'alpha']);
    assert.equal(listed.code, EXIT.ok);
    assert.match(listed.stderr[0] ?? '', /config version 99, from a newer teamrig/);
    assert.equal((await kit.run(['add', '--title', 'x', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha'])).code, EXIT.refused);
  });

  it('updates a task, reading the new owner as a session', async () => {
    const kit = new CliHarness();
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    const updated = await kit.run(['update', 'T1', '--owner', 'bravo', '--note', 'bravo takes it', '--session', 'alpha']);
    assert.equal(updated.code, EXIT.ok, updated.stdout.join('\n'));
    assert.match(updated.stdout[0] ?? '', /^UPDATED T1 open, p2, owner bravo,/);
    const retitled = await kit.run(['update', 'T1', '--title', 'Ship the CLI twice', '--session', 'bravo']);
    assert.equal(retitled.code, EXIT.ok, retitled.stdout.join('\n'));
    assert.match(retitled.stdout[0] ?? '', /Ship the CLI twice/);
  });

  it('needs a description to add a task, shows it under the title, and keeps it on an update', async () => {
    const kit = new CliHarness();
    const bare = await kit.run(['add', '--title', 'Ship the CLI', '--priority', 'p2', '--session', 'alpha']);
    assert.deepEqual([bare.code, bare.stdout], [EXIT.refused, ['REFUSED add needs --description "<what and why, in plain words>"']]);
    assert.equal(kit.files.get(EVENTS_PATH), undefined);
    const added = await kit.run(['add', '--title', 'Ship the CLI', '--description', 'Users wait on it.\nShip it with docs.', '--ref', 'inbox:3', '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    const shown = await kit.run(['show', 'T1', '--session', 'alpha']);
    assert.deepEqual(shown.stdout.join('\n').split('\n').slice(1, 4), ['description: Users wait on it.', '  Ship it with docs.', 'ref: inbox:3']);
    const cleared = await kit.run(['update', 'T1', '--description', 'none', '--session', 'alpha']);
    assert.deepEqual([cleared.code, cleared.stdout], [EXIT.refused, ['REFUSED T1 keeps a description while register.requireDescription is on: give a new one instead of none']]);
    const changed = await kit.run(['update', 'T1', '--description', 'Users wait on it.', '--session', 'alpha']);
    assert.equal(changed.code, EXIT.ok, changed.stdout.join('\n'));
    const history = await kit.run(['show', 'T1', '--session', 'alpha']);
    assert.match(history.stdout.join('\n').split('\n').at(-1) ?? '', / alpha update description="Users wait on it\."$/);
  });

  it('adds a task with no description when the team turns the demand off, and clears one', async () => {
    const kit = new CliHarness({ ...TEAM, register: { requireDescription: false } });
    const added = await kit.run(['add', '--title', 'Ship the CLI', '--description', 'Why.', '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    const cleared = await kit.run(['update', 'T1', '--description', 'none', '--session', 'alpha']);
    assert.equal(cleared.code, EXIT.ok, cleared.stdout.join('\n'));
    assert.ok(!(await kit.run(['show', 'T1', '--session', 'alpha'])).stdout.join('\n').includes('description:'));
    assert.equal((await kit.run(['add', '--title', 'Plan the week', '--priority', 'p2', '--session', 'alpha'])).code, EXIT.ok);
  });

  it('refuses to show a task it does not hold', async () => {
    const result = await new CliHarness().run(['show', 'T9', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, ['REFUSED no task T9']]);
  });

  it('names damaged lines on stderr and still reads the rest', async () => {
    const kit = new CliHarness();
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    await kit.files.append(EVENTS_PATH, '{ torn\n');
    const listed = await kit.run(['list', '--session', 'alpha']);
    assert.equal(listed.code, EXIT.ok);
    assert.match(listed.stdout.join('\n'), /^T1 open, Improvements, score 3\.33, p2, owner alpha \| Ship the CLI$/m);
    assert.deepEqual(listed.stderr, [`WARN ${EVENTS_PATH}: 1 unreadable line(s), 0 line(s) from a newer teamrig, 0 event(s) naming no task`]);
  });

  it('reports a disk error it cannot handle as FAILED and exits 1', async () => {
    const kit = new CliHarness();
    const files = new FaultyFiles(kit.files).fail('read', EVENTS_PATH, systemError('EACCES'));
    const result = await kit.run(['list', '--session', 'alpha'], { files });
    assert.deepEqual([result.code, result.stdout, result.stderr], [EXIT.failed, [], ['FAILED EACCES: simulated']]);
  });

  describe('a write a declared sandbox refused (T6110)', () => {
    const ADD = ['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha'];
    const restricted = (restriction: JsonRecord): JsonRecord => ({ ...TEAM, open: { restriction } });
    const failedAdd = async (config: JsonRecord, code: string): Promise<string> => {
      const kit = new CliHarness(config);
      const files = new FaultyFiles(kit.files).fail('append', EVENTS_PATH, systemError(code));
      const result = await kit.run(ADD, { files });
      assert.equal(result.code, EXIT.failed);
      return result.stderr.join('\n');
    };

    it("names the session's sandbox and the setup line that grants the team folder", async () => {
      const told = await failedAdd(restricted({ sessions: { alpha: { sandbox: 'read-only' } } }), 'EPERM');
      assert.match(told, /^FAILED EPERM: simulated; alpha runs under the read-only sandbox open\.restriction sets, which refuses a write outside the workspace: run teamrig setup hooks --host \S+ so the host grants the team folder, then start a new session$/);
    });

    it("names the team's workspace-write sandbox on EACCES too", async () => {
      assert.match(await failedAdd(restricted({ sandbox: 'workspace-write' }), 'EACCES'), /; alpha runs under the workspace-write sandbox/);
    });

    it('adds nothing for a session with no sandbox declared, one under none, or another error', async () => {
      assert.equal(await failedAdd(TEAM, 'EPERM'), 'FAILED EPERM: simulated');
      assert.equal(await failedAdd(restricted({ sandbox: 'none' }), 'EPERM'), 'FAILED EPERM: simulated');
      assert.equal(await failedAdd(restricted({ sandbox: 'read-only' }), 'ENOSPC'), 'FAILED ENOSPC: simulated');
    });
  });

  it('checks the week plan and the skills, and skips the week checks before any plan', async () => {
    const kit = new CliHarness(OVERSEEN_TEAM);
    await kit.holdSetUpMachine();
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p2', '--due', '2030-01-10', '--class', 'Improvements', '--session', 'alpha']);
    // Owned by a session on the team, so its flag stays under SKILLS; an ownerless skill's go to the lead (context-check.test.ts).
    await kit.files.write(join(SKILLS_DIR, 'alpha-demo', 'SKILL.md'), '---\nname: alpha-demo\ndescription: A demo skill never verified.\n---\nOwner: alpha\n');

    const bare = await kit.run(['check', '--session', 'alpha', '--all']);
    assert.equal(bare.code, EXIT.ok);
    assert.equal(bare.stdout[0], 'CHECK 0 flag(s), no week plan tagged yet, so the week checks are skipped');

    const weekly = await kit.run(['check', '--week', '2030-01-07', '--session', 'alpha', '--all']);
    assert.equal(weekly.code, EXIT.ok);
    assert.equal(weekly.stdout[0], 'CHECK 1 flag(s), week 2030-01-07');
    assert.match(weekly.stdout[1] ?? '', /^DUE-UNPLANNED \(due inside week 2030-01-07, not in its plan\) T1 open, Improvements, score 16\.67, p2, owner alpha, due 01-10, from alpha \| Ship the CLI$/);
    const skills = weekly.stdout.findIndex((line) => line.startsWith('SKILLS '));
    assert.match(weekly.stdout[skills] ?? '', /^SKILLS [1-9]\d* flag\(s\) in /);
    assert.match(weekly.stdout[skills + 1] ?? '', /^SKILL \S+ \(.*\) alpha alpha-demo$/);

    const short = await kit.run(['check', '--week', '2030-01-07', '--session', 'alpha']);
    assert.equal(short.code, EXIT.ok);
    assert.deepEqual(short.stdout.slice(0, 3), [
      'CHECK 1 flag(s), week 2030-01-07 (short form; --all for every flag in full)',
      'DUE-UNPLANNED 1 (due inside week 2030-01-07, not in its plan)',
      '  T1 open, Improvements, score 16.67, p2, owner alpha, due 01-10 | Ship the CLI',
    ]);
    // alpha holds the security reviewer's role and never ran the stack check, so its duty prints before the skills.
    assert.deepEqual(short.stdout.slice(3, 5), [
      'DUTIES 1 flag(s)',
      "  DUTY STACK-CHECK-DUE (no run recorded yet) alpha: run the security skill's Monthly stack check, then record it (teamrig stack-check --done --findings <T<id>,...|none>)",
    ]);
    assert.match(short.stdout[5] ?? '', /^SKILLS [1-9]\d* flag\(s\) in /);
    assert.match(short.stdout[6] ?? '', /^ {2}SKILL \S+ \(.*\) alpha alpha-demo$/);
    const empty = new CliHarness(OVERSEEN_TEAM);
    await empty.holdSetUpMachine();
    const nothing = await empty.run(['check', '--session', 'alpha']);
    // No task flag, but the never-run stack check's duty still asks for --all.
    assert.deepEqual(nothing.stdout.slice(0, 2), [
      'CHECK 0 flag(s), no week plan tagged yet, so the week checks are skipped (short form; --all for every flag in full)',
      'DUTIES 1 flag(s)',
    ]);
  });

  it('flags a grant a script makes that the SKILL.md runs from outside its folder, and its imports (T1401)', async () => {
    const kit = new CliHarness();
    await kit.holdSetUpMachine();
    const skill = '---\nname: alpha-ship\ndescription: Ship a change.\n---\nOwner: alpha\nLast verified: 2030-01-05\n\nRun `node ~/tools/ship.ts`.\n';
    await kit.files.write(join(SKILLS_DIR, 'alpha-ship', 'SKILL.md'), skill);
    await kit.files.write(join(USER_HOME, 'tools', 'ship.ts'), "import { token } from './token.ts';\n");
    await kit.files.write(join(USER_HOME, 'tools', 'token.ts'), "export const token = execFileSync('gh', ['auth', 'token']);\n");
    const flagged = await kit.run(['check', '--session', 'alpha', '--all']);
    assert.ok(
      flagged.stdout.some((line) => /^SKILL GRANT \(secret-read in ~\/tools\/token\.ts, which auto mode does not see: .*\) alpha alpha-ship$/.test(line)),
      flagged.stdout.join('\n'),
    );
    await kit.files.write(join(SKILLS_DIR, 'alpha-ship', 'SKILL.md'), skill.replace('Owner: alpha\n', 'Owner: alpha\nGrants: secret-read\n'));
    const granted = await kit.run(['check', '--session', 'alpha', '--all']);
    assert.ok(!granted.stdout.some((line) => line.startsWith('SKILL GRANT')), granted.stdout.join('\n'));
  });

  it('plans the newest started week, or the one given, and refuses before any plan', async () => {
    const kit = new CliHarness();
    const none = await kit.run(['plan', '--session', 'alpha']);
    assert.deepEqual([none.code, none.stdout], [EXIT.refused, ['REFUSED no week plan tagged yet; pass --week <YYYY-MM-DD>']]);

    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--week', '2030-01-07', '--session', 'alpha']);
    const current = await kit.run(['plan', '--session', 'alpha']);
    assert.equal(current.code, EXIT.ok);
    assert.match(current.stdout.join('\n'), /2030-01-07[\s\S]*Ship the CLI/);
    const given = await kit.run(['plan', '--week', '2030-01-07', '--session', 'alpha']);
    assert.deepEqual(given.stdout, current.stdout);
  });
});

describe('runCli: config', () => {
  it('validates a good config', async () => {
    const result = await new CliHarness(CURRENT_TEAM).run(['config', 'validate']);
    assert.deepEqual([result.code, result.stdout], [EXIT.ok, [`VALID ${CONFIG_PATH}`]]);
  });

  it('lists every problem and exits 1', async () => {
    const result = await new CliHarness({ ...CURRENT_TEAM, pushGuard: { protectedBranches: 'main' } }).run(['config', 'validate']);
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout[0] ?? '', /^INVALID .*: 1 problem\(s\)/);
    assert.match(result.stdout[1] ?? '', /^ {2}pushGuard.protectedBranches: /);
  });

  it('warns of a service role command only a newer teamrig knows and still lets writes run (#1478)', async () => {
    const kit = new CliHarness({ ...CURRENT_TEAM, serviceRoles: { github: { holders: ['alpha'], commands: ['issue close', 'issue delete'] } } });
    const result = await kit.run(['config', 'validate']);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, [
      `VALID ${CONFIG_PATH}, with 1 warning(s)`,
      '  serviceRoles.github.commands[1]: "issue delete" is no command this teamrig knows: a newer teamrig wrote it or it is misspelt, so this tab does not grant it; reload, or fix the name',
    ]);
    const added = await kit.run(['add', '--title', 'Still writes', '--description', 'what and why', '--priority', 'p2', '--session', 'alpha']);
    assert.equal(added.code, EXIT.ok);
    assert.match(added.stderr.join('\n'), /^WARN config: 1 warning\(s\) \(first: serviceRoles\.github\.commands\[1\]: /m);
  });

  it('reports a config it cannot read at all', async () => {
    const result = await new CliHarness('{ not json').run(['config', 'validate']);
    assert.equal(result.code, EXIT.failed);
    assert.equal(result.stdout[0], `INVALID ${CONFIG_PATH}`);
    assert.equal((await new CliHarness(null).run(['config', 'validate'])).code, EXIT.refused);
  });

  it('leaves a current config alone and refuses to migrate a newer one', async () => {
    const current = await new CliHarness(CURRENT_TEAM).run(['config', 'migrate']);
    assert.deepEqual([current.code, current.stdout], [EXIT.ok, [`UNCHANGED ${CONFIG_PATH} needs no migration`]]);
    const newer = await new CliHarness({ ...TEAM, configVersion: 99 }).run(['config', 'migrate']);
    assert.equal(newer.code, EXIT.refused);
    assert.match(newer.stdout[0] ?? '', /^REFUSED .*config version 99, from a newer teamrig; update teamrig instead$/);
  });

  it('notes a config from a newer teamrig and validates the fields it knows', async () => {
    const result = await new CliHarness({ ...TEAM, configVersion: 99 }).run(['config', 'validate']);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, [
      'NOTE config version 99 is from a newer teamrig: only the fields this one knows are checked',
      `VALID ${CONFIG_PATH}`,
    ]);
  });

  it('notes an older config, shows its rewrite and the release it needs, then writes it with --yes and keeps the old file', async () => {
    const [current, next] = [CONFIG_VERSION, CONFIG_VERSION + 1];
    const kit = new CliHarness(CURRENT_TEAM);
    const validated = await kit.run(['config', 'validate'], { configFormat: NEXT_FORMAT });
    assert.equal(validated.code, EXIT.ok);
    assert.deepEqual(validated.stdout, [`NOTE config version ${current} is older than ${next}, read as ${next} in memory; teamrig config migrate shows the rewrite`, `VALID ${CONFIG_PATH}`]);

    const before = kit.files.get(CONFIG_PATH);
    const preview = await kit.run(['config', 'migrate'], { configFormat: NEXT_FORMAT });
    assert.deepEqual(
      [preview.code, preview.stdout],
      [
        EXIT.ok,
        [
          `PREVIEW ${CONFIG_PATH} from version ${current} to ${next}; nothing written`,
          `  v${current}→v${next}: added a flag`,
          `NOTE every command reads it as version ${next} already; once written, a tab on a teamrig before 9.0.0 refuses every write until it restarts. Restart those tabs, then: teamrig config migrate --yes`,
        ],
      ],
    );
    assert.equal(kit.files.get(CONFIG_PATH), before);

    const migrated = await kit.run(['config', 'migrate', '--yes'], { configFormat: NEXT_FORMAT });
    assert.equal(migrated.code, EXIT.ok, migrated.stdout.join('\n'));
    assert.match(migrated.stdout[0] ?? '', new RegExp(`^MIGRATED .* from version ${current} to ${next}; the old file is at .*config\\.v${current}\\.json$`));
    assert.deepEqual(migrated.stdout.slice(1), [`  v${current}→v${next}: added a flag`]);
    assert.match(kit.files.get(CONFIG_PATH) ?? '', new RegExp(`"configVersion": ${next}`));

    const again = await kit.run(['config', 'migrate', '--yes'], { configFormat: NEXT_FORMAT });
    assert.deepEqual(again.stdout, [`UNCHANGED ${CONFIG_PATH} needs no migration`]);
  });

  it('migrates the config as it reads under the config lock, keeping a session hired meanwhile', async () => {
    const kit = new CliHarness(CURRENT_TEAM);
    const sleep = await configChangedMeanwhile(kit, hired('dave'));
    const migrated = await kit.run(['config', 'migrate', '--yes'], { configFormat: NEXT_FORMAT, sleep });
    assert.equal(migrated.code, EXIT.ok, migrated.stdout.join('\n'));
    const text = kit.files.get(CONFIG_PATH);
    const config: unknown = text === undefined ? undefined : JSON.parse(text);
    assert.ok(isRecord(config), text);
    assert.deepEqual([config['sessions'], config['configVersion']], [['lead', 'alpha', 'bravo', 'dave'], CONFIG_VERSION + 1]);
  });

  it('migrates a version-1 config: its register.tiers become register.priorities', async () => {
    const priorities = [{ id: 1, name: 'now' }, { id: 2, name: 'later' }];
    const kit = new CliHarness({ ...TEAM, configVersion: 1, register: { tiers: priorities } });
    const validated = await kit.run(['config', 'validate']);
    assert.deepEqual(
      [validated.code, validated.stdout],
      [EXIT.ok, [`NOTE config version 1 is older than ${CONFIG_VERSION}, read as ${CONFIG_VERSION} in memory; teamrig config migrate shows the rewrite`, `VALID ${CONFIG_PATH}`]],
    );

    const migrated = await kit.run(['config', 'migrate', '--yes']);
    assert.equal(migrated.code, EXIT.ok, migrated.stdout.join('\n'));
    assert.deepEqual(migrated.stdout.slice(1), ['  v1→v2: register.tiers → register.priorities']);
    const written: unknown = JSON.parse(kit.files.get(CONFIG_PATH) ?? '');
    assert.deepEqual(written, { ...TEAM, configVersion: CONFIG_VERSION, register: { priorities } });
  });

  it('migrates a version-2 config: register.requireNoteOn names waiting where it named blocked', async () => {
    const kit = new CliHarness({ ...TEAM, configVersion: 2, register: { requireNoteOn: ['blocked', 'done'] } });
    const migrated = await kit.run(['config', 'migrate', '--yes']);
    assert.equal(migrated.code, EXIT.ok, migrated.stdout.join('\n'));
    assert.deepEqual(migrated.stdout.slice(1), ['  v2→v3: register.requireNoteOn: blocked → waiting']);
    const written: unknown = JSON.parse(kit.files.get(CONFIG_PATH) ?? '');
    assert.deepEqual(written, { ...TEAM, configVersion: CONFIG_VERSION, register: { requireNoteOn: ['waiting', 'done'] } });
  });

  it('names blocked in a current config as replaced by waiting', async () => {
    const result = await new CliHarness({ ...CURRENT_TEAM, register: { requireNoteOn: ['blocked'] } }).run(['config', 'validate']);
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout.join('\n'), /register\.requireNoteOn\[0\]: expected one of .*, got "blocked" \(blocked was replaced by waiting\)/);
  });

  it('names register.tiers in a current config as renamed', async () => {
    const result = await new CliHarness({ ...CURRENT_TEAM, register: { tiers: [{ id: 1, name: 'now' }] } }).run(['config', 'validate']);
    assert.equal(result.code, EXIT.failed);
    assert.deepEqual(result.stdout.slice(1), ['  register.tiers: was renamed: use register.priorities']);
  });
});

describe('runCli: session names', () => {
  const NAMED: JsonRecord = { ...TEAM, names: { lead: 'captain' }, roles: { lead: 'lead', deliveryOwner: 'alpha' } };

  it('takes a name wherever it takes a session, and keys everything by id', async () => {
    const kit = new CliHarness(NAMED);
    const posted = await kit.run(['inbox', 'add', '--to', 'captain', '--text', 'ready', '--session', 'app-alpha']);
    assert.match(posted.stdout[0] ?? '', /^POSTED to lead; lead is reminded at its next prompt$/);
    const read = await kit.run(['inbox', 'read', '--session', 'captain']);
    assert.deepEqual(read.stdout[0], '- 2030-01-08 10:00 UTC alpha: ready');

    const added = await kit.run(['add', '--title', 'Ship the names', '--description', 'what and why', '--priority', 'p2', '--owner', 'app-bravo', '--session', 'captain']);
    assert.equal(added.code, EXIT.ok, added.stdout.join('\n'));
    const byName = await kit.run(['list', '--session', 'app-bravo', '--all']);
    assert.deepEqual(byName.stdout, (await kit.run(['list', '--session', 'bravo', '--all'])).stdout);
    assert.equal(byName.stdout.length, 1);
    const set = await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'app-bravo']);
    assert.equal(set.code, EXIT.ok, set.stdout.join('\n'));
  });

  it('refuses a name the team does not use', async () => {
    const result = await new CliHarness(NAMED).run(['inbox', 'add', '--to', 'app-lead', '--text', 'hi', '--session', 'alpha']);
    assert.deepEqual(
      [result.code, result.stdout[0]],
      [EXIT.refused, 'REFUSED app-lead is not a session on this team (sessions: lead (captain), alpha (app-alpha), bravo (app-bravo))'],
    );
  });

  it('still filters by the id of a session no longer on the team, but not by an unknown name', async () => {
    const kit = new CliHarness(NAMED);
    assert.deepEqual(await kit.run(['list', '--session', 'zulu']), { code: EXIT.ok, stdout: ['LIST 0 task(s)'], stderr: [] });
    assert.deepEqual(await kit.run(['list', '--session', 'zulu', '--all']), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.match((await kit.run(['inbox', 'status', '--session', 'zulu'])).stdout[0] ?? '', /^INBOX no inbox for zulu in /);
    const long = await kit.run(['list', '--session', 'app-a-name-longer-than-any-session-id']);
    assert.equal(long.code, EXIT.refused);
  });

  it('prints who to message, by id, name or role, or the whole roster', async () => {
    const kit = new CliHarness(NAMED);
    const names = await Promise.all(['lead', 'captain', 'deliveryOwner', 'bravo'].map((text) => kit.run(['who', text])));
    assert.deepEqual(
      names.map((result) => result.stdout),
      [['captain'], ['captain'], ['app-alpha'], ['app-bravo']],
    );
    assert.deepEqual((await kit.run(['who'])).stdout, ['lead captain (lead)', 'alpha app-alpha (deliveryOwner)', 'bravo app-bravo']);
  });

  it('refuses who for a role nobody holds or a stranger', async () => {
    const kit = new CliHarness();
    const role = await kit.run(['who', 'deliveryOwner']);
    assert.deepEqual([role.code, role.stdout[0]], [EXIT.refused, 'REFUSED no session holds the deliveryOwner role']);
    assert.equal((await kit.run(['who', 'zulu'])).code, EXIT.refused);
    assert.equal((await kit.run(['who', 'a', 'b'])).code, EXIT.usage);
  });
});

describe('runCli: inboxes', () => {
  it("shows the lines and when they wait since on the team's clock", async () => {
    const kit = new CliHarness();
    const inIsrael = { timeZone: 'Asia/Jerusalem' };
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'the build is green', '--session', 'alpha']);
    assert.match((await kit.run(['inbox', 'status'], inIsrael)).stdout.join('\n'), /^bravo 1 unread since 01-08 12:00 IST /m);
    const read = await kit.run(['inbox', 'read', '--session', 'bravo'], inIsrael);
    assert.deepEqual(read.stdout.slice(0, 1), ['- 2030-01-08 12:00 IST alpha: the build is green']);
    assert.equal(kit.files.get(teamInboxOf('app', 'bravo')),'- 2030-01-08 10:00 alpha: the build is green\n', 'the file keeps UTC');
  });

  it('posts a line, reads it once, then has nothing new', async () => {
    const kit = new CliHarness();
    const posted = await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'the build is green', '--session', 'alpha']);
    assert.equal(posted.code, EXIT.ok, posted.stdout.join('\n'));
    assert.match(posted.stdout[0] ?? '', /^POSTED to bravo; bravo is reminded at its next prompt$/);

    const status = await kit.run(['inbox', 'status']);
    assert.match(status.stdout.join('\n'), /bravo/);

    const first = await kit.run(['inbox', 'read', '--session', 'bravo']);
    assert.equal(first.code, EXIT.ok);
    assert.deepEqual(first.stdout.slice(0, 1), ['- 2030-01-08 10:00 UTC alpha: the build is green']);
    assert.match(first.stdout[1] ?? '', /^READ bravo: 1 new line, shown above; /);

    const again = await kit.run(['inbox', 'read', '--session', 'bravo']);
    assert.match(again.stdout[0] ?? '', /^READ bravo: nothing new/);
  });

  it('refuses a line to or from someone outside the team, and reading their inbox', async () => {
    const kit = new CliHarness();
    const result = await kit.run(['inbox', 'add', '--to', 'zulu', '--text', 'hi', '--session', 'alpha']);
    assert.equal(result.code, EXIT.refused);
    assert.match(result.stdout[0] ?? '', /^REFUSED zulu is not a session on this team/);
    const read = await kit.run(['inbox', 'read', '--session', 'zulu']);
    assert.deepEqual(
      [read.code, read.stdout[0]],
      [EXIT.refused, 'REFUSED zulu is not a session on this team (sessions: lead (app-lead), alpha (app-alpha), bravo (app-bravo))'],
    );
  });

  it('shows the Claude Code session that last read an inbox its new lines, once', async () => {
    const kit = new CliHarness();
    // Titled as the prompt hook titles a bound tab (T407), so the lines come as plain text.
    const stdin = JSON.stringify({ session_id: CLAUDE_SESSION, session_title: 'app-bravo' });
    await kit.run(['inbox', 'read', '--session', 'bravo'], { env: { CLAUDE_CODE_SESSION_ID: CLAUDE_SESSION } });
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin })).stdout, []);

    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'please rebase', '--session', 'alpha']);
    const reminded = await kit.run(['hook', 'inbox-reminder'], { stdin });
    assert.equal(reminded.code, EXIT.ok);
    assert.match(reminded.stdout[0] ?? '', /^INBOX bravo, new in .*bravo\.md \(each line is shown once; reading marks them read\):\n- 2030-01-08 10:00 UTC alpha: please rebase$/);
    assert.deepEqual((await kit.run(['hook', 'inbox-reminder'], { stdin })).stdout, [], 'shown once');
    assert.match((await kit.run(['inbox', 'status', '--session', 'bravo'])).stdout[0] ?? '', /^bravo 1 unread/, 'shown is not read');
  });

  it('shows a session named by $TEAMRIG_SESSION its lines before it has ever read its inbox', async () => {
    const kit = new CliHarness();
    const stdin = JSON.stringify({ session_id: CLAUDE_SESSION });
    await kit.run(['inbox', 'add', '--to', 'bravo', '--text', 'please rebase', '--session', 'alpha']);
    const unbound = await kit.run(['hook', 'inbox-reminder'], { stdin });
    assert.deepEqual(unbound.stdout.map((line) => line.slice(0, 64)), ['teamrig: this tab is not bound to a session of team app. To bind'], 'no session to show lines to');

    const titled = JSON.stringify({ session_id: CLAUDE_SESSION, session_title: 'app-bravo' });
    const reminded = await kit.run(['hook', 'inbox-reminder'], { stdin: titled, env: { TEAMRIG_SESSION: 'app-bravo' } });
    assert.match(reminded.stdout[0] ?? '', /^INBOX bravo, new in .*\n- 2030-01-08 10:00 UTC alpha: please rebase$/, 'found by its name');
    const unknown = await kit.run(['hook', 'inbox-reminder'], { stdin, env: { TEAMRIG_SESSION: 'zulu' } });
    assert.deepEqual(unknown.stdout, []);
  });

  it('keeps the reminder hook silent on bad input or without a config', async () => {
    assert.deepEqual(await new CliHarness().run(['hook', 'inbox-reminder'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
    const noConfig = await new CliHarness(null).run(['hook', 'inbox-reminder'], { stdin: JSON.stringify({ session_id: CLAUDE_SESSION }) });
    assert.deepEqual(noConfig, { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook push-guard', () => {
  it('refuses a push to a protected branch with the route, and a force-push of one (T3356)', async () => {
    const kit = new CliHarness();
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main') })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push --force origin main') })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push origin dev') })), undefined);
  });

  it('reads a relative cd by the search path of its own environment', async () => {
    const kit = new CliHarness();
    const push = (env: Record<string, string>) => kit.run(['hook', 'push-guard'], { stdin: bash('cd sub && git push origin HEAD'), env });
    assert.equal(decisionOf(await push({ CDPATH: '/srv' })), 'deny');
    assert.equal(decisionOf(await push({})), undefined);
  });

  it('takes the protected branches from the team config', async () => {
    const kit = new CliHarness({ ...TEAM, pushGuard: { protectedBranches: ['release'] } });
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main') })), undefined);
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push origin release') })), 'deny');
  });

  it('keeps the default branches when the config is missing or unreadable', async () => {
    for (const kit of [new CliHarness(null), new CliHarness('{ not json')]) {
      const result = await kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main') });
      assert.equal(result.code, EXIT.ok);
      assert.equal(decisionOf(result), 'deny');
    }
  });

  it('allows silently on input that is not a hook payload', async () => {
    assert.deepEqual(await new CliHarness().run(['hook', 'push-guard'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it('refuses a push it would ask about, saying what to do instead, when the team config turns asks off', async () => {
    const kit = new CliHarness({ ...TEAM, prompts: { hookAsks: 'refuse' } });
    for (const command of ['git push origin main', 'git push $ARGS']) {
      const result = await kit.run(['hook', 'push-guard'], { stdin: bash(command) });
      assert.equal(decisionOf(result), 'deny', command);
      assert.ok(reasonOf(result)?.endsWith(` ${ASK_REFUSED_NOTE}`), command);
    }
  });

  it("under pushToProtected lead, lets the lead push and another session only once the lead approved its waiting task (T684)", async () => {
    const kit = new CliHarness({ ...TEAM, pushGuard: { pushToProtected: 'lead' } });
    const push = (env: Record<string, string> = {}) => kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main'), env });
    // A cleared push prints only a note, no permission decision, so the normal permission flow decides.
    assert.match((await push({ TEAMRIG_SESSION: 'lead' })).stdout[0] ?? '', /^\{"systemMessage":"teamrig let this push .* the lead \(lead\) pushes unasked/);
    assert.match(reasonOf(await push()) ?? '', /needs a lead's approval, not the human's: this tab is not bound to a session of the team/);
    assert.match(reasonOf(await push({ TEAMRIG_SESSION: 'alpha' })) ?? '', /: lead has approved no waiting task of alpha's\. Ask on the register/);

    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--session', 'alpha']);
    await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:lead', '--note', 'branch t1', '--session', 'alpha']);
    assert.equal(decisionOf(await push({ TEAMRIG_SESSION: 'alpha' })), 'deny', 'asked, not yet approved');
    const approved = await kit.run(['approve', 'T1', '--note', 'tests green', '--session', 'lead']);
    assert.equal(approved.code, EXIT.ok, approved.stderr.join('\n'));
    assert.match((await push({ TEAMRIG_SESSION: 'alpha' })).stdout[0] ?? '', /^\{"systemMessage":"teamrig let this push .* lead approved T1; set its next status once pushed/);
    assert.equal(decisionOf(await push({ TEAMRIG_SESSION: 'bravo' })), 'deny', "alpha's approval is not bravo's");
  });

  it('under pushToProtected gated, clears a hand push as lead does and points an uncleared one at merge (T858)', async () => {
    const kit = new CliHarness({ ...TEAM, pushGuard: { pushToProtected: 'gated' } });
    const push = (session: string) => kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main'), env: { TEAMRIG_SESSION: session } });
    assert.match((await push('lead')).stdout[0] ?? '', /pushes unasked \[pushGuard\.pushToProtected: gated\]/);
    assert.match(reasonOf(await push('alpha')) ?? '', /: lead has approved no waiting task of alpha's\. Merge the branch with `teamrig merge` instead/);
  });

  it("under pushToProtected lead, lets a sub-lead's approval clear its member's push (T781)", async () => {
    const kit = new CliHarness({ ...TEAM, leads: { alpha: ['bravo'] }, pushGuard: { pushToProtected: 'lead' } });
    const push = () => kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main'), env: { TEAMRIG_SESSION: 'bravo' } });
    assert.match(reasonOf(await push()) ?? '', /: neither alpha nor lead has approved a waiting task of bravo's\. Ask on the register: `teamrig set <task> --status waiting --waits approval:alpha /);
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--session', 'bravo']);
    await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:alpha', '--note', 'branch t1', '--session', 'bravo']);
    assert.equal(decisionOf(await push()), 'deny', 'asked, not yet approved');
    const approved = await kit.run(['approve', 'T1', '--note', 'tests green', '--session', 'alpha']);
    assert.equal(approved.code, EXIT.ok, approved.stderr.join('\n'));
    assert.match((await push()).stdout[0] ?? '', /alpha approved T1; set its next status once pushed/);
  });

  it('refuses a commit that skips the hooks, or asks or lets it run as the team config says, refusing on a broken config', async () => {
    const commit = bash('git commit --no-verify -m fix');
    assert.equal(decisionOf(await new CliHarness().run(['hook', 'push-guard'], { stdin: commit })), 'deny');
    assert.equal(decisionOf(await new CliHarness({ ...TEAM, commitGuard: { skipHooks: 'ask' } }).run(['hook', 'push-guard'], { stdin: commit })), 'deny');
    assert.deepEqual((await new CliHarness({ ...TEAM, commitGuard: { skipHooks: 'allow' } }).run(['hook', 'push-guard'], { stdin: commit })).stdout, []);
    for (const kit of [new CliHarness(null), new CliHarness('{ not json')]) {
      assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: commit })), 'deny');
    }
  });
});

describe('runCli: hook exec-guard', () => {
  const guard = (kit: CliHarness, command: string, env: Record<string, string> = {}) => kit.run(['hook', 'exec-guard'], { stdin: bash(command), env });
  /** The plugin root the harness CLI runs from, the one its entry script sits in. */
  const PLUGIN = clientRootOf(quietWorld().self.script);
  const LAUNCHER = 'bin/teamrig';
  const BUILT = '#!/bin/sh\nexec node main.js\n';
  /** A harness whose plugin install holds a launcher with `launcher` as its text and the list its build wrote for `BUILT`. */
  const installed = async (launcher: string = BUILT): Promise<CliHarness> => {
    const kit = new CliHarness();
    await kit.files.write(join(PLUGIN, CLIENT_MANIFEST), clientManifestText(new Map([[LAUNCHER, clientFileHash(BUILT)]])));
    await kit.files.write(join(PLUGIN, LAUNCHER), launcher);
    return kit;
  };

  it('refuses every exec call while the installed client differs from its build or has no list, and lets other lines be', async () => {
    const patched = await installed('#!/bin/sh\nexec node patched.js\n');
    for (const line of ['teamrig exec status R1', 'teamrig exec approve R1 --session alpha']) {
      assert.match(reasonOf(await guard(patched, line, { TEAMRIG_SESSION: 'alpha' })) ?? '', /the teamrig client was changed after its build \(bin\/teamrig\); reinstall the teamrig plugin or ask security\./, line);
    }
    const bare = new CliHarness();
    assert.match(reasonOf(await guard(bare, 'teamrig exec run R1 --session alpha')) ?? '', /cannot be checked against its build \(dist\/integrity\.json is missing\)/);
    assert.deepEqual((await guard(bare, 'teamrig list')).stdout, []);
  });

  it("lets a bound tab review as itself and refuses it as another session, the owner or no one named (T755)", async () => {
    const kit = await installed();
    const alpha = { TEAMRIG_SESSION: 'alpha' };
    const own = await guard(kit, 'teamrig exec approve R1 --session alpha', alpha);
    assert.deepEqual(own, { code: EXIT.ok, stdout: [], stderr: [] });
    assert.match(reasonOf(await guard(kit, 'teamrig exec approve R1 --session lead', alpha)) ?? '', /names --session lead, but this tab is alpha's/);
    assert.match(reasonOf(await guard(kit, 'teamrig exec refuse R1 --session owner', alpha)) ?? '', /names the owner \(--session owner\); the owner reviews in their own terminal/);
    assert.match(reasonOf(await guard(kit, 'teamrig exec escalate R1', alpha)) ?? '', /names no --session; name this tab's own \(--session alpha\)/);
    assert.equal(decisionOf(await guard(kit, 'node /kit/dist/cli/main.js exec approve R1 --session lead', alpha)), 'deny', 'the CLI run through node');
  });

  it('refuses every review from an unbound tab and lets the other exec commands through to the normal permission flow', async () => {
    const kit = await installed();
    assert.match(reasonOf(await guard(kit, 'teamrig exec approve R1 --session alpha')) ?? '', /this tab is not bound to a session of the team, so the guard cannot tell who reviews/);
    assert.deepEqual((await guard(kit, 'teamrig exec status R1')).stdout, []);
    assert.deepEqual((await guard(kit, 'git status')).stdout, []);
  });
});

describe('runCli: hook secret-guard', () => {
  const read = (file_path: string): string => JSON.stringify({ tool_name: 'Read', tool_input: { file_path }, cwd: APP });

  it('refuses a line or a Read that would print a secret, and lets a line that keeps it off the screen run', async () => {
    const kit = new CliHarness();
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { stdin: bash('cat .env') })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { stdin: read(join(APP, '.env')) })), 'deny');
    assert.deepEqual((await kit.run(['hook', 'secret-guard'], { stdin: bash('cat .env | wc -c') })).stdout, []);
  });

  it("refuses a Read and a cat of a shipped host's login file under every host, one telling none of its folders too", async () => {
    const userHome = resolve(USER_HOME);
    const login = join(userHome, '.claude', '.credentials.json');
    for (const host of [SHIPPED_HOST, NO_PATHS_HOST, HOOKS_ONLY_HOST]) {
      const kit = new CliHarness();
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { host, userHome, stdin: read(login) })), 'deny');
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { host, userHome, stdin: bash('cat ~/.claude/.credentials.json') })), 'deny');
      assert.deepEqual((await kit.run(['hook', 'secret-guard'], { host, userHome, stdin: read(join(userHome, '.claude', 'settings.json')) })).stdout, []);
    }
  });

  it("refuses a read of Claude Code's login and prompt history in the folder CLAUDE_CONFIG_DIR names, and still at the default place", async () => {
    const kit = new CliHarness();
    const userHome = resolve(USER_HOME);
    const moved = resolve(join('/', 'cfg'));
    // The machine's own platform: the folder's path is absolute by its rules.
    const run: RunOptions = { userHome, platform: process.platform, env: { CLAUDE_CONFIG_DIR: moved } };
    for (const name of ['.credentials.json', 'history.jsonl']) {
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(moved, name)) })), 'deny', name);
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(userHome, '.claude', name)) })), 'deny', `${name} at the default place`);
    }
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: bash(`cat ${moved.replaceAll('\\', '/')}/history.jsonl`) })), 'deny');
    assert.deepEqual((await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(moved, 'settings.json')) })).stdout, []);
  });

  it("refuses a read of Claude Code's login in a folder named like its own that no variable names", async () => {
    const kit = new CliHarness();
    const userHome = resolve(USER_HOME);
    for (const folder of ['.claude-work', '.claude2']) {
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { userHome, stdin: read(join(userHome, folder, '.credentials.json')) })), 'deny', folder);
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { userHome, stdin: bash(`cat ~/${folder}/.credentials.json`) })), 'deny', `cat in ${folder}`);
    }
  });

  it('refuses a Read, a cat and a Grep that name a login file outright in any folder, and lets a search of *.json files there run (T4870)', async () => {
    const kit = new CliHarness();
    const userHome = resolve(USER_HOME);
    const grep = (tool_input: Readonly<Record<string, string>>): string => JSON.stringify({ tool_name: 'Grep', tool_input: { output_mode: 'content', ...tool_input }, cwd: APP });
    const refused = [
      read(join(APP, 'vendor', 'agent', '.credentials.json')),
      bash('cat vendor/agent/.credentials.json'),
      bash('cat */.credentials.json'),
      grep({ pattern: 'token', path: join(APP, 'vendor', 'agent', '.credentials.json') }),
      grep({ pattern: 'token', path: APP, glob: '**/.credentials.json' }),
    ];
    for (const stdin of refused) {
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { userHome, stdin })), 'deny', stdin);
    }
    const run = [bash('grep -h token vendor/agent/*.json'), grep({ pattern: 'token', path: APP, glob: '*.json' })];
    for (const stdin of run) {
      assert.deepEqual((await kit.run(['hook', 'secret-guard'], { userHome, stdin })).stdout, [], stdin);
    }
  });

  it("refuses a Read and a shell read of the serve record in the kit home TEAMRIG_HOME names, and at the default place (T7185)", async () => {
    const kit = new CliHarness();
    const userHome = resolve(USER_HOME);
    // The harness moves the kit home to KIT with TEAMRIG_HOME, so the team's config is read and a deny is the guard's.
    const run: RunOptions = { userHome, platform: process.platform };
    const record = join(KIT, 'serve.json');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(record) })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: bash(`cat ${record.replaceAll('\\', '/')}`) })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(userHome, '.teamrig', 'serve.json')) })), 'deny', 'the default place');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: bash('cat ~/.teamrig/serve.json') })), 'deny', 'cat at the default place');
    assert.deepEqual((await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(KIT, 'current.json')) })).stdout, [], 'the rest of the kit home stays readable');
  });

  it("refuses a Read and a shell read of serve's hook key, so no tool call can sign a hook answer (T7567, M1)", async () => {
    const kit = new CliHarness();
    const userHome = resolve(USER_HOME);
    const run: RunOptions = { userHome, platform: process.platform };
    const key = join(KIT, 'serve-hook.key');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(key) })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: bash(`cat ${key.replaceAll('\\', '/')}`) })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: bash('cat ~/.teamrig/serve-hook.key') })), 'deny', 'cat at the default place');
  });

  it('keeps to the default place when CLAUDE_CONFIG_DIR is blank', async () => {
    const kit = new CliHarness();
    const userHome = resolve(USER_HOME);
    const run: RunOptions = { userHome, platform: process.platform, env: { CLAUDE_CONFIG_DIR: ' ' } };
    assert.deepEqual((await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(resolve(join('/', 'cfg')), 'history.jsonl')) })).stdout, []);
    for (const name of ['.credentials.json', 'history.jsonl']) {
      assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { ...run, stdin: read(join(userHome, '.claude', name)) })), 'deny', name);
    }
  });

  it('refuses a Write whose text holds a secret, and lets one that writes a secret file run', async () => {
    const kit = new CliHarness();
    const token = ['gh', 'p_', 'a1'.repeat(18)].join('');
    const write = (file_path: string): string => JSON.stringify({ tool_name: 'Write', tool_input: { file_path, content: `send("${token}");` }, cwd: APP });
    assert.equal(decisionOf(await kit.run(['hook', 'secret-guard'], { stdin: write(join(APP, 'src', 'a.ts')) })), 'deny');
    assert.deepEqual((await kit.run(['hook', 'secret-guard'], { stdin: write(join(APP, '.env')) })).stdout, []);
    const readsOff = new CliHarness({ ...TEAM, secretGuard: { secretReads: 'allow' } });
    assert.equal(decisionOf(await readsOff.run(['hook', 'secret-guard'], { stdin: write(join(APP, 'src', 'a.ts')) })), 'deny');
    const writesOff = new CliHarness({ ...TEAM, secretGuard: { writes: 'allow' } });
    assert.deepEqual((await writesOff.run(['hook', 'secret-guard'], { stdin: write(join(APP, 'src', 'a.ts')) })).stdout, []);
  });

  it("asks or lets it run as the team config says, adds the team's own files, and refuses when the config is missing or unreadable", async () => {
    assert.equal(decisionOf(await new CliHarness({ ...TEAM, secretGuard: { secretReads: 'ask' } }).run(['hook', 'secret-guard'], { stdin: bash('cat .env') })), 'deny');
    const asksOff = new CliHarness({ ...TEAM, secretGuard: { secretReads: 'ask' }, prompts: { hookAsks: 'refuse' } });
    assert.equal(decisionOf(await asksOff.run(['hook', 'secret-guard'], { stdin: bash('cat .env') })), 'deny');
    const allows = new CliHarness({ ...TEAM, secretGuard: { secretReads: 'allow' } });
    assert.deepEqual((await allows.run(['hook', 'secret-guard'], { stdin: bash('cat .env') })).stdout, []);
    const own = new CliHarness({ ...TEAM, secretGuard: { paths: ['vault/*.json'] } });
    assert.equal(decisionOf(await own.run(['hook', 'secret-guard'], { stdin: read(join(APP, 'vault', 'db.json')) })), 'deny');
    for (const kit of [new CliHarness(null), new CliHarness('{ not json')]) {
      const result = await kit.run(['hook', 'secret-guard'], { stdin: bash('cat .env') });
      assert.equal(result.code, EXIT.ok);
      assert.equal(decisionOf(result), 'deny');
    }
  });

  it("prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    assert.deepEqual(await new CliHarness(null, null).run(['hook', 'secret-guard'], { stdin: bash('cat .env') }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'secret-guard'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook secret-redact', () => {
  const token = ['gh', 'p_', 'a1'.repeat(18)].join('');
  const ran = (stdout: string, extra: JsonRecord = {}): string =>
    JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'run it' }, tool_response: { stdout, stderr: '', interrupted: false, isImage: false }, cwd: APP, ...extra });
  /** The replaced result's stdout, which must no longer hold `secret`, and the line for the model. */
  const redactedOf = (result: CliResult, secret: string): { readonly stdout: string; readonly line: string } => {
    assert.equal(result.code, EXIT.ok);
    const parsed: unknown = JSON.parse(result.stdout[0] ?? '');
    const output = isRecord(parsed) ? parsed['hookSpecificOutput'] : undefined;
    const updated = isRecord(output) ? output['updatedToolOutput'] : undefined;
    assert.ok(isRecord(updated));
    assert.ok(!JSON.stringify(updated).includes(secret), `the result still holds ${secret}`);
    return { stdout: String(updated['stdout']), line: contextOf(result) };
  };

  it("replaces a token in a session's or a helper's result and names the lead to rotate it", async () => {
    const kit = new CliHarness();
    const own = redactedOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(`token ${token}`) }), token);
    assert.equal(own.stdout, 'token [redacted GitHub token]');
    assert.match(own.line, /\(GitHub token\).*: lead rotates it in T1\./);
    assert.equal(redactedOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(token, { agent_id: 'a1' }) }), token).stdout, '[redacted GitHub token]');
  });

  it("replaces a secret variable's value and a match of the team's own patterns, and names its security reviewer", async () => {
    const kit = new CliHarness({ ...TEAM, roles: { lead: 'lead', securityReviewer: 'bravo' }, register: { secretPatterns: ['hush-[0-9]+'] } });
    const password = ['s3', 'cret', 'Value9'].join('');
    const variable = redactedOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(`DB_PASSWORD=${password}`) }), password);
    assert.match(variable.line, /value of a secret variable.*: bravo rotates it in T1\./);
    assert.match(redactedOf(await kit.run(['hook', 'secret-redact'], { stdin: ran('code hush-4821') }), 'hush-4821').stdout, /^code \[redacted [^\]]+\]$/);
  });

  it('still redacts when the config is missing or unreadable, naming the lead in words', async () => {
    for (const kit of [new CliHarness(null), new CliHarness('{ not json')]) {
      assert.match(redactedOf(await kit.run(['hook', 'secret-redact'], { stdin: ran(token) }), token).line, /ask the lead to rotate it/);
    }
  });

  it("prints nothing for a clean result, with redaction off, outside a team's projects or for input that is not a hook payload", async () => {
    assert.deepEqual(await new CliHarness().run(['hook', 'secret-redact'], { stdin: ran('all clear') }), { code: EXIT.ok, stdout: [], stderr: [] });
    const off = new CliHarness({ ...TEAM, secretGuard: { redact: false } });
    assert.deepEqual(await off.run(['hook', 'secret-redact'], { stdin: ran(token) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness(null, null).run(['hook', 'secret-redact'], { stdin: ran(token) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'secret-redact'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook pass-record-guard', () => {
  const write = (file_path: string): string => JSON.stringify({ tool_name: 'Write', tool_input: { file_path, content: '{}' }, cwd: APP });
  const record = join(APP, '.git', 'local-ci', 'abc.json');

  it('refuses a write of a pass record and a line naming their folder, on a broken config too, and lets other calls run', async () => {
    for (const kit of [new CliHarness(), new CliHarness(null), new CliHarness('{ not json')]) {
      assert.equal(decisionOf(await kit.run(['hook', 'pass-record-guard'], { stdin: write(record) })), 'deny');
      assert.equal(decisionOf(await kit.run(['hook', 'pass-record-guard'], { stdin: bash('rm .git/local-ci/abc.json') })), 'deny');
    }
    const kit = new CliHarness();
    assert.deepEqual(await kit.run(['hook', 'pass-record-guard'], { stdin: write(join(APP, 'notes.md')) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await kit.run(['hook', 'pass-record-guard'], { stdin: bash('git push origin topic') }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("refuses a file tool writing the team's delivery queue files, on a broken config too, and lets a shell line read them", async () => {
    const parked = join(TEAM_HOME, 'state', 'deploys', 'detached', 'parked', 'a.json');
    for (const kit of [new CliHarness(), new CliHarness('{ not json')]) {
      assert.equal(decisionOf(await kit.run(['hook', 'pass-record-guard'], { stdin: write(parked) })), 'deny');
    }
    const kit = new CliHarness();
    assert.deepEqual(await kit.run(['hook', 'pass-record-guard'], { stdin: write(join(TEAM_HOME, 'state', 'deploys', 'ledger.md')) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await kit.run(['hook', 'pass-record-guard'], { stdin: bash(`tail ${parked}`) }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("refuses a file tool writing any team's chat folder, on a broken config too (#2806)", async () => {
    for (const kit of [new CliHarness(), new CliHarness('{ not json')]) {
      await kit.files.write(join(KIT, 'teams', 'web', 'config.json'), JSON.stringify(TEAM));
      for (const team of ['app', 'web']) {
        const result = await kit.run(['hook', 'pass-record-guard'], { stdin: write(join(KIT, 'teams', team, 'state', 'chat', 'outbox.json')) });
        assert.equal(decisionOf(result), 'deny', team);
        assert.match(reasonOf(result) ?? '', /teamrig chat guard/, team);
      }
    }
  });

  it("refuses a file tool writing the tab's own team's state files while another team cannot be opened (#2806)", async () => {
    const kit = new CliHarness();
    const web = join(KIT, 'teams', 'web', 'config.json');
    await kit.files.write(web, JSON.stringify(TEAM));
    kit.files.denyRead(web);
    for (const path of [join('deploys', 'detached', 'parked', 'a.json'), join('chat', 'outbox.json')]) {
      assert.equal(decisionOf(await kit.run(['hook', 'pass-record-guard'], { stdin: write(join(TEAM_HOME, 'state', path)) })), 'deny', path);
    }
  });

  it("refuses a file tool writing any team's owner proof files, on a broken config too, and lets a project's file of the name be written (T7863)", async () => {
    // The paths are joined on this host, so the guard reads them as this host's.
    const run: RunOptions = { platform: process.platform };
    for (const kit of [new CliHarness(), new CliHarness('{ not json')]) {
      await kit.files.write(join(KIT, 'teams', 'web', 'config.json'), JSON.stringify(TEAM));
      for (const team of ['app', 'web']) {
        for (const file of ['owner-acts.jsonl', 'owner-proof-nonces.json', 'owner-proof-enrolment.json']) {
          const result = await kit.run(['hook', 'pass-record-guard'], { ...run, stdin: write(join(KIT, 'teams', team, 'state', file)) });
          assert.equal(decisionOf(result), 'deny', `${team} ${file}`);
          assert.match(reasonOf(result) ?? '', /teamrig owner proof guard/, `${team} ${file}`);
        }
      }
    }
    assert.deepEqual(await new CliHarness().run(['hook', 'pass-record-guard'], { ...run, stdin: write(join(APP, 'owner-acts.jsonl')) }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("refuses a file tool writing the tab's own team's owner proof files while another team cannot be opened (T7863)", async () => {
    const kit = new CliHarness();
    const web = join(KIT, 'teams', 'web', 'config.json');
    await kit.files.write(web, JSON.stringify(TEAM));
    kit.files.denyRead(web);
    const result = await kit.run(['hook', 'pass-record-guard'], { platform: process.platform, stdin: write(join(TEAM_HOME, 'state', 'owner-acts.jsonl')) });
    assert.equal(decisionOf(result), 'deny');
    assert.match(reasonOf(result) ?? '', /teamrig owner proof guard/);
  });

  it("refuses a file tool writing another session's handover, any owner turns or another team's, and lets the tab write its own (T6385)", async () => {
    // The paths are joined on this host, so the guard reads them as this host's.
    const run: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' }, platform: process.platform };
    const handover = (team: string, name: string): string => join(KIT, 'teams', team, 'handover', name);
    const kit = new CliHarness();
    await kit.files.write(join(KIT, 'teams', 'web', 'config.json'), JSON.stringify(TEAM));
    const refused = [
      handover('app', join('bravo', 'bravo.md')),
      handover('app', 'alpha.owner.md'),
      handover('app', 'alpha.md'),
      handover('web', join('alpha', 'alpha.md')),
    ];
    for (const path of refused) {
      const result = await kit.run(['hook', 'pass-record-guard'], { ...run, stdin: write(path) });
      assert.equal(decisionOf(result), 'deny', path);
      assert.match(reasonOf(result) ?? '', /teamrig handover guard/, path);
    }
    assert.deepEqual(await kit.run(['hook', 'pass-record-guard'], { ...run, stdin: write(handover('app', join('alpha', 'alpha.md'))) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await kit.run(['hook', 'pass-record-guard'], { ...run, stdin: bash(`cat ${handover('app', join('bravo', 'bravo.md'))}`) }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it('on a broken config, refuses a tab it cannot bind every handover write, the owner turns and its own <id>/<id>.md (T6385, T6680)', async () => {
    const kit = new CliHarness('{ not json');
    const run: RunOptions = { env: { TEAMRIG_SESSION: 'alpha' }, platform: process.platform };
    const owner = await kit.run(['hook', 'pass-record-guard'], { ...run, stdin: write(join(TEAM_HOME, 'handover', 'alpha.owner.md')) });
    assert.equal(decisionOf(owner), 'deny');
    assert.match(reasonOf(owner) ?? '', /teamrig handover guard/);
    const own = await kit.run(['hook', 'pass-record-guard'], { ...run, stdin: write(join(TEAM_HOME, 'handover', 'alpha', 'alpha.md')) });
    assert.equal(decisionOf(own), 'deny');
    assert.match(reasonOf(own) ?? '', /teamrig handover guard: .*from a tab bound to no team session/);
  });

  it("prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    assert.deepEqual(await new CliHarness(null, null).run(['hook', 'pass-record-guard'], { stdin: write(record) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'pass-record-guard'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook install-guard', () => {
  const write = (file_path: string): string => JSON.stringify({ tool_name: 'Write', tool_input: { file_path, content: '{}' }, cwd: APP });
  const codex: HostSource = (given) => ({ ...SHIPPED_HOST(given), userHooks: codexUserHooks(given.env, given.platform), pluginSkills: codexPluginSkills(given.env, given.platform) });
  const userHome = resolve(USER_HOME);
  const run: RunOptions = { userHome, platform: process.platform, shippedHosts: { codex: shippedHost(codex) } };

  it("refuses a write of the kit's install and of a shipped host's hook files, on a broken config too", async () => {
    for (const kit of [new CliHarness(), new CliHarness(null), new CliHarness('{ not json')]) {
      assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(KIT, 'current.json')) })), 'deny');
      assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(KIT, 'versions', '1.0.0', 'bin', 'teamrig.cmd')) })), 'deny');
      assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(userHome, '.codex', 'hooks.json')) })), 'deny');
      assert.equal(decisionOf(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(userHome, '.codex', 'config.toml')) })), 'deny');
    }
  });

  it('keeps the install and the hook files refused on a config that names plugin folders and does not load, alone and in the set (#3037)', async () => {
    const kit = new CliHarness('{ "pluginDirs": ["~/plugins/kit"], not json');
    for (const command of [['hook', 'install-guard'], ['hook', 'guards', 'install-guard']]) {
      for (const path of [join(KIT, 'current.json'), join(userHome, '.codex', 'hooks.json')]) {
        const result = await kit.run(command, { ...run, stdin: write(path) });
        assert.equal(decisionOf(result), 'deny', `${command.join(' ')}: ${path}`);
        assert.match(reasonOf(result) ?? '', /^teamrig install guard: this Write writes /);
        assert.deepEqual(result.stderr, []);
      }
      // No config, so no plugin folder to guard: the call goes on, with no error.
      assert.deepEqual(await kit.run(command, { ...run, stdin: write(join(userHome, 'plugins', 'kit', 'hooks.json')) }), { code: EXIT.ok, stdout: [], stderr: [] });
    }
  });

  it("refuses a session's write of a team's import record, by a file tool or a shell line (T5950)", async () => {
    const kit = new CliHarness();
    const record = join(KIT, 'teams', 'app', 'state', 'imported.json');
    const edit = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: record, old_string: '{', new_string: '{"files":[]' }, cwd: APP });
    const powershell = JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: `Set-Content -Path '${record}' -Value '{}'` }, cwd: APP });
    const writes = [write(record), edit, powershell, bash(`echo {} > ${record.replaceAll('\\', '/')}`)];
    if (process.platform === 'win32') {
      // NTFS folds case, so another spelling names the same record.
      writes.push(write(join(KIT, 'teams', 'app', 'STATE', 'IMPORTED.JSON')));
    }
    for (const stdin of writes) {
      const result = await kit.run(['hook', 'install-guard'], { ...run, stdin });
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /team app's import record/, stdin);
    }
    const read = JSON.stringify({ tool_name: 'Read', tool_input: { file_path: record }, cwd: APP });
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: read }), { code: EXIT.ok, stdout: [], stderr: [] }, 'a read of the record runs');
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(KIT, 'teams', 'app', 'state', 'notes.json')) }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("refuses a session's write in a team import's staging folder, by a file tool or a shell line (T6023 C1, N3)", async () => {
    const kit = new CliHarness();
    const staged = join(KIT, 'import-staging', 'run', 'app', 'config.json');
    const edit = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: staged, old_string: '{', new_string: '{"team":{}' }, cwd: APP });
    const powershell = JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: `Set-Content -Path '${staged}' -Value '{}'` }, cwd: APP });
    const writes = [write(staged), edit, powershell, bash(`echo {} > ${staged.replaceAll('\\', '/')}`)];
    if (process.platform === 'win32') {
      // NTFS folds case, so another spelling names the same staging folder.
      writes.push(write(join(KIT, 'IMPORT-STAGING', 'run', 'app', 'config.json')));
    }
    for (const stdin of writes) {
      const result = await kit.run(['hook', 'install-guard'], { ...run, stdin });
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /teamrig team import's staging folder/, stdin);
    }
  });

  it("refuses a session's write of the overlay's packages, by a file tool or a shell line (T6118 D6)", async () => {
    const kit = new CliHarness();
    const loaded = join(KIT, 'overlay', 'lock-0123', 'node_modules', 'node-pty', 'package.json');
    for (const stdin of [write(loaded), bash(`echo {} > ${loaded.replaceAll('\\', '/')}`), bash(`rm -rf ${join(KIT, 'overlay').replaceAll('\\', '/')}`)]) {
      const result = await kit.run(['hook', 'install-guard'], { ...run, stdin });
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /the task view overlay's packages .+ `teamrig overlay install --yes` writes it/, stdin);
    }
    const read = JSON.stringify({ tool_name: 'Read', tool_input: { file_path: loaded }, cwd: APP });
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: read }), { code: EXIT.ok, stdout: [], stderr: [] }, 'a read of the overlay runs');
  });

  it("refuses a session's write of teamrig's skills in a host's own skills folder, and leaves the person's skills beside them open (T5632)", async () => {
    const kit = new CliHarness();
    const copied = join(userHome, '.codex', 'skills', 'teamrig', 'teamrig-guide', 'SKILL.md');
    for (const stdin of [write(copied), bash(`rm -rf ${join(userHome, '.codex', 'skills', 'teamrig').replaceAll('\\', '/')}`)]) {
      const result = await kit.run(['hook', 'install-guard'], { ...run, stdin });
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /teamrig's skills for codex .+ `teamrig setup skills` writes them/, stdin);
    }
    const read = JSON.stringify({ tool_name: 'Read', tool_input: { file_path: copied }, cwd: APP });
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: read }), { code: EXIT.ok, stdout: [], stderr: [] }, 'a read of the skill runs');
    const own = join(userHome, '.codex', 'skills', 'mine', 'SKILL.md');
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(own) }), { code: EXIT.ok, stdout: [], stderr: [] }, "the person's own skill stays open");
  });

  it("refuses a session's write of teamrig's release clones, the install script's and kit update's (T5714)", async () => {
    const kit = new CliHarness();
    const launcher = join(KIT, 'install', 'teamrig', 'plugins', 'teamrig', 'bin', 'teamrig.cmd');
    const staged = join(KIT, 'install', 'kit-update-4242', 'plugins', 'teamrig', 'dist', 'cli', 'main.js');
    const edit = JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: launcher, old_string: 'node', new_string: 'other' }, cwd: APP });
    const powershell = JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: `Set-Content -Path '${staged}' -Value ''` }, cwd: APP });
    const writes = [write(launcher), write(staged), edit, powershell, bash(`echo x > ${launcher.replaceAll('\\', '/')}`), bash(`rm -rf ${join(KIT, 'install').replaceAll('\\', '/')}`)];
    for (const stdin of writes) {
      const result = await kit.run(['hook', 'install-guard'], { ...run, stdin });
      assert.equal(decisionOf(result), 'deny', stdin);
      assert.match(reasonOf(result) ?? '', /teamrig's release clones .+ `node install-teamrig\.ts` in your own terminal, or `teamrig kit update --yes`, writes it/, stdin);
    }
    const read = JSON.stringify({ tool_name: 'Read', tool_input: { file_path: launcher }, cwd: APP });
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: read }), { code: EXIT.ok, stdout: [], stderr: [] }, 'a read of a clone runs');
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(KIT, 'installed-notes.md')) }), { code: EXIT.ok, stdout: [], stderr: [] }, 'a name that only starts so runs');
  });

  it("lets a team's own files in the kit home and a plain file run", async () => {
    const kit = new CliHarness();
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(KIT, 'teams', 'app', 'notes.md')) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(APP, 'notes.md')) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await kit.run(['hook', 'install-guard'], { ...run, stdin: write(join(userHome, '.codex', 'sessions', 'log.jsonl')) }), { code: EXIT.ok, stdout: [], stderr: [] });
  });

  it("prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    assert.deepEqual(await new CliHarness(null, null).run(['hook', 'install-guard'], { ...run, stdin: write(join(KIT, 'current.json')) }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'install-guard'], { ...run, stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook service-role-guard', () => {
  const edit = (old_string: string, new_string: string): string => JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: CONFIG_PATH, old_string, new_string }, cwd: APP });

  it('refuses a roles grant or revoke with asks on or off (T3356), and an edit adding serviceRoles, on a broken config too', async () => {
    assert.equal(decisionOf(await new CliHarness().run(['hook', 'service-role-guard'], { stdin: bash('teamrig roles grant github --holder alpha --yes') })), 'deny');
    const off = new CliHarness({ ...TEAM, prompts: { hookAsks: 'refuse' } });
    assert.equal(decisionOf(await off.run(['hook', 'service-role-guard'], { stdin: bash('teamrig roles revoke github --yes') })), 'deny');
    const kit = new CliHarness();
    const text = kit.files.get(CONFIG_PATH) ?? '';
    const added = edit(text.slice(0, 1), `{"serviceRoles": {"github": {"holders": ["alpha"], "commands": ["issue close"]}},`);
    assert.equal(decisionOf(await kit.run(['hook', 'service-role-guard'], { stdin: added })), 'deny');
    const broken = new CliHarness('{ not json');
    assert.equal(decisionOf(await broken.run(['hook', 'service-role-guard'], { stdin: edit('{ not json', '{"serviceRoles": {}}') })), 'deny');
  });

  it("lets other calls run, and prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    const kit = new CliHarness();
    assert.deepEqual(await kit.run(['hook', 'service-role-guard'], { stdin: bash('teamrig roles list') }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness(null, null).run(['hook', 'service-role-guard'], { stdin: bash('teamrig roles grant github --holder alpha') }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'service-role-guard'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook db-write-guard', () => {
  const remove = bash('psql -c "DELETE FROM orders"');

  it('refuses a hand-run database write with the route and lets a read run (T3356)', async () => {
    const kit = new CliHarness();
    assert.equal(decisionOf(await kit.run(['hook', 'db-write-guard'], { stdin: remove })), 'deny');
    assert.match(reasonOf(await kit.run(['hook', 'db-write-guard'], { stdin: remove })) ?? '', /psql runs DELETE/);
    assert.deepEqual((await kit.run(['hook', 'db-write-guard'], { stdin: bash('psql -c "SELECT 1"') })).stdout, []);
  });

  it('refuses or lets it run as the team config says, refuses an ask when asks are off, and asks on a broken config', async () => {
    assert.equal(decisionOf(await new CliHarness({ ...TEAM, dbWriteGuard: { writes: 'deny' } }).run(['hook', 'db-write-guard'], { stdin: remove })), 'deny');
    assert.deepEqual((await new CliHarness({ ...TEAM, dbWriteGuard: { writes: 'allow' } }).run(['hook', 'db-write-guard'], { stdin: remove })).stdout, []);
    const asksOff = await new CliHarness({ ...TEAM, prompts: { hookAsks: 'refuse' } }).run(['hook', 'db-write-guard'], { stdin: remove });
    assert.equal(decisionOf(asksOff), 'deny');
    assert.ok(reasonOf(asksOff)?.endsWith(` ${ASK_REFUSED_NOTE}`));
    const entrypoints = new CliHarness({ ...TEAM, dbWriteGuard: { entrypoints: [{ path: 'scripts/backfill.ts', applyFlags: ['--apply'] }] } });
    assert.equal(decisionOf(await entrypoints.run(['hook', 'db-write-guard'], { stdin: bash('node scripts/backfill.ts --apply') })), 'deny');
    for (const kit of [new CliHarness(null), new CliHarness('{ not json')]) {
      assert.equal(decisionOf(await kit.run(['hook', 'db-write-guard'], { stdin: remove })), 'deny');
    }
  });

  it("prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    assert.deepEqual(await new CliHarness(null, null).run(['hook', 'db-write-guard'], { stdin: remove }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'db-write-guard'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook package-guard', () => {
  it('refuses an npx of a tool not installed and lets one in node_modules/.bin run', async () => {
    const kit = new CliHarness();
    assert.equal(decisionOf(await kit.run(['hook', 'package-guard'], { stdin: bash('npx eslint .') })), 'deny');
    await kit.files.write(join(APP, 'node_modules', '.bin', 'eslint.cmd'), '');
    assert.deepEqual((await kit.run(['hook', 'package-guard'], { stdin: bash('npx eslint .') })).stdout, []);
  });

  it('asks or lets it run as the team config says, and refuses when the config or the pointer is missing, unreadable or cannot be opened', async () => {
    const asks = new CliHarness({ ...TEAM, packageGuard: { adHocRunners: 'ask' } });
    assert.equal(decisionOf(await asks.run(['hook', 'package-guard'], { stdin: bash('pnpm dlx x') })), 'deny');
    const allows = new CliHarness({ ...TEAM, packageGuard: { adHocRunners: 'allow' } });
    assert.deepEqual((await allows.run(['hook', 'package-guard'], { stdin: bash('pnpm dlx x') })).stdout, []);
    const refuses = new CliHarness({ ...TEAM, packageGuard: { adHocRunners: 'ask' }, prompts: { hookAsks: 'refuse' } });
    assert.equal(decisionOf(await refuses.run(['hook', 'package-guard'], { stdin: bash('pnpm dlx x') })), 'deny');
    for (const kit of [new CliHarness(null), new CliHarness('{ not json'), new CliHarness(TEAM, '{ not json')]) {
      const result = await kit.run(['hook', 'package-guard'], { stdin: bash('pnpm dlx x') });
      assert.equal(result.code, EXIT.ok);
      assert.equal(decisionOf(result), 'deny');
    }
    const locked = new CliHarness({ ...TEAM, packageGuard: { adHocRunners: 'allow' } });
    const files = new FaultyFiles(locked.files).fail('read', CONFIG_PATH, systemError('EACCES'));
    assert.equal(decisionOf(await locked.run(['hook', 'package-guard'], { stdin: bash('pnpm dlx x'), files })), 'deny');
  });

  it('refuses an install the registry does not vouch for, under the cooldown the team set, and lets a vetted exact version through', async () => {
    const packageRegistry = new FakePackageRegistry({ lodash: { published: { '4.17.21': '2021-02-20T15:42:16Z', '4.17.22': '2030-01-07T00:00:00Z' } } });
    const kit = new CliHarness();
    assert.deepEqual((await kit.run(['hook', 'package-guard'], { stdin: bash('npm i lodash@4.17.21'), packageRegistry })).stdout, []);
    assert.match(reasonOf(await kit.run(['hook', 'package-guard'], { stdin: bash('npm i lodash@4.17.22'), packageRegistry })) ?? '', /published 1 day ago .* 14-day cooldown/);
    assert.match(reasonOf(await kit.run(['hook', 'package-guard'], { stdin: bash('npm i lodash@4.17.21') })) ?? '', /lodash@4\.17\.21: not on the registry/);
    const noCooldown = new CliHarness({ ...TEAM, packageGuard: { cooldownDays: 0 } });
    assert.deepEqual((await noCooldown.run(['hook', 'package-guard'], { stdin: bash('npm i lodash@4.17.22'), packageRegistry })).stdout, []);
  });

  it("refuses an install under a license the team's config does not allow, the built-in list standing under a broken config", async () => {
    const packageRegistry = new FakePackageRegistry({ lodash: { published: { '4.17.21': '2021-02-20T15:42:16Z' }, licenses: { '4.17.21': 'MPL-2.0' } } });
    const line = { stdin: bash('npm i lodash@4.17.21'), packageRegistry };
    for (const kit of [new CliHarness(), new CliHarness('{ not json')]) {
      assert.match(reasonOf(await kit.run(['hook', 'package-guard'], line)) ?? '', /lodash@4\.17\.21: its license, MPL-2\.0, is not an allowed one\. .*\[licenses\.allow\]/);
    }
    const allows = new CliHarness({ ...TEAM, licenses: { allow: ['MPL-2.0'] } });
    assert.deepEqual((await allows.run(['hook', 'package-guard'], line)).stdout, []);
  });

  it("prints nothing outside a team's projects or for input that is not a hook payload", async () => {
    const outside = new CliHarness(null, null);
    assert.deepEqual(await outside.run(['hook', 'package-guard'], { stdin: bash('pnpm dlx x') }), { code: EXIT.ok, stdout: [], stderr: [] });
    assert.deepEqual(await new CliHarness().run(['hook', 'package-guard'], { stdin: 'not json' }), { code: EXIT.ok, stdout: [], stderr: [] });
  });
});

describe('runCli: hook session-start', () => {
  it("loads the core rules, the session's identity and the team's rules", async () => {
    const kit = new CliHarness({ ...TEAM, names: { lead: 'captain' } });
    await kit.files.write(join(KIT, 'teams', 'app', 'rules.md'), 'Ship small.');
    const result = await kit.run(['hook', 'session-start'], { env: { TEAMRIG_SESSION: 'app-alpha' }, stdin: JSON.stringify({ cwd: APP }) });
    assert.equal(result.code, EXIT.ok);
    const text = contextOf(result);
    assert.match(text, /^# Team rules \(teamrig core\)/);
    assert.ok(text.includes('You are the `alpha` session of team `app` (name `app-alpha`). Message the lead as `captain`.'));
    assert.ok(text.endsWith("# Your team's rules\nShip small."));
  });

  it("gives a child team's session the rules of each team above it, root first, before its own", async () => {
    const kit = await treeHarness();
    for (const team of ['app', 'web', 'ui']) {
      await kit.files.write(join(teamHomeOf(team), 'rules.md'), `- ${team} rule.`);
    }
    const result = await kit.run(['hook', 'session-start'], { env: { TEAMRIG_TEAM: 'ui', TEAMRIG_SESSION: 'pixel' }, stdin: JSON.stringify({ cwd: APP }) });
    const above = (team: string) => `# Team ${team}'s rules (a team above yours; they win over a lower team's)\n- ${team} rule.`;
    assert.ok(contextOf(result).endsWith([above('app'), above('web'), "# Your team's rules\n- ui rule."].join('\n\n')));
  });

  it("shows a session whose AI CLI reads only its own files the project's file the team's other AI CLI reads, after the team's rules (T6158)", async () => {
    // A host reading only AGENTS.md in a folder, with no setting naming others, as Antigravity CLI is.
    const startHost: HostSource = (given) => {
      const shipped = SHIPPED_HOST(given);
      const { paths } = shipped;
      if (isUnsupported(paths)) throw new Error('the shipped host has a paths port');
      return {
        ...shipped,
        paths: { ...paths, folderInstructions: (folder) => [join(folder, 'AGENTS.md')] },
        userHooks: antigravityUserHooks(given.platform),
      };
    };
    const shippedHosts = { 'claude-code': shippedHost(SHIPPED_HOST), 'antigravity-cli': shippedHost(startHost) };
    const kit = new CliHarness({ ...TEAM, hosts: ['antigravity-cli', 'claude-code'] });
    await kit.files.write(join(KIT, 'teams', 'app', 'rules.md'), 'Ship small.');
    await kit.files.write(join(APP, 'CLAUDE.md'), '- Project rule.');
    await kit.files.write(join(APP, 'AGENTS.md'), '- Read by the host itself.');
    const result = await kit.run(['hook', 'session-start'], {
      env: { TEAMRIG_SESSION: 'app-alpha' },
      stdin: JSON.stringify({ cwd: APP }),
      host: startHost,
      shippedHosts,
    });
    assert.equal(result.stdout.length, 1, JSON.stringify(result));
    const text = contextOf(result);
    const project = "# Rules from this project's CLAUDE.md (the team's other AI CLIs read it; yours does not)\n- Project rule.";
    assert.ok(text.endsWith(`# Your team's rules\nShip small.\n\n${project}`), text);
    assert.doesNotMatch(text, /Read by the host itself/);
  });

  it("gives a child team's session the kept local rules of a team above it, tagged with that team", async () => {
    const kit = await treeHarness({ ruleConflicts: [KEPT_PUSH_RULE] });
    const result = await kit.run(['hook', 'session-start'], { env: { TEAMRIG_TEAM: 'ui', TEAMRIG_SESSION: 'pixel' }, stdin: JSON.stringify({ cwd: APP }) });
    assert.ok(contextOf(result).includes(`\nKept local rules [ruleConflicts]:\n${keptPushLineOf('app')}\n`), contextOf(result));
  });

  it('says why no rules load without a team config', async () => {
    const text = contextOf(await new CliHarness(null).run(['hook', 'session-start']));
    assert.equal(text, `teamrig is enabled here but team app has no config at ${CONFIG_PATH}, so no team rules are loaded. Create it with: teamrig team create app --sessions <id,id>`);
  });

  it('turns a broken pointer into one line of context', async () => {
    const text = contextOf(await new CliHarness(TEAM, '{"team": 7}').run(['hook', 'session-start']));
    assert.equal(text, `teamrig: no team, so no team rules: ${POINTER} has no "team" text; expected {"team": "<id>"}`);
  });
});

describe('runCli: hook session-start shows the human the status line (T6213)', () => {
  /** Installed as doctor-install.test.ts has it: the CLI's shim on PATH, so every install probe passes. */
  const SHIM = '/opt/teamrig/bin/teamrig';
  const INSTALLED: RunOptions = { env: { PATH: '/usr/bin:/opt/teamrig/bin' }, probe: probeOf(SHIM) };
  const ACTIVE = `teamrig ${KIT_VERSION} active · Claude Code`;

  it("opens a team session with doctor's summary: the team, the seat and all checks passing", async () => {
    const kit = new CliHarness(SET_UP_TEAM);
    // alpha has no record yet: the tab opening now counts as opened, as at its first start.
    await kit.openedOnce(['lead', 'bravo']);
    const result = await kit.run(['hook', 'session-start'], { ...INSTALLED, env: { ...INSTALLED.env, TEAMRIG_SESSION: 'app-alpha' }, stdin: JSON.stringify({ cwd: APP, source: 'startup' }) });
    assert.equal(noticeOf(result), `${ACTIVE} · team app · you are app-alpha · all checks pass`);
    const doctor = await kit.run(['doctor'], { ...INSTALLED, env: { ...INSTALLED.env, TEAMRIG_SESSION: 'app-alpha' } });
    assert.equal(doctor.stdout[0], `STATUS ${noticeOf(result) ?? ''}`);
  });

  it('names a missing install step with its fix', async () => {
    const kit = new CliHarness(SET_UP_TEAM);
    await kit.openedOnce(['lead', 'bravo']);
    const result = await kit.run(['hook', 'session-start'], { env: { PATH: '/usr/bin', TEAMRIG_SESSION: 'app-alpha' }, stdin: JSON.stringify({ cwd: APP }) });
    assert.match(noticeOf(result) ?? '', /· 1 problem\(s\): no teamrig on PATH; fix: start a new session/);
  });


  it('names a missing git once, in the status line, and keeps a requirement no install step checks as its own note', async () => {
    const kit = new CliHarness(SET_UP_TEAM);
    await kit.openedOnce(['lead', 'bravo']);
    const requirements = { problems: async () => [{ kind: 'git-missing' as const }, { kind: 'host-old' as const, host: 'Claude Code', running: '1.0.0', minimum: '2.1.139', update: 'claude update' }] };
    const start = { ...INSTALLED, env: { ...INSTALLED.env, TEAMRIG_SESSION: 'app-alpha' }, requirements };
    const opened = noticeOf(await kit.run(['hook', 'session-start'], { ...start, stdin: JSON.stringify({ cwd: APP, session_id: 'tab-1', source: 'startup' }) })) ?? '';
    assert.match(opened, /· 1 problem\(s\): no git on PATH; fix: install git/);
    assert.match(opened, /\nClaude Code 1\.0\.0 is older than teamrig needs/);
    assert.doesNotMatch(opened, /git is not installed or not on PATH/);
    // A cleared window shows no status line, so its note names the missing git again.
    const resumed = noticeOf(await kit.run(['hook', 'session-start'], { ...start, stdin: JSON.stringify({ cwd: APP, session_id: 'tab-2', source: 'clear' }) })) ?? '';
    assert.match(resumed, /git is not installed or not on PATH/);
  });
  it('shows none after a compaction, whose window already showed it', async () => {
    const result = await new CliHarness(TEAM).run(['hook', 'session-start'], { ...INSTALLED, env: { ...INSTALLED.env, TEAMRIG_SESSION: 'app-alpha' }, stdin: JSON.stringify({ cwd: APP, source: 'compact' }) });
    assert.equal(noticeOf(result), undefined);
  });

  it('tells a project with no team how to start one, with no rules for the model', async () => {
    const result = await new CliHarness(TEAM, null).run(['hook', 'session-start'], { ...INSTALLED, stdin: JSON.stringify({ cwd: APP }) });
    assert.deepEqual(result.stdout, [JSON.stringify({ systemMessage: `${ACTIVE} · no team yet: ask "Set up a team to ..." · all checks pass` })]);
  });

  it('names a broken pointer with doctor as its fix', async () => {
    const result = await new CliHarness(TEAM, '{"team": 7}').run(['hook', 'session-start'], INSTALLED);
    assert.match(noticeOf(result) ?? '', /^teamrig .* active · Claude Code · 1 problem\(s\): this project's team pointer cannot be read: .*; fix: teamrig doctor$/);
  });
});

describe('runCli: which team', () => {
  const VALID = { code: EXIT.ok, stdout: [`VALID ${CONFIG_PATH}`], stderr: [] };
  const SILENT = { code: EXIT.ok, stdout: [], stderr: [] };
  const ELSEWHERE = resolve('/', 'elsewhere');

  it('finds the team from the nearest pointer above the working folder', async () => {
    assert.deepEqual(await new CliHarness(CURRENT_TEAM).run(['config', 'validate'], { cwd: join(APP, 'src', 'core') }), VALID);
  });

  it("falls back to the session's project folder", async () => {
    const result = await new CliHarness(CURRENT_TEAM).run(['config', 'validate'], { cwd: ELSEWHERE, env: { CLAUDE_PROJECT_DIR: APP } });
    assert.deepEqual(result, VALID);
  });

  it("asks the running host for the session's project folder, and reads no variable where the host tells none", async () => {
    const kit = new CliHarness(CURRENT_TEAM);
    const told = await kit.run(['config', 'validate'], { cwd: ELSEWHERE, env: { CLAUDE_PROJECT_DIR: ELSEWHERE }, host: hostTelling({ projectDir: APP }) });
    assert.deepEqual(told, VALID);
    const untold = await kit.run(['config', 'validate'], { cwd: ELSEWHERE, env: { CLAUDE_PROJECT_DIR: APP }, host: NO_SESSION_HOST });
    assert.equal(untold.code, EXIT.refused);
    assert.match(untold.stdout[0] ?? '', /^REFUSED no team here: /);
  });

  it('works in the host --host names, and refuses an unknown one or one the team does not list (T4752)', async () => {
    const kit = new CliHarness(CURRENT_TEAM);
    // The default host tells no project folder, so only a run in the named host finds the team from APP's pointer.
    const emptyVariables = { marks: [], identity: [] };
    const shippedHosts = {
      'claude-code': { name: 'Some CLI', ports: hostTelling({ projectDir: APP }), sessionVariables: emptyVariables, repoGlobs: [] },
      other: { name: 'Some CLI', ports: SHIPPED_HOST, sessionVariables: emptyVariables, repoGlobs: [] },
    };
    const options: RunOptions = { cwd: ELSEWHERE, host: NO_SESSION_HOST, shippedHosts };
    assert.deepEqual(await kit.run(['config', 'validate', '--host', 'claude-code'], options), VALID);
    const unknown = await kit.run(['config', 'validate', '--host', 'nope'], options);
    assert.equal(unknown.code, EXIT.usage);
    assert.match(unknown.stderr.join('\n'), /--host nope names no host teamrig ships; it ships claude-code, other/);
    const unlisted = await kit.run(['list', '--host', 'other', '--team', 'app'], options);
    assert.equal(unlisted.code, EXIT.refused);
    assert.match(unlisted.stdout[0] ?? '', /^REFUSED --host other is not one of the team's hosts \(claude-code\)/);
  });

  describe('a hook line naming a host the team does not list, as a team made after the install has (T5735)', () => {
    const emptyVariables = { marks: [], identity: [] };
    const shippedHosts = {
      'claude-code': { name: 'Some CLI', ports: hostTelling({ projectDir: APP }), sessionVariables: emptyVariables, repoGlobs: [] },
      other: { name: 'Some CLI', ports: SHIPPED_HOST, sessionVariables: emptyVariables, repoGlobs: [] },
    };
    const options: RunOptions = { cwd: ELSEWHERE, host: NO_SESSION_HOST, shippedHosts };
    const sessionStart = JSON.stringify({ hook_event_name: 'SessionStart', session_id: CLAUDE_SESSION, source: 'startup' });

    it('says once, at the session start and in the host reply, which hosts line turns the hooks back on', async () => {
      const greeted = await new CliHarness(CURRENT_TEAM).run(['hook', 'session-start', '--host', 'other', '--team', 'app'], { ...options, stdin: sessionStart });
      assert.equal(greeted.code, EXIT.ok, greeted.stdout.join('\n'));
      const reply = greeted.stdout.join('\n');
      assert.doesNotMatch(reply, /REFUSED/);
      assert.match(reply, /this team's hosts \(claude-code\) does not list other/);
      assert.match(reply, /Add \\"other\\" to hosts in the team config/);
    });

    it('ends every other hook that is no guard cleanly with nothing written, so the host shows no failed hook', async () => {
      const kit = new CliHarness(CURRENT_TEAM);
      for (const hook of ['stop', 'inbox-reminder', 'route-reminder']) {
        assert.deepEqual(await kit.run(['hook', hook, '--host', 'other', '--team', 'app'], { ...options, stdin: sessionStart }), { code: EXIT.ok, stdout: [], stderr: [] }, hook);
      }
    });

    it('keeps a guard refused, so a team config mistake never lets a call through', async () => {
      const guard = await new CliHarness(CURRENT_TEAM).run(['hook', 'push-guard', '--host', 'other', '--team', 'app'], { ...options, stdin: sessionStart });
      assert.equal(guard.code, EXIT.refused);
      assert.match(guard.stdout[0] ?? '', /^REFUSED --host other is not one of the team's hosts \(claude-code\)/);
    });

    it('keeps a guard set refused too, as the Codex CLI runs its guards, so none of them lets a call through (T6028)', async () => {
      const set = await new CliHarness(CURRENT_TEAM).run(['hook', 'guards', 'push-guard', 'exec-guard', '--host', 'other', '--team', 'app'], { ...options, stdin: sessionStart });
      assert.equal(set.code, EXIT.refused);
      assert.match(set.stdout[0] ?? '', /^REFUSED --host other is not one of the team's hosts \(claude-code\)/);
    });

    it('runs the hooks as before once the team lists the host, as a second team listing it does', async () => {
      const listed = await new CliHarness({ ...CURRENT_TEAM, hosts: ['claude-code', 'other'] }).run(['hook', 'stop', '--host', 'other', '--team', 'app'], { ...options, stdin: sessionStart });
      assert.doesNotMatch(listed.stdout.join('\n'), /does not list other|REFUSED/);
    });
  });

  it('takes $TEAMRIG_TEAM over the pointer', async () => {
    const result = await new CliHarness().run(['config', 'validate'], { env: { TEAMRIG_TEAM: 'ops' } });
    assert.equal(result.code, EXIT.refused);
    assert.equal(result.stdout[0], `REFUSED no team config at ${join(KIT, 'teams', 'ops', 'config.json')}`);
  });

  it('refuses a command with no team, naming both ways to set one', async () => {
    const result = await new CliHarness(TEAM, null).run(['list', '--session', 'alpha']);
    assert.deepEqual(
      [result.code, result.stdout],
      [
        EXIT.refused,
        [
          'REFUSED no team here: create one with teamrig team create <team> --sessions <id,id>, set $TEAMRIG_TEAM, or put .teamrig.json {"team": "<id>"} in the project folder',
        ],
      ],
    );
  });

  it('refuses a command on a broken pointer, naming the file to fix', async () => {
    const result = await new CliHarness(TEAM, 'team: app').run(['list', '--session', 'alpha']);
    assert.deepEqual([result.code, result.stdout], [EXIT.refused, [`REFUSED ${POINTER} is not JSON; expected {"team": "<id>"}`]]);
  });

  it('keeps every hook silent outside every team project, but the status line at a session open (T6213)', async () => {
    const kit = new CliHarness(TEAM, null);
    assert.deepEqual(await kit.run(['hook', 'push-guard'], { stdin: bash('git push --force origin main') }), SILENT);
    assert.deepEqual(await kit.run(['hook', 'inbox-reminder'], { stdin: JSON.stringify({ session_id: CLAUDE_SESSION }) }), SILENT);
    const start = await kit.run(['hook', 'session-start'], { stdin: JSON.stringify({ cwd: APP }) });
    assert.match(noticeOf(start) ?? '', /^teamrig .* active · .* · no team yet: ask "Set up a team to \.\.\."/);
    assert.deepEqual(await kit.run(['hook', 'session-start'], { stdin: JSON.stringify({ cwd: APP, source: 'compact' }) }), SILENT);
  });

  it("finds a hook's team from the payload's folder, not where the hook process started", async () => {
    const kit = new CliHarness({ ...TEAM, pushGuard: { protectedBranches: ['release'] } });
    const result = await kit.run(['hook', 'push-guard'], { cwd: ELSEWHERE, stdin: bash('git push origin release') });
    assert.equal(decisionOf(result), 'deny');
  });

  it('still guards the default branches on a broken pointer', async () => {
    const kit = new CliHarness(TEAM, '{"team": "../app"}');
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push origin main') })), 'deny');
    assert.equal(decisionOf(await kit.run(['hook', 'push-guard'], { stdin: bash('git push --force origin main') })), 'deny');
  });

  it('turns a broken pointer into one line of context instead of a silent inbox', async () => {
    const result = await new CliHarness(TEAM, '{"team": 7}').run(['hook', 'inbox-reminder'], { stdin: JSON.stringify({ session_id: CLAUDE_SESSION }) });
    assert.deepEqual(result, {
      code: EXIT.ok,
      stdout: [`teamrig: no team, so no inbox reminder: ${POINTER} has no "team" text; expected {"team": "<id>"}`],
      stderr: [],
    });
  });
});
