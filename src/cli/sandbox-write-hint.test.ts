import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { JsonRecord } from '../core/guards.ts';
import { ENV } from '../core/home.ts';
import { APP, CliHarness, CONFIG_PATH, POINTER, TEAM, type RunOptions } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { sandboxWriteHint, type FailedRun } from './sandbox-write-hint.ts';

const READ_ONLY: JsonRecord = { ...TEAM, open: { restriction: { sandbox: 'read-only' } } };
const ADD: FailedRun = { command: 'add', session: 'alpha' };

async function hintOf(kit: CliHarness, run: FailedRun, code = 'EPERM', options: RunOptions = {}): Promise<string | undefined> {
  return sandboxWriteHint(kit.runtime(options), systemError(code), run);
}

describe('sandboxWriteHint (T6110)', () => {
  it("names the session's sandbox for a refused write, the session taken from the environment when no flag names it", async () => {
    const kit = new CliHarness(READ_ONLY);
    assert.match(await hintOf(kit, ADD) ?? '', /^alpha runs under the read-only sandbox open\.restriction sets/);
    const fromEnv = await hintOf(kit, { command: 'add', session: undefined }, 'EACCES', { env: { [ENV.session]: 'alpha' } });
    assert.match(fromEnv ?? '', /^alpha runs under the read-only sandbox/);
  });

  it('gives none for another error, a value with no code, no command or a hook command', async () => {
    const kit = new CliHarness(READ_ONLY);
    assert.equal(await hintOf(kit, ADD, 'ENOSPC'), undefined);
    assert.equal(await sandboxWriteHint(kit.runtime(), new Error('no code'), ADD), undefined);
    assert.equal(await hintOf(kit, { command: undefined, session: 'alpha' }), undefined);
    assert.equal(await hintOf(kit, { command: 'hook prompt', session: 'alpha' }), undefined);
  });

  it('gives none with no session named, neither by flag nor by a non-blank environment', async () => {
    const kit = new CliHarness(READ_ONLY);
    assert.equal(await hintOf(kit, { command: 'add', session: undefined }), undefined);
    assert.equal(await hintOf(kit, { command: 'add', session: undefined }, 'EPERM', { env: { [ENV.session]: '  ' } }), undefined);
  });

  it('gives none outside a team, for a config that does not load, or for a session the team does not have', async () => {
    assert.equal(await hintOf(new CliHarness(READ_ONLY, null), ADD), undefined);
    assert.equal(await hintOf(new CliHarness('{ torn'), ADD), undefined);
    assert.equal(await hintOf(new CliHarness(READ_ONLY), { command: 'add', session: 'nobody' }), undefined);
  });

  it('gives none for a session under no declared sandbox, or under none', async () => {
    assert.equal(await hintOf(new CliHarness(TEAM), ADD), undefined);
    assert.equal(await hintOf(new CliHarness({ ...TEAM, open: { restriction: { sandbox: 'none' } } }), ADD), undefined);
  });

  it('gives none, never throwing, when the team cannot be read at all', async () => {
    const kit = new CliHarness(READ_ONLY);
    const pointer = new FaultyFiles(kit.files).fail('read', POINTER, systemError('EIO'));
    assert.equal(await hintOf(kit, ADD, 'EPERM', { files: pointer, cwd: APP }), undefined);
    const config = new FaultyFiles(kit.files).fail('read', CONFIG_PATH, systemError('EIO'));
    assert.equal(await hintOf(kit, ADD, 'EPERM', { files: config }), undefined);
  });
});
