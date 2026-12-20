import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import { CliHarness, APP, USER_SETTINGS as USER, type RunOptions } from '../testing/cli-harness.ts';
import type { HostSource } from '../composition/host-ports.ts';
import { isUnsupported, unsupported } from '../ports/host/index.ts';
import { NO_PATHS_HOST, SHIPPED_HOST } from '../testing/host.ts';
import { shippedPermissions } from '../testing/shipped-permissions.ts';
import { EXIT } from './runtime.ts';

const LOCAL = join(APP, '.claude', 'settings.local.json');
const OPTIONS: RunOptions = { platform: 'linux' };
const SECRET_DENY_LINES = shippedPermissions().denyLines('linux', '/people/sam');
const MISSING = ['Bash(env)', 'Read(//**/*.pem)'];
/** The shipped host telling none of its folders, as a host whose paths port is not built yet, its permissions port kept. */
const NO_FOLDERS_HOST: HostSource = (given) => ({ ...SHIPPED_HOST(given), paths: unsupported('no folder of the host is known') });
/** The shipped host's permissions with a last-match effective reader that holds none of the lines. */
const EFFECTIVE_HOST: HostSource = (given) => {
  const base = SHIPPED_HOST(given);
  if (isUnsupported(base.permissions)) return base;
  return { ...base, permissions: { ...base.permissions, denyRules: { ...base.permissions.denyRules, effective: () => ({ ok: true, value: [] }) } } };
};
const FLAG =
  `WARN deny-missing 2 of ${SECRET_DENY_LINES.length} secret deny line(s) are in no file a session reads deny rules from (read: ${USER}, ${LOCAL}), ` +
  "so a hook's allow or the AI CLI's automatic approval can approve reading a credential file or printing the environment; a deny line beats both: `teamrig install --yes` adds the missing ones, or " +
  `paste these into the permissions.deny list of ${USER} yourself: ${JSON.stringify(MISSING)}`;

/** Every secret deny line but two, split between the user's settings and the project's local ones. */
async function withMostLines(): Promise<CliHarness> {
  const kit = new CliHarness();
  const held = SECRET_DENY_LINES.filter((line) => !MISSING.includes(line));
  await kit.files.write(USER, formatConfig({ permissions: { deny: held.slice(0, 4) } }));
  await kit.files.write(LOCAL, formatConfig({ permissions: { deny: held.slice(4) } }));
  return kit;
}

describe('the deny-missing flag', () => {
  it('is a doctor finding naming the files read and the lines to paste', async () => {
    const doctor = await (await withMostLines()).run(['doctor'], OPTIONS);
    assert.ok(doctor.stdout.includes(FLAG), doctor.stdout.join('\n'));
  });

  it("is a warning no session owns in check, which the lead's start shows and another session's does not", async () => {
    const kit = await withMostLines();
    const row = `from the secret deny check of the AI CLI's deny rules: ${FLAG}`;
    const check = await kit.run(['check', '--all', '--session', 'lead'], OPTIONS);
    assert.ok(check.stdout.includes(row), check.stdout.join('\n'));
    const lead = await kit.run(['start', '--session', 'lead', '--all'], OPTIONS);
    assert.ok(lead.stdout.includes(row), lead.stdout.join('\n'));
    const alpha = await kit.run(['start', '--session', 'alpha', '--all'], OPTIONS);
    assert.ok(!alpha.stdout.some((line) => line.includes('deny-missing')), alpha.stdout.join('\n'));
  });

  it("flags on a host whose folders teamrig does not know, since its permissions port says where the deny rules are (T6173)", async () => {
    const doctor = await (await withMostLines()).run(['doctor'], { ...OPTIONS, host: NO_FOLDERS_HOST });
    assert.ok(doctor.stdout.includes(FLAG), doctor.stdout.join('\n'));
  });

  it('is quiet on a host that keeps no permission rule: doctor and check go on with no file read or named', async () => {
    const kit = await withMostLines();
    const options: RunOptions = { ...OPTIONS, host: NO_PATHS_HOST };
    const doctor = await kit.run(['doctor'], options);
    const check = await kit.run(['check', '--all', '--session', 'lead'], options);
    assert.deepEqual([doctor.code, check.code], [EXIT.ok, EXIT.ok], [...doctor.stderr, ...check.stderr].join('\n'));
    assert.ok(![...doctor.stdout, ...check.stdout].some((line) => line.includes('deny-missing')), [...doctor.stdout, ...check.stdout].join('\n'));
  });

  it('reads the host effective deny lines when it has them instead of joining each file read', async () => {
    const kit = new CliHarness();
    await kit.holdSetUpMachine();
    const doctor = await kit.run(['doctor'], { ...OPTIONS, host: EFFECTIVE_HOST });
    const flag = doctor.stdout.find((line) => line.includes('deny-missing'));
    assert.ok(flag?.includes(`${SECRET_DENY_LINES.length} of ${SECRET_DENY_LINES.length} secret deny line(s)`), doctor.stdout.join('\n'));
  });

  it('is quiet once the settings hold every line', async () => {
    const kit = new CliHarness();
    await kit.holdSetUpMachine();
    const doctor = await kit.run(['doctor'], OPTIONS);
    assert.ok(!doctor.stdout.some((line) => line.includes('deny-missing')), doctor.stdout.join('\n'));
    const check = await kit.run(['check', '--all', '--session', 'lead'], OPTIONS);
    assert.ok(!check.stdout.some((line) => line.includes('deny-missing')), check.stdout.join('\n'));
  });

  it("asks for gh's Windows hosts line on Windows, where the Linux one guards nothing, and never the reverse (T2038)", async () => {
    const kit = new CliHarness();
    await kit.files.write(USER, formatConfig({ permissions: { deny: [...SECRET_DENY_LINES] } }));
    const windows = await kit.run(['doctor'], { platform: 'win32' });
    const flag = windows.stdout.find((line) => line.includes('deny-missing'));
    assert.ok(flag?.endsWith(`yourself: ${JSON.stringify(['Read(~/AppData/Roaming/GitHub CLI/hosts.yml)'])}`), windows.stdout.join('\n'));
    const linux = await kit.run(['doctor'], OPTIONS);
    assert.ok(!linux.stdout.some((line) => line.includes('deny-missing')), linux.stdout.join('\n'));
  });
});
