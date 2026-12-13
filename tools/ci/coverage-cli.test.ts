import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ENV } from '../../src/core/home.ts';
import { NO_COVERAGE_REPORT, runDirPrefix } from './coverage.ts';

const CLI = fileURLToPath(new URL('./coverage-cli.ts', import.meta.url));
/** Bounds in-file child process fan-out so the file overlaps its idle wait without overloading small hosts. */
const SUITE_CONCURRENCY = Math.min(4, Math.max(1, availableParallelism()));

const POLICY = {
  total: { lines: 90, branches: 90, functions: 90 },
  perFile: { lines: 90, branches: 90, functions: 90 },
  testSupport: [],
};

const SOURCE = ['export function sign(n: number): string {', "  return n < 0 ? 'negative' : 'positive';", '}', ''].join('\n');

function testFile(body: string): string {
  return ["import { it } from 'node:test';", "import assert from 'node:assert/strict';", "import { sign } from './sign.ts';", body, ''].join('\n');
}

const FULL_TEST = testFile("it('signs', () => {\n  assert.equal(sign(-1), 'negative');\n  assert.equal(sign(1), 'positive');\n});");

interface ProcessResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runProcess(program: string, args: readonly string[], options: { readonly cwd: string; readonly env?: NodeJS.ProcessEnv }): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(program, [...args], {
      cwd: options.cwd,
      env: options.env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const out: string[] = [];
    const err: string[] = [];
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => out.push(chunk));
    child.stderr.on('data', (chunk: string) => err.push(chunk));
    child.once('error', reject);
    child.once('close', (status) => resolve({ status, stdout: out.join(''), stderr: err.join('') }));
  });
}

interface GateRun {
  readonly status: number | null;
  readonly output: string;
  /** What the run left in its cwd, which is not the repo it gates. */
  readonly strays: readonly string[];
}

/**
 * Gates a throwaway repo with one source file and its test, plus the given overrides (`null` leaves a file out),
 * through `--root` from a folder outside it. Each run gets its own TEAMRIG_HOME (unless overridden) so concurrent
 * tests never contend over `<home>/tmp/coverage`.
 */
async function gate(
  templateGit: string,
  files: Readonly<Record<string, string | null>>,
  envOverrides: Readonly<Record<string, string>> = {},
): Promise<GateRun> {
  const base = mkdtempSync(join(tmpdir(), 'teamrig-coverage-gate-'));
  const repo = join(base, 'repo');
  const elsewhere = join(base, 'elsewhere');
  mkdirSync(repo);
  mkdirSync(elsewhere);
  try {
    cpSync(templateGit, join(repo, '.git'), { recursive: true });
    const all: Record<string, string | null> = {
      'package.json': '{ "type": "module" }\n',
      'tools/ci/coverage.json': JSON.stringify(POLICY),
      'src/sign.ts': SOURCE,
      'src/sign.test.ts': FULL_TEST,
      ...files,
    };
    for (const [path, content] of Object.entries(all)) {
      if (content !== null) {
        mkdirSync(dirname(join(repo, path)), { recursive: true });
        writeFileSync(join(repo, path), content);
      }
    }
    const env: NodeJS.ProcessEnv = { ...process.env, [ENV.home]: join(base, 'home'), ...envOverrides };
    const result = await runProcess(process.execPath, [CLI, '--root', repo], { cwd: elsewhere, env });
    return { status: result.status, output: `${result.stdout}${result.stderr}`, strays: readdirSync(elsewhere) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

describe('coverage-cli', { concurrency: SUITE_CONCURRENCY }, () => {
  let templateBase = '';
  let templateGit = '';

  before(async () => {
    templateBase = mkdtempSync(join(tmpdir(), 'teamrig-coverage-git-'));
    const init = await runProcess('git', ['init', '-q'], { cwd: templateBase });
    assert.equal(init.status, 0, init.stderr);
    templateGit = join(templateBase, '.git');
  });

  after(() => {
    if (templateBase !== '') {
      rmSync(templateBase, { recursive: true, force: true });
    }
  });

  // Started first so its real idle wait overlaps the rest of the concurrent suite.
  it('stops a suite that prints nothing for the idle limit and fails it as hung', async () => {
    const never = testFile("it('never ends', async () => {\n  setInterval(() => {}, 1000);\n  await new Promise(() => {});\n});");
    // The policy's smallest limit: the suite never prints, so a longer one proves nothing more and costs up to three
    // times its length, since a busy host gives the run the limit up to three times (suite-run.test.ts holds that).
    const { status, output } = await gate(templateGit, {
      'tools/ci/coverage.json': JSON.stringify({ ...POLICY, suiteIdleSeconds: 1 }),
      'src/sign.test.ts': never,
    });
    assert.equal(status, 1, output);
    assert.match(output, /coverage: the test run printed nothing for [123] s and was stopped with every process it started/);
  });

  it('passes a fully tested --root repo, run from another folder, and prints the totals', async () => {
    const { status, output, strays } = await gate(templateGit, {});
    assert.equal(status, 0, output);
    assert.match(output, /coverage: 1 tests; 1 files: lines 100%, branches 100%, functions 100%/);
    assert.deepEqual(strays, []);
  });

  it('exits 2 on an unknown option before it runs anything', async () => {
    const result = await runProcess(process.execPath, [CLI, '--fix'], { cwd: tmpdir() });
    assert.equal(result.status, 2, result.stdout);
    assert.equal(result.stderr, 'coverage: unknown option --fix (usage: coverage-cli.ts [--root <repo>] [--alone])\n');
  });

  it('fails a new file that no test loads, before it is committed', async () => {
    const { status, output } = await gate(templateGit, { 'src/extra.ts': 'export const EXTRA = 1;\n' });
    assert.equal(status, 1, output);
    assert.match(output, /src\/extra\.ts: no test loads it/);
  });

  it('fails a file whose branch no test takes', async () => {
    const { status, output } = await gate(templateGit, { 'src/sign.test.ts': testFile("it('signs', () => {\n  assert.equal(sign(1), 'positive');\n});") });
    assert.equal(status, 1, output);
    assert.match(output, /src\/sign\.ts: branches \d+(\.\d)?% < 90%/);
  });

  it('fails a failing test and a skipped test', async () => {
    const [failing, skipped] = await Promise.all([
      gate(templateGit, { 'src/sign.test.ts': `${FULL_TEST}it('breaks', () => {\n  assert.equal(sign(1), 'negative');\n});\n` }),
      gate(templateGit, { 'src/sign.test.ts': `${FULL_TEST}it.skip('later', () => {});\n` }),
    ]);
    assert.equal(failing.status, 1, failing.output);
    assert.match(failing.output, /1 failing and 0 cancelled test\(s\) \(with their suites\): breaks/);
    assert.equal(skipped.status, 1, skipped.output);
    assert.match(skipped.output, /1 skipped and 0 todo test\(s\)/);
  });

  it('fails a suite whose body throws before any of its tests runs, which node counts as no failure', async () => {
    const thrown = await gate(templateGit, {
      'src/sign.test.ts': `${FULL_TEST}import { describe } from 'node:test';\ndescribe('built wrong', () => {\n  throw new Error('a constant moved');\n});\n`,
    });
    assert.equal(thrown.status, 1, thrown.output);
    assert.match(thrown.output, /1 suite\(s\) failed outside any test, which the run counted as no failure \(the error is above\): built wrong/);
  });

  it('drops a coverage file a test\'s child left cut short and still judges every file (T5551)', async () => {
    // A child process killed while it writes its coverage file at its exit leaves one cut short, which Node cannot
    // read: before T5551 it cost the run its whole report. The child here writes one on purpose.
    const child = "require('node:fs').writeFileSync(require('node:path').join(process.env.NODE_V8_COVERAGE, 'coverage-1-1700000000000-1.json'), '{\"result\":[')";
    const cutByChild = [
      "import { spawnSync } from 'node:child_process';",
      `spawnSync(process.execPath, ['-e', ${JSON.stringify(child)}], { stdio: 'inherit' });`,
      '',
    ].join('\n');
    const coverage = mkdtempSync(join(tmpdir(), 'teamrig-coverage-cut-'));
    try {
      const { status, output } = await gate(templateGit, { 'src/sign.test.ts': `${FULL_TEST}${cutByChild}` }, { NODE_V8_COVERAGE: coverage });
      assert.equal(status, 0, output);
      assert.match(output, /coverage: dropped coverage-1-1700000000000-1\.json, a coverage file a child of .*sign\.test\.ts left cut short/);
      assert.doesNotMatch(output, /Could not report code coverage/);
      assert.match(output, /coverage: 1 tests; 1 files: lines 100%/);
    } finally {
      rmSync(coverage, { recursive: true, force: true });
    }
  });

  it('names a coverage file cut short as the cause of a run with no report, with no line per file', async () => {
    // A file cut short in the run's own folder, the parent of the folder this test file's children write to, is past
    // any sweep (such as one a process outside the routing wrote), and Node cannot read it.
    const cut = [
      "import { writeFileSync } from 'node:fs';",
      "import { dirname, join } from 'node:path';",
      "writeFileSync(join(dirname(process.env.NODE_V8_COVERAGE ?? ''), 'coverage-1-1700000000000-1.json'), '{\"result\":[');",
      '',
    ].join('\n');
    // The inner run gets a coverage folder of its own: it copies its files to the one it was given as it ends, the cut
    // one too, which in this run's folder would fail this run. Leaving the variable out is not enough, since Node gives
    // a child its parent's NODE_V8_COVERAGE whenever the env passed to it does not name one.
    const coverage = mkdtempSync(join(tmpdir(), 'teamrig-coverage-cut-'));
    try {
      const { status, output } = await gate(templateGit, { 'src/sign.test.ts': `${FULL_TEST}${cut}` }, { NODE_V8_COVERAGE: coverage });
      assert.equal(status, 1, output);
      assert.match(output, /Could not report code coverage/);
      assert.ok(output.includes(NO_COVERAGE_REPORT), output);
      assert.doesNotMatch(output, /no test loads it/);
    } finally {
      rmSync(coverage, { recursive: true, force: true });
    }
  });

  it('exits 2 on an invalid or missing policy', async () => {
    const [invalid, missing] = await Promise.all([
      gate(templateGit, { 'tools/ci/coverage.json': JSON.stringify({ ...POLICY, totals: {} }) }),
      gate(templateGit, { 'tools/ci/coverage.json': null }),
    ]);
    assert.equal(invalid.status, 2, invalid.output);
    assert.match(invalid.output, /coverage: tools\/ci\/coverage\.json: unknown key "totals"/);
    assert.equal(missing.status, 2, missing.output);
    assert.match(missing.output, /^coverage: /m);
  });

  it('removes a dead run folder and reports one it cannot remove, keeping it, without failing the gate', async () => {
    const home = mkdtempSync(join(tmpdir(), 'teamrig-coverage-home-'));
    const base = join(home, 'tmp', 'coverage');
    const dead = join(base, `${runDirPrefix(NEVER_ALIVE_PID)}dead`);
    const held = join(base, `${runDirPrefix(NEVER_ALIVE_PID)}held`);
    mkdirSync(dead, { recursive: true });
    mkdirSync(held);
    writeFileSync(join(held, 'kept'), '');
    const holder = await holdFolder(held);
    try {
      const { status, output } = await gate(templateGit, {}, { [ENV.home]: home });
      assert.equal(status, 0, output);
      assert.ok(output.includes(`coverage: could not remove ${held} (`), output);
      assert.deepEqual(readdirSync(base).sort(), [basename(held)]);
    } finally {
      await holder.release();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it('names its run folders with a pid no live process has, so the gate reads that run as gone', () => {
    assert.throws(() => process.kill(NEVER_ALIVE_PID, 0), { code: 'ESRCH' });
  });
});

/**
 * A pid no process can have, so a run folder named for it is always one whose run is gone (T4358). A pid of a child
 * that just ended is no such pid: the host may give it to another process while the gate runs, which then reads that
 * run as alive and leaves its folders. This one is above every host's pid range (Linux's pid_max is at most 2^22,
 * macOS and the BSDs stay under 100000, and Windows hands out ids far below 2^31), and kill(pid, 0) answers ESRCH.
 */
const NEVER_ALIVE_PID = 2 ** 31 - 4;

interface FolderHold {
  release(): Promise<void>;
}

/**
 * Makes `folder` one the gate cannot remove, the way a leftover process does (T4233). Windows refuses to remove a
 * process's working folder; POSIX allows that, so there the folder is made read-only, which keeps its file (a root
 * user, whom no mode stops, cannot run this spec).
 */
async function holdFolder(folder: string): Promise<FolderHold> {
  if (process.platform !== 'win32') {
    chmodSync(folder, 0o500);
    return { release: async () => chmodSync(folder, 0o700) };
  }
  // It holds the folder until it is killed, never for a set time a loaded host may outrun (T4358), and ends once its
  // stdin closes, so a spec run that dies before release leaves no process behind.
  const child = spawn(process.execPath, ['-e', "process.stdin.on('end', () => process.exit()).resume()"], {
    cwd: folder,
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  await once(child, 'spawn');
  return {
    release: async () => {
      const ended = once(child, 'exit');
      child.kill();
      await ended;
    },
  };
}
