import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { scaledLimitMs } from '../core/time-limit.ts';
import { loadSqlite } from './sqlite.ts';

const SRC = fileURLToPath(new URL('..', import.meta.url));
const MAIN = join(SRC, 'cli', 'main.ts');
const LOADER = 'recall/sqlite.ts';

const folder = mkdtempSync(join(tmpdir(), 'teamrig-sqlite-'));
after(() => rmSync(folder, { recursive: true, force: true }));

/**
 * The loader as plain JavaScript, as it ships: Node 22 warns about type stripping when it runs a `.ts` file, and a
 * child that silences that warning would silence the one this spec looks for too.
 */
const BUILT = join(folder, 'sqlite.mjs');
writeFileSync(BUILT, ts.transpileModule(readFileSync(join(SRC, LOADER), 'utf8'), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2023 } }).outputText);
const IMPORT_LOADER = `const { loadSqlite } = await import(${JSON.stringify(pathToFileURL(BUILT).href)});\n`;

/** Whether Node has loaded its SQLite module, as an expression a child runs. */
const SQLITE_LOADED = "process.moduleLoadList.includes('NativeModule sqlite')";

interface Ended {
  readonly stdout: string;
  readonly stderr: string;
}

/** Runs Node to its end, with nothing in its environment that hides or adds a warning. */
function runNode(args: readonly string[]): Ended {
  const env = { ...process.env };
  delete env['NODE_OPTIONS'];
  delete env['NODE_NO_WARNINGS'];
  const ended = spawnSync(process.execPath, [...args], { env, encoding: 'utf8', timeout: scaledLimitMs(30_000), windowsHide: true });
  assert.equal(ended.status, 0, ended.stderr);
  return { stdout: ended.stdout, stderr: ended.stderr };
}

/** Runs `script` in a child that has imported the loader. */
function runWithLoader(script: string): Ended {
  return runNode(['--input-type=module', '--eval', IMPORT_LOADER + script]);
}

describe('loadSqlite in a process of its own', () => {
  it('gives a SQLite with FTS5, whose match and bm25() order work, and writes nothing else', () => {
    const ended = runWithLoader(`
      const db = new (loadSqlite().DatabaseSync)(':memory:');
      db.exec('create virtual table docs using fts5(path, body)');
      const add = db.prepare('insert into docs values (?, ?)');
      add.run('once.md', 'the lock was held by another process while the build ran on the same host');
      add.run('never.md', 'nothing here answers the question');
      add.run('often.md', 'lock, lock and lock');
      const hits = db.prepare('select path from docs where docs match ? order by bm25(docs)').all('lock');
      console.log(hits.map((hit) => hit.path).join(' '));
    `);
    assert.equal(ended.stdout.trim(), 'often.md once.md');
    assert.equal(ended.stderr, '');
  });

  // Newer releases of Node load the module without a word, so the load here raises Node 22's warning itself.
  it('drops the SQLite warning alone: every other one shows, one of the same type raised during the load included', () => {
    const { stderr } = runWithLoader(`
      const load = process.getBuiltinModule;
      process.getBuiltinModule = (id) => {
        process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');
        process.emitWarning('Probe is an experimental feature', 'ExperimentalWarning');
        process.emitWarning('SQLite is an experimental feature, says another', 'ProbeWarning');
        process.emitWarning(new Error('an error as a warning'));
        process.emitWarning('with a code', { type: 'ProbeWarning', code: 'PROBE1', detail: 'and a detail' });
        return load.call(process, id);
      };
      loadSqlite();
      process.emitWarning('after the load', 'ExperimentalWarning');
    `);
    for (const kept of [
      'ExperimentalWarning: Probe is an experimental feature',
      'ProbeWarning: SQLite is an experimental feature, says another',
      'an error as a warning',
      '[PROBE1] ProbeWarning: with a code',
      'and a detail',
      'ExperimentalWarning: after the load',
    ]) {
      assert.ok(stderr.includes(kept), `${kept} is missing in:\n${stderr}`);
    }
    assert.doesNotMatch(stderr, /ExperimentalWarning: SQLite/);
  });

  it('leaves the process as it was after two loads at once, both quiet', () => {
    const ended = runWithLoader(`
      const before = Object.getOwnPropertyDescriptor(process, 'emitWarning');
      const load = async () => loadSqlite();
      const [one, two] = await Promise.all([load(), load()]);
      const now = Object.getOwnPropertyDescriptor(process, 'emitWarning');
      console.log(one === two, Object.keys(before).every((key) => before[key] === now[key]));
    `);
    assert.equal(ended.stdout.trim(), 'true true');
    assert.equal(ended.stderr, '');
  });
});

describe('a warning raised while loadSqlite loads', () => {
  it('goes on as it was given, unless it is the SQLite one', (t) => {
    const sqlite = loadSqlite();
    const shown = t.mock.method(process, 'emitWarning', () => undefined);
    t.mock.method(process, 'getBuiltinModule', () => {
      process.emitWarning('SQLite is an experimental feature and might change at any time', 'ExperimentalWarning');
      process.emitWarning('Probe is an experimental feature', 'ExperimentalWarning');
      process.emitWarning('with a code', { type: 'ProbeWarning', code: 'PROBE1' });
      return sqlite;
    });
    assert.equal(loadSqlite(), sqlite);
    assert.deepEqual(shown.mock.calls.map((call) => [...call.arguments]), [
      ['Probe is an experimental feature', 'ExperimentalWarning'],
      ['with a code', { type: 'ProbeWarning', code: 'PROBE1' }],
    ]);
  });
});

describe('loadSqlite when the load throws', () => {
  it('passes the error on and leaves the process as it was', (t) => {
    const before = process.emitWarning;
    t.mock.method(process, 'getBuiltinModule', () => {
      throw new Error('no such module');
    });
    assert.throws(() => loadSqlite(), /no such module/);
    assert.equal(process.emitWarning, before);
  });
});

describe('who loads node:sqlite', () => {
  it('is loaded by the call, not by importing the loader', () => {
    const { stdout } = runWithLoader(`const imported = ${SQLITE_LOADED};\nloadSqlite();\nconsole.log(imported, ${SQLITE_LOADED});`);
    assert.equal(stdout.trim(), 'false true');
  });

  it('is not loaded by a command that needs no index', () => {
    const atExit = `import { writeSync } from 'node:fs';\nprocess.on('exit', () => writeSync(2, 'sqlite loaded: ' + ${SQLITE_LOADED}));`;
    const { stderr } = runNode(['--import', `data:text/javascript,${encodeURIComponent(atExit)}`, MAIN, 'help']);
    assert.match(stderr, /sqlite loaded: false/);
  });

  it('is named by the loader alone in the shipped code, so no command can load it another way', () => {
    const naming = readdirSync(SRC, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts'))
      .map((entry) => join(entry.parentPath, entry.name))
      .filter((file) => readFileSync(file, 'utf8').split('\n').some((line) => /['"]node:sqlite['"]/.test(line) && !/^(?:import|export) type /.test(line)))
      .map((file) => relative(SRC, file).split(sep).join('/'));
    assert.deepEqual(naming, [LOADER]);
  });
});
