import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { win32 } from 'node:path';
import type { PathKind } from '../core/path-probe.ts';
import { PROBE_TIMEOUT_MS } from '../install/steps.ts';
import { MIN_NODE, versionText } from '../requirements/requirements.ts';
import { CliHarness, CONFIG_PATH, SET_UP_TEAM, TEAM, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { probeOf } from '../testing/fake-checkout.ts';
import type { UiPin } from '../ui/released.ts';
import { EXIT } from './runtime.ts';

/** The quiet host runs the CLI from /opt/teamrig/dist/cli/main.js, so its shim is /opt/teamrig/bin/teamrig. */
const SHIM = '/opt/teamrig/bin/teamrig';
const INSTALLED: RunOptions = { env: { PATH: '/usr/bin:/opt/teamrig/bin' }, probe: probeOf(SHIM) };
const NODE = `Node.js ${versionText(MIN_NODE)} or later`;

/** The INSTALL section doctor prints, from its header to the SETUP section's, if any. */
function installOf(result: CliResult): string[] {
  const header = result.stdout.findIndex((line) => line.startsWith('INSTALL '));
  assert.notEqual(header, -1, `no INSTALL section in ${result.stdout.join(' | ')}`);
  const setup = result.stdout.findIndex((line) => line.startsWith('SETUP '));
  return result.stdout.slice(header, setup === -1 ? undefined : setup);
}

/** A team whose setup flow is done: its budget on and each of its sessions opened once (T6213). */
async function setUp(): Promise<CliHarness> {
  const kit = new CliHarness(SET_UP_TEAM);
  await kit.openedOnce(['lead', 'alpha', 'bravo']);
  return kit;
}

describe('teamrig doctor: the install check (T5075)', () => {
  it('prints every shared install step after the findings, each OK on a working install', async () => {
    const kit = await setUp();
    const result = await kit.run(['doctor'], INSTALLED);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout[0] ?? '', /^STATUS teamrig .* active · .* · team app · all checks pass$/);
    assert.match(result.stdout[1] ?? '', /^DOCTOR /);
    assert.deepEqual(installOf(result), [
      'INSTALL 4 step(s): 4 ok, 0 missing, 0 unknown',
      `  OK node (${NODE}): ${NODE} runs teamrig`,
      '  OK git (git on PATH): git is on PATH',
      `  OK cli (the teamrig command on PATH): ${SHIM}`,
      `  OK team (a team whose config loads): team app, config ${CONFIG_PATH}`,
    ]);
  });

  it('names a step that is missing with its fix, and still probes the rest', async () => {
    const kit = await new CliHarness(TEAM).atDefaultHome();
    const lines = installOf(await kit.run(['doctor'], { env: { PATH: '/usr/bin' } }));
    assert.equal(lines[0], 'INSTALL 4 step(s): 3 ok, 1 missing, 0 unknown');
    assert.equal(lines[3], '  MISSING cli (the teamrig command on PATH): no teamrig on PATH; fix: start a new session of a host with the teamrig plugin enabled');
  });

  it('says in a kit home that is not the default one that no session start puts its folder on the PATH', async () => {
    const lines = installOf(await new CliHarness(TEAM).run(['doctor'], { env: { PATH: '/usr/bin' } }));
    assert.match(lines[3] ?? '', /plugin enabled; a session start adds only the default kit home's folder to your PATH, so for a terminal of your own follow teamrig doctor's cli-path finding$/);
  });

  it('shows a probe that hangs past its limit as unknown, without holding back the other steps', async () => {
    const kit = new CliHarness(TEAM);
    // Only the shim's look hangs: doctor's findings probe other paths and must still finish.
    const hangsOnShim = {
      kind: (path: string): Promise<PathKind> => (win32.normalize(path) === win32.normalize(SHIM) ? new Promise<never>(() => undefined) : Promise.resolve('none')),
    };
    const lines = installOf(await kit.run(['doctor'], { ...INSTALLED, probe: hangsOnShim, idleSleep: async () => undefined }));
    assert.deepEqual(lines, [
      'INSTALL 4 step(s): 3 ok, 0 missing, 1 unknown',
      `  OK node (${NODE}): ${NODE} runs teamrig`,
      '  OK git (git on PATH): git is on PATH',
      `  UNKNOWN cli (the teamrig command on PATH): the probe ran past ${PROBE_TIMEOUT_MS} ms`,
      `  OK team (a team whose config loads): team app, config ${CONFIG_PATH}`,
    ]);
  });

  it('with no team found, says so with how to start one, prints the install check, and exits 0 (T6213)', async () => {
    const kit = new CliHarness(TEAM, null);
    const result = await kit.run(['doctor'], INSTALLED);
    assert.equal(result.code, EXIT.ok);
    assert.match(result.stdout[0] ?? '', /^STATUS teamrig .* active · .* · no team yet: ask "Set up a team to \.\.\." · all checks pass$/);
    const lines = installOf(result);
    assert.equal(lines[0], 'INSTALL 4 step(s): 3 ok, 1 missing, 0 unknown');
    assert.match(lines[4] ?? '', /^ {2}MISSING team \(a team whose config loads\): no team found from here; fix: no team here: create one with teamrig team create <team> --sessions <id,id>, /);
    assert.equal(lines.length, 5);
  });

  it('opens with each problem and its fix, the same the session-start line counts', async () => {
    const result = await (await setUp()).run(['doctor'], { env: { PATH: '/usr/bin' } });
    assert.match(result.stdout[0] ?? '', /^STATUS .* · 1 problem\(s\): no teamrig on PATH; fix: /);
    assert.match(result.stdout[1] ?? '', /^ {2}PROBLEM no teamrig on PATH; fix: /);
  });
});

describe('teamrig doctor: the setup check (T6213)', () => {
  /** A pinned task UI no spec installed: its folder under the kit home is empty. */
  const PIN: UiPin = { version: '0.77.0', url: 'https://releases.example/pane/teamrig-ui.json', sha256: 'a'.repeat(64) };

  /** The SETUP section doctor prints, from its header on. */
  function setupOf(result: CliResult): string[] {
    const header = result.stdout.findIndex((line) => line.startsWith('SETUP '));
    assert.notEqual(header, -1, `no SETUP section in ${result.stdout.join(' | ')}`);
    return result.stdout.slice(header);
  }

  it('prints every setup step after the install steps, each OK on a team whose setup is done', async () => {
    const result = await (await setUp()).run(['doctor'], INSTALLED);
    assert.deepEqual(setupOf(result), [
      'SETUP 4 step(s): 4 ok, 0 missing, 0 unknown',
      '  OK sessions-opened (every team session opened once): every session of the team has opened',
      '  OK budget (the daily budget on): the budget is on',
      '  OK rules-settled (local rules judged against the core rules): no local rule line left to judge',
      '  OK task-ui (the task UI installed): no released task UI in this version',
    ]);
  });

  it('names the sessions never opened and a budget left off, each a problem the status line counts', async () => {
    const kit = new CliHarness(TEAM);
    await kit.openedOnce(['lead']);
    const result = await kit.run(['doctor'], INSTALLED);
    assert.match(result.stdout[0] ?? '', /^STATUS .* · 2 problem\(s\): session\(s\) app-alpha, app-bravo never opened; fix: teamrig open app-alpha; teamrig open app-bravo; 1 more: teamrig doctor$/);
    assert.deepEqual(setupOf(result).slice(0, 3), [
      'SETUP 4 step(s): 2 ok, 2 missing, 0 unknown',
      '  MISSING sessions-opened (every team session opened once): session(s) app-alpha, app-bravo never opened; fix: teamrig open app-alpha; teamrig open app-bravo',
      '  MISSING budget (the daily budget on): the daily budget is off; fix: teamrig budget setup --session app-lead --over ask-lead, then the same line with --yes',
    ]);
  });

  it("counts the asking tab's own session as opened before its record is written", async () => {
    const kit = new CliHarness(SET_UP_TEAM);
    await kit.openedOnce(['lead', 'bravo']);
    const result = await kit.run(['doctor'], { ...INSTALLED, env: { ...INSTALLED.env, TEAMRIG_SESSION: 'app-alpha' } });
    assert.equal(setupOf(result)[1], '  OK sessions-opened (every team session opened once): every session of the team has opened');
  });

  it('names a released task UI that is not installed, with teamrig ui as its fix', async () => {
    const result = await (await setUp()).run(['doctor'], { ...INSTALLED, releasedUi: PIN });
    assert.equal(setupOf(result).at(-1), '  MISSING task-ui (the task UI installed): task UI 0.77.0 is not installed; fix: teamrig ui');
  });

  it('prints no SETUP section where the team config does not load', async () => {
    const result = await new CliHarness('{ not json').run(['doctor'], INSTALLED);
    assert.equal(result.stdout.findIndex((line) => line.startsWith('SETUP ')), -1);
  });
});
