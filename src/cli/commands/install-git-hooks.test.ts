import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { describe, it } from 'node:test';
import type { JsonRecord } from '../../core/guards.ts';
import { BLOCK_END, BLOCK_START } from '../../git-hooks/hook-block.ts';
import type { HookLine } from '../../git-hooks/hook-lines.ts';
import { CliHarness, KIT, TEAM } from '../../testing/cli-harness.ts';
import { FakeGitHooks } from '../../testing/fake-git-hooks.ts';
import { installRecordPath } from '../install-record.ts';
import { EXIT, type ExitCode } from '../runtime.ts';
import { SECRET_HOOKS } from '../secret-hook-check.ts';
import { STAMP_HOOKS } from '../stamp-hook-check.ts';
import { gitHooksStep, STDIN_PASTE } from './install-git-hooks.ts';

const API = resolve('/', 'r', 'api');
const HOOKS = join(API, '.git', 'hooks');
const WITH_API = { ...TEAM, delivery: { repos: { api: { mainCheckout: API } } } };
const RECORD = installRecordPath(KIT);
const NOTE = '# teamrig install added these lines; teamrig kit uninstall takes them out.';
/** The line of `hook` among `hookLines`. */
function lineOf(hookLines: readonly HookLine[], hook: string): string {
  const found = hookLines.find((hookLine) => hookLine.hook === hook);
  if (found === undefined) throw new Error(`no ${hook} line`);
  return found.line;
}
const STAGED = lineOf(SECRET_HOOKS, 'pre-commit');
const MESSAGE = lineOf(SECRET_HOOKS, 'commit-msg');
const PUSHED = lineOf(SECRET_HOOKS, 'pre-push');
const STAMP = lineOf(STAMP_HOOKS, 'commit-msg');
/** Each hook script and the lines its block holds while `commits.stamp` is on, as it is by default. */
const SCRIPTS: readonly (readonly [string, readonly string[]])[] = [
  ['pre-commit', [STAGED]],
  ['commit-msg', [MESSAGE, STAMP]],
  ['pre-push', [PUSHED]],
];

/** The step's output for `write`, with the harness team's config `config` (null: no team here) and git `git`. */
async function step(kit: CliHarness, git: FakeGitHooks, write: boolean): Promise<{ code: ExitCode; stdout: readonly string[] }> {
  const stdout: string[] = [];
  const runtime = kit.runtime({ gitHooks: git }, { stdout: (line) => stdout.push(line), stderr: () => undefined });
  return { code: await gitHooksStep(runtime, write), stdout };
}

/** A git that finds api's hooks in its own .git folder. */
function apiGit(): FakeGitHooks {
  const git = new FakeGitHooks();
  git.places.set(API, { kind: 'git', dir: HOOKS });
  return git;
}

function blockOf(lines: readonly string[]): readonly string[] {
  return [BLOCK_START, NOTE, ...lines, BLOCK_END];
}

/** The lines a hook's block runs: pre-push's reads git's ref lines, pipes them to the scan and gives them back. */
function bodyOf(hook: string, lines: readonly string[]): readonly string[] {
  return hook !== 'pre-push'
    ? lines
    : ['teamrig_stdin=$(cat)', `printf '%s\\n' "$teamrig_stdin" | ${PUSHED}`, 'if [ -n "$teamrig_stdin" ]; then', 'exec <<TEAMRIG_STDIN', '$teamrig_stdin', 'TEAMRIG_STDIN', 'else', 'exec </dev/null', 'fi'];
}

function recordOf(kit: CliHarness): JsonRecord {
  const parsed: unknown = JSON.parse(kit.files.get(RECORD) ?? '{}');
  assert.ok(typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed));
  return { ...parsed };
}

describe('teamrig install: the git hooks step', () => {
  it('previews a block for each hook script of each team repository, writing nothing', async () => {
    const kit = new CliHarness(WITH_API);
    const git = apiGit();
    const { code, stdout } = await step(kit, git, false);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(stdout, [
      'STEP git hooks',
      ...SCRIPTS.flatMap(([hook, lines]) => [`  PREVIEW nothing written (add --yes to write) api: teamrig's hook lines join ${join(HOOKS, hook)}`, ...lines.map((line) => `    + ${line}`)]),
    ]);
    assert.deepEqual([kit.files.get(join(HOOKS, 'pre-commit')), kit.files.get(RECORD), git.set], [undefined, undefined, []]);
  });

  it('writes new sh scripts runnable by git, names each block in the record first, and leaves them on a rerun', async () => {
    const kit = new CliHarness(WITH_API);
    const git = apiGit();
    const { code, stdout } = await step(kit, git, true);
    assert.equal(code, EXIT.ok, stdout.join('\n'));
    for (const [hook, lines] of SCRIPTS) {
      const file = join(HOOKS, hook);
      assert.ok(stdout.includes(`  INSTALLED api: teamrig's hook lines are in ${file}, a new file`), stdout.join('\n'));
      assert.equal(kit.files.get(file), ['#!/bin/sh', ...blockOf(bodyOf(hook, lines)), ''].join('\n'));
      assert.equal(git.modes.get(file), 0o755);
    }
    const hooks = recordOf(kit)['hooks'];
    assert.ok(typeof hooks === 'object' && hooks !== null);
    assert.deepEqual(Object.keys(hooks).sort(), SCRIPTS.map(([hook]) => join(HOOKS, hook)).sort());
    const again = await step(kit, git, true);
    assert.deepEqual(again, { code: EXIT.ok, stdout: ['STEP git hooks', `  UNCHANGED api: its hook scripts in ${HOOKS} call teamrig's hook lines already`] });
  });

  it("puts the block right after the #! line, keeps the script's own lines and mode, and adds only the lines it lacks", async () => {
    const kit = new CliHarness(WITH_API);
    const git = apiGit();
    const file = join(HOOKS, 'commit-msg');
    await kit.files.write(file, `#!/bin/sh\n${MESSAGE}\nexit 0\n`);
    git.modes.set(file, 0o700);
    const { code, stdout } = await step(kit, git, true);
    assert.equal(code, EXIT.ok, stdout.join('\n'));
    const at = stdout.indexOf(`  INSTALLED api: teamrig's hook lines are in ${file}`);
    assert.notEqual(at, -1, stdout.join('\n'));
    assert.deepEqual(stdout.slice(at, at + 2), [`  INSTALLED api: teamrig's hook lines are in ${file}`, `    + ${STAMP}`]);
    assert.equal(kit.files.get(file), ['#!/bin/sh', ...blockOf([STAMP]), MESSAGE, 'exit 0', ''].join('\n'));
    assert.equal(git.modes.get(file), 0o700);
  });

  it('leaves the stamp line out while commits.stamp is off', async () => {
    const kit = new CliHarness({ ...WITH_API, commits: { stamp: false } });
    const git = apiGit();
    await step(kit, git, true);
    assert.equal(kit.files.get(join(HOOKS, 'commit-msg')), ['#!/bin/sh', ...blockOf([MESSAGE]), ''].join('\n'));
  });

  it('leaves a script that is not sh to the person, naming the lines it lacks, and writes the others', async () => {
    const kit = new CliHarness(WITH_API);
    const git = apiGit();
    const file = join(HOOKS, 'pre-push');
    await kit.files.write(file, '#!/usr/bin/env python3\nprint("hi")\n');
    const { code, stdout } = await step(kit, git, true);
    assert.equal(code, EXIT.ok, stdout.join('\n'));
    assert.ok(
      stdout.includes(`  PENDING api: ${file} takes no block, as its first line #!/usr/bin/env python3 runs it with another program than sh: add \`${PUSHED}\` to pre-push`),
      stdout.join('\n'),
    );
    assert.equal(kit.files.get(file), '#!/usr/bin/env python3\nprint("hi")\n');
    assert.notEqual(kit.files.get(join(HOOKS, 'pre-commit')), undefined);
  });

  it("leaves a core.hooksPath folder to the person, husky's own scripts named, and writes nothing there", async () => {
    const kit = new CliHarness(WITH_API);
    const git = new FakeGitHooks();
    const husky = join(API, '.husky');
    git.places.set(API, { kind: 'elsewhere', dir: join(husky, '_') });
    await kit.files.write(join(husky, 'pre-commit'), `#!/bin/sh\n${STAGED}\n`);
    const { code, stdout } = await step(kit, git, true);
    assert.equal(code, EXIT.ok, stdout.join('\n'));
    const adds = [`\`${MESSAGE}\` to commit-msg`, `\`${PUSHED}\` to pre-push ${STDIN_PASTE}`, `\`${STAMP}\` to commit-msg`].join(', ');
    const pasted = bodyOf('pre-push', [PUSHED]).map((line) => `    + ${line}`);
    assert.deepEqual(stdout, ['STEP git hooks', `  PENDING api: git runs its hooks from ${husky} (core.hooksPath), which install leaves to you: add ${adds}`, ...pasted]);
    assert.deepEqual([kit.files.get(join(husky, 'commit-msg')), kit.files.get(RECORD), git.set], [undefined, undefined, []]);
  });

  it('fails a repository git cannot read, and one whose script loses its mode', async () => {
    const unread = await step(new CliHarness(WITH_API), new FakeGitHooks(), true);
    assert.equal(unread.code, EXIT.failed);
    assert.match(unread.stdout[1] ?? '', /^ {2}FAILED api: .* cannot be read as a git repository \(git rev-parse --git-common-dir exited 128: .*\), so its hook scripts were not changed$/u);
    const git = apiGit();
    git.modeFails = true;
    const modeless = await step(new CliHarness(WITH_API), git, true);
    assert.equal(modeless.code, EXIT.failed);
    assert.match(modeless.stdout[1] ?? '', /^ {2}FAILED api: .*pre-commit holds teamrig's hook lines, but its mode could not be set back to 755, and git runs no hook script it may not execute$/u);
  });

  it('leaves a hook script that is a symbolic link to the person, naming what to add, and writes it not (T7055)', async () => {
    const kit = new CliHarness(WITH_API);
    const linked = join(HOOKS, 'pre-commit');
    await kit.files.write(linked, '#!/bin/sh\nnpm test\n');
    const git = apiGit();
    git.links.add(linked);
    const { code, stdout } = await step(kit, git, true);
    assert.equal(code, EXIT.ok);
    assert.ok(stdout.includes(`  PENDING api: ${linked} is a symbolic link, which install leaves as it is: add \`${STAGED}\` to pre-commit to the script it points to`), stdout.join('\n'));
    assert.equal(kit.files.get(linked), '#!/bin/sh\nnpm test\n');
    assert.ok(!git.set.some((call) => call.path === linked));
  });

  it("prints a symbolic link's pre-push lines to paste, the block's own read, scan and hand-back (T7055 F1)", async () => {
    const kit = new CliHarness(WITH_API);
    const linked = join(HOOKS, 'pre-push');
    const script = '#!/bin/sh\nwhile read local_ref local_oid remote_ref remote_oid; do :; done\n';
    await kit.files.write(linked, script);
    const git = apiGit();
    git.links.add(linked);
    const { code, stdout } = await step(kit, git, true);
    assert.equal(code, EXIT.ok);
    const at = stdout.indexOf(`  PENDING api: ${linked} is a symbolic link, which install leaves as it is: add \`${PUSHED}\` to pre-push ${STDIN_PASTE} to the script it points to`);
    assert.notEqual(at, -1, stdout.join('\n'));
    const pasted = bodyOf('pre-push', [PUSHED]);
    assert.deepEqual(stdout.slice(at + 1, at + 1 + pasted.length), pasted.map((line) => `    + ${line}`));
    assert.equal(kit.files.get(linked), script);
  });

  it('fails on an install record it cannot read, writing no script', async () => {
    const kit = new CliHarness(WITH_API);
    await kit.files.write(RECORD, '[]');
    const { code, stdout } = await step(kit, apiGit(), true);
    assert.equal(code, EXIT.failed);
    assert.deepEqual(stdout, ['STEP git hooks', `  FAILED api: ${RECORD} is not a JSON object; nothing written`]);
    assert.equal(kit.files.get(join(HOOKS, 'pre-commit')), undefined);
  });

  it('touches no repository with no team here, a team config that does not read, or a team naming none', async () => {
    const none = await step(new CliHarness(TEAM, null), apiGit(), true);
    assert.deepEqual(none, { code: EXIT.ok, stdout: ['STEP git hooks', "  NOTE no team here: a team's repositories get teamrig's hook lines from teamrig install in its project"] });
    const broken = await step(new CliHarness('{ nope'), apiGit(), true);
    assert.equal(broken.code, EXIT.ok);
    assert.match(broken.stdout[1] ?? '', /^ {2}NOTE team app's repositories are left out \(.*\): a team's repositories get /u);
    const empty = await step(new CliHarness(TEAM), apiGit(), true);
    assert.deepEqual(empty, { code: EXIT.ok, stdout: ['STEP git hooks', '  NOTE team app names no repository in delivery.repos, so no hook script is changed'] });
  });
});
