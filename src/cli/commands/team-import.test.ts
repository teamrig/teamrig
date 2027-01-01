import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { loadConfig } from '../../config/load.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { parseObject, toJsonlLine } from '../../core/jsonl.ts';
import { EVENT_VERSION } from '../../register/events.ts';
import type { PathProbe } from '../../core/path-probe.ts';
import { TEAM_POINTER } from '../../core/team.ts';
import type { PointerGit } from '../../setup/pointer-ignore.ts';
import { settingsWriteRefusal } from '../../core/settings-writers.ts';
import { sha256Of } from '../../setup/backup.ts';
import type { HostSource } from '../../composition/host-ports.ts';
import type { HostMoveKind, MoveScope } from '../../ports/host/index.ts';
import { BUNDLE_FILE_MAX_BYTES, BUNDLE_MANIFEST, bundleFilePath, bundleHostFilePath } from '../../team-move/bundle-format.ts';
import { bareHost } from '../../testing/bare-host.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { launcherRecordPath, LAUNCHER_RECORD_FORMAT } from '../../restore/launcher-refresh.ts';
import { CliHarness, type CliResult, KIT, type RunOptions, USER_HOME } from '../../testing/cli-harness.ts';
import { FakeLogonEntry, quietRestore } from '../../testing/fake-restore.ts';
import { shippedHost } from '../../testing/host.ts';
import { teamHomeOf, treeHarness } from '../../testing/team-tree.ts';
import { EXIT, type SelfLocation } from '../runtime.ts';
import { configSchemaPathOf } from './config.ts';
import { RESTORE_NEXT_LINE } from './team-import.ts';

const SELF: SelfLocation = { node: 'node', script: join('/', 'opt', 'teamrig', 'dist', 'cli', 'main.js'), execArgv: [] };
const SCHEMA_TEXT = await readFile(new URL('../../../plugins/teamrig/config.schema.json', import.meta.url), 'utf8');

/** Resolved as the command resolves its folder, so on Windows it carries the drive the command adds. */
const BUNDLE = resolve('/', 'bundle');

/** Team `shop`'s config text, a root team or one under `parent`, with `project` as its team.project when given. */
function shopConfig(parent?: string, project?: string, budget?: JsonRecord, repos?: JsonRecord): string {
  const team = { id: 'shop', ...(parent === undefined ? {} : { parent }), ...(project === undefined ? {} : { project }) };
  return `${JSON.stringify({ configVersion: 1, team, sessions: ['lead'], roles: { lead: 'lead', deliveryOwner: 'lead' }, ...(budget === undefined ? {} : { budget }), ...(repos === undefined ? {} : { delivery: { repos } }) })}\n`;
}

/** A file of team `shop` in the bundle: its text as the manifest names it, and as the folder holds it. */
interface Bundled {
  readonly path: string;
  readonly text: string;
  readonly onDisk?: string | undefined;
  /** A binary file's bytes, carried in place of `text` and marked binary in the manifest. */
  readonly bytes?: Uint8Array;
}

/** Bytes no UTF-8 reading keeps: a NUL and a lone 0xff, as an image's header holds them. */
const IMAGE_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0d, 0x0a]);

interface BundleShape {
  readonly onDisk?: string;
  readonly parent?: string;
  readonly project?: string;
  /** Team `shop`'s budget block, when it sets one. */
  readonly budget?: JsonRecord;
  /** Team `shop`'s `delivery.repos`, when it names any. */
  readonly repos?: JsonRecord;
  /** What the tree's root team `app`, already here, adds to its config. */
  readonly root?: JsonRecord;
  readonly tokens?: readonly string[];
  readonly extra?: readonly Bundled[];
  /** The AI CLIs' own files the bundle carries; with none the manifest has no "hostFiles", as before format 3. */
  readonly hosts?: readonly BundledHostFile[];
  /** The bundle format the manifest names; 1 by default. */
  readonly format?: number;
  /** The files of the parent that stayed behind, by name; with none the manifest has no "above", as before format 5. */
  readonly above?: Readonly<Record<string, string>>;
}

/** An AI CLI's file in the bundle, under its host, kind and project's place. */
interface BundledHostFile {
  readonly host: string;
  readonly kind: HostMoveKind;
  readonly project: string | undefined;
  readonly path: string;
  readonly text: string;
}

function hostOnDiskOf(file: BundledHostFile): string {
  return join(BUNDLE, ...bundleHostFilePath(file.host, file.kind, file.project, file.path).split('/'));
}

function onDiskOf(path: string): string {
  return join(BUNDLE, ...bundleFilePath('shop', path).split('/'));
}

function hostManifestLine(file: BundledHostFile): JsonRecord {
  const bytes = Buffer.from(file.text, 'utf8');
  return { host: file.host, kind: file.kind, ...(file.project === undefined ? {} : { project: file.project }), path: file.path, size: bytes.length, sha256: sha256Of(bytes) };
}

function aboveManifestLine([path, text]: [string, string]): JsonRecord {
  const bytes = Buffer.from(text, 'utf8');
  return { path, size: bytes.length, sha256: sha256Of(bytes) };
}

/** A tree with the schema beside the CLI and a bundle of team `shop`, each file as the manifest names it. */
async function withBundle(shape: BundleShape = {}): Promise<CliHarness> {
  return bundleInto(await treeHarness(shape.root), shape);
}

/** The schema beside the CLI and the bundle of team `shop` written into `kit`'s files. */
async function bundleInto(kit: CliHarness, shape: BundleShape = {}): Promise<CliHarness> {
  await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
  const files: Bundled[] = [{ path: 'config.json', text: shopConfig(shape.parent, shape.project, shape.budget, shape.repos), onDisk: shape.onDisk }, ...(shape.extra ?? [])];
  const manifest = {
    v: shape.format ?? 1,
    teamrig: '1.2.3',
    teams: [shape.parent === undefined ? { name: 'shop' } : { name: 'shop', parent: shape.parent }],
    highestId: 0,
    tokens: shape.tokens ?? [],
    files: files.map((file) => {
      const bytes = file.bytes ?? Buffer.from(file.text, 'utf8');
      return { team: 'shop', path: file.path, size: bytes.length, sha256: sha256Of(bytes), ...(file.bytes === undefined ? {} : { binary: true }) };
    }),
    ...(shape.hosts === undefined ? {} : { hostFiles: shape.hosts.map(hostManifestLine) }),
    ...(shape.above === undefined ? {} : { above: [{ name: shape.parent, files: Object.entries(shape.above).map(aboveManifestLine) }] }),
  };
  await kit.files.write(join(BUNDLE, BUNDLE_MANIFEST), JSON.stringify(manifest));
  for (const file of files) {
    if (file.bytes === undefined) {
      await kit.files.write(onDiskOf(file.path), file.onDisk ?? file.text);
    } else {
      await kit.files.writeBytes(onDiskOf(file.path), file.bytes, false);
    }
  }
  for (const [path, text] of Object.entries(shape.above ?? {})) {
    await kit.files.write(join(BUNDLE, 'above', shape.parent ?? '', path), text);
  }
  for (const file of shape.hosts ?? []) {
    await kit.files.write(hostOnDiskOf(file), file.text);
  }
  return kit;
}

function importOf(kit: CliHarness, argv: readonly string[] = [], session = 'lead', options: RunOptions = {}): Promise<CliResult> {
  return kit.run(['team', 'import', BUNDLE, ...argv, '--session', session], { self: SELF, ...options });
}

function printed(result: CliResult): string {
  return [...result.stdout, ...result.stderr].join('\n');
}

function startingWith(result: CliResult, prefix: string): string[] {
  return result.stdout.filter((line) => line.startsWith(prefix));
}

describe('teamrig team import', () => {
  it('prints the dry run of a clean bundle and writes nothing', async () => {
    const kit = await withBundle();
    const result = await importOf(kit);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(result.stdout[0], 'DRY RUN nothing is written');
    assert.match(result.stdout[1] ?? '', /^BUNDLE .+: format 1, written by teamrig 1\.2\.3; 1 file\(s\), \d+ byte\(s\); highest id none$/);
    assert.deepEqual(startingWith(result, 'TEAM '), [`TEAM shop: root, into ${teamHomeOf('shop')}`]);
    assert.deepEqual(startingWith(result, 'REFUSED'), []);
    assert.deepEqual(await kit.files.list(teamHomeOf('shop')), [], 'a dry run writes no team');
  });

  it('refuses a folder with no manifest before reading anything else', async () => {
    const kit = await treeHarness();
    await kit.files.write(configSchemaPathOf(SELF.script), SCHEMA_TEXT);
    const result = await importOf(kit);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /holds no bundle\.json: it is no teamrig bundle/);
  });

  it('refuses a file changed since the export and stops with exit 2', async () => {
    const result = await importOf(await withBundle({ onDisk: shopConfig().replace('lead', 'boss') }));
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.ok(startingWith(result, 'REFUSED ').length > 0, printed(result));
    assert.match(printed(result), /the import stops: \d+ refusal\(s\); nothing was written/);
  });

  it('refuses a --layout item that is no <team>=<place> as a usage error', async () => {
    const result = await importOf(await withBundle(), ['--layout', 'shop']);
    assert.equal(result.code, EXIT.usage, printed(result));
    assert.match(printed(result), /--layout "shop" is no <name>=<value>/);
  });

  it('refuses a --map naming one token twice as a usage error', async () => {
    const result = await importOf(await withBundle(), ['--map', 'userHome=/u,userHome=/w']);
    assert.equal(result.code, EXIT.usage, printed(result));
    assert.match(printed(result), /--map names userHome twice/);
  });

  it('places a team under the parent --layout names', async () => {
    const result = await importOf(await withBundle(), ['--layout', 'shop=app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'TEAM '), [`TEAM shop: under app (a root in the bundle), into ${teamHomeOf('shop')}`]);
  });

  it('lists the week keys a team hung under a parent already here sets that the parent would supply, kept by default (T6035)', async () => {
    const kit = await withBundle({ budget: { weeklyLimitW: 2_000_000, targetPct: 90 }, root: { budget: { weeklyLimitW: 5_000_000 } } });
    const result = await importOf(kit, ['--layout', 'shop=app']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'SUPPLIED '), ['SUPPLIED shop: budget.weeklyLimitW 2000000, which app would supply as 5000000: kept; --drop-keys drops it']);
  });

  it('marks a key --drop-keys names as dropped, and refuses one the new parent would not supply', async () => {
    const shape = { budget: { weeklyLimitW: 2_000_000 }, root: { budget: { weeklyLimitW: 5_000_000 } } };
    const dropped = await importOf(await withBundle(shape), ['--layout', 'shop=app', '--drop-keys', 'shop=budget.weeklyLimitW']);
    assert.equal(dropped.code, EXIT.ok, printed(dropped));
    assert.deepEqual(startingWith(dropped, 'SUPPLIED '), ["SUPPLIED shop: budget.weeklyLimitW 2000000, which app would supply as 5000000: dropped, so the parent's applies"]);
    const unknown = await importOf(await withBundle(shape), ['--layout', 'shop=app', '--drop-keys', 'shop=budget.reset+budget.nope']);
    assert.equal(unknown.code, EXIT.refused, printed(unknown));
    assert.ok(startingWith(unknown, 'REFUSED --drop-keys shop=budget.nope: is no key of the account').length === 1, printed(unknown));
    assert.ok(startingWith(unknown, 'REFUSED --drop-keys shop=budget.reset: is no key shop sets that app would supply').length === 1, printed(unknown));
  });

  it('names each token with the path it takes here, and the owner-gated keys a config sets', async () => {
    const notes: Bundled = { path: 'notes/paths.md', text: 'the code is in {{tr:userHome}}/code\n' };
    const result = await importOf(await withBundle({ tokens: ['userHome'], extra: [notes] }));
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(startingWith(result, 'TOKEN userHome = ').length, 1, printed(result));
    assert.deepEqual(startingWith(result, 'GATED '), ["GATED shop: roles: owner-gated keys, shown for the owner's check"]);
  });

  it('refuses a link in the bundle, a file it cannot read and one too big to read', async () => {
    const kit = await withBundle({
      extra: [
        { path: 'notes/denied.md', text: 'no access\n' },
        { path: 'notes/big.md', text: 'x', onDisk: 'x'.repeat(BUNDLE_FILE_MAX_BYTES + 1) },
      ],
    });
    kit.files.denyRead(onDiskOf('notes/denied.md'));
    await kit.files.write(join('/', 'elsewhere', 'other.md'), 'not the bundle');
    kit.files.link(onDiskOf('notes/out'), join('/', 'elsewhere'));
    const result = await importOf(kit);
    assert.equal(result.code, EXIT.refused, printed(result));
    const refused = startingWith(result, 'REFUSED ').join('\n');
    for (const path of ['notes/denied.md', 'notes/big.md', 'notes/out']) {
      assert.ok(refused.includes(path), `${path}\n---\n${printed(result)}`);
    }
    // T6781: each unread file says why, so the person knows what to fix on the new machine.
    assert.match(refused, /notes\/denied\.md.*could not be read \(EACCES: permission denied, open '.+denied\.md'\)/);
    assert.match(refused, new RegExp(`notes/big\\.md.*could not be read \\(${BUNDLE_FILE_MAX_BYTES + 1} bytes, past the bundle's limit of ${BUNDLE_FILE_MAX_BYTES}\\)`));
  });

  it('plans the detach of a team whose parent stays behind, made a root here', async () => {
    const result = await importOf(await withBundle({ parent: 'gone' }));
    assert.deepEqual(startingWith(result, 'TEAM '), [`TEAM shop: root (under gone in the bundle), into ${teamHomeOf('shop')}`]);
    assert.ok(startingWith(result, 'DETACH ').length > 0, printed(result));
  });

  it('names a team above that stayed behind, and carries its rules and week keys into the detach (T5979)', async () => {
    const above = { 'rules.md': '- Ship on Fridays only.\n', 'context.json': JSON.stringify({ ruleConflicts: [], budget: { weeklyLimitW: 2_000_000 } }) };
    const result = await importOf(await withBundle({ parent: 'gone', format: 5, above }));
    assert.deepEqual(startingWith(result, 'REFUSED '), [], printed(result));
    assert.deepEqual(startingWith(result, 'ABOVE '), ['ABOVE gone: stayed behind; the bundle holds its rules, kept rules and week keys']);
    assert.ok(startingWith(result, 'DETACH ').some((line) => line.includes('weeklyLimitW')), printed(result));
  });

  it('refuses a session that is not the lead', async () => {
    const result = await importOf(await withBundle(), [], 'alpha');
    assert.equal(result.code, EXIT.refused, printed(result));
  });

  it('writes the team with --yes and the manifest sha the export printed, with its import record', async () => {
    const kit = await withBundle({ extra: [{ path: 'notes/board.md', text: 'the board\n' }] });
    const sha = await manifestShaOf(kit);
    const result = await importOf(kit, ['--yes', '--manifest-sha', sha.toUpperCase()]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(result.stdout.includes('DRY RUN nothing is written'), false, printed(result));
    assert.deepEqual(startingWith(result, 'WROTE '), ['WROTE shop: 2 file(s) and state/imported.json']);
    assert.equal(await kit.files.read(join(teamHomeOf('shop'), 'notes', 'board.md')), 'the board\n');
    assert.equal(await kit.files.read(join(teamHomeOf('shop'), 'config.json')), shopConfig());
    assert.match((await kit.files.read(join(teamHomeOf('shop'), 'state', 'imported.json'))) ?? '', new RegExp(`"manifestSha256": "${sha}"`));
  });

  it('writes a binary file byte for byte with --yes, and the undo removes it (T6642)', async () => {
    const kit = await withBundle({ extra: [{ path: 'notes/shot.png', text: '', bytes: IMAGE_BYTES }] });
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'WROTE '), ['WROTE shop: 2 file(s) and state/imported.json']);
    const shot = join(teamHomeOf('shop'), 'notes', 'shot.png');
    assert.deepEqual(await kit.files.readBytes(shot), IMAGE_BYTES);
    const undone = await undoOf(kit, ['--yes']);
    assert.equal(undone.code, EXIT.ok, printed(undone));
    assert.deepEqual(startingWith(undone, 'REMOVED '), ['REMOVED config.json', 'REMOVED notes/shot.png']);
    assert.equal(await kit.files.readBytes(shot), undefined);
  });

  it("imports a format-2 bundle, which carries binary files and no AI CLI file, as its export wrote it (T6608)", async () => {
    const kit = await withBundle({ format: 2, extra: [{ path: 'notes/shot.png', text: '', bytes: IMAGE_BYTES }] });
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.match(result.stdout[0] ?? '', /^BUNDLE .+: format 2, /);
    assert.deepEqual(startingWith(result, 'WROTE '), ['WROTE shop: 2 file(s) and state/imported.json']);
    assert.deepEqual(await kit.files.readBytes(join(teamHomeOf('shop'), 'notes', 'shot.png')), IMAGE_BYTES);
  });

  it('imports a format-4 bundle of a team whose parent stayed behind, which names no team above (T5979)', async () => {
    const kit = await withBundle({ parent: 'gone', format: 4 });
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.match(result.stdout[0] ?? '', /^BUNDLE .+: format 4, /);
    assert.deepEqual(startingWith(result, 'ABOVE '), []);
    assert.equal(startingWith(result, 'WROTE ').length, 1, printed(result));
  });

  it('carries a ~ path key as written, with no token, and the new home reads it from its own folder', async () => {
    const kit = await withBundle({ project: '~/code/shop' });
    const dry = await importOf(kit);
    assert.equal(dry.code, EXIT.ok, printed(dry));
    assert.deepEqual([...startingWith(dry, 'TOKEN '), ...startingWith(dry, 'REFUSED')], [], printed(dry));
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(await kit.files.read(join(teamHomeOf('shop'), 'config.json')), shopConfig(undefined, '~/code/shop'));
    const load = await loadConfig(kit.files, join(teamHomeOf('shop'), 'config.json'), USER_HOME);
    assert.equal(load.status === 'loaded' ? load.config.team?.project : load.status, `${USER_HOME}/code/shop`);
  });

  it('refuses --yes without --manifest-sha, and a pin that is no sha256, as usage errors writing nothing', async () => {
    const kit = await withBundle();
    for (const [argv, said] of [
      [['--yes'], /--yes needs --manifest-sha <sha256>/],
      [['--yes', '--manifest-sha', 'abc'], /--manifest-sha "abc" is no sha256/],
    ] as const) {
      const result = await importOf(kit, argv);
      assert.equal(result.code, EXIT.usage, printed(result));
      assert.match(printed(result), said);
    }
    assert.deepEqual(await kit.files.list(teamHomeOf('shop')), []);
  });

  it('refuses a bundle whose manifest is not the one the pin names, before it plans', async () => {
    const kit = await withBundle();
    const result = await importOf(kit, ['--yes', '--manifest-sha', 'b'.repeat(64)]);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), new RegExp(`has sha256 ${await manifestShaOf(kit)}, not the ${'b'.repeat(64)} --manifest-sha names`));
    assert.deepEqual(startingWith(result, 'TEAM '), [], 'no plan is printed');
    assert.deepEqual(await kit.files.list(teamHomeOf('shop')), []);
  });

  it('writes nothing with --yes when the plan refuses', async () => {
    const kit = await withBundle({ onDisk: shopConfig().replace('lead', 'boss') });
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'WROTE '), []);
    assert.deepEqual(await kit.files.list(teamHomeOf('shop')), []);
  });

  it('refuses --yes where an agent runs it, before it reads the bundle', async () => {
    const kit = await withBundle();
    const argv = ['team', 'import', BUNDLE, '--yes', '--manifest-sha', await manifestShaOf(kit), '--session', 'lead'];
    const result = await kit.run(argv, { self: SELF, env: { CLAUDECODE: '1' } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal('team import', 'CLAUDECODE')}`]);
    assert.deepEqual(await kit.files.list(teamHomeOf('shop')), []);
  });
});

/** A machine with no team yet: an empty kit home and no project pointer, where the person's import is the way in. */
function freshHome(): Promise<CliHarness> {
  return bundleInto(new CliHarness(null, null));
}

describe('teamrig team import on a fresh machine (T6716)', () => {
  it('plans and writes the team in the person\'s own run, with no team or session here', async () => {
    const kit = await freshHome();
    const dry = await kit.run(['team', 'import', BUNDLE], { self: SELF });
    assert.equal(dry.code, EXIT.ok, printed(dry));
    assert.deepEqual(startingWith(dry, 'TEAM '), [`TEAM shop: root, into ${teamHomeOf('shop')}`]);
    const result = await kit.run(['team', 'import', BUNDLE, '--yes', '--manifest-sha', await manifestShaOf(kit)], { self: SELF });
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'WROTE shop:'), ['WROTE shop: 1 file(s) and state/imported.json']);
    assert.equal(await kit.files.read(join(teamHomeOf('shop'), 'config.json')), shopConfig());
  });

  it("takes back the person's import with --undo, still with no session", async () => {
    const kit = await freshHome();
    assert.equal((await kit.run(['team', 'import', BUNDLE, '--yes', '--manifest-sha', await manifestShaOf(kit)], { self: SELF })).code, EXIT.ok);
    const result = await kit.run(['team', 'import', '--undo', 'shop', '--yes'], { self: SELF });
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'UNDONE '), ['UNDONE shop: its folder is gone']);
  });

  it("still needs a session in an agent's run, even its dry run", async () => {
    const result = await (await freshHome()).run(['team', 'import', BUNDLE], { self: SELF, env: { CLAUDECODE: '1' } });
    assert.equal(result.code, EXIT.usage, printed(result));
    assert.match(printed(result), /--session \(or \$TEAMRIG_SESSION\) is required/);
  });
});

describe("teamrig team import of a mapped project's team pointer (T6842)", () => {
  /** The project folder the owner maps on the new machine, as the CLI resolves it. */
  const SHOP = resolve('/', 'code', 'shop');
  const SHOP_POINTER = join(SHOP, TEAM_POINTER);
  const MAP = ['--map', 'project:shop=/code/shop'];

  /** A fresh machine and a bundle of team `shop`, whose repo `shop` is the project its token names. */
  function projectBundle(): Promise<CliHarness> {
    return bundleInto(new CliHarness(null, null), { tokens: ['project:shop'], repos: { shop: { mainCheckout: '{{tr:project:shop}}' } } });
  }

  function ownImport(kit: CliHarness, argv: readonly string[]): Promise<CliResult> {
    return kit.run(['team', 'import', BUNDLE, ...MAP, ...argv], { self: SELF });
  }

  it('lists the pointer it would write on the dry run, and writes nothing', async () => {
    const kit = await projectBundle();
    const dry = await ownImport(kit, []);
    assert.equal(dry.code, EXIT.ok, printed(dry));
    assert.deepEqual(startingWith(dry, 'MARKER '), [`MARKER ${SHOP_POINTER}: writes {"team": "shop"} for project shop`]);
    assert.equal(await kit.files.read(SHOP_POINTER), undefined, 'a dry run writes no pointer');
  });

  it('writes the pointer with --yes, so open in the project finds the team', async () => {
    const kit = await projectBundle();
    const before = await kit.run(['open', 'lead'], { self: SELF, cwd: SHOP });
    assert.match(printed(before), /no team here/, 'the old machine move left open with no team');
    const result = await ownImport(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, `WROTE ${SHOP_POINTER}`), [`WROTE ${SHOP_POINTER}: ties project shop to team shop`]);
    assert.deepEqual(parseObject((await kit.files.read(SHOP_POINTER)) ?? ''), { team: 'shop' });
    const after = await kit.run(['open', 'lead'], { self: SELF, cwd: SHOP });
    assert.doesNotMatch(printed(after), /no team here/, printed(after));
  });

  it('keeps a pointer that ties the project to the same team, and writes nothing over it', async () => {
    const kit = await projectBundle();
    await kit.files.write(SHOP_POINTER, '{"team":"shop"}');
    const result = await ownImport(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'MARKER '), [`MARKER ${SHOP_POINTER}: ties project shop to team shop already, kept`]);
    assert.equal(await kit.files.read(SHOP_POINTER), '{"team":"shop"}');
  });

  it("never writes over another team's pointer: it warns, naming it, and the import goes on", async () => {
    const kit = await projectBundle();
    await kit.files.write(SHOP_POINTER, '{"team": "other"}');
    const result = await ownImport(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'WARN '), [
      `WARN ${SHOP_POINTER} ties ${SHOP} to team other, not shop; the import never writes over it: if the folder is shop's, remove it and write {"team": "shop"} at ${SHOP_POINTER}`,
    ]);
    assert.equal(await kit.files.read(SHOP_POINTER), '{"team": "other"}');
    assert.deepEqual(startingWith(result, 'WROTE shop:'), ['WROTE shop: 1 file(s) and state/imported.json']);
  });

  it('adds the pointer to the git exclude of the repository it lands in, as team create does', async () => {
    const kit = await projectBundle();
    const exclude = join(SHOP, '.git', 'info', 'exclude');
    const pointerGit: PointerGit = { state: () => ({ kind: 'open', exclude }) };
    const dry = await kit.run(['team', 'import', BUNDLE, ...MAP], { self: SELF, pointerGit });
    assert.deepEqual(startingWith(dry, 'WOULD ADD '), [`WOULD ADD ${TEAM_POINTER} to ${exclude}: git ignores it in this clone only, as the team it names exists on this machine only`]);
    const result = await kit.run(['team', 'import', BUNDLE, ...MAP, '--yes', '--manifest-sha', await manifestShaOf(kit)], { self: SELF, pointerGit });
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(await kit.files.read(exclude), `${TEAM_POINTER}\n`);
  });
});

/** Team `shop` imported from a bundle holding a board note, as the owner's `--yes` writes it. */
async function imported(): Promise<CliHarness> {
  const kit = await withBundle({ extra: [{ path: 'notes/board.md', text: 'the board\n' }] });
  const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
  assert.equal(result.code, EXIT.ok, printed(result));
  return kit;
}

function undoOf(kit: CliHarness, argv: readonly string[] = [], session = 'lead'): Promise<CliResult> {
  return kit.run(['team', 'import', '--undo', 'shop', ...argv, '--session', session], { self: SELF });
}

describe('teamrig team import --undo', () => {
  it('prints the dry run of the undo and removes nothing', async () => {
    const kit = await imported();
    const result = await undoOf(kit);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(result.stdout[0], 'DRY RUN nothing is removed');
    assert.match(result.stdout[1] ?? '', /^UNDO shop: import of \S+, manifest [0-9a-f]{64}, in /);
    assert.deepEqual(startingWith(result, 'REMOVE '), ['REMOVE config.json', 'REMOVE notes/board.md']);
    assert.equal(await kit.files.read(join(teamHomeOf('shop'), 'notes', 'board.md')), 'the board\n');
  });

  it('removes the team the import wrote with --yes, its record and folder too', async () => {
    const kit = await imported();
    const result = await undoOf(kit, ['--yes']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(result.stdout.includes('DRY RUN nothing is removed'), false, printed(result));
    assert.deepEqual(startingWith(result, 'REMOVED '), ['REMOVED config.json', 'REMOVED notes/board.md']);
    assert.deepEqual(startingWith(result, 'UNDONE '), ['UNDONE shop: its folder is gone']);
    assert.equal(await kit.files.realPath(teamHomeOf('shop')), undefined);
  });

  it('keeps a file changed since the import and anything it did not write, with the record', async () => {
    const kit = await imported();
    await kit.files.write(join(teamHomeOf('shop'), 'notes', 'board.md'), 'edited here\n');
    await kit.files.write(join(teamHomeOf('shop'), 'notes', 'new.md'), 'made here\n');
    const dry = await undoOf(kit);
    assert.deepEqual(startingWith(dry, 'CHANGED '), ['CHANGED notes/board.md: changed since the import, kept']);
    assert.deepEqual(startingWith(dry, 'EXTRA '), ['EXTRA notes/new.md: not written by the import, kept']);
    const result = await undoOf(kit, ['--yes']);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'REMOVED '), ['REMOVED config.json']);
    assert.deepEqual(startingWith(result, 'KEPT '), ['KEPT notes/board.md', 'KEPT notes/new.md']);
    assert.match(startingWith(result, 'UNDONE ')[0] ?? '', /2 kept, so the folder and its import record stay/);
    assert.notEqual(await kit.files.read(join(teamHomeOf('shop'), 'state', 'imported.json')), undefined);
  });

  it('names each task the team added since the import, which the kept events file holds (T6524)', async () => {
    const created = (id: string): string => toJsonlLine({ v: EVENT_VERSION, type: 'create', id, at: '2030-01-07T09:00:00.000Z', by: 'lead', task: { title: `Task ${id}`, owner: 'lead', source: 'lead', ref: null, priority: 2, due: null, goals: [], week: null, after: [] } });
    const kit = await withBundle({ extra: [{ path: 'state/events.jsonl', text: created('T1') }] });
    const done = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)]);
    assert.equal(done.code, EXIT.ok, printed(done));
    const events = join(teamHomeOf('shop'), 'state', 'events.jsonl');
    await kit.files.write(events, `${(await kit.files.read(events)) ?? ''}${created('T2')}`);
    const dry = await undoOf(kit);
    assert.equal(dry.code, EXIT.ok, printed(dry));
    assert.deepEqual(startingWith(dry, 'CHANGED '), ['CHANGED state/events.jsonl: changed since the import, kept']);
    assert.deepEqual(startingWith(dry, 'ADDED '), ['ADDED T2: added since the import, kept in the changed events file']);
  });

  it('refuses a team with no import record, exit 2', async () => {
    const result = await undoOf(await withBundle());
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /the undo stops: team shop has no import record/);
  });

  it('refuses a <dir> or a bundle flag beside --undo as usage errors', async () => {
    const kit = await imported();
    const withDir = await kit.run(['team', 'import', BUNDLE, '--undo', 'shop', '--session', 'lead'], { self: SELF });
    assert.equal(withDir.code, EXIT.usage, printed(withDir));
    assert.match(printed(withDir), /--undo reads the team's import record, so it takes no <dir>/);
    const withMap = await undoOf(kit, ['--map', 'userHome=/u']);
    assert.equal(withMap.code, EXIT.usage, printed(withMap));
    assert.match(printed(withMap), /--undo reads no bundle, so --map has no use with it/);
  });

  it('refuses a session that is not the lead', async () => {
    const result = await undoOf(await imported(), [], 'alpha');
    assert.equal(result.code, EXIT.refused, printed(result));
  });

  it('refuses --undo --yes where an agent runs it, removing nothing', async () => {
    const kit = await imported();
    const result = await kit.run(['team', 'import', '--undo', 'shop', '--yes', '--session', 'lead'], { self: SELF, env: { CLAUDECODE: '1' } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(result.stdout, [`REFUSED ${settingsWriteRefusal('team import', 'CLAUDECODE')}`]);
    assert.equal(await kit.files.read(join(teamHomeOf('shop'), 'notes', 'board.md')), 'the board\n');
  });
});

describe("teamrig team import of an AI CLI's own files", () => {
  const SKILLS = join(USER_HOME, '.fake-cli', 'skills');
  const SKILL: BundledHostFile = { host: 'claude-code', kind: 'team-skill', project: undefined, path: 'lead-ship/SKILL.md', text: 'the skill\n' };

  /** A host whose move files port names the person's skills folder for the scope's skill names, and keeps the scope. */
  function movingHost(scopes: MoveScope[]): HostSource {
    return () => ({
      ...bareHost(),
      moveFiles: {
        folders: (scope: MoveScope) => {
          scopes.push(scope);
          return [{ kind: 'team-skill', project: undefined, folder: SKILLS, namePrefixes: scope.skillPrefixes }];
        },
      },
    });
  }

  it("plans each file below the folder the host's port names for the imported teams' scope, and writes nothing", async () => {
    const kit = await withBundle({ hosts: [SKILL] });
    const scopes: MoveScope[] = [];
    const result = await importOf(kit, [], 'lead', { shippedHosts: { 'claude-code': shippedHost(movingHost(scopes)) } });
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.equal(scopes[0]?.userHome, USER_HOME);
    assert.ok(scopes[0]?.skillPrefixes.includes('lead-'), scopes[0]?.skillPrefixes.join(','));
    assert.deepEqual(startingWith(result, 'HOST '), [`HOST hosts/claude-code/team-skill/- -> ${SKILLS}: 1 file(s)`]);
    assert.equal(await kit.files.read(join(SKILLS, 'lead-ship', 'SKILL.md')), undefined);
  });

  it('refuses a file already at its target, since the import never overwrites a file of an AI CLI', async () => {
    const kit = await withBundle({ hosts: [SKILL] });
    const target = join(SKILLS, 'lead-ship', 'SKILL.md');
    const probe: PathProbe = { kind: async (path) => (path === target ? 'file' : 'none') };
    // The import joins a target with the rules of the platform it runs on, as `join` built the folder here.
    const result = await importOf(kit, [], 'lead', { shippedHosts: { 'claude-code': shippedHost(movingHost([])) }, probe, platform: process.platform });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'REFUSED '), [
      `REFUSED ${target}: is there already; the import never overwrites a file of claude-code`,
      'REFUSED the import stops: 1 refusal(s); nothing was written',
    ]);
  });

  it("writes each file with --yes once the team is in, and lists it in the team's import record", async () => {
    const kit = await withBundle({ hosts: [SKILL] });
    const options: RunOptions = { shippedHosts: { 'claude-code': shippedHost(movingHost([])) }, platform: process.platform };
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)], 'lead', options);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'WROTE '), ['WROTE shop: 1 file(s) and state/imported.json', `WROTE HOST hosts/claude-code/team-skill/- -> ${SKILLS}: 1 file(s)`]);
    assert.equal(await kit.files.read(join(SKILLS, 'lead-ship', 'SKILL.md')), 'the skill\n');
    const record = (await kit.files.read(join(teamHomeOf('shop'), 'state', 'imported.json'))) ?? '';
    assert.match(record, /"hostFiles": \[\s*\{\s*"host": "claude-code",\s*"kind": "team-skill",\s*"path": "lead-ship\/SKILL\.md"/);
  });

  it('takes the files back with the team on --undo --yes, finding their folder through the port again', async () => {
    const kit = await withBundle({ hosts: [SKILL] });
    const options: RunOptions = { self: SELF, shippedHosts: { 'claude-code': shippedHost(movingHost([])) }, platform: process.platform };
    assert.equal((await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)], 'lead', options)).code, EXIT.ok);
    const target = join(SKILLS, 'lead-ship', 'SKILL.md');
    const dry = await kit.run(['team', 'import', '--undo', 'shop', '--session', 'lead'], options);
    assert.equal(dry.code, EXIT.ok, printed(dry));
    assert.deepEqual(startingWith(dry, 'REMOVE '), ['REMOVE config.json', `REMOVE ${target}`]);
    const result = await kit.run(['team', 'import', '--undo', 'shop', '--yes', '--session', 'lead'], options);
    assert.equal(result.code, EXIT.ok, printed(result));
    assert.deepEqual(startingWith(result, 'REMOVED '), [`REMOVED ${target}`, 'REMOVED config.json']);
    assert.deepEqual(startingWith(result, 'UNDONE '), ['UNDONE shop: its folder is gone']);
    assert.equal(await kit.files.read(target), undefined);
  });

  it('refuses the undo of a file whose host names no folder for it here any more', async () => {
    const kit = await withBundle({ hosts: [SKILL] });
    const importing: RunOptions = { shippedHosts: { 'claude-code': shippedHost(movingHost([])) }, platform: process.platform };
    assert.equal((await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)], 'lead', importing)).code, EXIT.ok);
    const result = await kit.run(['team', 'import', '--undo', 'shop', '--session', 'lead'], { self: SELF, shippedHosts: { 'claude-code': shippedHost(() => bareHost()) } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /the undo stops: claude-code names no team-skill folder on this machine, so lead-ship\/SKILL\.md cannot be found/);
  });

  it('stops at a file that appeared since the dry run, naming the undo that takes back what was written', async () => {
    const kit = await withBundle({ hosts: [SKILL] });
    await kit.files.write(join(SKILLS, 'lead-ship', 'SKILL.md'), 'made meanwhile\n');
    const probe: PathProbe = { kind: async () => 'none' };
    const options: RunOptions = { shippedHosts: { 'claude-code': shippedHost(movingHost([])) }, probe, platform: process.platform };
    const result = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)], 'lead', options);
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.match(printed(result), /appeared since the dry run; the import never overwrites a file of claude-code; team import --undo shop takes back what was written/);
    assert.equal(await kit.files.read(join(SKILLS, 'lead-ship', 'SKILL.md')), 'made meanwhile\n');
    assert.notEqual(await kit.files.read(join(teamHomeOf('shop'), 'state', 'imported.json')), undefined);
  });

  it('refuses the files of a host this teamrig does not ship, or whose port moves none, with its notice', async () => {
    const other: BundledHostFile = { ...SKILL, host: 'antigravity-cli' };
    const kit = await withBundle({ hosts: [SKILL, other] });
    const result = await importOf(kit, [], 'lead', { shippedHosts: { 'claude-code': shippedHost(() => bareHost()) } });
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'REFUSED hosts/'), [
      'REFUSED hosts/claude-code: no file of the host moves with a team; its files cannot go in on this machine',
      'REFUSED hosts/antigravity-cli: is not a host this teamrig ships; its files cannot go in on this machine',
    ]);
  });
});

describe('teamrig team import on a machine whose restore no logon entry starts (T6908)', () => {
  function withLogon(logon: FakeLogonEntry | undefined): RunOptions {
    return { restore: { ...quietRestore(), logon } };
  }

  it('names the restore install as the next step, in the dry run and the write', async () => {
    const kit = await withBundle();
    const dry = await importOf(kit, [], 'lead', withLogon(new FakeLogonEntry()));
    assert.equal(dry.code, EXIT.ok, printed(dry));
    assert.deepEqual(startingWith(dry, 'NEXT '), [RESTORE_NEXT_LINE]);
    assert.equal(RESTORE_NEXT_LINE, 'NEXT on this machine: teamrig restore install --yes, so a restart brings the sessions back');
    const written = await importOf(kit, ['--yes', '--manifest-sha', await manifestShaOf(kit)], 'lead', withLogon(new FakeLogonEntry()));
    assert.equal(written.code, EXIT.ok, printed(written));
    assert.equal(written.stdout.at(-1), RESTORE_NEXT_LINE);
  });

  it('says nothing of it when the entry is there, restore uninstall took it out, or the system has none', async () => {
    const present = await importOf(await withBundle(), [], 'lead', withLogon(new FakeLogonEntry('"conhost.exe" --headless "node" "check.js"')));
    const none = await importOf(await withBundle(), [], 'lead', withLogon(undefined));
    const optedOut = await withBundle();
    const record = { v: LAUNCHER_RECORD_FORMAT, version: KIT_VERSION, at: '2030-01-08T09:00:00.000Z', registered: [], found: [], uninstalled: true };
    await optedOut.files.write(launcherRecordPath(KIT), `${JSON.stringify(record, null, 2)}\n`);
    const uninstalled = await importOf(optedOut, [], 'lead', withLogon(new FakeLogonEntry()));
    for (const result of [present, none, uninstalled]) {
      assert.equal(result.code, EXIT.ok, printed(result));
      assert.deepEqual(startingWith(result, 'NEXT '), [], printed(result));
    }
  });

  it('says nothing of it when the plan refuses', async () => {
    const result = await importOf(await withBundle({ onDisk: shopConfig().replace('lead', 'boss') }), [], 'lead', withLogon(new FakeLogonEntry()));
    assert.equal(result.code, EXIT.refused, printed(result));
    assert.deepEqual(startingWith(result, 'NEXT '), []);
  });
});

/** The sha256 of the bundle's manifest bytes, as team export prints it. */
async function manifestShaOf(kit: CliHarness): Promise<string> {
  return sha256Of(Buffer.from((await kit.files.read(join(BUNDLE, BUNDLE_MANIFEST))) ?? '', 'utf8'));
}
