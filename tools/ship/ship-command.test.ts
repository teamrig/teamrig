import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { GateVerdict } from './local-gate.ts';
import { shipCommand, type ShipDepsFor } from './ship-command.ts';
import type { ShipDeps } from './ship-commits.ts';
import { SHIP_USAGE } from './ship-plan.ts';

const PASS: GateVerdict = { passed: true, tree: 'tree000', record: 'C:/records/tree000.json', reused: false };
const PLAN = { chunks: [{ files: ['src/a.ts'], subject: 'core: a', body: 'why a' }] };

interface Wiring {
  readonly repo: string;
  readonly noteFile: string | null;
  readonly keepLocal: boolean;
}

/** Deps under which every step of a ship succeeds, but for the local gate's verdict and merge's exit code. */
function shipDeps(verdict: GateVerdict, mergeExit: number): ShipDeps {
  return {
    run: () => undefined,
    node: () => undefined,
    // The plan's change is uncommitted in the tree, so every chunk has something to commit (T2823).
    git: (args) => (args[0] === 'status' ? ' M src/a.ts\n' : ''),
    log: () => undefined,
    takeBack: () => undefined,
    holdHead: () => ({ head: '', restore: () => undefined }),
    sync: () => ({ kind: 'current', sets: '0.1.0' }),
    buildSteps: () => [],
    proveTree: () => verdict,
    mergeChecks: 'full',
    push: () => 't827-ship-tool',
    merge: () => Promise.resolve({ kind: 'done', code: mergeExit }),
    mainMove: () => null,
    clearMerge: () => Promise.resolve({ kind: 'approved', by: 'lead' }),
    patchOf: () => 'patch0',
    workOf: () => [],
    landedOf: () => [],
  };
}

describe('shipCommand', () => {
  let dir: string;
  let wired: Wiring[];
  let errors: string[];
  const err = (line: string): void => {
    errors.push(line);
  };
  /** Records which repo dir, note file and worktree switch the deps were built for. */
  const depsFor =
    (verdict: GateVerdict = PASS, mergeExit = 0): ShipDepsFor =>
    (repo, noteFile, keepLocal) => {
      wired.push({ repo, noteFile, keepLocal });
      return shipDeps(verdict, mergeExit);
    };
  const writePlan = (plan: unknown): string => {
    const path = join(dir, 'plan.json');
    writeFileSync(path, JSON.stringify(plan));
    return path;
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'teamrig-ship-command-'));
    wired = [];
    errors = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('refuses bad arguments in one line before it builds any deps', async () => {
    assert.equal(await shipCommand([], depsFor(), err), 1);
    assert.deepEqual(errors, [SHIP_USAGE]);
    assert.deepEqual(wired, []);
  });

  it('refuses a plan with no chunk list in one line before it builds any deps', async () => {
    const plan = writePlan({ chunks: {} });
    assert.equal(await shipCommand(['C:/repo', plan], depsFor(), err), 1);
    assert.deepEqual(errors, [`${plan}: expected { "chunks": [ ... ] }`]);
    assert.deepEqual(wired, []);
  });

  it('exits 0 once the local gate passes, with deps built for the repo dir it was given', async () => {
    assert.equal(await shipCommand(['C:/repo', writePlan(PLAN)], depsFor(), err), 0);
    assert.deepEqual(wired, [{ repo: 'C:/repo', noteFile: null, keepLocal: false }]);
    assert.deepEqual(errors, []);
  });

  it("with --merge, hands the note file and --no-delete-local to the deps and returns merge's exit code", async () => {
    const plan = writePlan(PLAN);
    assert.equal(await shipCommand(['C:/repo', plan, '--merge', '--note-file', 'note.md', '--no-delete-local'], depsFor(PASS, 3), err), 3);
    assert.deepEqual(wired, [{ repo: 'C:/repo', noteFile: 'note.md', keepLocal: true }]);
    assert.deepEqual(errors, []);
  });

  it('prints a refused local gate as one line, not a stack', async () => {
    const refused: GateVerdict = { passed: false, reason: 'tools/ci/local.ts failed on tree tree000' };
    assert.equal(await shipCommand(['C:/repo', writePlan(PLAN)], depsFor(refused), err), 1);
    assert.deepEqual(errors, ['REFUSED tools/ci/local.ts failed on tree tree000']);
  });
});
