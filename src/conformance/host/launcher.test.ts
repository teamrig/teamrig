import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SessionLauncher, SessionStart, StartRestrictions } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { LAUNCHER_CONTRACT, nothingLauncher, type LauncherSubject } from './launcher.ts';

/** Each part that is set as `--<part> <value>`, the prompt last: the spelling a well-behaved host might choose. */
function spelled(start: SessionStart): readonly string[] {
  const parts = [
    ['--model', start.model],
    ['--effort', start.effort],
    ['--settings', start.settingsFile],
    ['--resume', start.resume],
    ['--name', start.name],
    ['--sandbox', start.sandbox],
    ['--approval', start.approval],
  ] as const;
  return [...parts.flatMap(([flag, value]) => (value === undefined ? [] : [flag, value])), ...(start.prompt === undefined ? [] : ['--', start.prompt])];
}

/** Every sandbox, and two approval words, as a host that passes them might declare. */
const PASSES: StartRestrictions = { sandboxes: ['read-only', 'workspace-write', 'none'], approvals: ['on-request', 'never'] };

/** A launcher that starts sessions with `launchArgs`; the rest of the port is the nothing liar's, which these cases never ask. */
function launcherWith(launchArgs: SessionLauncher['launchArgs'], restrictions?: StartRestrictions): LauncherSubject {
  const { world, port } = nothingLauncher();
  return { world, port: (env) => ({ ...port(env), launchArgs, ...(restrictions === undefined ? {} : { restrictions }) }) };
}

async function outcomeOf(id: string, subject: LauncherSubject): Promise<string> {
  const results = await runCases(bind({ contract: LAUNCHER_CONTRACT, make: () => subject }).cases.filter((one) => one.id === id));
  assert.equal(results.length, 1, `the contract has no case ${id}`);
  return results[0]?.outcome.kind ?? 'missing';
}

describe('the launcher contract, launch-args', () => {
  const CASE = 'launcher.launch-args';

  it('passes a launcher that spells every part it is asked as one argument', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith(spelled)), 'passed');
  });

  it('fails a launcher that drops the settings file, so the skill listing never reaches the session (T4980)', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith((start) => spelled({ ...start, settingsFile: undefined }))), 'failed');
  });
});

describe('the launcher contract, restrictions', () => {
  const CASE = 'launcher.restrictions';

  it('passes a launcher that passes each sandbox and approval it declares, and one that declares none (T6012)', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith(spelled, PASSES)), 'passed');
    assert.equal(await outcomeOf(CASE, launcherWith(spelled)), 'passed');
  });

  it('fails a launcher that declares a sandbox and drops it, so the session would run on the host’s own', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith((start) => spelled({ ...start, sandbox: undefined }), PASSES)), 'failed');
  });

  it('fails a launcher that starts two sandboxes alike', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith((start) => spelled({ ...start, sandbox: start.sandbox === undefined ? undefined : 'read-only' }), PASSES)), 'failed');
  });

  it('fails a launcher that declares an approval and drops it, or passes one a start never asked', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith((start) => spelled({ ...start, approval: undefined }), PASSES)), 'failed');
    assert.equal(await outcomeOf(CASE, launcherWith((start) => spelled({ ...start, approval: start.approval ?? 'never' }), PASSES)), 'failed');
  });

  it('passes an approval order whose every word the launcher passes, each in one tier (T7504)', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith(spelled, { ...PASSES, approvalOrder: [['on-request'], ['never']] })), 'passed');
  });

  it('fails an approval order naming a word the launcher does not pass, or one word in two tiers', async () => {
    assert.equal(await outcomeOf(CASE, launcherWith(spelled, { ...PASSES, approvalOrder: [['untrusted'], ['never']] })), 'failed');
    assert.equal(await outcomeOf(CASE, launcherWith(spelled, { ...PASSES, approvalOrder: [['on-request'], ['on-request', 'never']] })), 'failed');
  });
});
