import assert from 'node:assert/strict';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { HostSource, ShippedHost } from '../../composition/host-ports.ts';
import type { JsonRecord } from '../../core/guards.ts';
import { isUnsupported, type ConfigPins, type PinnedStart } from '../../ports/host/index.ts';
import { CliHarness, KIT, TEAM, USER_HOME } from '../../testing/cli-harness.ts';
import { SHIPPED_HOST } from '../../testing/host.ts';
import { MemoryPathProbe } from '../../testing/memory-files.ts';
import { installRecordPath } from '../install-record.ts';
import { EXIT, type ExitCode } from '../runtime.ts';
import { sandboxBackupName, sandboxLinesStep } from './install-sandbox-lines.ts';

const CONFIG = join(USER_HOME, '.pins', 'config.toml');
const RECORD = installRecordPath(KIT);
const BACKUP = join(KIT, 'backups', 'pins-cli-sandbox.toml');
const PINNED_LINE = 'mode = "pinned"';
const NETWORK_LINE = 'network = true';
/** A team whose sessions start under a workspace-write sandbox, the network as `network` sets it. */
function workspaceTeam(network?: boolean): JsonRecord {
  return { ...TEAM, open: { restriction: { sandbox: 'workspace-write', ...(network === undefined ? {} : { network }), sessions: {} } } };
}

/**
 * A fake config file writer: a file already holding the pinned line is left as it is, one holding `refuse` cannot be
 * made to hold it, and any other gets the line (and the network line for a start with the network on) at its end.
 */
const FAKE_PINS: ConfigPins = {
  ownFile: (userHome) => join(userHome, '.pins', 'config.toml'),
  holds: () => false,
  write(text: string | undefined, pinned: PinnedStart) {
    if (text?.includes('refuse') === true) {
      return { ok: false, problem: 'it sets a key teamrig cannot read' };
    }
    if (text?.includes(PINNED_LINE) === true) {
      return { ok: true, text: undefined, changes: [] };
    }
    const added = [PINNED_LINE, ...(pinned.network === true ? [NETWORK_LINE] : [])];
    const changes = [{ key: 'pins.mode', old: text === undefined ? undefined : '"open"', new: '"pinned"' }, ...(pinned.network === true ? [{ key: 'pins.network', old: undefined, new: 'true' }] : [])];
    return { ok: true, text: `${text ?? ''}${added.join('\n')}\n`, changes };
  },
};

/** The shipped host with `configPins` on its launcher, named `name`. */
function hostWith(name: string, configPins: ConfigPins | undefined): ShippedHost {
  const ports: HostSource = (given) => {
    const shipped = SHIPPED_HOST(given);
    const { launcher } = shipped;
    if (isUnsupported(launcher)) throw new Error('the shipped host starts no session');
    return { ...shipped, launcher: { ...launcher, ...(configPins === undefined ? {} : { configPins }) } };
  };
  return { name, ports, sessionVariables: { marks: [], identity: [] }, repoGlobs: [] };
}

const PINS_HOST = hostWith('Pins CLI', FAKE_PINS);
const PLAIN_HOST = hostWith('Plain CLI', undefined);

/** A harness for `config` (null: no team here) whose machine has the shipped host's program on PATH. */
async function machine(config: JsonRecord | string | null): Promise<CliHarness> {
  const kit = config === null ? new CliHarness(TEAM, null) : new CliHarness(config);
  await kit.files.write('/bin/claude', '');
  return kit;
}

async function step(kit: CliHarness, hosts: readonly ShippedHost[], write: boolean): Promise<{ code: ExitCode; stdout: readonly string[] }> {
  const stdout: string[] = [];
  const options = { platform: 'linux', env: { PATH: '/bin', TEAMRIG_HOME: KIT }, probe: new MemoryPathProbe(kit.files) } as const;
  const runtime = kit.runtime(options, { stdout: (line) => stdout.push(line), stderr: () => undefined });
  return { code: await sandboxLinesStep(runtime, hosts, write), stdout };
}

function recordOf(kit: CliHarness): unknown {
  const text = kit.files.get(RECORD);
  return text === undefined ? undefined : JSON.parse(text);
}

describe('teamrig install: the sandbox lines step', () => {
  it('previews each setting with the value it had, writing nothing', async () => {
    const kit = await machine(workspaceTeam());
    await kit.files.write(CONFIG, 'model = "x"\n');
    const { code, stdout } = await step(kit, [PINS_HOST, PLAIN_HOST], false);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(stdout, [
      'STEP sandbox lines',
      `  PREVIEW nothing written (add --yes to write) Pins CLI: 1 sandbox setting changes in ${CONFIG}, for every Pins CLI session`,
      '    pins.mode: "open" -> "pinned"',
      '  n/a Plain CLI: a start passes its sandbox pins itself, at no cost to the session',
    ]);
    assert.equal(kit.files.get(CONFIG), 'model = "x"\n');
    assert.equal(recordOf(kit), undefined);
  });

  it('records each setting before writing it, keeps the old file and names the network when the team turns it on', async () => {
    const kit = await machine(workspaceTeam(true));
    await kit.files.write(CONFIG, 'model = "x"\n');
    const { code, stdout } = await step(kit, [PINS_HOST], true);
    assert.equal(code, EXIT.ok);
    assert.deepEqual(stdout, [
      'STEP sandbox lines',
      `  INSTALLED Pins CLI: 2 sandbox settings are in ${CONFIG}, for every Pins CLI session, network on; the old file is at ${BACKUP}`,
      '    pins.mode: "open" -> "pinned"',
      '    pins.network: unset -> true',
    ]);
    assert.equal(kit.files.get(CONFIG), `model = "x"\n${PINNED_LINE}\n${NETWORK_LINE}\n`);
    assert.equal(kit.files.get(BACKUP), 'model = "x"\n');
    assert.deepEqual(recordOf(kit), { sandbox: { [CONFIG]: { 'pins.mode': { old: '"open"', new: '"pinned"' }, 'pins.network': { old: null, new: 'true' } } } });
  });

  it('writes a new file where the person has none, then finds it unchanged on a second run', async () => {
    const kit = await machine(workspaceTeam());
    const first = await step(kit, [PINS_HOST], true);
    assert.deepEqual(first.stdout, ['STEP sandbox lines', `  INSTALLED Pins CLI: 1 sandbox setting is in ${CONFIG}, a new file, for every Pins CLI session`, '    pins.mode: unset -> "pinned"']);
    assert.equal(kit.files.get(CONFIG), `${PINNED_LINE}\n`);
    const second = await step(kit, [PINS_HOST], true);
    assert.deepEqual(second, { code: EXIT.ok, stdout: ['STEP sandbox lines', `  UNCHANGED Pins CLI: ${CONFIG} already holds the team's sandbox settings`] });
  });

  it('fails a file it cannot make hold the settings, writing nothing', async () => {
    const kit = await machine(workspaceTeam());
    await kit.files.write(CONFIG, 'refuse\n');
    const { code, stdout } = await step(kit, [PINS_HOST], true);
    assert.equal(code, EXIT.failed);
    assert.deepEqual(stdout, ['STEP sandbox lines', `  FAILED Pins CLI: ${CONFIG}: it sets a key teamrig cannot read; nothing written`]);
    assert.equal(kit.files.get(CONFIG), 'refuse\n');
    assert.equal(recordOf(kit), undefined);
  });

  it('fails on an install record it cannot read, leaving the config as it was', async () => {
    const kit = await machine(workspaceTeam());
    await kit.files.write(CONFIG, 'model = "x"\n');
    await kit.files.write(RECORD, '[]');
    const { code, stdout } = await step(kit, [PINS_HOST], true);
    assert.equal(code, EXIT.failed);
    assert.match(stdout[1] ?? '', /^ {2}FAILED Pins CLI: .*config\.toml: /u);
    assert.equal(kit.files.get(CONFIG), 'model = "x"\n');
  });

  it('changes no config with no team here, a team that does not read, or one under another sandbox', async () => {
    const none = await step(await machine(null), [PINS_HOST], true);
    assert.deepEqual(none, {
      code: EXIT.ok,
      stdout: [
        'STEP sandbox lines',
        "  NOTE Pins CLI: no team here; a team whose sessions start under a workspace-write sandbox gets its lines from teamrig install in its project, so its config is left as it is",
      ],
    });
    const broken = await step(await machine('{ nope'), [PINS_HOST], true);
    assert.equal(broken.code, EXIT.ok);
    assert.match(broken.stdout[1] ?? '', /^ {2}NOTE Pins CLI: team app is left out \(.*\); a team whose sessions /u);
    const open = await step(await machine(TEAM), [PINS_HOST], true);
    assert.deepEqual(open.stdout, ['STEP sandbox lines', "  NOTE Pins CLI: team app's sessions start under sandbox unset, which passes no workspace-write pins, so its config is left as it is"]);
    const readOnly = await machine({ ...TEAM, open: { restriction: { sandbox: 'read-only', sessions: {} } } });
    assert.match((await step(readOnly, [PINS_HOST], true)).stdout[1] ?? '', /under sandbox read-only, which passes no/u);
    assert.equal(readOnly.files.get(CONFIG), undefined);
  });

  it('skips with no AI CLI found on the machine', async () => {
    const kit = await machine(workspaceTeam());
    await kit.files.remove('/bin/claude');
    assert.deepEqual(await step(kit, [PINS_HOST], true), { code: EXIT.ok, stdout: ['STEP sandbox lines', '  SKIPPED sandbox lines: no AI CLI was found on this machine'] });
  });

  it('names a backup by its host, in words a file name holds', () => {
    assert.equal(sandboxBackupName('Codex CLI'), 'codex-cli-sandbox');
  });
});
