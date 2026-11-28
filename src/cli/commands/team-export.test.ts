import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { TEAM_HOME, USER_HOME, type CliHarness, type CliResult, type RunOptions } from '../../testing/cli-harness.ts';
import { treeHarness } from '../../testing/team-tree.ts';
import { EXIT } from '../runtime.ts';

/** Resolved as the command resolves --out, so on Windows it carries the drive the command adds. */
const OUT = resolve('/', 'bundle');

function exportOf(kit: CliHarness, argv: readonly string[], session = 'lead', options: RunOptions = {}): Promise<CliResult> {
  return kit.run(['team', 'export', ...argv, '--out', OUT, '--session', session], options);
}

function printed(result: CliResult): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

function has(result: CliResult, line: string): void {
  assert.ok(result.stdout.includes(line), `${line}\n---\n${printed(result)}`);
}

function startingWith(result: CliResult, prefix: string): string[] {
  return result.stdout.filter((line) => line.startsWith(prefix));
}

describe('teamrig team export', () => {
  it('prints the dry run of a clean team and writes nothing', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'notes', 'board.md'), 'the board\n');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(result.stdout[0], 'DRY RUN nothing is written');
    assert.match(result.stdout[1] ?? '', /^BUNDLE .+: \d+ file\(s\), \d+ byte\(s\); teams app \(root\)$/);
    assert.equal(startingWith(result, 'TEAM ').length, 1, printed(result));
    has(result, 'HIGHEST ID none');
    has(result, 'NOTE e-mail addresses, git authors and names in notes go in as written');
    assert.deepEqual([...startingWith(result, 'REFUSED'), ...startingWith(result, 'UNRESOLVED')], []);
    assert.deepEqual(await kit.files.list(OUT), [], 'a dry run writes no bundle');
  });

  it('takes every team below with --subtree, each with its parent, in walk order', async () => {
    const kit = await treeHarness();
    const result = await exportOf(kit, ['app', '--subtree']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.match(result.stdout[1] ?? '', /; teams app \(root\), ops under app, web under app, ui under web$/);
    assert.deepEqual(startingWith(result, 'TEAM ').map((line) => line.split(':')[0]), ['TEAM app', 'TEAM ops', 'TEAM web', 'TEAM ui']);
  });

  it('counts the machine files and the files no inventory entry names, and leaves them out', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'backups', 'config.json'), '{}');
    await kit.files.write(join(TEAM_HOME, 'stray.txt'), 'what is this');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    const [team] = startingWith(result, 'TEAM app: ');
    assert.match(team ?? '', /left out: machine 1, private \d+, unknown 1, unreadable 0$/);
  });

  it('names a link under the folder and never walks into it', async () => {
    const kit = await treeHarness();
    await kit.files.write(join('/', 'elsewhere', 'other.md'), 'not the team');
    kit.files.link(join(TEAM_HOME, 'notes', 'out'), join('/', 'elsewhere'));
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    has(result, `LINK ${join(TEAM_HOME, 'notes', 'out')}: a link, never followed or copied`);
  });

  it('turns a path under a named root into its token', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'notes', 'paths.md'), `the code is in ${join(USER_HOME, 'code')}\n`);
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    const [tokens] = startingWith(result, 'TOKENS ');
    assert.match(tokens ?? '', /userHome/);
  });

  it('prints the highest task id the bundle carries', async () => {
    const kit = await treeHarness();
    await kit.run(['add', '--title', 'Ship the CLI', '--description', 'what and why', '--priority', 'p1', '--owner', 'alpha', '--session', 'lead']);
    const result = await exportOf(kit, ['app']);
    has(result, 'HIGHEST ID T1');
  });

  it('refuses a file holding a secret, naming its shape and never its text, and stops with exit 2', async () => {
    const kit = await treeHarness({ register: { secretPatterns: ['zz-secret-[0-9]+'] } });
    await kit.files.write(join(TEAM_HOME, 'notes', 'key.md'), 'the key is zz-secret-12345\n');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.refused, printed(result));
    const [refused] = startingWith(result, 'REFUSED app/');
    assert.match(refused ?? '', /looks like it holds a secret/);
    assert.doesNotMatch(printed(result), /zz-secret-12345/);
  });

  it('stops with exit 2 on an absolute path under no root', async () => {
    const kit = await treeHarness();
    // An absolute path of the host's OS: on Windows a path with no drive is not one.
    const loose = resolve('/', 'srv', 'data', 'x.db');
    await kit.files.write(join(TEAM_HOME, 'notes', 'db.md'), `the data is in ${loose}\n`);
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.equal(startingWith(result, 'UNRESOLVED app/').length, 1, printed(result));
  });

  it('refuses a session that is not the lead', async () => {
    const result = await exportOf(await treeHarness(), ['app'], 'alpha');
    assert.equal(result.code, EXIT.refused, printed(result));
  });

  it("refuses a team that is not the lead's own or below it", async () => {
    const result = await exportOf(await treeHarness(), ['app'], 'lead', { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /team app is not web or a team below it/);
    const sibling = await exportOf(await treeHarness(), ['ops'], 'lead', { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(sibling.code, EXIT.refused, printed(sibling));
  });

  it('refuses an --out folder that already holds files', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(OUT, 'old.json'), '{}');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /is not an empty folder/);
  });
});
