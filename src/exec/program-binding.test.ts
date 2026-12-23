import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { TempRepo } from '../../tools/lib/temp-repo.ts';
import { NODE_PATH_PROBE } from '../core/path-probe.ts';
import { SecretScanner } from '../core/secrets.ts';
import { execRequest } from '../testing/exec-request.ts';
import { FakeClock } from '../testing/fake-clock.ts';
import { InlineMutex } from '../testing/inline-mutex.ts';
import { MemoryFiles } from '../testing/memory-files.ts';
import { AuditLog } from './audit.ts';
import { GIT_CHECKOUT } from './binding.ts';
import { NODE_PROGRAMS, type ProgramFile } from './program-file.ts';
import type { ExecRequest } from './request.ts';
import { decideReview, RANDOM_NONCES, UnsignedReviews } from './review.ts';
import { baseEnvironment, Executor, nodeExecSpawner } from './runner.ts';

const SCRIPT = 'fill.mjs';

/**
 * The executor over the real git, files and processes: a request binds the file its program leads to when it is filed,
 * and each start is held to that file. The program sits outside the checkout, as an installed tool does.
 */
describe('Executor over real program files', () => {
  let repo: TempRepo;
  let tools = '';

  beforeEach(async () => {
    repo = new TempRepo('exec-program').init();
    repo.write('package-lock.json', '{"lockfileVersion":3}\n');
    repo.write(SCRIPT, 'process.stdout.write(`started ${process.execPath}\\ncalled ${process.argv0}`);\n');
    repo.git('add', '.');
    repo.git('commit', '-q', '-m', 'first');
    tools = await mkdtemp(join(tmpdir(), 'exec-tools-'));
  });

  afterEach(async () => {
    repo.remove();
    await rm(tools, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });

  /** A tool file at `<folder>/tool.exe`; no spec starts one, so its content is only what it hashes to. */
  async function toolIn(folder: string, content: string): Promise<string> {
    await mkdir(join(tools, folder), { recursive: true });
    const path = join(tools, folder, 'tool.exe');
    await writeFile(path, content);
    return path;
  }

  /** Makes `<tools>/current` lead to `folder`: a junction, which Windows makes with no privilege. */
  async function pointCurrentTo(folder: string): Promise<void> {
    await rm(join(tools, 'current'), { recursive: true, force: true });
    await symlink(folder, join(tools, 'current'), 'junction');
  }

  /** The executor over a log that holds R1 as filed now: `program` run on the committed script, with a dry run or a preview. */
  async function filed(program: string, form: 'dry-run' | 'preview'): Promise<{ readonly executor: Executor; readonly approve: () => Promise<void> }> {
    const file = await NODE_PROGRAMS.read(program);
    const lockSha256 = await GIT_CHECKOUT.fileSha256(join(repo.dir, 'package-lock.json'));
    assert.ok(file !== undefined && lockSha256 !== undefined);
    const clock = new FakeClock('2030-01-07T10:00:00.000Z');
    const files = new MemoryFiles({}, clock);
    const audit = new AuditLog('/team/exec/audit.jsonl', files, new InlineMutex(), clock);
    const request = requestOf(program, file, lockSha256, form);
    const logged = await audit.append(() => ({ type: 'request', request }));
    assert.ok(logged.ok, logged.ok ? '' : logged.refusal);
    const executor = new Executor({
      audit,
      binding: { checkout: GIT_CHECKOUT, programs: NODE_PROGRAMS, search: { env: { PATH: '' }, platform: process.platform, probe: NODE_PATH_PROBE }, node: process.execPath },
      spawner: nodeExecSpawner(process.platform),
      credentials: { get: () => undefined },
      verifier: new UnsignedReviews(),
      scanner: new SecretScanner(),
      files,
      outDir: '/team/exec/out',
      baseEnv: baseEnvironment('', process.env, process.platform),
    });
    const kit = { reviewers: { owner: 'owner', security: 'security' }, signer: new UnsignedReviews(), nonces: RANDOM_NONCES };
    return {
      executor,
      approve: async () => {
        const reviewed = await audit.append((state) => decideReview(state, { id: 'R1', decision: 'approved', reviewer: 'security', note: 'read' }, clock.now(), kit));
        assert.ok(reviewed.ok, reviewed.ok ? '' : reviewed.refusal);
      },
    };
  }

  function requestOf(program: string, programFile: ProgramFile, lockSha256: string, form: 'dry-run' | 'preview'): ExecRequest {
    const base = {
      cwd: repo.dir,
      binding: { repo: repo.dir, commit: repo.git('rev-parse', 'HEAD').trim(), lockSha256 },
      argv: [program, SCRIPT],
      program,
      programFile,
      envNames: [],
      readEnvNames: [],
      maxRuntimeSec: 60,
    };
    return form === 'dry-run'
      ? execRequest({ ...base, dryRunArgv: [program, SCRIPT], dryRunProgram: program, dryRunProgramFile: programFile })
      : execRequest({ ...base, kind: 'route', dryRunArgv: null, dryRunProgram: null, preview: 'GET /items' });
  }

  /** Why R1's dry run, or its approved run, does not start once `change` was made after it was filed (and approved). */
  async function refusalAfter(change: () => Promise<unknown>, program: string, stage: 'dry-run' | 'run'): Promise<string> {
    const { executor, approve } = await filed(program, stage === 'run' ? 'preview' : 'dry-run');
    if (stage === 'run') {
      await approve();
    }
    await change();
    const result = await (stage === 'run' ? executor.run('R1') : executor.dryRun('R1'));
    assert.ok(!result.ok, 'expected a refusal: the program is not the file the request bound');
    return result.refusal;
  }

  for (const stage of ['dry-run', 'run'] as const) {
    it(`refuses a ${stage} whose program file was replaced at the same path`, async () => {
      const tool = await toolIn('bin', 'the build that was reviewed');
      assert.match(await refusalAfter(() => toolIn('bin', 'another build'), tool, stage), /is not the file the request bound: .+ file a new request/u);
    });

    it(`refuses a ${stage} whose program path now leads to another file through a link`, async () => {
      await toolIn('v1', 'one build');
      await toolIn('v2', 'one build');
      await pointCurrentTo(join(tools, 'v1'));
      const moved = await refusalAfter(() => pointCurrentTo(join(tools, 'v2')), join(tools, 'current', 'tool.exe'), stage);
      assert.match(moved, /is not the file the request bound: .+v2.+v1.+ file a new request/u);
    });

    it(`refuses a ${stage} whose program file is gone`, async () => {
      const tool = await toolIn('bin', 'the build that was reviewed');
      assert.match(await refusalAfter(() => rm(tool), tool, stage), /now resolves to nothing/u);
    });
  }

  it('starts an unchanged program by its real path, called by the link it was reached through', async () => {
    await pointCurrentTo(dirname(process.execPath));
    const linked = join(tools, 'current', basename(process.execPath));
    const { executor, approve } = await filed(linked, 'preview');
    await approve();
    const result = await executor.run('R1');
    assert.ok(result.ok, result.ok ? '' : result.refusal);
    assert.deepEqual([result.outcome.exitCode, result.outcome.tail], [0, `started ${await realpath(process.execPath)}\ncalled ${linked}`]);
  });
});
