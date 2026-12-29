import assert from 'node:assert/strict';
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { EXIT_USAGE } from '../lib/exit.ts';
import { TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./kit-gate-cli.ts', import.meta.url));
const HOME_MODULE = new URL('../../src/core/home.ts', import.meta.url).href;

/**
 * A stand-in for a release's built CLI at `version`, run as its plugin runs it or, once `kit install` copied it to
 * `<kit home>/bin/teamrig.mjs`, as the kit launcher, which hands each call to the current version's own code. The kit
 * home keeps the installed versions, the current one and every task title added; `fail` names a command that fails.
 * On a changed `current.json` the launcher blocks every hook call: by a printed reply for Codex CLI, else by exit 2.
 * Like a real release, `add` exits 2 when the team config names a host outside the `hosts` it ships.
 */
function standIn(version: string, fail: string, hosts: readonly string[]): string {
  return `import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const kit = process.env.TEAMRIG_HOME;
const stateFile = join(kit, 'stand-in.json');
const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : { current: '', installed: {}, titles: [] };
const save = () => writeFileSync(stateFile, JSON.stringify(state));
const self = fileURLToPath(import.meta.url);
const launcher = join(kit, 'bin', 'teamrig.mjs');
const args = process.argv.slice(2);
const newest = (versions) => versions.filter(Boolean).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
const say = (line, code = 0) => {
  console.log(line);
  process.exitCode = code;
};
if (self === launcher && args[0] === '--launcher-entry' && existsSync(join(kit, 'current.json'))) {
  const why = 'teamrig: install record changed';
  console.error(why);
  if (args.at(-1) === 'codex-cli') console.log(JSON.stringify({ why }));
  else process.exitCode = 2;
} else if (self === launcher) {
  process.exitCode = spawnSync(process.execPath, [state.installed[state.current], ...args], { stdio: 'inherit' }).status ?? 1;
} else if (args[0] === ${JSON.stringify(fail)}) {
  say(args[0] + ' failed on ${version}', 1);
} else if (args[0] === 'install') {
  let broken = false;
  try {
    JSON.parse(readFileSync(join(process.env.CODEX_HOME, 'hooks.json'), 'utf8'));
  } catch (error) {
    broken = error.code !== 'ENOENT';
  }
  if (broken) {
    say('STEP hosts\\n  FAILED Codex CLI: no JSON\\nSTEP self-check\\n  SKIPPED the self-check: the install stopped at the hosts step, which failed\\nFAILED the install stopped at the hosts step', 1);
  } else {
    mkdirSync(dirname(launcher), { recursive: true });
    copyFileSync(self, launcher);
    state.installed['${version}'] = self;
    state.current = '${version}';
    save();
    say('STEP self-check\\n  OK teamrig is set up\\nPASS teamrig ${version} is installed');
  }
} else if (args[0] === 'kit' && args[1] === 'install') {
  mkdirSync(dirname(launcher), { recursive: true });
  copyFileSync(self, launcher);
  state.installed['${version}'] = self;
  state.current = newest([state.current, '${version}']);
  writeFileSync(join(kit, 'current'), state.current);
  save();
  say('installed ${version}');
} else if (args[0] === 'kit' && args[1] === 'use') {
  const to = args[2] === '--latest' ? newest(Object.keys(state.installed)) : args[2];
  if (state.installed[to] === undefined) say(to + ' is not installed', 1);
  else {
    state.current = to;
    save();
    say('using ' + to);
  }
} else if (args[0] === '--version') {
  say('teamrig ${version}');
} else if (args[0] === 'team') {
  const { teamConfigFile } = await import(${JSON.stringify(HOME_MODULE)});
  const file = teamConfigFile(kit, args[2]);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, '{}\\n');
  say('team made');
} else if (args[0] === 'add') {
  const { teamConfigFile } = await import(${JSON.stringify(HOME_MODULE)});
  const named = JSON.parse(readFileSync(teamConfigFile(kit, args[args.indexOf('--team') + 1]), 'utf8')).hosts ?? [];
  const unknown = named.filter((host) => !${JSON.stringify(hosts)}.includes(host));
  if (unknown.length > 0) say('team config: hosts ' + unknown.join(', ') + ' unknown to ${version}', 2);
  else {
    state.titles.push(args[args.indexOf('--title') + 1]);
    save();
    say('ADDED');
  }
} else if (args[0] === 'list') {
  say(state.titles.join('\\n'));
} else if (args[0] === 'doctor') {
  say('1 finding: no AI CLI', 1);
} else if (args[0] === '--launcher-entry') {
  say('');
} else {
  say('unknown call: ' + args.join(' '), 1);
}
`;
}

/** The hosts the older stand-in release ships; the built one ships one more, as 0.579.0 shipped opencode. */
const OLD_HOSTS = ['claude-code', 'codex-cli'];
const BUILT_HOSTS = [...OLD_HOSTS, 'opencode'];

/**
 * Writes a release's plugin under `repo`: its manifest's version, its package type, its config schema naming `hosts`
 * (none when empty) and its stand-in CLI.
 */
function writePlugin(repo: TempRepo, version: string | undefined, fail: string = 'none', hosts: readonly string[] = BUILT_HOSTS): void {
  repo.write('plugins/teamrig/.claude-plugin/plugin.json', JSON.stringify(version === undefined ? { name: 'teamrig' } : { name: 'teamrig', version }));
  repo.write('plugins/teamrig/package.json', JSON.stringify({ type: 'module' }));
  repo.write('plugins/teamrig/config.schema.json', JSON.stringify({ properties: hosts.length === 0 ? {} : { hosts: { items: { enum: hosts } } } }));
  repo.write('plugins/teamrig/dist/cli/main.js', standIn(version ?? '0.0.0', fail, hosts));
}

describe('kit-gate-cli', () => {
  /** The checkout whose plugin is the built release, 0.2.0. */
  let checkout: TempRepo;
  /** The release repository, holding 0.1.0 at its tag. */
  let releases: TempRepo;
  let released: string;
  let temp: string;

  before(() => {
    releases = new TempRepo('kit-gate-releases').init();
    writePlugin(releases, '0.1.0', 'none', OLD_HOSTS);
    releases.git('add', '-A');
    releases.git('commit', '-q', '-m', 'release 0.1.0');
    releases.git('tag', 'v0.1.0');
    released = releases.git('rev-parse', 'HEAD').trim();
    checkout = new TempRepo('kit-gate-checkout').init();
    checkout.git('commit', '-q', '--allow-empty', '-m', 'checkout');
    temp = join(checkout.outside, 'temp');
    mkdirSync(temp);
  });
  after(() => {
    checkout.remove();
    releases.remove();
  });

  /** Runs the gate on the checkout against `pins`, its scratch root made in `temp`, with `more` options, as on a self-hosted runner. */
  function gate(pins: readonly { readonly version: string; readonly commit: string }[], ...more: readonly string[]): ReturnType<TempRepo['run']> {
    return gateOn('self-hosted', pins, ...more);
  }

  /** The gate as on a `runner` of GitHub Actions. */
  function gateOn(runner: 'github-hosted' | 'self-hosted', pins: readonly { readonly version: string; readonly commit: string }[], ...more: readonly string[]): ReturnType<TempRepo['run']> {
    const file = join(checkout.outside, 'pins.json');
    writeFileSync(file, JSON.stringify({ from: pins }));
    return checkout.run(CLI, ['--pins', file, '--repo', releases.dir, ...more], { TEMP: temp, TMP: temp, TMPDIR: temp, GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: runner });
  }

  it('installs the built release fresh, upgrades from the pinned one and rolls back, through the launcher, and removes every home', () => {
    writePlugin(checkout, '0.2.0');
    const result = gate([{ version: '0.1.0', commit: released }]);
    assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}run fresh 0\.2\.0$/m);
    assert.match(result.stdout, /^ {2}run 0\.1\.0 -> 0\.2\.0 -> back$/m);
    assert.match(result.stdout, /^ {4}exit 0 kit use 0\.1\.0 through the launcher \(rollback\) \(\d+\.\d s\)$/m);
    assert.match(result.stdout, /^ {4}exit 0 list on 0\.1\.0 \(\d+\.\d s\)$/m);
    // opencode, which 0.1.0 does not ship, runs on the fresh home alone: the upgraded team names only the shared hosts.
    assert.equal(result.stdout.match(/^ {4}exit 0 opencode's guard hook on 0\.2\.0 \(\d+\.\d s\)$/gm)?.length, 1);
    assert.match(result.stdout, /^ {4}exit 0 codex-cli's guard hook on 0\.1\.0 \(\d+\.\d s\)$/m);
    // The hosts that read a block from the reply come from the shipped adapters, not from the pins or the stand-in.
    assert.match(result.stdout, /^ {4}exit 0 codex-cli's guard on the changed install \(\d+\.\d s\)$/m);
    assert.match(result.stdout, /^ {4}exit 2 claude-code's guard on the changed install \(\d+\.\d s\)$/m);
    assert.match(result.stdout, new RegExp(`^kit-gate: 0\\.2\\.0 installs, upgrades from 0\\.1\\.0 and rolls back, through the kit launcher on ${process.platform}$`, 'm'));
    assert.deepEqual(readdirSync(temp), []);
  });

  it("makes only its shard's runs: the fresh install on one, the upgrade on the other (T8001)", () => {
    writePlugin(checkout, '0.2.0');
    const pins = [{ version: '0.1.0', commit: released }];
    const [first, second] = [gate(pins, '--shard', '1/2'), gate(pins, '--shard', '2/2')];
    assert.equal(first.status, 0, `${first.stdout}${first.stderr}`);
    assert.equal(second.status, 0, `${second.stdout}${second.stderr}`);
    assert.deepEqual(first.stdout.match(/^ {2}run .+$/gm), ['  run fresh 0.2.0']);
    assert.deepEqual(second.stdout.match(/^ {2}run .+$/gm), ['  run 0.1.0 -> 0.2.0 -> back']);
    assert.match(second.stdout, new RegExp(`^kit-gate: 0\\.2\\.0 upgrades from 0\\.1\\.0 and rolls back, through the kit launcher on ${process.platform}$`, 'm'));
    assert.deepEqual(readdirSync(temp), []);
  });

  it('exits 2 for a shard that is none or that holds no run, before it clones or installs anything', () => {
    writePlugin(checkout, '0.2.0');
    const pins = [{ version: '0.1.0', commit: released }];
    const [none, empty] = [gate(pins, '--shard', '3/2'), gate(pins, '--shard', '3/3')];
    assert.equal(none.status, EXIT_USAGE, none.stderr);
    assert.equal(none.stdout, 'kit-gate: --shard needs <i>/<n> with 1 <= i <= n, not "3/2"\n');
    assert.equal(empty.status, EXIT_USAGE, empty.stderr);
    assert.equal(empty.stdout, 'kit-gate: shard 3/3 holds none of the 2 runs\n');
  });

  it('exits 2 for a shard whose only pin is the built version, which would pass having run nothing (T7980)', () => {
    writePlugin(checkout, '0.2.0');
    const result = gate([{ version: '0.2.0', commit: released }], '--shard', '2/2');
    assert.equal(result.status, EXIT_USAGE, `${result.stdout}${result.stderr}`);
    assert.equal(result.stdout, 'kit-gate: shard 2/2 holds none of the 1 runs\n');
  });

  it('runs the two teamrig installs alone on --installs, never unasked, and refuses them off a hosted runner (T7980)', () => {
    writePlugin(checkout, '0.2.0');
    const pins = [{ version: '0.1.0', commit: released }];
    const hosted = gateOn('github-hosted', pins, '--installs');
    assert.equal(hosted.status, 0, `${hosted.stdout}${hosted.stderr}`);
    assert.deepEqual(hosted.stdout.match(/^ {2}run .+$/gm), ['  run install 0.2.0', '  run install 0.2.0 with a broken hooks file']);
    assert.match(hosted.stdout, /^ {4}exit 1 teamrig install --yes \(\d+\.\d s\)$/m);
    const unasked = gateOn('github-hosted', pins, '--shard', '1/2');
    assert.equal(unasked.status, 0, `${unasked.stdout}${unasked.stderr}`);
    assert.doesNotMatch(unasked.stdout, /run install/);
    const elsewhere = gate(pins, '--installs');
    assert.equal(elsewhere.status, EXIT_USAGE, elsewhere.stderr);
    assert.equal(elsewhere.stdout, "kit-gate: --installs writes this machine's own logon entry and shortcuts, so only a GitHub-hosted runner may run it\n");
    assert.deepEqual(readdirSync(temp), []);
  });

  it('names the step that failed in each run and exits 1', () => {
    writePlugin(checkout, '0.2.0', 'list');
    const result = gate([{ version: '0.1.0', commit: released }]);
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, new RegExp(`^kit-gate: 2 problem\\(s\\) on ${process.platform}:$`, 'm'));
    assert.match(result.stdout, /^ {2}fresh 0\.2\.0: list on 0\.2\.0: exit 1: list failed on 0\.2\.0$/m);
    assert.match(result.stdout, /^ {2}0\.1\.0 -> 0\.2\.0 -> back: list on 0\.2\.0: exit 1: list failed on 0\.2\.0$/m);
    assert.deepEqual(readdirSync(temp), []);
  });

  it('refuses a release whose tag is not at its pinned commit, or that cannot be cloned, and still runs the fresh install', () => {
    writePlugin(checkout, '0.2.0');
    const moved = 'f'.repeat(40);
    const result = gate([
      { version: '0.1.0', commit: moved },
      { version: '0.0.9', commit: released },
    ]);
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}run fresh 0\.2\.0$/m);
    assert.doesNotMatch(result.stdout, /-> back/);
    assert.match(result.stdout, new RegExp(`^ {2}v0\\.1\\.0: the clone is at ${released}, not the pinned ${moved}$`, 'm'));
    assert.match(result.stdout, /^ {2}v0\.0\.9: the clone failed: .+$/m);
    assert.deepEqual(readdirSync(temp), []);
  });

  it('exits 2 when the built plugin names no version, before it clones or installs anything', () => {
    writePlugin(checkout, undefined);
    const result = gate([{ version: '0.1.0', commit: released }]);
    assert.equal(result.status, EXIT_USAGE, `${result.stdout}${result.stderr}`);
    assert.equal(result.stderr, 'kit-gate: plugin.json names no version\n');
    assert.deepEqual(readdirSync(temp), []);
  });

  it('exits 2 when the built config schema names no hosts, before it clones or installs anything', () => {
    writePlugin(checkout, '0.2.0', 'none', []);
    const result = gate([{ version: '0.1.0', commit: released }]);
    assert.equal(result.status, EXIT_USAGE, `${result.stdout}${result.stderr}`);
    assert.equal(result.stderr, 'kit-gate: the built release: config.schema.json names no hosts (properties.hosts.items.enum)\n');
    assert.deepEqual(readdirSync(temp), []);
  });

  it('refuses a release whose config schema names no hosts, and still runs the fresh install', () => {
    const before = releases.git('rev-parse', 'HEAD').trim();
    writePlugin(releases, '0.1.1', 'none', []);
    releases.git('add', '-A');
    releases.git('commit', '-q', '-m', 'release 0.1.1');
    releases.git('tag', 'v0.1.1');
    const hostless = releases.git('rev-parse', 'HEAD').trim();
    releases.git('reset', '-q', '--hard', before);
    writePlugin(checkout, '0.2.0');
    const result = gate([{ version: '0.1.1', commit: hostless }]);
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}run fresh 0\.2\.0$/m);
    assert.doesNotMatch(result.stdout, /-> back/);
    assert.match(result.stdout, /^ {2}v0\.1\.1: config\.schema\.json names no hosts \(properties\.hosts\.items\.enum\)$/m);
    assert.deepEqual(readdirSync(temp), []);
  });

  it('exits 2 when the built plugin.json is not an object, before it clones or installs anything', () => {
    writePlugin(checkout, '0.2.0');
    checkout.write('plugins/teamrig/.claude-plugin/plugin.json', '["0.2.0"]');
    const result = gate([{ version: '0.1.0', commit: released }]);
    assert.equal(result.status, EXIT_USAGE, `${result.stdout}${result.stderr}`);
    assert.equal(result.stderr, 'kit-gate: plugin.json names no version\n');
    assert.deepEqual(readdirSync(temp), []);
  });

  it('refuses a release with no config schema at all, and still runs the fresh install', () => {
    const before = releases.git('rev-parse', 'HEAD').trim();
    writePlugin(releases, '0.1.2', 'none', OLD_HOSTS);
    rmSync(join(releases.dir, 'plugins', 'teamrig', 'config.schema.json'));
    releases.git('add', '-A');
    releases.git('commit', '-q', '-m', 'release 0.1.2');
    releases.git('tag', 'v0.1.2');
    const schemaless = releases.git('rev-parse', 'HEAD').trim();
    releases.git('reset', '-q', '--hard', before);
    writePlugin(checkout, '0.2.0');
    const result = gate([{ version: '0.1.2', commit: schemaless }]);
    assert.equal(result.status, 1, `${result.stdout}${result.stderr}`);
    assert.match(result.stdout, /^ {2}run fresh 0\.2\.0$/m);
    assert.doesNotMatch(result.stdout, /-> back/);
    assert.match(result.stdout, /^ {2}v0\.1\.2: its config\.schema\.json is missing or unreadable$/m);
    assert.deepEqual(readdirSync(temp), []);
  });

  it('refuses a pins file that lists no release, before it clones or installs anything', () => {
    writePlugin(checkout, '0.2.0');
    const result = gate([]);
    assert.equal(result.status, EXIT_USAGE, result.stderr);
    assert.equal(result.stdout, 'kit-gate: kit-gate.json lists no "from" releases\n');
  });
});
