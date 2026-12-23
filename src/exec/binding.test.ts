import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join, relative, resolve, win32 } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import type { PathSearchDeps } from '../core/path-search.ts';
import { execRequest, unboundExecRequest } from '../testing/exec-request.ts';
import { FakeCheckout, searchOf } from '../testing/fake-checkout.ts';
import { FakeProgramProbe } from '../testing/fake-program-probe.ts';
import { bindingProblems, GIT_CHECKOUT, isNodeName, resolveProgram, type BindingDeps, type CheckoutProbe } from './binding.ts';

const REPO = 'C:/work/app';
const LOCK_SHA = 'b'.repeat(64);
const NODE = 'C:/nodejs/node.exe';

function deps(checkout: CheckoutProbe = new FakeCheckout(), search: PathSearchDeps = searchOf('C:/nodejs', NODE), node: string = NODE): BindingDeps {
  return { checkout, programs: new FakeProgramProbe(), search, node };
}

describe('bindingProblems', () => {
  it('passes the bound, clean checkout whose program still resolves, for the run and the dry run', async () => {
    assert.deepEqual(await bindingProblems(execRequest(), 'run', deps()), []);
    assert.deepEqual(await bindingProblems(execRequest(), 'dry-run', deps()), []);
  });

  it('matches Windows paths whatever their case', async () => {
    const checkout = new FakeCheckout();
    checkout.top = 'c:/WORK/app';
    assert.deepEqual(await bindingProblems(execRequest(), 'run', deps(checkout)), []);
  });

  it('refuses an image binding, which cannot be checked yet', async () => {
    const request = execRequest({ kind: 'pod-exec', binding: { image: `reg/app@sha256:${'c'.repeat(64)}` } });
    const [problem] = await bindingProblems(request, 'run', deps());
    assert.match(problem ?? '', /binds an image/u);
  });

  it('refuses a dry run of a request that has none', async () => {
    assert.deepEqual(await bindingProblems(execRequest({ dryRunArgv: null, dryRunProgram: null }), 'dry-run', deps()), ['R1 has no dry run']);
  });

  it('names every way the checkout moved from the binding', async () => {
    const checkout = new FakeCheckout();
    checkout.top = 'C:/work/other';
    checkout.commit = 'd'.repeat(40);
    checkout.changed = [' M tools/fix-models.ts', '?? tools/new.ts'];
    checkout.files.set(win32.join(REPO, 'package-lock.json'), 'e'.repeat(64));
    const problems = await bindingProblems(execRequest(), 'run', deps(checkout));
    assert.deepEqual(problems, [
      'cwd C:/work/app is in the checkout C:/work/other, not the bound C:/work/app',
      'C:/work/app is at dddddddddddd, bound to aaaaaaaaaaaa',
      'C:/work/app has 2 uncommitted change(s): commit or remove them',
      'package-lock.json changed since the request (SHA-256 eeeeeeeeeeee, bound bbbbbbbbbbbb)',
    ]);
  });

  it('refuses when git cannot read the checkout', async () => {
    const checkout = new FakeCheckout();
    checkout.top = undefined;
    checkout.commit = undefined;
    checkout.changed = undefined;
    const problems = await bindingProblems(execRequest(), 'run', deps(checkout));
    assert.deepEqual(problems, ['cwd C:/work/app is in no git checkout', 'C:/work/app is at no commit, bound to aaaaaaaaaaaa', 'git status cannot read C:/work/app']);
  });

  it('needs exactly one lockfile', async () => {
    const none = new FakeCheckout();
    none.files.clear();
    assert.match((await bindingProblems(execRequest(), 'run', deps(none))).join(), /has no lockfile/u);
    const two = new FakeCheckout();
    two.files.set(win32.join(REPO, 'pnpm-lock.yaml'), LOCK_SHA);
    assert.deepEqual(await bindingProblems(execRequest(), 'run', deps(two)), ['C:/work/app has 2 lockfiles (package-lock.json, pnpm-lock.yaml): keep one']);
  });

  it('refuses a program that now resolves to another file, or to none', async () => {
    const tsx = execRequest({ argv: ['tsx', 'tools/fix-models.ts', '--apply'], program: 'C:/nodejs/tsx.exe', dryRunArgv: ['tsx', 'tools/fix-models.ts'], dryRunProgram: 'C:/nodejs/tsx.exe' });
    const shadowed = searchOf('C:/evil;C:/nodejs', 'C:/evil/tsx.exe', 'C:/nodejs/tsx.exe');
    assert.deepEqual(await bindingProblems(tsx, 'run', deps(new FakeCheckout(), shadowed)), ['tsx now resolves to C:\\evil\\tsx.exe, not the reviewed C:/nodejs/tsx.exe']);
    const gone = searchOf('C:/nodejs');
    assert.deepEqual(await bindingProblems(tsx, 'dry-run', deps(new FakeCheckout(), gone)), ['tsx now resolves to nothing, not the reviewed C:/nodejs/tsx.exe']);
  });

  it('refuses a program whose file changed, moved or cannot be read, naming both files', async () => {
    const changed = new FakeProgramProbe();
    changed.hold(NODE, { path: NODE, sha256: 'e'.repeat(64) });
    assert.deepEqual(await bindingProblems(execRequest(), 'run', { ...deps(), programs: changed }), [
      'C:/nodejs/node.exe is not the file the request bound: it is now C:/nodejs/node.exe (SHA-256 eeeeeeeeeeee), bound to C:/nodejs/node.exe (SHA-256 ffffffffffff); file a new request',
    ]);
    const moved = new FakeProgramProbe();
    moved.hold(NODE, { path: 'C:/nodejs-2/node.exe', sha256: 'f'.repeat(64) });
    assert.match((await bindingProblems(execRequest(), 'dry-run', { ...deps(), programs: moved })).join(), /it is now C:\/nodejs-2\/node\.exe/u);
    const gone = new FakeProgramProbe();
    gone.drop(NODE);
    assert.deepEqual(await bindingProblems(execRequest(), 'run', { ...deps(), programs: gone }), [
      'C:/nodejs/node.exe cannot be read, so it cannot be held to the file the request bound: file a new request once it can',
    ]);
  });

  it('reads the same real path in any case and with either slash on Windows', async () => {
    const programs = new FakeProgramProbe();
    programs.hold(NODE, { path: 'c:\\NODEJS\\node.exe', sha256: 'f'.repeat(64) });
    assert.deepEqual(await bindingProblems(execRequest(), 'run', { ...deps(), programs }), []);
  });

  it('refuses a request from before files were bound', async () => {
    for (const stage of ['run', 'dry-run'] as const) {
      assert.deepEqual(await bindingProblems(unboundExecRequest(), stage, deps()), ["R1 was filed before teamrig bound a program's file: file a new request"]);
    }
  });

  it("starts a bare node as the client's own runtime, never a PATH lookup, and refuses a request reviewed under another (#870)", async () => {
    const shadowed = searchOf('C:/evil;C:/nodejs', 'C:/evil/node.exe', NODE);
    assert.deepEqual(await bindingProblems(execRequest(), 'run', deps(new FakeCheckout(), shadowed)), [], 'a node earlier on the exec PATH is not the one started');
    assert.deepEqual(await bindingProblems(execRequest(), 'run', deps(new FakeCheckout(), searchOf('C:/nodejs', NODE), 'C:/nvm/v22/node.exe')), [
      'node now resolves to C:/nvm/v22/node.exe, not the reviewed C:/nodejs/node.exe',
    ]);
  });
});

describe('resolveProgram', () => {
  it('finds a name on the exec PATH, and an absolute path only when it is a file', async () => {
    const search = searchOf('C:/nodejs', NODE, 'C:/nodejs/tsx.exe');
    assert.equal(await resolveProgram('tsx', search, NODE), win32.join('C:/nodejs', 'tsx.exe'));
    assert.equal(await resolveProgram(NODE, search, NODE), NODE);
    assert.equal(await resolveProgram('C:/nodejs/missing.exe', search, NODE), undefined);
    assert.equal(await resolveProgram('tools/node', search, NODE), undefined);
  });

  it('starts a bare node, node.exe or NODE as the given runtime on Windows, and only node elsewhere (#870)', async () => {
    const search = searchOf('C:/nodejs', NODE);
    for (const name of ['node', 'node.exe', 'NODE', 'Node.EXE']) {
      assert.equal(await resolveProgram(name, search, 'C:/pinned/node.exe'), 'C:/pinned/node.exe', name);
    }
    assert.equal(isNodeName('node', 'linux'), true);
    assert.equal(isNodeName('Node', 'linux'), false);
    assert.equal(isNodeName('node.exe', 'linux'), false);
    assert.equal(isNodeName('nodejs', 'win32'), false);
  });
});

describe('GIT_CHECKOUT', () => {
  it('reads a real checkout: its root, commit, changes and a file hash', async () => {
    const repo = new TempRepo('exec-binding').init();
    try {
      repo.write('package-lock.json', '{"lockfileVersion":3}\n');
      repo.git('add', 'package-lock.json');
      repo.git('commit', '-q', '-m', 'first');
      const commit = repo.git('rev-parse', 'HEAD').trim();
      assert.equal(await GIT_CHECKOUT.head(repo.dir), commit);
      assert.ok(relative(resolve((await GIT_CHECKOUT.topLevel(repo.dir)) ?? ''), resolve(repo.dir)) === '');
      assert.deepEqual(await GIT_CHECKOUT.changes(repo.dir), []);
      repo.write('new.ts', 'x');
      assert.deepEqual(await GIT_CHECKOUT.changes(repo.dir), ['?? new.ts']);
      const lock = join(repo.dir, 'package-lock.json');
      assert.equal(await GIT_CHECKOUT.fileSha256(lock), createHash('sha256').update('{"lockfileVersion":3}\n').digest('hex'));
      assert.equal(await GIT_CHECKOUT.fileSha256(join(repo.dir, 'yarn.lock')), undefined);
    } finally {
      repo.remove();
    }
  });
});
