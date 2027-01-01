import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HostSource, ShippedHost } from '../../composition/host-ports.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from '../../core/program-runner.ts';
import { unsupported, type HostAccount, type SignedIn, type SignInStatus, type Unsupported } from '../../ports/host/index.ts';
import { CliHarness, KIT, TEAM } from '../../testing/cli-harness.ts';
import { SHIPPED_HOST } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { EXIT, type ExitCode } from '../runtime.ts';
import { signInStep } from './install-sign-in.ts';

const SIGN_IN = 'run claude, then sign in';

/** An account reader whose verdict is the status step's stdout, word for word; it keeps each status it read. */
class EchoAccount implements HostAccount {
  readonly statusStep = ['who', '--quiet'] as const;
  readonly signIn = SIGN_IN;
  readonly read: SignInStatus[] = [];

  signedIn(status: SignInStatus): SignedIn {
    this.read.push(status);
    const said = status.stdout.trim();
    return said === 'yes' || said === 'no' ? said : 'unknown';
  }
}

/** The shipped host, named `name`, whose account port is `account`. */
function hostWith(name: string, account: HostAccount | Unsupported): ShippedHost {
  const ports: HostSource = (given) => ({ ...SHIPPED_HOST(given), account });
  return { name, ports, sessionVariables: { marks: [], identity: [] }, repoGlobs: [] };
}

/** A program runner that answers every run with `answer` and keeps each request. */
function runner(answer: (request: ProgramRequest) => Promise<ProgramResult>): { readonly run: ProgramRunner; readonly requests: ProgramRequest[] } {
  const requests: ProgramRequest[] = [];
  return {
    requests,
    run: (request) => {
      requests.push(request);
      return answer(request);
    },
  };
}

function exited(stdout: string, code = 0, stderr = ''): () => Promise<ProgramResult> {
  return () => Promise.resolve({ end: { kind: 'exited', code }, stdout, stderr });
}

/** Runs the step on a machine where the shipped host's program is on PATH when `installed`. */
async function step(hosts: readonly ShippedHost[], program: ProgramRunner, installed = true): Promise<{ code: ExitCode; stdout: readonly string[] }> {
  const kit = new CliHarness(TEAM);
  if (installed) {
    await kit.files.write('/bin/claude', '');
  }
  const stdout: string[] = [];
  const options = { platform: 'linux', env: { PATH: '/bin', TEAMRIG_HOME: KIT }, probe: new MemoryPathProbe(kit.files), program } as const;
  const runtime = kit.runtime(options, { stdout: (line) => stdout.push(line), stderr: () => undefined });
  return { code: await signInStep(runtime, hosts), stdout };
}

describe('teamrig install: the sign-in step', () => {
  it('says a signed-in host is signed in, running its status step through its own program', async () => {
    const account = new EchoAccount();
    const fake = runner(exited('yes\n'));
    const result = await step([hostWith('Some CLI', account)], fake.run);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['STEP sign-in', '  OK Some CLI is signed in']);
    assert.deepEqual(fake.requests.map((request) => [request.program, request.args]), [['/bin/claude', ['who', '--quiet']]]);
  });

  it('names the sign-in step of a signed-out host, as a note that never fails the install', async () => {
    const result = await step([hostWith('Some CLI', new EchoAccount())], runner(exited('no\n', 1)).run);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['STEP sign-in', `  NOTE Some CLI is not signed in: ${SIGN_IN}`]);
  });

  it('hands the reader stderr apart from stdout, with the exit code', async () => {
    const account = new EchoAccount();
    await step([hostWith('Some CLI', account)], runner(exited('', 0, 'Logged in')).run);
    assert.deepEqual(account.read, [{ exitCode: 0, stdout: '', stderr: 'Logged in' }]);
  });

  it('says it could not tell when the reader cannot read the output', async () => {
    const result = await step([hostWith('Some CLI', new EchoAccount())], runner(exited('something else')).run);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['STEP sign-in', `  NOTE Some CLI: teamrig could not tell whether you are signed in; if it asks you to sign in, ${SIGN_IN}`]);
  });

  it('says it could not tell when the program cannot start, without reading anything', async () => {
    const account = new EchoAccount();
    const result = await step([hostWith('Some CLI', account)], runner(() => Promise.reject(new Error('spawn ENOENT'))).run);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout[1] ?? '', /^ {2}NOTE Some CLI: teamrig could not tell/u);
    assert.deepEqual(account.read, []);
  });

  it('says it could not tell when a signal stops the status step', async () => {
    const account = new EchoAccount();
    const stopped = runner(() => Promise.resolve({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: 'yes', stderr: '' }));
    const result = await step([hostWith('Some CLI', account)], stopped.run);
    assert.match(result.stdout[1] ?? '', /^ {2}NOTE Some CLI: teamrig could not tell/u);
    assert.deepEqual(account.read, []);
  });

  it('names a host whose adapter reads no sign-in as n/a, running nothing', async () => {
    const fake = runner(exited('yes'));
    const result = await step([hostWith('Some CLI', unsupported('it has no status command'))], fake.run);
    assert.deepEqual(result.stdout, ['STEP sign-in', '  n/a Some CLI: it has no status command']);
    assert.deepEqual(fake.requests, []);
  });

  it('skips the check when no AI CLI is found on this machine', async () => {
    const fake = runner(exited('yes'));
    const result = await step([hostWith('Some CLI', new EchoAccount())], fake.run, false);
    assert.equal(result.code, EXIT.ok);
    assert.deepEqual(result.stdout, ['STEP sign-in', '  SKIPPED the sign-in check: no AI CLI was found on this machine']);
    assert.deepEqual(fake.requests, []);
  });
});
