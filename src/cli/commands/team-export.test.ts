import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { formatConfig } from '../../config/load.ts';
import type { FolderEntry, FolderListing } from '../../core/folder-walk.ts';
import { isRecord, recordField } from '../../core/guards.ts';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import type { HostSource } from '../../composition/host-ports.ts';
import type { MoveScope } from '../../ports/host/index.ts';
import { sha256Of } from '../../setup/backup.ts';
import { bareHost } from '../../testing/bare-host.ts';
import { shippedHost } from '../../testing/host.ts';
import { TEAM_HOME, USER_HOME, type CliHarness, type CliResult, type RunOptions } from '../../testing/cli-harness.ts';
import type { FileBytes } from '../../core/file-bytes.ts';
import type { Files } from '../../core/files.ts';
import { FaultyFiles } from '../../testing/faulty-files.ts';
import { MemoryPathProbe, normalisePath } from '../../testing/memory-files.ts';
import { MemoryFolderListing } from '../../testing/memory-folder-listing.ts';
import { KEPT_PUSH_RULE, SUB_TEAMS, teamConfigOf, teamHomeOf, treeHarness } from '../../testing/team-tree.ts';
import { EXIT } from '../runtime.ts';
import { BUNDLE_FILE_MAX_BYTES } from '../../team-move/bundle-format.ts';

/** A listing that also shows a named pipe, an entry lstat sees as no file, folder or link, in one folder. */
class WithPipe implements FolderListing {
  private readonly base: FolderListing;
  private readonly dir: string;

  constructor(base: FolderListing, dir: string) {
    this.base = base;
    this.dir = dir;
  }

  async entries(dir: string): Promise<readonly FolderEntry[]> {
    const entries = await this.base.entries(dir);
    return dir === this.dir ? [...entries, { name: 'pipe', kind: 'other' }] : entries;
  }
}

/** Files where another writer puts `text` at `path` just before the export creates it there, as a race would. */
class RacedFiles extends FaultyFiles {
  private readonly disk: Files;
  private readonly path: string;
  private readonly text: string;

  constructor(disk: Files, path: string, text: string) {
    super(disk);
    this.disk = disk;
    this.path = normalisePath(path);
    this.text = text;
  }

  override async createExclusive(path: string, text: string): Promise<boolean> {
    if (normalisePath(path) === this.path) {
      await this.disk.write(path, this.text);
    }
    return super.createExclusive(path, text);
  }
}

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

  it('counts the machine files and the files no inventory entry names, leaves them out, and names each unknown one', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'backups', 'config.json'), '{}');
    await kit.files.write(join(TEAM_HOME, 'stray.txt'), 'what is this');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    const [team] = startingWith(result, 'TEAM app: ');
    assert.match(team ?? '', /left out: machine 1, private \d+, unknown 1, skipped 0$/);
    assert.deepEqual(startingWith(result, 'UNKNOWN '), ['UNKNOWN app/stray.txt: no file teamrig knows, left out; copy it by hand if the new machine needs it']);
  });

  it("carries each session's marks of the threads it read, one file per session (T6650)", async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'state', 'seen', 'lead.json'), '{"version":1,"marks":[]}\n');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    const [team] = startingWith(result, 'TEAM app: ');
    assert.match(team ?? '', /unknown 0, skipped 0$/);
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

  it("tokenizes a path under a team's project checkout, a second folder of one repo name under its team's name", async () => {
    const kit = await treeHarness({ delivery: { repos: { api: { mainCheckout: 'checkouts/api' } } } });
    await kit.files.write(teamConfigOf('web'), formatConfig({ ...SUB_TEAMS['web'], delivery: { repos: { api: { mainCheckout: 'checkouts/api' } } } }));
    await kit.files.write(join(TEAM_HOME, 'notes', 'code.md'), `the code is in ${resolve(TEAM_HOME, 'checkouts', 'api', 'src')}\n`);
    await kit.files.write(join(teamHomeOf('web'), 'notes', 'code.md'), `the code is in ${resolve(teamHomeOf('web'), 'checkouts', 'api', 'src')}\n`);
    const result = await exportOf(kit, ['app', '--subtree']);
    assert.equal(result.code, EXIT.ok, printed(result));
    const [tokens] = startingWith(result, 'TOKENS ');
    assert.match(tokens ?? '', /project:api\b/);
    assert.match(tokens ?? '', /project:web\.api\b/);
  });

  it('refuses a file it cannot read and one too big, carries a binary one, and leaves each out once --skip names it', async () => {
    const kit = await treeHarness();
    const denied = join(TEAM_HOME, 'notes', 'denied.md');
    const big = join(TEAM_HOME, 'notes', 'big.md');
    const binary = join(TEAM_HOME, 'notes', 'binary.md');
    await kit.files.write(denied, 'no access\n');
    kit.files.denyRead(denied);
    await kit.files.write(big, 'x'.repeat(BUNDLE_FILE_MAX_BYTES + 1));
    await kit.files.write(binary, 'a\u0000b');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'REFUSED app/').map((line) => line.split(':')[0]), ['REFUSED app/notes/big.md', 'REFUSED app/notes/denied.md']);
    const [bigLine, deniedLine] = startingWith(result, 'REFUSED app/');
    assert.match(bigLine ?? '', new RegExp(`could not be read \\(${BUNDLE_FILE_MAX_BYTES + 1} bytes, past the bundle's limit of ${BUNDLE_FILE_MAX_BYTES}\\); name it in --skip`));
    assert.match(deniedLine ?? '', /could not be read \(EACCES: permission denied, open '.+denied\.md'\); name it in --skip/);
    assert.match(startingWith(result, 'BUNDLE ')[0] ?? '', /\(1 binary, carried byte for byte\)/);
    const skipped = await exportOf(kit, ['app', '--skip', [denied, big, binary].join(',')]);
    assert.equal(skipped.code, EXIT.ok, printed(skipped));
    assert.match(startingWith(skipped, 'TEAM app: ')[0] ?? '', /skipped 3$/);
    assert.deepEqual(startingWith(skipped, 'SKIPPED '), [
      'SKIPPED app/notes/big.md: named in --skip',
      'SKIPPED app/notes/binary.md: named in --skip',
      'SKIPPED app/notes/denied.md: named in --skip',
    ]);
  });

  it('carries a log past 8 MiB, as a real team acts log grows, with no --skip (T6642)', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'notes', 'long.log'), 'line\n'.repeat(2 * 1024 * 1024));
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'REFUSED '), []);
  });

  it('leaves out a whole folder --skip names, a secret in it included', async () => {
    const kit = await treeHarness({ register: { secretPatterns: ['zz-secret-[0-9]+'] } });
    const old = join(TEAM_HOME, 'notes', 'old');
    await kit.files.write(join(old, 'key.md'), 'the key is zz-secret-12345\n');
    const refused = await exportOf(kit, ['app']);
    assert.equal(refused.code, EXIT.refused, printed(refused));
    const result = await exportOf(kit, ['app', '--skip', old]);
    assert.equal(result.code, EXIT.ok, printed(result));
    has(result, 'SKIPPED app/notes/old/key.md: named in --skip');
  });

  it('refuses a --skip that names no file of the teams exported', async () => {
    const kit = await treeHarness();
    const typo = join(TEAM_HOME, 'notes', 'typo.md');
    const result = await exportOf(kit, ['app', '--skip', typo]);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /--skip or --skip-file names no file of the teams exported: .*typo\.md; check the path/);
  });

  it('leaves out each path a --skip-file lists, blank and # lines left out, merged with --skip (T6653)', async () => {
    const kit = await treeHarness();
    const big = join(TEAM_HOME, 'notes', 'big.md');
    const denied = join(TEAM_HOME, 'notes', 'denied.md');
    await kit.files.write(big, 'x'.repeat(BUNDLE_FILE_MAX_BYTES + 1));
    await kit.files.write(denied, 'no access\n');
    kit.files.denyRead(denied);
    const list = resolve('/', 'judged', 'skip.txt');
    await kit.files.write(list, `# judged at the dry run: a dump, never read\r\n${big}\r\n\r\n  \n`);
    const result = await exportOf(kit, ['app', '--skip-file', list, '--skip', denied]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'SKIPPED '), [
      'SKIPPED app/notes/big.md: named in --skip',
      'SKIPPED app/notes/denied.md: named in --skip',
    ]);
  });

  it('reads a reason written after a path, behind a space and #, as a comment (T6653)', async () => {
    const kit = await treeHarness();
    const big = join(TEAM_HOME, 'notes', 'big.md');
    const sharp = join(TEAM_HOME, 'notes', 'c#.md');
    await kit.files.write(big, 'x'.repeat(BUNDLE_FILE_MAX_BYTES + 1));
    await kit.files.write(sharp, 'kept out\n');
    const list = resolve('/', 'judged', 'skip.txt');
    await kit.files.write(list, `${big} # a dump, never read\n${sharp}\t# a # with no space before it stays in the path\n`);
    const result = await exportOf(kit, ['app', '--skip-file', list]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'SKIPPED '), [
      'SKIPPED app/notes/big.md: named in --skip',
      'SKIPPED app/notes/c#.md: named in --skip',
    ]);
  });

  it('refuses a --skip-file that is not there, and a path in it that names no file (T6653)', async () => {
    const kit = await treeHarness();
    const missing = await exportOf(kit, ['app', '--skip-file', resolve('/', 'judged', 'none.txt')]);
    assert.equal(missing.code, EXIT.refused, printed(missing));
    assert.match(printed(missing), /--skip-file .*none\.txt is not there; check the path/);
    assert.deepEqual(startingWith(missing, 'BUNDLE '), [], 'nothing is planned before the list is read');
    const list = resolve('/', 'judged', 'skip.txt');
    await kit.files.write(list, `${join(TEAM_HOME, 'notes', 'typo.md')}\n`);
    const typo = await exportOf(kit, ['app', '--skip-file', list]);
    assert.equal(typo.code, EXIT.refused, printed(typo));
    assert.match(printed(typo), /--skip or --skip-file names no file of the teams exported: .*typo\.md/);
  });

  it('refuses a --skip-file it cannot read (T6653)', async () => {
    const kit = await treeHarness();
    const list = resolve('/', 'judged', 'skip.txt');
    await kit.files.write(list, 'anything\n');
    kit.files.denyRead(list);
    const result = await exportOf(kit, ['app', '--skip-file', list]);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /--skip-file .*skip\.txt could not be read: /);
  });

  describe('--reviewed', () => {
    const TEXT = 'a note about the shape zz-secret-12345\n';
    const SHA = sha256Of(Buffer.from(TEXT));

    async function withNote(): Promise<{ kit: CliHarness; note: string }> {
      const kit = await treeHarness({ register: { secretPatterns: ['zz-secret-[0-9]+'] } });
      const note = join(TEAM_HOME, 'notes', 'key.md');
      await kit.files.write(note, TEXT);
      return { kit, note };
    }

    it('names the --reviewed entry in the refusal, then carries the file it pins and prints it, never its text', async () => {
      const { kit, note } = await withNote();
      const refused = await exportOf(kit, ['app']);
      assert.match(startingWith(refused, 'REFUSED app/notes/key.md')[0] ?? '', new RegExp(`--reviewed .*key\\.md@${SHA} carries it as it is$`));
      const result = await exportOf(kit, ['app', '--reviewed', `${note}@${SHA.toUpperCase()}`]);
      assert.equal(result.code, EXIT.ok, printed(result));
      assert.deepEqual(startingWith(result, 'REVIEWED '), [`REVIEWED app/notes/key.md: a secret shape (secret pattern from the team config) on line 1, carried as reviewed at sha256 ${SHA}`]);
      assert.deepEqual(startingWith(result, 'REFUSED '), []);
      assert.doesNotMatch(printed(result), /zz-secret-12345/);
    });

    it('refuses an entry that is not <file>@<sha256>, before it reads a team', async () => {
      const { kit, note } = await withNote();
      for (const entry of [note, `${note}@abc`, `@${SHA}`]) {
        const result = await exportOf(kit, ['app', '--reviewed', entry]);
        assert.equal(result.code, EXIT.refused, printed(result));
        assert.match(printed(result), /is not <file>@<sha256>/);
        assert.deepEqual(startingWith(result, 'BUNDLE '), []);
      }
    });

    it('refuses a review that names no file a secret shape matches', async () => {
      const { kit, note } = await withNote();
      const typo = join(TEAM_HOME, 'notes', 'typo.md');
      const result = await exportOf(kit, ['app', '--reviewed', `${note}@${SHA},${typo}@${SHA}`]);
      assert.equal(result.code, EXIT.refused, printed(result));
      assert.match(printed(result), /--reviewed names no file of the teams exported that a secret shape matches: .*typo\.md; check the path/);
    });
  });

  it('refuses an entry that is no file, folder or link, as one it cannot read', async () => {
    const kit = await treeHarness();
    const notes = join(TEAM_HOME, 'notes');
    await kit.files.write(join(notes, 'board.md'), 'the board\n');
    const result = await exportOf(kit, ['app'], 'lead', { folders: new WithPipe(new MemoryFolderListing(kit.files), notes) });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'REFUSED app/').map((line) => line.split(':')[0]), ['REFUSED app/notes/pipe']);
    assert.match(startingWith(result, 'REFUSED app/')[0] ?? '', /could not be read \(it is no regular file, folder or link\)/);
  });

  it("names the OS error's code and message of a file its folder's sync provider will not hand over (T6781)", async () => {
    const kit = await treeHarness();
    const synced = join(TEAM_HOME, 'notes', 'synced.md');
    await kit.files.write(synced, 'a reply\n');
    const fileBytes: FileBytes = {
      read: async (path) => {
        if (normalisePath(path) === normalisePath(synced)) {
          throw Object.assign(new Error('the cloud file provider is not running'), { code: 'EIO' });
        }
        const text = await kit.files.read(path);
        return text === undefined ? undefined : new TextEncoder().encode(text);
      },
      write: async () => undefined,
      createExclusive: async () => true,
    };
    const result = await exportOf(kit, ['app'], 'lead', { fileBytes });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'REFUSED app/'), [
      'REFUSED app/notes/synced.md: could not be read (EIO: the cloud file provider is not running); name it in --skip to leave it out, or fix it and export again',
    ]);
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

  it('lists absolute paths under no root once per file with the total, carries them as written and goes on', async () => {
    const kit = await treeHarness();
    // An absolute path of the host's OS: on Windows a path with no drive is not one.
    const loose = resolve('/', 'srv', 'data', 'x.db');
    const other = resolve('/', 'srv', 'data', 'y.db');
    await kit.files.write(join(TEAM_HOME, 'notes', 'db.md'), `intro\nthe data is in ${loose}\nand ${other}\n`);
    await kit.files.write(join(TEAM_HOME, 'notes', 'more.md'), `${other}\n`);
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'UNRESOLVED '), [
      `UNRESOLVED app/notes/db.md: 2 path(s) under no root, first on line 2: ${loose}`,
      `UNRESOLVED app/notes/more.md: 1 path(s) under no root, first on line 1: ${other}`,
      'UNRESOLVED total 3 path(s) under no root in 2 file(s), each carried as written',
    ]);
  });

  it('refuses a session that is not the lead', async () => {
    const result = await exportOf(await treeHarness(), ['app'], 'alpha');
    assert.equal(result.code, EXIT.refused, printed(result));
  });

  it("plans in the person's own run with no session or team found here, and with --team names the lead's team (T6716)", async () => {
    const kit = await treeHarness();
    const person = await kit.run(['team', 'export', 'app', '--out', OUT], { cwd: resolve('/', 'elsewhere') });
    assert.equal(person.code, EXIT.ok, printed(person));
    has(person, 'DRY RUN nothing is written');
    const named = await kit.run(['team', 'export', 'app', '--out', OUT, '--team', 'app', '--session', 'lead'], { cwd: resolve('/', 'elsewhere') });
    assert.equal(named.code, EXIT.ok, printed(named));
    const narrowed = await kit.run(['team', 'export', 'app', '--out', OUT, '--team', 'web'], { cwd: resolve('/', 'elsewhere') });
    assert.equal(narrowed.code, EXIT.refused, printed(narrowed));
    assert.match(printed(narrowed), /team app is not web or a team below it/);
  });

  it("still needs a session in an agent's run", async () => {
    const result = await (await treeHarness()).run(['team', 'export', 'app', '--out', OUT], { env: { CLAUDECODE: '1' } });
    assert.equal(result.code, EXIT.usage, printed(result));
  });

  it("refuses a team that is not the lead's own or below it", async () => {
    const result = await exportOf(await treeHarness(), ['app'], 'lead', { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /team app is not web or a team below it/);
    const sibling = await exportOf(await treeHarness(), ['ops'], 'lead', { env: { TEAMRIG_TEAM: 'web' } });
    assert.equal(sibling.code, EXIT.refused, printed(sibling));
  });

  describe('the teams above that stay behind (T5979)', () => {
    /** The kept rules and the week's account a bundled team above carries. */
    async function carriedOf(kit: CliHarness, team: string): Promise<{ readonly kept: unknown; readonly account: unknown }> {
      const text = await kit.files.read(join(OUT, 'above', team, 'context.json'));
      assert.ok(text !== undefined, `no context of ${team}`);
      const context: unknown = JSON.parse(text);
      assert.ok(isRecord(context), text);
      return { kept: context['ruleConflicts'], account: recordField(context, 'budget')?.['account'] };
    }

    it('writes the rules, kept rules and week keys of each, and names each in the output', async () => {
      const kit = await treeHarness({ budget: { account: 'main' }, ruleConflicts: [KEPT_PUSH_RULE] });
      await kit.files.write(join(TEAM_HOME, 'rules.md'), 'Reply in English.\n');
      const result = await exportOf(kit, ['ui', '--yes'], 'lead', { probe: new MemoryPathProbe(kit.files) });
      assert.equal(result.code, EXIT.ok, printed(result));
      assert.deepEqual(startingWith(result, 'ABOVE '), [
        'ABOVE app: rules.md, context.json in; the team itself stays on this machine',
        'ABOVE web: context.json in; the team itself stays on this machine',
      ]);
      assert.equal(await kit.files.read(join(OUT, 'above', 'app', 'rules.md')), 'Reply in English.\n');
      assert.deepEqual(await carriedOf(kit, 'app'), { kept: [KEPT_PUSH_RULE], account: 'main' });
      assert.deepEqual(await carriedOf(kit, 'web'), { kept: [], account: 'main' }, "web reads app's week");
      assert.deepEqual(await kit.files.list(join(OUT, 'teams')), ['ui'], 'no team above is exported itself');
    });

    it('carries only those not exported, and none for a tree exported whole', async () => {
      const kit = await treeHarness();
      const two = await exportOf(kit, ['web,ui']);
      assert.equal(two.code, EXIT.ok, printed(two));
      assert.deepEqual(startingWith(two, 'ABOVE ').map((line) => line.split(':')[0]), ['ABOVE app']);
      assert.deepEqual(startingWith(await exportOf(kit, ['app', '--subtree']), 'ABOVE '), []);
    });

    it("judges its rules by its own secret patterns, though the exported team's config has none", async () => {
      const kit = await treeHarness({ register: { secretPatterns: ['zz-secret-[0-9]+'] } });
      await kit.files.write(join(TEAM_HOME, 'rules.md'), 'the key is zz-secret-12345\n');
      const result = await exportOf(kit, ['web'], 'lead', { probe: new MemoryPathProbe(kit.files) });
      assert.equal(result.code, EXIT.refused, printed(result));
      assert.equal(startingWith(result, 'REFUSED above/app/rules.md: ').length, 1, printed(result));
      assert.doesNotMatch(printed(result), /zz-secret-12345/);
    });

    it('says so when the team above has no config that loads', async () => {
      const kit = await treeHarness();
      await kit.files.write(teamConfigOf('web'), '{ broken');
      const result = await kit.run(['team', 'export', 'ui', '--out', OUT], { cwd: resolve('/', 'elsewhere') });
      assert.equal(result.code, EXIT.ok, printed(result));
      assert.deepEqual(startingWith(result, 'ABOVE '), ['ABOVE web: the team above ui has no config that loads, so its rules and week keys stay behind']);
    });
  });

  it('writes the bundle with --yes run by the person, the manifest last, and prints its sha256 for the import', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'notes', 'board.md'), 'the board\n');
    const result = await exportOf(kit, ['app', '--yes']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(result.stdout.includes('DRY RUN nothing is written'), false, printed(result));
    assert.equal(await kit.files.read(join(OUT, 'teams', 'app', 'notes', 'board.md')), 'the board\n');
    const manifest = await kit.files.read(join(OUT, 'bundle.json'));
    assert.ok(manifest !== undefined, printed(result));
    const sha = sha256Of(Buffer.from(manifest, 'utf8'));
    assert.match(startingWith(result, 'WROTE ')[0] ?? '', /^WROTE .+: \d+ file\(s\) and bundle\.json$/);
    has(result, `MANIFEST SHA256 ${sha}`);
    has(result, `NEXT on the new machine, after its dry run: teamrig team import <dir> --yes --manifest-sha ${sha}`);
  });

  it('stops with --yes, overwriting nothing and writing no manifest, when a bundle file appears while it writes', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(TEAM_HOME, 'notes', 'board.md'), 'the board\n');
    const board = join(OUT, 'teams', 'app', 'notes', 'board.md');
    const result = await exportOf(kit, ['app', '--yes'], 'lead', { files: new RacedFiles(kit.files, board, 'another writer\n') });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /board\.md appeared while the export wrote/);
    assert.equal(await kit.files.read(board), 'another writer\n', 'the file another writer put there stays');
    assert.equal(await kit.files.read(join(OUT, 'bundle.json')), undefined, 'no manifest names a bundle that is not this one');
    assert.deepEqual(startingWith(result, 'WROTE '), []);
  });

  it('writes nothing with --yes when the plan refuses a file', async () => {
    const kit = await treeHarness({ register: { secretPatterns: ['zz-secret-[0-9]+'] } });
    await kit.files.write(join(TEAM_HOME, 'notes', 'key.md'), 'the key is zz-secret-12345\n');
    const result = await exportOf(kit, ['app', '--yes']);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(await kit.files.list(OUT), []);
    assert.deepEqual(startingWith(result, 'WROTE '), []);
  });

  it('refuses --yes where an agent runs it, before it reads a team', async () => {
    const kit = await treeHarness();
    const result = await exportOf(kit, ['app', '--yes'], 'lead', { env: { CLAUDECODE: '1' } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal('team export', 'CLAUDECODE')}`]);
    assert.deepEqual(await kit.files.list(OUT), []);
  });

  describe("an AI CLI's own files", () => {
    const SKILLS = join(USER_HOME, '.fake-cli', 'skills');
    const MEMORY = join(USER_HOME, '.fake-cli', 'memory', 'api');

    /** A host whose move files port names one project's memory and the person's skills, and keeps the scope it got. */
    function movingHost(scopes: MoveScope[]): HostSource {
      return () => ({
        ...bareHost(),
        moveFiles: {
          folders: (scope: MoveScope) => {
            scopes.push(scope);
            return [
              { kind: 'project-memory', project: 'api', folder: MEMORY, namePrefixes: undefined },
              { kind: 'team-skill', project: undefined, folder: SKILLS, namePrefixes: scope.skillPrefixes },
            ];
          },
        },
      });
    }

    async function kitWithHostFiles(): Promise<CliHarness> {
      const kit = await treeHarness({ delivery: { repos: { api: { mainCheckout: 'checkouts/api' } } } });
      await kit.files.write(join(MEMORY, 'MEMORY.md'), 'the memory\n');
      await kit.files.write(join(SKILLS, 'team-x', 'SKILL.md'), 'the team skill\n');
      await kit.files.write(join(SKILLS, 'mine', 'SKILL.md'), "the person's own\n");
      return kit;
    }

    it("plans the folders the host's port names for the teams' projects and skill names, leaving the person's skills out", async () => {
      const kit = await kitWithHostFiles();
      const scopes: MoveScope[] = [];
      const result = await exportOf(kit, ['app'], 'lead', { shippedHosts: { 'claude-code': shippedHost(movingHost(scopes)) } });
      assert.equal(result.code, EXIT.ok, printed(result));
      assert.equal(scopes[0]?.userHome, USER_HOME);
      assert.equal(scopes[0]?.projects.has('api'), true);
      assert.ok(scopes[0]?.skillPrefixes.includes('lead-'), scopes[0]?.skillPrefixes.join(','));
      assert.ok(scopes[0]?.skillPrefixes.includes('team-'), scopes[0]?.skillPrefixes.join(','));
      has(result, 'HOST hosts/claude-code/project-memory/api: 1 file(s) in; left out: skipped 0');
      has(result, 'HOST hosts/claude-code/team-skill/-: 1 file(s) in; left out: skipped 0');
    });

    it('writes the host files with --yes under hosts/ of the bundle', async () => {
      const kit = await kitWithHostFiles();
      const result = await exportOf(kit, ['app', '--yes'], 'lead', { shippedHosts: { 'claude-code': shippedHost(movingHost([])) } });
      assert.equal(result.code, EXIT.ok, printed(result));
      assert.equal(await kit.files.read(join(OUT, 'hosts', 'claude-code', 'team-skill', '-', 'team-x', 'SKILL.md')), 'the team skill\n');
      assert.equal(await kit.files.read(join(OUT, 'hosts', 'claude-code', 'project-memory', 'api', 'MEMORY.md')), 'the memory\n');
      assert.equal(await kit.files.read(join(OUT, 'hosts', 'claude-code', 'team-skill', '-', 'mine', 'SKILL.md')), undefined);
    });

    it('says a host with no move files port, or one this teamrig does not ship, carries nothing', async () => {
      const kit = await treeHarness({ hosts: ['claude-code', 'codex-cli', 'antigravity-cli'] });
      const result = await exportOf(kit, ['app'], 'lead', {
        shippedHosts: { 'claude-code': shippedHost(movingHost([])), 'codex-cli': shippedHost(() => bareHost()) },
      });
      assert.equal(result.code, EXIT.ok, printed(result));
      has(result, 'HOST codex-cli: no file of the host moves with a team; its own files stay on this machine');
      has(result, 'HOST antigravity-cli: not a host this teamrig ships; its own files stay on this machine');
      assert.deepEqual(startingWith(result, 'WARN '), [], 'the config names only hosts it knows');
    });
  });

  it('refuses an --out folder that already holds files', async () => {
    const kit = await treeHarness();
    await kit.files.write(join(OUT, 'old.json'), '{}');
    const result = await exportOf(kit, ['app']);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /is not an empty folder/);
  });
});
