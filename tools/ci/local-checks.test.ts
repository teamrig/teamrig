import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isRecord } from '../lib/guards.ts';
import { besidePushedScrub, DEFAULT_BASE, NPM_TEST_ROOTS, gateChanges, gateChecks, localChecks, prePushChecks, pushedScrub, shortChecks } from './local-checks.ts';

const read = (path: string): string => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

/** The npm scripts of the workspace. */
function npmScripts(): ReadonlyMap<string, string> {
  const pkg: unknown = JSON.parse(read('package.json'));
  assert.ok(isRecord(pkg));
  const scripts = pkg['scripts'];
  assert.ok(isRecord(scripts));
  return new Map(Object.entries(scripts).filter((entry): entry is [string, string] => typeof entry[1] === 'string'));
}

/** The commands CI runs, with each `npm run <script>` replaced by the script's `&&`-separated commands. */
function ciCommands(): string[] {
  const scripts = npmScripts();
  const runs = [...read('.github/workflows/ci.yml').matchAll(/^\s*- run: (.+)$/gm)].map((match) => (match[1] ?? '').trim());
  assert.ok(runs.length > 0, 'ci.yml lists no commands');
  return runs.flatMap((command) => {
    const script = /^npm run (\S+)$/.exec(command)?.[1];
    if (script === undefined) return [command];
    const body = scripts.get(script);
    assert.ok(body !== undefined, `CI runs the npm script ${script}, which package.json lacks`);
    return body.split('&&').map((part) => part.trim());
  });
}

describe('pushedScrub and besidePushedScrub', () => {
  it('scans the one commit against the remote pushed to, and stands in for the three scans it covers and no other check (T8107)', () => {
    assert.deepEqual(pushedScrub('abc', 'fork'), { name: 'scrub: pushed', argv: ['node', 'tools/scrub/cli.ts', '--pushed', 'abc', '--remote', 'fork'] });
    for (const list of [shortChecks(DEFAULT_BASE, ['w.test.ts'], true), prePushChecks(DEFAULT_BASE)]) {
      const left = new Set(besidePushedScrub(list));
      assert.deepEqual(list.filter((check) => !left.has(check)).map((check) => check.name), ['scrub: tree', 'invisible characters', 'scrub: commits']);
    }
  });
});

describe('localChecks', () => {
  const checks = localChecks(DEFAULT_BASE);
  const argvs = checks.map((check) => check.argv.join(' '));

  it('runs every command CI runs', () => {
    for (const command of ciCommands()) {
      if (command.startsWith('npm ci')) continue; // installing is the developer's setup
      if (command.startsWith('git fetch ')) continue; // CI's shallow checkout fetches the base a local clone holds
      const script = /^node (\S+\.ts)/.exec(command)?.[1];
      const tsc = /^tsc (.+)$/.exec(command)?.[1];
      // The macOS and Windows legs run npm test's suite through suite-cli.ts (T5027); the coverage gate runs it locally.
      if (script === 'tools/ci/suite-cli.ts') assert.ok(argvs.includes('node tools/ci/coverage-cli.ts'), 'the coverage gate runs the tests');
      else if (script !== undefined) assert.ok(argvs.some((argv) => argv.startsWith(`node ${script}`)), `no local check runs ${script}`);
      else if (tsc !== undefined) assert.ok(argvs.includes(`node node_modules/typescript/bin/tsc ${tsc}`), `no local check runs tsc ${tsc}`);
      else if (command === 'npm test') assert.ok(argvs.includes('node tools/ci/coverage-cli.ts'), 'the coverage gate runs the tests');
      // A docs change's job runs a few specs (T4617); the coverage gate runs every spec.
      else if (command.startsWith('node --test ')) assert.ok(argvs.includes('node tools/ci/coverage-cli.ts'), `the coverage gate runs the specs of \`${command}\``);
      else assert.fail(`CI runs \`${command}\`, which no local check covers: add it to local-checks.ts`);
    }
  });

  it("runs the plugin's own tests after the build, in an empty home, skippable only where Claude Code is absent (T6787)", () => {
    const at = checks.findIndex((check) => check.name === 'plugin tests');
    const { skipWhenAbsent, ...rest } = checks[at] ?? { name: '', argv: [''] };
    assert.deepEqual(rest, { name: 'plugin tests', argv: ['claude', 'plugin', 'test', 'plugins/teamrig'], isolatedHome: true });
    assert.match(skipWhenAbsent ?? '', /npm run check/);
    assert.ok(checks.filter((check) => check.skipWhenAbsent !== undefined).length === 1, 'no other check may be skipped');
    assert.ok(at > checks.findIndex((check) => check.name === 'build: compile'), 'the mod loads the built dist');
  });

  it("runs npm run build's steps as its build checks, each once and in order, so a new build step reaches the gate (T8033)", () => {
    const build = npmScripts().get('build');
    assert.ok(build !== undefined, 'package.json has no build script');
    const steps = build.split('&&').map((part) => part.trim().replace(/^tsc /, 'node node_modules/typescript/bin/tsc '));
    assert.deepEqual(checks.filter((check) => check.name.startsWith('build: ')).map((check) => check.argv.join(' ')), steps);
  });

  it('builds the plugin before the coverage gate, whose specs load the built dist (T4355)', () => {
    const at = (name: string): number => checks.findIndex((check) => check.name === name);
    assert.ok(at('build: integrity') >= 0 && at('build: integrity') < at('coverage gate'));
  });

  it('checks the commits since the base, names each check once and reads no CI event', () => {
    assert.deepEqual(localChecks('upstream/main').find((check) => check.name === 'DCO')?.argv, ['node', 'tools/dco/cli.ts', '--range', 'upstream/main..HEAD']);
    assert.equal(new Set(checks.map((check) => check.name)).size, checks.length);
    assert.ok(argvs.every((argv) => !argv.includes('--github')));
  });
});

describe('prePushChecks (T4344)', () => {
  const full = new Map(localChecks('upstream/main').map((check) => [check.name, check]));
  const checks = prePushChecks('upstream/main');

  it('runs the scrubs, the invisible characters, the commit checks, the typechecks, the casts, the boundaries, the provider words, the host words, the terminal words, the host words of the docs, the build, the plugin tests and the docs checks, in that order', () => {
    assert.deepEqual(
      checks.map((check) => check.name),
      ['scrub: tree', 'invisible characters', 'scrub: commits', 'DCO', 'size rule', 'commit subjects', 'typecheck', 'typecheck: mod', 'casts', 'boundaries', 'provider words', 'host words', 'terminal words', 'doc host words', 'build: clean', 'build: compile', 'build: bundle', 'build: vendor', 'build: block replies', 'build: integrity', 'plugin tests', 'doc pictures', 'doc config reference', 'doc parity page', 'doc links', 'release stamps'],
    );
  });

  it('takes each check from the full list as it is', () => {
    for (const check of checks) assert.deepEqual(check, full.get(check.name), check.name);
  });

  it("builds the dist before the plugin's tests, which load it, as main tracks none (T4595)", () => {
    const at = (name: string): number => checks.findIndex((check) => check.name === name);
    assert.ok(at('build: integrity') >= 0 && at('build: integrity') < at('plugin tests'));
    assert.ok(checks.every((check) => !check.argv.includes('--noEmit')), 'a compile that emits nothing leaves a fresh checkout with no dist');
  });

  it('leaves the suite, the dist smoke, the fresh install and the kit gate to CI, which runs them all', () => {
    const left = [...full.keys()].filter((name) => !checks.some((check) => check.name === name));
    assert.deepEqual(left, ['coverage gate', 'dist smoke', 'fresh install', 'kit gate']);
    const ci = ciCommands();
    for (const script of ['tools/ci/coverage-cli.ts', 'tools/ci/dist-smoke-cli.ts', 'tools/ci/fresh-install-cli.ts', 'tools/ci/kit-gate-cli.ts']) {
      assert.ok(ci.some((command) => command.startsWith(`node ${script}`)), `CI no longer runs ${script}`);
    }
  });
});

const names = (checks: readonly { readonly name: string }[]): string[] => checks.map((check) => check.name);

describe('shortChecks (T3414, T8077)', () => {
  const full = new Map(localChecks('upstream/main').map((check) => [check.name, check]));
  const commit = ['scrub: tree', 'invisible characters', 'scrub: commits', 'DCO', 'size rule', 'commit subjects'];
  const build = ['build: clean', 'build: compile', 'build: bundle', 'build: vendor', 'build: block replies', 'build: integrity'];

  it('runs only the commit checks of the full list on a change outside the gate (T4080 C1)', () => {
    const checks = shortChecks('upstream/main', [], false);
    assert.deepEqual(names(checks), commit);
    for (const check of checks) assert.deepEqual(check, full.get(check.name), check.name);
  });

  it('adds the given witness specs, each one needed, with no build before them', () => {
    const witnesses = ['tools/ci/a.test.ts', 'tools/ship/b.test.ts'];
    const checks = shortChecks('upstream/main', witnesses, false);
    assert.deepEqual(names(checks), [...commit, 'CI witness specs']);
    assert.deepEqual(checks.at(-1), { name: 'CI witness specs', argv: ['node', '--test'], specs: witnesses, needs: witnesses });
  });

  it("adds the build and the plugin's tests for a build input, as CI never runs those tests (G3)", () => {
    const checks = shortChecks('upstream/main', ['tools/ci/a.test.ts'], true);
    assert.deepEqual(names(checks), [...commit, 'CI witness specs', ...build, 'plugin tests']);
    for (const check of checks) if (check.name !== 'CI witness specs') assert.deepEqual(check, full.get(check.name), check.name);
  });

  it('leaves to CI every slow check CI runs: the typechecks, the casts, the suite, the dist checks and the docs', () => {
    const local = new Set(names(shortChecks(DEFAULT_BASE, ['tools/ci/a.test.ts'], true)));
    const left = names(localChecks(DEFAULT_BASE)).filter((name) => !local.has(name));
    for (const name of ['typecheck', 'typecheck: mod', 'casts', 'coverage gate', 'dist smoke', 'fresh install', 'kit gate', 'doc links']) assert.ok(left.includes(name), name);
  });
});

describe('gateChecks (T7839)', () => {
  it('runs the light checks, which hold the build and the plugin tests, then the gate specs (G4)', () => {
    const checks = gateChecks('upstream/main', ['tools/ci/a.test.ts', 'src/b.test.ts']);
    assert.deepEqual(names(checks), [...names(prePushChecks('upstream/main')), 'gate specs']);
    assert.deepEqual(checks.at(-1), { name: 'gate specs', argv: ['node', '--test'], specs: ['tools/ci/a.test.ts', 'src/b.test.ts'] });
  });

  it('leaves the specs out when there are none', () => {
    assert.deepEqual(gateChecks(DEFAULT_BASE, []), prePushChecks(DEFAULT_BASE));
  });
});

describe('gateChanges (T4080 C2)', () => {
  it('names each changed file of the gate itself, the package and the TypeScript configs, in the order given', () => {
    const gate = ['.githooks/pre-push', '.github/workflows/ci.yml', 'tools/ci/local.ts', 'tools/ship/repos.json', 'src/push-guard/pass-record.ts', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json'];
    assert.deepEqual(gateChanges(['src/a.ts', ...gate, 'docs/a.md']), gate);
  });

  it('names a changed file of the tools the gate runs or imports: tools/lib, tools/scrub, tools/dco and tools/build (#1822)', () => {
    const gate = ['tools/lib/guards.ts', 'tools/scrub/cli.ts', 'tools/dco/cli.ts', 'tools/build/integrity.ts'];
    assert.deepEqual(gateChanges(['src/a.ts', ...gate, 'docs/tools/lib/x.md', 'tools/library/x.ts']), gate);
  });

  it('names none for source, specs, docs or a look-alike path', () => {
    assert.deepEqual(gateChanges(['src/a.ts', 'src/a.test.ts', 'docs/tools/ci/x.md', 'plugins/teamrig/package.json', 'src/push-guards/x.ts', 'tsconfig/x.json']), []);
  });
});

describe('NPM_TEST_ROOTS', () => {
  it("names the same roots as npm test's spec globs", () => {
    const test = npmScripts().get('test');
    assert.ok(test !== undefined, 'package.json has no test script');
    const globs = [...test.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(globs.sort(), NPM_TEST_ROOTS.map((root) => `${root}**/*.test.ts`).sort());
  });
});
