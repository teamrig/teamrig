import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  systemCredentialKeeper, systemCredentials, windowsReadFirstScript, windowsReadScript, windowsWriteScript, type CredentialWrite,
} from './credentials.ts';
import type { StoreWriters, WriterLookup } from './store-program.ts';
import { powerShellRequest } from './powershell.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from './program-runner.ts';

const NAME = 'teamrig-gh-acme';
const TOKEN = 'tok-acme';

/** The three kinds of name the relay's keys are saved under. */
const RELAY_NAMES = [
  'teamrig-relay-key-0123456789abcdef-home', 'teamrig-relay-key-0123456789abcdef-seal-00112233445566778899aabbccddeeff', 'teamrig-relay-key-probe',
] as const;

/** A runner that answers every run with `result` and records each request. */
function answering(result: ProgramResult): { readonly run: ProgramRunner; readonly ran: ProgramRequest[] } {
  const ran: ProgramRequest[] = [];
  return {
    ran,
    run: async (request) => {
      ran.push(request);
      return result;
    },
  };
}

function exited(code: number, stdout = '', stderr = ''): ProgramResult {
  return { end: { kind: 'exited', code }, stdout, stderr };
}

/** A run the runner stopped at its time limit, with nothing printed. */
const STOPPED: ProgramResult = { end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' };

/** A runner whose program cannot start, as `spawn` fails with `code`. */
function notStarting(code: string): ProgramRunner {
  return async (request) => {
    throw Object.assign(new Error(`spawn ${request.program} ${code}`), { code });
  };
}

/** A failed run's stderr as Windows PowerShell writes it under -EncodedCommand on a fresh profile: CLIXML, progress first. */
const CLIXML_FAILURE = '#< CLIXML\r\n<Objs xmlns="http://schemas.microsoft.com/powershell/2004/04">'
  + '<Obj S="progress" RefId="0"><MS><PR N="Record"><AV>Preparing modules for first use.</AV></PR></MS></Obj>'
  + '<S S="Error">Add-Type : Cannot add type._x000D__x000A_</S><S S="Error">At line:2 char:1_x000D__x000A_</S></Objs>';

function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

describe('systemCredentials on Windows', () => {
  it('reads the credential through a PowerShell script passed encoded, never the secret in an argument', async () => {
    const runner = answering(exited(0, `${base64(TOKEN)}\r\n`));
    const store = systemCredentials('win32', runner.run);
    assert.deepEqual(await store.read(NAME), { kind: 'found', secret: TOKEN });
    const [request] = runner.ran;
    assert.equal(request?.program, 'powershell.exe');
    assert.deepEqual(request?.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-EncodedCommand']);
    assert.equal(Buffer.from(request?.args[3] ?? '', 'base64').toString('utf16le'), windowsReadScript(NAME));
    assert.ok(windowsReadScript(NAME).includes(`::Read('${NAME}')`));
  });

  it('says how to save one, and that none is saved when the script ends with 3', async () => {
    const store = systemCredentials('win32', answering(exited(3)).run);
    assert.equal(store.label, 'the Windows Credential Manager');
    assert.equal(store.saveCommand(NAME), `cmdkey /generic:${NAME} /user:teamrig /pass`);
    assert.deepEqual(await store.read(NAME), { kind: 'missing' });
  });

  it('gives a failure by its first error line, after one run', async () => {
    const runner = answering(exited(1, '', '\nAdd-Type : boom\nat line 2\n'));
    assert.deepEqual(await systemCredentials('win32', runner.run).read(NAME), { kind: 'failed', reason: 'powershell.exe exited 1: Add-Type : boom' });
    assert.equal(runner.ran.length, 1);
  });

  it('reads once more when the read was stopped at its time limit, and gives what that try finds (T7857)', async () => {
    const one = answeringInTurn(STOPPED, exited(0, base64(TOKEN)));
    assert.deepEqual(await systemCredentials('win32', one.run).read(NAME), { kind: 'found', secret: TOKEN });
    assert.deepEqual(one.ran[1], one.ran[0]);
    const first = answeringInTurn(STOPPED, exited(0, `0 ${base64(TOKEN)}`));
    assert.deepEqual(await systemCredentials('win32', first.run).readFirst([NAME]), { kind: 'found', index: 0, secret: TOKEN });
    assert.deepEqual(first.ran[1], first.ran[0]);
  });

  it('says the host was busy when both tries were stopped, and tries no third time', async () => {
    const reason = 'powershell.exe did not answer within 30 s, 2 tries in a row';
    const one = answering(STOPPED);
    assert.deepEqual(await systemCredentials('win32', one.run).read(NAME), { kind: 'failed', reason, busy: true });
    assert.equal(one.ran.length, 2);
    const first = answering(STOPPED);
    assert.deepEqual(await systemCredentials('win32', first.run).readFirst([NAME]), { kind: 'failed', index: 0, reason, busy: true });
    assert.equal(first.ran.length, 2);
  });

  it('gives the error a fresh profile writes as CLIXML by its text, not its #< CLIXML header (T6603)', async () => {
    const failed = systemCredentials('win32', answering(exited(1, '', CLIXML_FAILURE)).run);
    assert.deepEqual(await failed.read(NAME), { kind: 'failed', reason: 'powershell.exe exited 1: Add-Type : Cannot add type.' });
    assert.deepEqual(await failed.readFirst([NAME]), { kind: 'failed', index: 0, reason: 'powershell.exe exited 1: Add-Type : Cannot add type.' });
  });

  it('refuses a saved value that is not a token, without printing it', async () => {
    const read = await systemCredentials('win32', answering(exited(0, base64('two words'))).run).read(NAME);
    assert.deepEqual(read, { kind: 'failed', reason: `credential ${NAME} does not hold a token: save it again with cmdkey /generic:${NAME} /user:teamrig /pass` });
  });
});

describe('systemCredentials readFirst on Windows', () => {
  const NARROW = 'teamrig-gh-acme.web';

  it('reads every name in one PowerShell run, in order, and gives the first saved by its place', async () => {
    const runner = answering(exited(0, `1 ${base64(TOKEN)}\r\n`));
    assert.deepEqual(await systemCredentials('win32', runner.run).readFirst([NARROW, NAME]), { kind: 'found', index: 1, secret: TOKEN });
    assert.equal(runner.ran.length, 1);
    const script = windowsReadFirstScript([NARROW, NAME]);
    assert.equal(Buffer.from(runner.ran[0]?.args[3] ?? '', 'base64').toString('utf16le'), script);
    assert.ok(script.includes(`$names = @('${NARROW}', '${NAME}')`));
  });

  it('says none is saved when the run ends with 3', async () => {
    assert.deepEqual(await systemCredentials('win32', answering(exited(3)).run).readFirst([NARROW, NAME]), { kind: 'missing' });
  });

  it('fails at the first name when the run fails or answers what teamrig does not read, so no wider key stands in', async () => {
    assert.deepEqual(await systemCredentials('win32', answering(exited(1, '', 'Add-Type : boom\n')).run).readFirst([NARROW, NAME]), {
      kind: 'failed',
      index: 0,
      reason: 'powershell.exe exited 1: Add-Type : boom',
    });
    for (const stdout of ['', 'two words', `2 ${base64(TOKEN)}`]) {
      assert.deepEqual(await systemCredentials('win32', answering(exited(0, stdout)).run).readFirst([NARROW, NAME]), {
        kind: 'failed',
        index: 0,
        reason: 'powershell.exe gave no answer teamrig reads',
      });
    }
    assert.deepEqual(await systemCredentials('win32', notStarting('ENOENT')).readFirst([NAME]), {
      kind: 'failed',
      index: 0,
      reason: 'powershell.exe could not start: spawn powershell.exe ENOENT',
    });
  });

  it('refuses a saved value that is not a token at its place', async () => {
    assert.deepEqual(await systemCredentials('win32', answering(exited(0, `1 ${base64('two words')}`)).run).readFirst([NARROW, NAME]), {
      kind: 'failed',
      index: 1,
      reason: `credential ${NAME} does not hold a token: save it again with cmdkey /generic:${NAME} /user:teamrig /pass`,
    });
  });

  it('reads only the names before one that is no credential name, and fails there when none of them is saved', async () => {
    const runner = answering(exited(3));
    assert.deepEqual(await systemCredentials('win32', runner.run).readFirst([NARROW, "acme'; rm", NAME]), {
      kind: 'failed',
      index: 1,
      reason: `"acme'; rm" is not a credential name: letters, digits, '.', '_' or '-'`,
    });
    assert.equal(Buffer.from(runner.ran[0]?.args[3] ?? '', 'base64').toString('utf16le'), windowsReadFirstScript([NARROW]));
    const none = answering(exited(3));
    assert.equal((await systemCredentials('win32', none.run).readFirst(["'"])).kind, 'failed');
    assert.deepEqual(none.ran, []);
  });
});

describe('systemCredentials readFirst on macOS and Linux', () => {
  it('reads one name at a time, stopping at the first saved', async () => {
    const runner = answering(exited(0, `${TOKEN}\n`));
    assert.deepEqual(await systemCredentials('linux', runner.run).readFirst([NAME, 'teamrig-gh-globex']), { kind: 'found', index: 0, secret: TOKEN });
    assert.deepEqual(runner.ran, [{ program: 'secret-tool', args: ['lookup', 'service', NAME] }]);
    assert.deepEqual(await systemCredentials('darwin', answering(exited(44)).run).readFirst([NAME]), { kind: 'missing' });
  });

  it('never reads again after a stop, which may be an unlock prompt waiting for the person', async () => {
    for (const [platform, program] of [['darwin', 'security'], ['linux', 'secret-tool']] as const) {
      const runner = answering(STOPPED);
      const failure = { kind: 'failed', reason: `${program} was stopped (SIGTERM): no error text` };
      assert.deepEqual(await systemCredentials(platform, runner.run).read(NAME), failure);
      assert.equal(runner.ran.length, 1, platform);
      assert.deepEqual(await systemCredentials(platform, runner.run).readFirst([NAME]), { ...failure, index: 0 });
      assert.equal(runner.ran.length, 2, platform);
    }
  });
});

describe('systemCredentials on macOS', () => {
  it('reads the keychain item by service name, and exit 44 means none is saved', async () => {
    const runner = answering(exited(0, `${TOKEN}\n`));
    const store = systemCredentials('darwin', runner.run);
    assert.deepEqual(await store.read(NAME), { kind: 'found', secret: TOKEN });
    assert.deepEqual(runner.ran, [{ program: 'security', args: ['find-generic-password', '-s', NAME, '-w'] }]);
    assert.equal(store.saveCommand(NAME), `security add-generic-password -U -s ${NAME} -a teamrig -w`);
    assert.deepEqual(await systemCredentials('darwin', answering(exited(44, '', 'could not be found')).run).read(NAME), { kind: 'missing' });
  });
});

describe('systemCredentials on Linux', () => {
  it('reads the Secret Service item by its service attribute', async () => {
    const runner = answering(exited(0, `${TOKEN}\n`));
    const store = systemCredentials('linux', runner.run);
    assert.deepEqual(await store.read(NAME), { kind: 'found', secret: TOKEN });
    assert.deepEqual(runner.ran, [{ program: 'secret-tool', args: ['lookup', 'service', NAME] }]);
    assert.equal(store.saveCommand(NAME), `secret-tool store --label=${NAME} service ${NAME}`);
  });

  it('takes a silent exit 1 or no secret-tool as none saved, and an error text as a failure', async () => {
    assert.deepEqual(await systemCredentials('linux', answering(exited(1)).run).read(NAME), { kind: 'missing' });
    assert.deepEqual(await systemCredentials('linux', notStarting('ENOENT')).read(NAME), { kind: 'missing' });
    assert.deepEqual(await systemCredentials('linux', answering(exited(1, '', 'Cannot autolaunch D-Bus without X11\n')).run).read(NAME), {
      kind: 'failed',
      reason: 'secret-tool exited 1: Cannot autolaunch D-Bus without X11',
    });
    assert.deepEqual(await systemCredentials('linux', notStarting('EACCES')).read(NAME), {
      kind: 'failed',
      reason: 'secret-tool could not start: spawn secret-tool EACCES',
    });
  });
});

describe('credential names', () => {
  it('refuses a name that would need quoting, without running anything', async () => {
    const runner = answering(exited(0, TOKEN));
    assert.deepEqual(await systemCredentials('linux', runner.run).read("acme'; rm"), {
      kind: 'failed',
      reason: `"acme'; rm" is not a credential name: letters, digits, '.', '_' or '-'`,
    });
    assert.deepEqual(runner.ran, []);
  });
});

/** The absolute writer each platform's lookup finds, as storeWriter would. */
const WRITERS: Readonly<Record<'win32' | 'darwin' | 'linux', string>> = {
  win32: 'C:\\Windows\\System32\\cmdkey.exe',
  darwin: '/usr/bin/security',
  linux: '/usr/bin/secret-tool',
};

/** The absolute input writer each platform's lookup finds, as storeInputWriter would. */
const INPUT_WRITERS: Readonly<Record<'win32' | 'darwin' | 'linux', string>> = {
  win32: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
  darwin: '/usr/bin/security',
  linux: '/usr/bin/secret-tool',
};

function foundAt(path: string): WriterLookup {
  return async () => ({ kind: 'found', path });
}

/** Both writers found where each platform's lookups find them. */
function writersOn(platform: 'win32' | 'darwin' | 'linux'): StoreWriters {
  return { prompting: foundAt(WRITERS[platform]), input: foundAt(INPUT_WRITERS[platform]) };
}

const REFUSED_REASON = 'cmdkey.exe is inside the repo';
const refusedWriter: WriterLookup = async () => ({ kind: 'refused', reason: REFUSED_REASON });
const refusedWriters: StoreWriters = { prompting: refusedWriter, input: refusedWriter };

describe('systemCredentialKeeper', () => {
  it('saves from the writer\'s absolute path with the args that ask for the secret itself, the command the read failures name', async () => {
    const cases: readonly (readonly ['win32' | 'darwin' | 'linux', string, readonly string[]])[] = [
      ['win32', 'cmdkey', [`/generic:${NAME}`, '/user:teamrig', '/pass']],
      ['darwin', 'security', ['add-generic-password', '-U', '-s', NAME, '-a', 'teamrig', '-w']],
      ['linux', 'secret-tool', ['store', `--label=${NAME}`, 'service', NAME]],
    ];
    for (const [platform, typed, args] of cases) {
      const { run } = answering(exited(0));
      assert.deepEqual(await systemCredentialKeeper(platform, run, writersOn(platform)).saveRequest(NAME), {
        kind: 'ready',
        request: { program: WRITERS[platform], args },
      });
      assert.equal(systemCredentials(platform, run).saveCommand(NAME), [typed, ...args].join(' '));
    }
  });

  it('gives a refused writer\'s reason instead of a save, and runs nothing', async () => {
    const { run, ran } = answering(exited(0));
    assert.deepEqual(await systemCredentialKeeper('win32', run, refusedWriters).saveRequest(NAME), { kind: 'refused', reason: REFUSED_REASON });
    assert.deepEqual(ran, []);
  });

  it('removes from the writer\'s absolute path, finding the item as the read does', async () => {
    const cases: readonly (readonly ['win32' | 'darwin' | 'linux', readonly string[]])[] = [
      ['win32', [`/delete:${NAME}`]],
      ['darwin', ['delete-generic-password', '-s', NAME]],
      ['linux', ['clear', 'service', NAME]],
    ];
    for (const [platform, args] of cases) {
      const { run, ran } = answering(exited(0));
      assert.deepEqual(await systemCredentialKeeper(platform, run, writersOn(platform)).remove(NAME), { kind: 'removed' });
      assert.deepEqual(ran, [{ program: WRITERS[platform], args }]);
    }
  });

  it('gives a failed remove by its first error line, stdout when the tool prints there, and a tool that cannot start', async () => {
    const windows = answering(exited(1, '\nCMDKEY: Element not found.\n'));
    assert.deepEqual(await systemCredentialKeeper('win32', windows.run, writersOn('win32')).remove(NAME), {
      kind: 'failed',
      reason: `${WRITERS.win32} exited 1: CMDKEY: Element not found.`,
    });
    const linux = answering(exited(1, '', 'Cannot autolaunch D-Bus\n'));
    assert.deepEqual(await systemCredentialKeeper('linux', linux.run, writersOn('linux')).remove(NAME), {
      kind: 'failed',
      reason: `${WRITERS.linux} exited 1: Cannot autolaunch D-Bus`,
    });
    assert.deepEqual(await systemCredentialKeeper('linux', notStarting('ENOENT'), writersOn('linux')).remove(NAME), {
      kind: 'failed',
      reason: `${WRITERS.linux} could not start: spawn ${WRITERS.linux} ENOENT`,
    });
  });

  it('refuses to remove with a refused writer, without running anything', async () => {
    const { run, ran } = answering(exited(0));
    assert.deepEqual(await systemCredentialKeeper('win32', run, refusedWriters).remove(NAME), { kind: 'failed', reason: REFUSED_REASON });
    assert.deepEqual(ran, []);
  });

  it('refuses to remove a name that would need quoting, without running anything', async () => {
    const { run, ran } = answering(exited(0));
    const removed = await systemCredentialKeeper('win32', run, writersOn('win32')).remove('acme & del');
    assert.equal(removed.kind, 'failed');
    assert.deepEqual(ran, []);
  });
});

const OAUTH = 'teamrig-jira-oauth-acme';
/** Every character a token may hold, so each platform's request is seen to carry them unchanged; built from parts. */
const SIGN_IN = ['tok0', 'Ab-c_d~e+f/g='].join('.');

/** A runner that answers each run with the next of `results` and records each request. */
function answeringInTurn(...results: readonly ProgramResult[]): { readonly run: ProgramRunner; readonly ran: ProgramRequest[] } {
  const ran: ProgramRequest[] = [];
  return {
    ran,
    run: async (request) => {
      ran.push(request);
      const result = results[ran.length - 1];
      if (result === undefined) {
        throw new Error(`no answer for run ${ran.length}`);
      }
      return result;
    },
  };
}

/** What each platform's read-back answers when the store holds `value`. */
function holding(platform: 'win32' | 'darwin' | 'linux', value: string): ProgramResult {
  return exited(0, platform === 'win32' ? `${base64(value)}\r\n` : `${value}\n`);
}

/** A failed write whose reason holds none of `values`. */
function assertFailedShowing(written: CredentialWrite, values: readonly string[]): void {
  assert.equal(written.kind, 'failed');
  const reason = written.kind === 'failed' ? written.reason : '';
  for (const value of values) {
    assert.ok(value === '' || !reason.includes(value), `the reason shows a value: ${reason}`);
  }
}

describe('systemCredentialKeeper write', () => {
  it('saves from the input writer\'s absolute path, the value only on stdin, then reads it back with the same program', async () => {
    const cases: readonly (readonly ['win32' | 'darwin' | 'linux', ProgramRequest, ProgramRequest])[] = [
      [
        'win32',
        { program: INPUT_WRITERS.win32, args: powerShellRequest(windowsWriteScript(OAUTH)).args, input: base64(SIGN_IN) },
        { ...powerShellRequest(windowsReadScript(OAUTH)), program: INPUT_WRITERS.win32 },
      ],
      [
        'darwin',
        { program: INPUT_WRITERS.darwin, args: ['-i'], input: `add-generic-password -U -s ${OAUTH} -a teamrig -w ${SIGN_IN}\n` },
        { program: INPUT_WRITERS.darwin, args: ['find-generic-password', '-s', OAUTH, '-w'] },
      ],
      [
        'linux',
        { program: INPUT_WRITERS.linux, args: ['store', `--label=${OAUTH}`, 'service', OAUTH], input: SIGN_IN },
        { program: INPUT_WRITERS.linux, args: ['lookup', 'service', OAUTH] },
      ],
    ];
    for (const [platform, write, readBack] of cases) {
      const { run, ran } = answeringInTurn(exited(0), holding(platform, SIGN_IN));
      assert.deepEqual(await systemCredentialKeeper(platform, run, writersOn(platform)).write(OAUTH, SIGN_IN), { kind: 'written' });
      assert.deepEqual(ran, [write, readBack]);
      assert.ok(ran.every((request) => request.args.every((arg) => !arg.includes(SIGN_IN))), `${platform} put the value in an argument`);
    }
  });

  it('writes through CredWriteW under the checked name alone, decoding the value from stdin', () => {
    const script = windowsWriteScript(OAUTH);
    assert.ok(script.includes(`exit [TeamrigCredentials.Cred]::Write('${OAUTH}', $secret)`));
    assert.ok(script.includes('[Console]::In.ReadToEnd()'));
    assert.ok(script.includes('CredWriteW'));
  });

  it('writes the relay\'s home key, a seal key and the store probe under their own names', async () => {
    for (const name of RELAY_NAMES) {
      const { run } = answeringInTurn(exited(0), holding('linux', SIGN_IN));
      assert.deepEqual(await systemCredentialKeeper('linux', run, writersOn('linux')).write(name, SIGN_IN), { kind: 'written' }, name);
    }
  });

  it('tells a person to sign in again only when a sign-in did not read back', async () => {
    const cases: readonly (readonly [string, string])[] = [
      [OAUTH, `${OAUTH} did not read back as written (missing); sign in again`],
      [RELAY_NAMES[0], `${RELAY_NAMES[0]} did not read back as written (missing)`],
    ];
    for (const [name, reason] of cases) {
      const { run } = answeringInTurn(exited(0), exited(1));
      assert.deepEqual(await systemCredentialKeeper('linux', run, writersOn('linux')).write(name, SIGN_IN), { kind: 'failed', reason });
    }
  });

  it('refuses a name that is neither a lowercase site label\'s sign-in nor a relay key\'s, running nothing', async () => {
    const home = 'teamrig-relay-key-0123456789abcdef';
    for (const name of [
      NAME, 'teamrig-jira-acme', 'teamrig-jira-oauth-Acme', 'teamrig-jira-oauth-', 'teamrig-jira-oauth-acme.web', "teamrig-jira-oauth-a'b",
      'teamrig-relay-key-', 'teamrig-relay-home', home, `${home}-HOME`, `${home}-seal-`, `${home}-seal-0123`, `${home}-home\n`, `${home}-home'`,
      'teamrig-relay-key-0123456789ABCDEF-home', 'teamrig-relay-key-0123-home', 'teamrig-relay-key-probe-home',
    ]) {
      const { run, ran } = answeringInTurn();
      assertFailedShowing(await systemCredentialKeeper('linux', run, writersOn('linux')).write(name, SIGN_IN), [SIGN_IN]);
      assert.deepEqual(ran, [], name);
    }
  });

  it('refuses a value holding a character no token holds, running nothing and never showing it', async () => {
    for (const value of [`${SIGN_IN} rm`, `${SIGN_IN}'`, `${SIGN_IN}"`, `${SIGN_IN}\n`, '']) {
      const { run, ran } = answeringInTurn();
      assertFailedShowing(await systemCredentialKeeper('darwin', run, writersOn('darwin')).write(OAUTH, value), [value]);
      assert.deepEqual(ran, []);
    }
  });

  it('refuses on Windows a value past the 1280 characters CredWriteW holds, and writes one of exactly 1280', async () => {
    const tooLong = answeringInTurn();
    assertFailedShowing(await systemCredentialKeeper('win32', tooLong.run, writersOn('win32')).write(OAUTH, 'a'.repeat(1281)), []);
    assert.deepEqual(tooLong.ran, []);
    const longest = 'a'.repeat(1280);
    const fits = answeringInTurn(exited(0), holding('win32', longest));
    assert.deepEqual(await systemCredentialKeeper('win32', fits.run, writersOn('win32')).write(OAUTH, longest), { kind: 'written' });
  });

  it('gives a refused input writer\'s reason and runs nothing', async () => {
    const { run, ran } = answeringInTurn();
    assert.deepEqual(await systemCredentialKeeper('linux', run, refusedWriters).write(OAUTH, SIGN_IN), { kind: 'failed', reason: REFUSED_REASON });
    assert.deepEqual(ran, []);
  });

  it('fails a write that exits non-zero, is stopped or cannot start, never showing what the tool printed', async () => {
    const echoed = answeringInTurn(exited(1, `add-generic-password -w ${SIGN_IN}\n`, `security: unknown command ${SIGN_IN}\n`));
    const failed = await systemCredentialKeeper('darwin', echoed.run, writersOn('darwin')).write(OAUTH, SIGN_IN);
    assert.deepEqual(failed, {
      kind: 'failed',
      reason: `${INPUT_WRITERS.darwin} exited 1 while saving ${OAUTH}; what it printed is not shown, since it can hold the secret`,
    });
    assert.equal(echoed.ran.length, 1);
    const stopped = answeringInTurn({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: SIGN_IN, stderr: SIGN_IN });
    const stop = await systemCredentialKeeper('linux', stopped.run, writersOn('linux')).write(OAUTH, SIGN_IN);
    assertFailedShowing(stop, [SIGN_IN]);
    assert.ok(stop.kind === 'failed' && stop.reason.includes('was stopped (SIGTERM)'));
    const missing = await systemCredentialKeeper('linux', notStarting('ENOENT'), writersOn('linux')).write(OAUTH, SIGN_IN);
    assertFailedShowing(missing, [SIGN_IN]);
    assert.ok(missing.kind === 'failed' && missing.reason.startsWith(`${INPUT_WRITERS.linux} could not start`));
  });

  it('fails when the read-back finds nothing, another value or cannot read, never showing either value', async () => {
    const other = ['tok0', 'other'].join('.');
    for (const back of [exited(1), holding('linux', other), exited(1, '', `boom ${SIGN_IN}\n`)]) {
      const { run, ran } = answeringInTurn(exited(0), back);
      assertFailedShowing(await systemCredentialKeeper('linux', run, writersOn('linux')).write(OAUTH, SIGN_IN), [SIGN_IN, other]);
      assert.equal(ran.length, 2);
    }
  });
});
