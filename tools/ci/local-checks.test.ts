import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isRecord } from '../lib/guards.ts';
import { DEFAULT_BASE, NPM_TEST_ROOTS, changedSpecs, gateChanges, gateChecks, localChecks, prePushChecks, shortChecks } from './local-checks.ts';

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

  it('runs the scrubs, the invisible characters, the commit checks, the typechecks, the casts, the boundaries, the provider words, the host words, the terminal words, the build, the plugin tests and the docs checks, in that order', () => {
    assert.deepEqual(
      checks.map((check) => check.name),
      ['scrub: tree', 'invisible characters', 'scrub: commits', 'DCO', 'size rule', 'commit subjects', 'typecheck', 'typecheck: mod', 'casts', 'boundaries', 'provider words', 'host words', 'terminal words', 'build: clean', 'build: compile', 'build: vendor', 'build: integrity', 'plugin tests', 'doc pictures', 'doc config reference', 'doc parity page', 'doc links', 'release stamps'],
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

describe('shortChecks (T3414)', () => {
  it('runs the scrub, the invisible characters, the DCO sign-off, the size rule, the commit subjects, the typechecks and the casts check of the full list, then the given specs, and no suite or build (T4080 C1)', () => {
    const full = new Map(localChecks('upstream/main').map((check) => [check.name, check]));
    const checks = shortChecks('upstream/main', ['src/a.test.ts', 'tools/b.test.ts']);
    assert.deepEqual(
      checks.map((check) => check.name),
      ['scrub: tree', 'invisible characters', 'scrub: commits', 'DCO', 'size rule', 'commit subjects', 'typecheck', 'typecheck: mod', 'casts', 'changed specs'],
    );
    for (const check of checks.slice(0, 9)) assert.deepEqual(check, full.get(check.name), check.name);
    assert.deepEqual(checks.at(-1)?.argv, ['node', '--test', 'src/a.test.ts', 'tools/b.test.ts']);
  });

  it('leaves the specs out when no changed file has one', () => {
    assert.deepEqual(
      shortChecks(DEFAULT_BASE, []).map((check) => check.name),
      ['scrub: tree', 'invisible characters', 'scrub: commits', 'DCO', 'size rule', 'commit subjects', 'typecheck', 'typecheck: mod', 'casts'],
    );
  });
});

describe('gateChecks (T7839)', () => {
  const full = new Map(localChecks('upstream/main').map((check) => [check.name, check]));
  const names = (checks: readonly { readonly name: string }[]): string[] => checks.map((check) => check.name);
  const commitAndTypes = ['scrub: tree', 'invisible characters', 'scrub: commits', 'DCO', 'size rule', 'commit subjects', 'typecheck', 'typecheck: mod', 'casts'];
  const build = ['build: clean', 'build: compile', 'build: vendor', 'build: integrity'];

  it('runs the short checks, the build the specs load, then the gate specs, and never the coverage gate, the suite or the dist checks', () => {
    const checks = gateChecks('short', 'upstream/main', ['tools/ci/a.test.ts', 'src/b.test.ts'], false);
    assert.deepEqual(names(checks), [...commitAndTypes, ...build, 'gate specs']);
    for (const check of checks.slice(0, -1)) assert.deepEqual(check, full.get(check.name), check.name);
    assert.deepEqual(checks.at(-1)?.argv, ['node', '--test', 'tools/ci/a.test.ts', 'src/b.test.ts']);
  });

  it("adds the plugin's tests to the short checks when the build's inputs changed, as CI never runs them (G3)", () => {
    assert.deepEqual(names(gateChecks('short', 'upstream/main', ['tools/ci/a.test.ts'], true)), [...commitAndTypes, ...build, 'plugin tests', 'gate specs']);
  });

  it('runs the light checks, which hold the build and the plugin tests, then the gate specs (G4)', () => {
    const light = names(prePushChecks('upstream/main'));
    assert.deepEqual(names(gateChecks('light', 'upstream/main', ['tools/ci/a.test.ts'], false)), [...light, 'gate specs']);
    assert.deepEqual(names(gateChecks('light', 'upstream/main', ['tools/ci/a.test.ts'], true)), [...light, 'gate specs']);
  });

  it('leaves the specs out when there are none', () => {
    assert.deepEqual(names(gateChecks('short', DEFAULT_BASE, [], false)), [...commitAndTypes, ...build]);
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

describe('changedSpecs (T3414)', () => {
  const tree = new Set(['src/a.test.ts', 'tools/ship/repos.test.ts', 'src/c.test.ts']);
  const exists = (path: string): boolean => tree.has(path);

  it("takes a changed spec and the spec beside any other changed file, each once, sorted", () => {
    assert.deepEqual(changedSpecs(['src/c.ts', 'src/a.ts', 'src/a.test.ts', 'tools/ship/repos.json'], exists), ['src/a.test.ts', 'src/c.test.ts', 'tools/ship/repos.test.ts']);
  });

  it('takes no spec for a file with none beside it, a deleted spec, or a name with no extension', () => {
    assert.deepEqual(changedSpecs(['src/b.ts', 'src/gone.test.ts', '.githooks/pre-push', 'docs/a.md', 'dir.v2/name'], exists), []);
  });

  it("leaves out the plugin's mod specs, which npm test does not run and plain node cannot load (T4694)", () => {
    const withMod = new Set([...tree, 'plugins/teamrig/hooks/register.test.ts', 'plugins/teamrig/hooks/lead.test.ts']);
    const found = changedSpecs(['plugins/teamrig/hooks/register.test.ts', 'plugins/teamrig/hooks/lead.ts', 'src/a.ts'], (path) => withMod.has(path));
    assert.deepEqual(found, ['src/a.test.ts']);
  });

  it("names the same roots as npm test's spec globs", () => {
    const test = npmScripts().get('test');
    assert.ok(test !== undefined, 'package.json has no test script');
    const globs = [...test.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(globs.sort(), NPM_TEST_ROOTS.map((root) => `${root}**/*.test.ts`).sort());
  });
});
