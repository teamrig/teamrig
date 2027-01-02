import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseVersion } from '../core/release-version.ts';
import { CLIENT_MANIFEST, clientFileHash } from '../exec/client-integrity.ts';
import { MemoryLauncherFiles } from '../testing/memory-launcher-files.ts';
import { kitCurrentPath, kitCurrentRecordPath, kitSourcePath, kitVersionFolder, kitVersionsFolder } from './kit-versions.ts';
import {
  watchStdoutWrites,
  BLOCK_REASON_MARK,
  BLOCK_REPLIES,
  type BlockReplies,
  blockReply,
  checkInstall,
  checkKept,
  ENTRY_FLAG,
  EVENT_FLAG,
  failureExit,
  folderFault,
  HASH_CONCURRENCY,
  isHookAnswer,
  isRelease,
  isWholeBlock,
  keptFix,
  keptSourcePath,
  keptVersionAsked,
  keptVersions,
  launch,
  LAUNCHER_ENTRIES,
  type LauncherProcess,
  type LauncherStat,
  LIST_PATH,
  parseBlockReplies,
  parseVerified,
  readWords,
  textHash,
  VERIFIED_NAME,
} from './launcher.ts';

const KIT = join('/home/me/.teamrig/kit');
const VERSION = '1.2.3';
const FOLDER = join(KIT, 'versions', VERSION);
const LAUNCHER_HASH = 'a'.repeat(64);
const MAIN = 'dist/cli/main.js';

const SHIPPED: Readonly<Record<string, string>> = {
  'dist/cli/main.js': 'export {};\n',
  'dist/cli/guard-main.js': 'export const guard = 1;\n',
  'dist/statusline/entry-main.js': 'export const line = 3;\n',
  'dist/core/words.js': 'export const words = 2;\r\n',
};

/** A runtime dependency as the build copies it (tools/build/vendor.ts): its package.json, its .js and its license. */
const VENDORED: Readonly<Record<string, string>> = {
  'dist/node_modules/@scope/dep/package.json': '{"name":"@scope/dep","version":"1.0.0"}\n',
  'dist/node_modules/@scope/dep/index.js': 'exports.dep = 1;\n',
  'dist/node_modules/@scope/dep/LICENSE': 'Apache License\n',
};

/** A kit home with one intact version, `current` naming it, and its record matching its list. */
function installed(): MemoryLauncherFiles {
  return installedWith(SHIPPED);
}

/** A kit home with one intact version of `shipped`, each file in its list, `current` naming it, its record matching. */
function installedWith<F extends MemoryLauncherFiles>(shipped: Readonly<Record<string, string>>, files: F): F;
function installedWith(shipped: Readonly<Record<string, string>>): MemoryLauncherFiles;
function installedWith(shipped: Readonly<Record<string, string>>, files = new MemoryLauncherFiles()): MemoryLauncherFiles {
  const list: Record<string, string> = {};
  for (const [path, text] of Object.entries(shipped)) {
    files.put(join(FOLDER, path), text);
    list[path] = textHash(text);
  }
  const listText = `${JSON.stringify({ files: list }, null, 2)}\n`;
  files.put(join(FOLDER, LIST_PATH), listText);
  files.put(join(KIT, 'current'), `${VERSION}\n`);
  files.put(join(KIT, 'current.json'), JSON.stringify({ format: 1, version: VERSION, listHash: textHash(listText), source: { kind: 'claude-code-plugin' }, pinned: false }));
  return files;
}

/**
 * Memory files whose each stat waits `ticks(path)` event-loop turns, counting the stats in flight: stats run one after
 * another never see a second one start.
 */
class SlowStatFiles extends MemoryLauncherFiles {
  peak = 0;
  private inFlight = 0;
  private readonly ticks: (path: string) => number;

  constructor(ticks: (path: string) => number = () => 1) {
    super();
    this.ticks = ticks;
  }

  override async stat(path: string): Promise<LauncherStat | undefined> {
    this.inFlight += 1;
    this.peak = Math.max(this.peak, this.inFlight);
    try {
      for (let tick = 0; tick < this.ticks(path); tick += 1) await new Promise<void>((resolve) => setImmediate(resolve));
      return await super.stat(path);
    } finally {
      this.inFlight -= 1;
    }
  }
}

const KEPT = '1.2.0';
const KEPT_FOLDER = join(KIT, 'versions', KEPT);

/** Keeps `version` of SHIPPED beside the current one, as `kit use` leaves it: its folder, list and source record. */
function keep(files: MemoryLauncherFiles, version: string, record: string | undefined = undefined): string {
  const folder = join(KIT, 'versions', version);
  const list: Record<string, string> = {};
  for (const [path, text] of Object.entries(SHIPPED)) {
    files.put(join(folder, path), text);
    list[path] = textHash(text);
  }
  const listText = `${JSON.stringify({ files: list }, null, 2)}\n`;
  files.put(join(folder, LIST_PATH), listText);
  files.put(keptSourcePath(KIT, version), record ?? JSON.stringify({ source: { kind: 'claude-code-plugin' }, listHash: textHash(listText) }));
  return folder;
}

/** An install whose current is broken (a changed main.js), with KEPT kept intact. */
function brokenWithKept(): MemoryLauncherFiles {
  const files = installed();
  files.put(join(FOLDER, MAIN), 'changed');
  keep(files, KEPT);
  return files;
}

describe('the launcher repeats what teamrig holds', () => {
  it('hashes a file as the build lists it, CRLF read as LF', () => {
    for (const text of ['a\r\nb\n', '', 'x']) assert.equal(textHash(text), clientFileHash(text));
  });

  it('reads the list where the build writes it', () => {
    assert.equal(LIST_PATH, CLIENT_MANIFEST);
  });

  it('names the records where the kit writes them', () => {
    assert.equal(join(KIT, 'current'), kitCurrentPath(KIT));
    assert.equal(join(KIT, 'current.json'), kitCurrentRecordPath(KIT));
    assert.equal(FOLDER, kitVersionFolder(KIT, VERSION));
    assert.equal(join(KIT, 'versions'), kitVersionsFolder(KIT));
    assert.equal(keptSourcePath(KIT, VERSION), kitSourcePath(KIT, VERSION));
  });

  it('takes the versions the release parser takes', () => {
    for (const text of ['1.2.3', '0.0.0', '10.20.30', '01.2.3', '1.2', '1.2.3+4', '1.2.3-pre','../1.2.3', '1.2.3 ', 'v1.2.3', '']) {
      assert.equal(isRelease(text), parseVersion(text) !== undefined, text);
    }
  });

  it('imports only Node modules, as it runs before any teamrig file is checked', async () => {
    const source = await readFile(new URL('./launcher.ts', import.meta.url), 'utf8');
    const imports = [...source.matchAll(/^import [^;]*? from '([^']+)';$/gm)].map((match) => match[1]);
    assert.ok(imports.length > 0);
    for (const name of imports) assert.match(name ?? '', /^node:/);
  });
});

describe('checkInstall', () => {
  it('gives the entry of an intact install', async () => {
    assert.deepEqual(await checkInstall(installed(), KIT, MAIN, LAUNCHER_HASH), { kind: 'intact', entry: join(FOLDER, MAIN) });
  });

  it('refuses with no current, or one naming no plain version', async () => {
    for (const current of [undefined, '', '../1.2.3', '1.2.3/../../x', 'latest']) {
      const files = installed();
      if (current === undefined) files.put(join(KIT, 'current'), '\n');
      else files.put(join(KIT, 'current'), current);
      assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'no teamrig installed' }, String(current));
    }
  });

  it('refuses a record naming another version, a changed list or a broken record', async () => {
    const otherVersion = installed();
    otherVersion.put(join(KIT, 'current.json'), JSON.stringify({ version: '1.2.4', listHash: textHash(otherVersion.text(join(FOLDER, LIST_PATH)) ?? '') }));
    const changedList = installed();
    changedList.put(join(FOLDER, LIST_PATH), `${changedList.text(join(FOLDER, LIST_PATH)) ?? ''} `);
    const notJson = installed();
    notJson.put(join(KIT, 'current.json'), '{');
    for (const files of [otherVersion, changedList, notJson]) {
      assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'install record changed' });
    }
  });

  it('refuses a version folder or entry whose real path leaves versions/', async () => {
    const folderMoved = installed();
    folderMoved.links.set(FOLDER, join('/elsewhere'));
    folderMoved.addFolder(join('/elsewhere/dist'));
    const entryMoved = installed();
    entryMoved.links.set(join(FOLDER, MAIN), join('/elsewhere/main.js'));
    entryMoved.put(join('/elsewhere/main.js'), 'export {};\n');
    for (const files of [folderMoved, entryMoved]) {
      assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files moved' });
    }
  });

  it('refuses a file in dist/ the list does not name, and any node_modules folder', async () => {
    const stray = installed();
    stray.put(join(FOLDER, 'dist/cli/extra.js'), 'x');
    const modules = installed();
    modules.addFolder(join(FOLDER, 'node_modules'));
    const link = installed();
    link.links.set(join(FOLDER, 'dist/cli/linked.js'), join(FOLDER, 'dist/cli/main.js'));
    assert.deepEqual(await checkInstall(stray, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: dist/cli/extra.js not in the list' });
    assert.deepEqual(await checkInstall(modules, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: node_modules not in the list' });
    assert.deepEqual(await checkInstall(link, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: dist/cli/linked.js not in the list' });
  });

  it('lets be a file outside dist/ the list does not name, as Node loads no code from there, but not a node_modules there', async () => {
    const root = installed();
    root.put(join(FOLDER, 'notes.txt'), 'x');
    const hooks = installed();
    hooks.put(join(FOLDER, 'hooks/extra.json'), '{}');
    const nested = installed();
    nested.addFolder(join(FOLDER, 'hooks/node_modules'));
    for (const files of [root, hooks]) {
      assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'intact', entry: join(FOLDER, MAIN) });
    }
    assert.deepEqual(await checkInstall(nested, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: hooks/node_modules not in the list' });
  });

  it('runs a version whose build copied its runtime dependencies into dist/node_modules, each file listed', async () => {
    const files = installedWith({ ...SHIPPED, ...VENDORED });
    assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'intact', entry: join(FOLDER, MAIN) });
  });

  it('refuses a file in dist/node_modules the list does not name, or a vendored file that changed', async () => {
    const extra = installedWith({ ...SHIPPED, ...VENDORED });
    extra.put(join(FOLDER, 'dist/node_modules/@scope/dep/planted.js'), 'x');
    const changed = installedWith({ ...SHIPPED, ...VENDORED });
    changed.put(join(FOLDER, 'dist/node_modules/@scope/dep/index.js'), 'exports.dep = 2;\n');
    assert.deepEqual(await checkInstall(extra, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: dist/node_modules/@scope/dep/planted.js not in the list' });
    assert.deepEqual(await checkInstall(changed, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: dist/node_modules/@scope/dep/index.js' });
  });

  it('refuses a node_modules anywhere but dist/node_modules, even one whose files the list names', async () => {
    for (const folder of ['node_modules/@scope/dep', 'dist/cli/node_modules/@scope/dep', 'dist/node_modules/@scope/dep/node_modules/inner', 'hooks/node_modules/dep']) {
      const path = `${folder}/index.js`;
      const files = installedWith({ ...SHIPPED, [path]: 'exports.x = 1;\n' });
      const why = await checkInstall(files, KIT, MAIN, LAUNCHER_HASH);
      assert.equal(why.kind, 'broken', folder);
      assert.match(why.kind === 'broken' ? why.why : '', /^teamrig files changed: .*node_modules.* not in the list$/, folder);
    }
  });

  it('refuses a listed file that changed or is gone, naming it', async () => {
    const files = installed();
    files.put(join(FOLDER, 'dist/core/words.js'), 'export const words = 3;\n');
    assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: dist/core/words.js' });
  });

  it('hashes each file once, then trusts unchanged stats for the same list and launcher', async () => {
    const files = installed();
    assert.equal((await checkInstall(files, KIT, MAIN, LAUNCHER_HASH)).kind, 'intact');
    assert.ok(parseVerified(files.text(join(FOLDER, VERIFIED_NAME))));
    files.reads.length = 0;
    assert.equal((await checkInstall(files, KIT, MAIN, LAUNCHER_HASH)).kind, 'intact');
    assert.ok(!files.reads.includes(join(FOLDER, MAIN)), 'an unchanged file is not hashed again');
  });

  it('hashes again when a file’s time changes, and refuses a changed one', async () => {
    const files = installed();
    await checkInstall(files, KIT, MAIN, LAUNCHER_HASH);
    files.put(join(FOLDER, MAIN), 'export {}; \n');
    assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: `teamrig files changed: ${MAIN}` });
  });

  it('misses the whole cache for another launcher, or when it is corrupt', async () => {
    const files = installed();
    await checkInstall(files, KIT, MAIN, LAUNCHER_HASH);
    files.putKeepingStats(join(FOLDER, MAIN), 'export {}!\n');
    assert.equal((await checkInstall(files, KIT, MAIN, LAUNCHER_HASH)).kind, 'intact', 'kept stats pass on the cache');
    assert.deepEqual(await checkInstall(files, KIT, MAIN, 'b'.repeat(64)), { kind: 'broken', why: `teamrig files changed: ${MAIN}` });
    files.put(join(FOLDER, VERIFIED_NAME), '{"listHash":');
    assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: `teamrig files changed: ${MAIN}` });
  });

  it('stats the listed files several at once, never past HASH_CONCURRENCY (T7214)', async () => {
    const many: Record<string, string> = { ...SHIPPED };
    for (let index = 0; index < HASH_CONCURRENCY * 3; index += 1) many[`dist/many/file-${index}.js`] = `export const n = ${index};\n`;
    const files = installedWith(many, new SlowStatFiles());
    assert.equal((await checkInstall(files, KIT, MAIN, LAUNCHER_HASH)).kind, 'intact');
    assert.ok(files.peak > 1, `peak ${files.peak}`);
    assert.ok(files.peak <= HASH_CONCURRENCY, `peak ${files.peak}`);
  });

  it('names changed files in the list order, whichever stat ends first', async () => {
    const files = installedWith(SHIPPED, new SlowStatFiles((path) => (path.endsWith('main.js') ? 5 : 0)));
    files.put(join(FOLDER, MAIN), 'changed');
    files.put(join(FOLDER, 'dist/core/words.js'), 'changed');
    assert.deepEqual(await checkInstall(files, KIT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: `teamrig files changed: ${MAIN}, dist/core/words.js` });
  });

  it('never caches the stray-file walk', async () => {
    const files = installed();
    await checkInstall(files, KIT, MAIN, LAUNCHER_HASH);
    files.put(join(FOLDER, 'dist/late.js'), 'x');
    assert.equal((await checkInstall(files, KIT, MAIN, LAUNCHER_HASH)).kind, 'broken');
  });
});

describe('folderFault', () => {
  it('passes a built folder whose every dist file, vendored ones too, its list names', async () => {
    assert.equal(await folderFault(installedWith({ ...SHIPPED, ...VENDORED }), FOLDER), undefined);
  });

  it('names what the launcher would refuse: a stray file, a node_modules outside dist/, a changed file', async () => {
    const stray = installedWith({ ...SHIPPED, ...VENDORED });
    stray.put(join(FOLDER, 'dist/node_modules/@scope/dep/unlisted.js'), 'x');
    const modules = installed();
    modules.addFolder(join(FOLDER, 'node_modules'));
    const changed = installed();
    changed.put(join(FOLDER, MAIN), 'export const changed = 1;\n');
    assert.equal(await folderFault(stray, FOLDER), 'teamrig files changed: dist/node_modules/@scope/dep/unlisted.js not in the list');
    assert.equal(await folderFault(modules, FOLDER), 'teamrig files changed: node_modules not in the list');
    assert.equal(await folderFault(changed, FOLDER), `teamrig files changed: ${MAIN}`);
  });

  it('refuses a folder with no list, or one that is no list of hashes', async () => {
    const missing = installed();
    missing.remove(join(FOLDER, LIST_PATH));
    const broken = installed();
    broken.put(join(FOLDER, LIST_PATH), '{"files":{}}');
    for (const files of [missing, broken]) assert.equal(await folderFault(files, FOLDER), `${LIST_PATH} is missing or not a list of file hashes`);
  });

  it('hashes every file and writes no speed cache', async () => {
    const files = installed();
    assert.equal(await folderFault(files, FOLDER), undefined);
    assert.equal(files.text(join(FOLDER, VERIFIED_NAME)), undefined);
    for (const path of Object.keys(SHIPPED)) assert.ok(files.reads.includes(join(FOLDER, path)), path);
  });
});

describe('checkKept', () => {
  it('gives the entry of an intact kept version, whatever current holds', async () => {
    assert.deepEqual(await checkKept(brokenWithKept(), KIT, KEPT, MAIN, LAUNCHER_HASH), { kind: 'intact', entry: join(KEPT_FOLDER, MAIN) });
  });

  it('refuses a word that is no release, and a version with no source record or a broken one', async () => {
    const noRecord = brokenWithKept();
    noRecord.remove(keptSourcePath(KIT, KEPT));
    const badRecord = installed();
    keep(badRecord, KEPT, '{');
    assert.deepEqual(await checkKept(brokenWithKept(), KIT, '../1.2.3', MAIN, LAUNCHER_HASH), { kind: 'broken', why: '../1.2.3 is no release version' });
    for (const files of [noRecord, badRecord]) assert.deepEqual(await checkKept(files, KIT, KEPT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: `${KEPT} is not kept` });
  });

  it('refuses a kept version whose list is not the one its record holds, or whose files changed', async () => {
    const otherList = installed();
    keep(otherList, KEPT, JSON.stringify({ source: { kind: 'claude-code-plugin' }, listHash: 'b'.repeat(64) }));
    const changed = brokenWithKept();
    changed.put(join(KEPT_FOLDER, 'dist/core/words.js'), 'export const words = 9;\n');
    assert.deepEqual(await checkKept(otherList, KIT, KEPT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'install record changed' });
    assert.deepEqual(await checkKept(changed, KIT, KEPT, MAIN, LAUNCHER_HASH), { kind: 'broken', why: 'teamrig files changed: dist/core/words.js' });
  });
});

describe('keptVersions', () => {
  it('lists each kept release newest first, current and folders with no source record left out', async () => {
    const files = installed();
    files.put(keptSourcePath(KIT, VERSION), '{}');
    for (const version of ['1.2.0', '0.9.10', '1.10.0', '0.10.1']) keep(files, version);
    files.addFolder(join(KIT, 'versions', '1.1.0'));
    files.addFolder(join(KIT, 'versions', 'scratch'));
    files.put(keptSourcePath(KIT, 'scratch'), '{}');
    assert.deepEqual(await keptVersions(files, KIT), ['1.10.0', '1.2.0', '0.10.1', '0.9.10']);
  });

  it('lists none when versions/ is missing', async () => {
    assert.deepEqual(await keptVersions(new MemoryLauncherFiles(), KIT), []);
  });
});

describe('keptVersionAsked', () => {
  const asked = (rest: readonly string[]): string | undefined => keptVersionAsked({ entry: MAIN, event: undefined, rest });

  it('reads the version of a kit use that names one', () => {
    assert.equal(asked(['kit', 'use', KEPT, '--yes']), KEPT);
    assert.equal(asked(['kit', 'use', KEPT]), KEPT);
  });

  it('reads no version from any other call', () => {
    for (const rest of [['kit', 'use', '--latest', '--yes'], ['kit', 'use'], ['kit', 'use', '../1.2.0'], ['kit', 'install', KEPT], ['list'], ['hook', 'kit', 'use', KEPT], []]) {
      assert.equal(asked(rest), undefined, rest.join(' '));
    }
  });
});

describe('keptFix', () => {
  it('names the kept versions, the versions command when none were read, and a new install when none is kept', () => {
    assert.equal(keptFix(['1.2.0', '1.1.0']), 'run teamrig kit use <version> --yes naming a kept version: 1.2.0, 1.1.0');
    assert.equal(keptFix(undefined), 'run teamrig kit use <version> --yes naming a kept version (teamrig kit versions lists them)');
    assert.equal(keptFix([]), 'no other version is kept, so install teamrig again');
  });
});

describe('readWords', () => {
  it('takes the launcher flags off the front and keeps the CLI words', () => {
    assert.deepEqual(readWords([ENTRY_FLAG, 'guard-main', EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard', '--host', 'codex-cli']), {
      entry: LAUNCHER_ENTRIES.get('guard-main'),
      event: 'PreToolUse',
      rest: ['hook', 'exec-guard', '--host', 'codex-cli'],
    });
    assert.deepEqual(readWords(['list', EVENT_FLAG, 'x']), { entry: MAIN, event: undefined, rest: ['list', EVENT_FLAG, 'x'] });
  });

  it('reads an entry it does not know as none', () => {
    assert.equal(readWords([ENTRY_FLAG, '../../evil', 'hook']).entry, undefined);
  });
});

describe('failureExit', () => {
  const hook = (event: string | undefined): ReturnType<typeof readWords> => ({ entry: MAIN, event, rest: ['hook', 'x'] });

  it('ends a shell call 1', () => {
    assert.equal(failureExit({ entry: MAIN, event: undefined, rest: ['list'] }, 'why').code, 1);
  });

  it('lets context events and PostToolUse go on, saying what is off', () => {
    for (const event of ['SessionStart', 'Stop', 'SubagentStop', 'Notification', 'PreCompact', 'SessionEnd']) assert.equal(failureExit(hook(event), 'why').code, 0, event);
    const after = failureExit(hook('PostToolUse'), 'why');
    assert.equal(after.code, 0);
    assert.match(after.note, /secret redaction/);
  });

  it('blocks a prompt, a guard event, and an unknown or missing event', () => {
    for (const event of ['UserPromptSubmit', 'PreToolUse', 'PermissionRequest', 'Something', undefined]) assert.equal(failureExit(hook(event), 'why').code, 2, String(event));
  });

  it('says why and the way out, the kept versions named when read', () => {
    assert.equal(failureExit({ entry: MAIN, event: undefined, rest: ['list'] }, 'why', [KEPT]).note, `teamrig: why; ${keptFix([KEPT])}`);
    assert.equal(failureExit({ entry: MAIN, event: undefined, rest: ['list'] }, 'why').note, `teamrig: why; ${keptFix(undefined)}`);
  });

  it('reads only 0 and 2 as hook answers', () => {
    assert.deepEqual([0, 1, 2, 3, 130].map(isHookAnswer), [true, false, true, false, false]);
  });
});

/** A host whose PreToolUse block is a printed reply, as the build writes one into the launcher. */
const REPLYING: BlockReplies = parseBlockReplies(JSON.stringify({ replying: { PreToolUse: `{"refuse":"${BLOCK_REASON_MARK}"}` } }));

describe('the block replies', () => {
  it('leave out what does not read as a reply with a place for the reason', () => {
    for (const text of ['', 'no json', '[]', '{}', 'null']) assert.equal(parseBlockReplies(text).size, 0, text);
    const read = parseBlockReplies(JSON.stringify({ a: 'text', b: { PreToolUse: 1, Stop: '{"refuse":"no mark"}' }, c: { Stop: BLOCK_REASON_MARK } }));
    assert.deepEqual([...read].map(([host, events]) => [host, [...events.keys()]]), [['a', []], ['b', []], ['c', ['Stop']]]);
  });

  it('give the host and event their reply, the reason written as JSON text', () => {
    const reason = 'say "no"\n$& C:\\x';
    assert.deepEqual(JSON.parse(blockReply(REPLYING, ['hook', 'x', '--host', 'replying'], 'PreToolUse', reason) ?? ''), { refuse: reason });
  });

  it('give none for another host, event, or a line that names no host', () => {
    assert.equal(blockReply(REPLYING, ['hook', 'x', '--host', 'other'], 'PreToolUse', 'r'), undefined);
    assert.equal(blockReply(REPLYING, ['hook', 'x', '--host', 'replying'], 'Stop', 'r'), undefined);
    assert.equal(blockReply(REPLYING, ['hook', 'x', '--host', 'replying'], undefined, 'r'), undefined);
    assert.equal(blockReply(REPLYING, ['hook', 'x', '--host'], 'PreToolUse', 'r'), undefined);
    assert.equal(blockReply(REPLYING, ['hook', 'x'], 'PreToolUse', 'r'), undefined);
  });

  it('know a whole refusal of the host by its fields, whatever its reason and the hook’s own additions', () => {
    const template = `{"on":"PreToolUse","out":{"decision":"deny","why":"${BLOCK_REASON_MARK}"}}`;
    const whole = '{"on":"PreToolUse","out":{"decision":"deny","why":"no push"}}';
    for (const output of [whole, `${whole}\n`, '{"note":"n","out":{"why":"no push","decision":"deny","more":1},"on":"PreToolUse"}']) {
      assert.equal(isWholeBlock(template, output), true, output);
    }
    for (const output of [
      '',
      whole.slice(0, -1),
      `${whole}\n${whole}\n`,
      whole.replace('deny', 'allow'),
      whole.replace('no push', ' '),
      '{"on":"PreToolUse","out":{"decision":"deny"}}',
      '{"on":"PreToolUse","out":"deny"}',
      '[]',
    ]) {
      assert.equal(isWholeBlock(template, output), false, output);
    }
    assert.equal(isWholeBlock(BLOCK_REASON_MARK, whole), false);
  });

  it('are empty in a checkout, which no build has filled', () => {
    assert.equal(BLOCK_REPLIES.size, 0);
  });
});

describe('watchStdoutWrites', () => {
  /** A `writeSync` that takes `taken` bytes of each write, watched, and the files it was asked to write to. */
  function watchedFs() {
    const seen: number[] = [];
    const state = { taken: 0, shared: 0 };
    const fs = {
      writeSync: (fd: number, _data: string | NodeJS.ArrayBufferView, _at?: number | object | null, _encoding?: string | number | null): number => {
        seen.push(fd);
        return state.taken;
      },
    };
    const output = watchStdoutWrites(fs, () => {
      state.shared += 1;
    });
    return { fs, seen, state, output };
  }

  it('gives the bytes standard output took, and passes every write on', () => {
    const { fs, seen, state, output } = watchedFs();
    assert.equal(state.shared, 1);
    fs.writeSync(1, 'none taken');
    state.taken = 3;
    assert.equal(fs.writeSync(2, 'err'), 3);
    assert.equal(output(), '');
    assert.equal(fs.writeSync(1, 'abcdef'), 3);
    assert.equal(fs.writeSync(1, Buffer.from('abcdef'), 3), 3);
    assert.equal(fs.writeSync(1, Buffer.from('ghi')), 3);
    assert.equal(output(), 'abcdefghi');
    assert.deepEqual(seen, [1, 2, 1, 1, 1]);
  });

  it('gives a character split over two writes whole, and keeps the bytes as they were when written', () => {
    const { fs, state, output } = watchedFs();
    const bytes = Buffer.from('é!');
    state.taken = 1;
    fs.writeSync(1, bytes, 0);
    fs.writeSync(1, bytes, 1);
    fs.writeSync(1, bytes, 2);
    bytes.fill(0);
    assert.equal(output(), 'é!');
  });

  it('gives undefined once a write came in a form it does not read', () => {
    const { fs, state, output } = watchedFs();
    state.taken = 2;
    fs.writeSync(1, 'ab');
    fs.writeSync(1, Buffer.from('cd'), { offset: 0 });
    assert.equal(output(), undefined);
  });

  it('reads a string written as utf8 by name, and gives undefined for one in another encoding', () => {
    const named = watchedFs();
    named.state.taken = 2;
    named.fs.writeSync(1, 'é', null, 'utf8');
    named.fs.writeSync(1, 'é', null, 'utf-8');
    named.fs.writeSync(1, 'é', null, null);
    assert.equal(named.output(), 'ééé');
    const other = watchedFs();
    other.state.taken = 1;
    other.fs.writeSync(1, 'é', null, 'latin1');
    assert.equal(other.output(), undefined);
  });
});

interface FakeProcess extends LauncherProcess {
  runs: [string, readonly string[]][];
  errors: string[];
  replies: string[];
  exits: number[];
  fix?: (code: number) => number;
}

/** A process for `launch`, recording what it ran, wrote and how it ended. */
function fakeProcess(argv: readonly string[], files: MemoryLauncherFiles, run?: () => Promise<void>, over: Partial<LauncherProcess> = {}): FakeProcess {
  const host: FakeProcess = {
    argv,
    kitHome: KIT,
    launcherHash: LAUNCHER_HASH,
    files,
    runs: [],
    errors: [],
    replies: [],
    exits: [],
    blockReplies: REPLYING,
    run: async (entry, words) => {
      host.runs.push([entry, words]);
      await run?.();
    },
    writeError: (text) => host.errors.push(text),
    writeReply: (text) => {
      host.replies.push(text);
    },
    output: () => host.replies.join(''),
    onEnd: (fix) => {
      host.fix = fix;
    },
    exit: (code) => host.exits.push(code),
    ...over,
  };
  return host;
}

describe('launch', () => {
  it('runs the entry of an intact install with the CLI words', async () => {
    const host = fakeProcess([ENTRY_FLAG, 'guard-main', EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard'], installed());
    await launch(host);
    assert.deepEqual(host.runs, [[join(FOLDER, 'dist/cli/guard-main.js'), ['hook', 'exec-guard']]]);
    assert.deepEqual(host.exits, []);
  });

  it("runs the status line's lean entry of an intact install, checked as every entry is (T6808)", async () => {
    const host = fakeProcess([ENTRY_FLAG, 'statusline', '--pass'], installed());
    await launch(host);
    assert.deepEqual(host.runs, [[join(FOLDER, 'dist/statusline/entry-main.js'), ['--pass']]]);
    assert.deepEqual(host.exits, []);
  });

  it('blocks a guard event on a broken install and runs nothing', async () => {
    const files = installed();
    files.put(join(FOLDER, MAIN), 'changed');
    const host = fakeProcess([EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard'], files);
    await launch(host);
    assert.deepEqual(host.runs, []);
    assert.deepEqual(host.exits, [2]);
    assert.match(host.errors.join(''), /teamrig files changed: dist\/cli\/main\.js/);
  });

  it('refuses an entry word it does not know', async () => {
    const host = fakeProcess([ENTRY_FLAG, 'other', EVENT_FLAG, 'PreToolUse', 'hook', 'x'], installed());
    await launch(host);
    assert.deepEqual([host.runs, host.exits], [[], [2]]);
  });

  it('ends a failed import with the event’s exit', async () => {
    const host = fakeProcess([EVENT_FLAG, 'SessionStart', 'hook', 'session-start'], installed(), async () => {
      throw new Error('boom');
    });
    await launch(host);
    assert.deepEqual(host.exits, [0]);
    assert.match(host.errors.join(''), /could not start: boom/);
  });

  it('turns a hook run’s crash exit into the event’s exit, and keeps its answers', async () => {
    const host = fakeProcess([EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard'], installed());
    await launch(host);
    assert.deepEqual([host.fix?.(0), host.fix?.(2), host.fix?.(1), host.fix?.(7)], [0, 2, 2, 2]);
    const context = fakeProcess([EVENT_FLAG, 'Stop', 'hook', 'stop'], installed());
    await launch(context);
    assert.equal(context.fix?.(1), 0);
  });

  const GUARD_CALL = [EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard', '--host', 'replying'];

  it('blocks by the reply a host is given one on: a broken install, a failed import, a crash and a refusal', async () => {
    const files = installed();
    files.put(join(FOLDER, MAIN), 'changed');
    const broken = fakeProcess(GUARD_CALL, files);
    await launch(broken);
    assert.deepEqual([broken.runs, broken.exits, broken.replies.length], [[], [0], 1]);
    assert.match(broken.replies.join(''), /^\{"refuse":"teamrig: teamrig files changed: dist\/cli\/main\.js; .*"\}\n$/);
    assert.match(broken.errors.join(''), /teamrig files changed/);

    const failing = fakeProcess(GUARD_CALL, installed(), () => Promise.reject(new Error('boom')));
    await launch(failing);
    assert.deepEqual(failing.exits, [0]);
    assert.match(failing.replies.join(''), /could not start: boom/);

    for (const [code, said] of [[1, /ended with exit 1/], [2, /a hook refused this/]] as const) {
      const host = fakeProcess(GUARD_CALL, installed());
      await launch(host);
      assert.equal(host.fix?.(code), 0);
      assert.match(host.replies.join(''), said);
    }
  });

  it('writes no block reply for a run that passes, a context event or another host', async () => {
    for (const [argv, code, exit] of [
      [GUARD_CALL, 0, 0],
      [[EVENT_FLAG, 'Stop', 'hook', 'stop', '--host', 'replying'], 1, 0],
      [[EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard', '--host', 'other'], 1, 2],
    ] as const) {
      const host = fakeProcess(argv, installed());
      await launch(host);
      assert.deepEqual([host.fix?.(code), host.replies], [exit, []]);
    }
  });

  it('keeps a whole refusal the entry wrote before it failed, on exit 0 with nothing added', async () => {
    for (const code of [1, 2, 7]) {
      const host = fakeProcess(GUARD_CALL, installed(), undefined, { output: () => '{"refuse":"no push to main"}\n' });
      await launch(host);
      assert.deepEqual([host.fix?.(code), host.replies], [0, []], String(code));
    }
    const other = fakeProcess([EVENT_FLAG, 'PreToolUse', 'hook', 'exec-guard', '--host', 'other'], installed(), undefined, { output: () => '{"refuse":"no"}\n' });
    await launch(other);
    assert.equal(other.fix?.(1), 2);
  });

  it('keeps exit 2 when the reply cannot be written, or the entry wrote anything but a whole refusal', async () => {
    const closed = fakeProcess(GUARD_CALL, installed(), undefined, {
      writeReply: () => {
        throw new Error('EPIPE');
      },
    });
    await launch(closed);
    assert.equal(closed.fix?.(2), 2);
    for (const output of ['{"refuse":"no pu', '{"allow":"yes"}\n', undefined]) {
      const replied = fakeProcess(GUARD_CALL, installed(), undefined, { output: () => output });
      await launch(replied);
      assert.deepEqual([replied.fix?.(1), replied.replies], [2, []], output);
    }
  });

  it('on a broken current, names the kept versions in the refusal', async () => {
    const host = fakeProcess(['list'], brokenWithKept());
    await launch(host);
    assert.deepEqual([host.runs, host.exits], [[], [1]]);
    assert.equal(host.errors.join(''), `teamrig: teamrig files changed: ${MAIN}; ${keptFix([KEPT])}\n`);
  });

  it('on a broken current, runs a shell kit use of an intact kept version from that version', async () => {
    const host = fakeProcess(['kit', 'use', KEPT, '--yes'], brokenWithKept());
    await launch(host);
    assert.deepEqual(host.runs, [[join(KEPT_FOLDER, MAIN), ['kit', 'use', KEPT, '--yes']]]);
    assert.deepEqual(host.exits, []);
  });

  it('runs a kit use of a kept version from current while current is intact', async () => {
    const files = installed();
    keep(files, KEPT);
    const host = fakeProcess(['kit', 'use', KEPT, '--yes'], files);
    await launch(host);
    assert.deepEqual(host.runs, [[join(FOLDER, MAIN), ['kit', 'use', KEPT, '--yes']]]);
  });

  it('on a broken current, refuses a kit use of a broken kept version, naming both faults', async () => {
    const files = brokenWithKept();
    files.put(join(KEPT_FOLDER, MAIN), 'changed too');
    const host = fakeProcess(['kit', 'use', KEPT, '--yes'], files);
    await launch(host);
    assert.deepEqual([host.runs, host.exits], [[], [1]]);
    assert.match(host.errors.join(''), new RegExp(`^teamrig: teamrig files changed: ${MAIN}, and kept ${KEPT.replaceAll('.', '\\.')}: teamrig files changed: ${MAIN}; `));
  });

  it('on a broken current, still blocks a hook call that names a kept version', async () => {
    const host = fakeProcess([EVENT_FLAG, 'PreToolUse', 'hook', 'kit', 'use', KEPT], brokenWithKept());
    await launch(host);
    assert.deepEqual([host.runs, host.exits], [[], [2]]);
  });

  it('leaves a shell call’s exit to the CLI', async () => {
    const host = fakeProcess(['list'], installed());
    await launch(host);
    assert.equal(host.fix, undefined);
  });
});
