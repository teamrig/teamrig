import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { CI_WITNESS_SPECS, GATE_SPEC_FOLDERS, buildChanges, gateSpecs, npmSpecs } from './gate-specs.ts';
import { gateChanges } from './local-checks.ts';

/** A tree of specs and their text, read as local.ts reads the checkout. */
function treeOf(files: Readonly<Record<string, string>>): { readonly specs: string[]; readonly read: (path: string) => string } {
  return {
    specs: Object.keys(files),
    read: (path) => {
      const text = files[path];
      assert.ok(text !== undefined, `read of an unlisted file ${path}`);
      return text;
    },
  };
}

const TREE = treeOf({
  'tools/ci/a.test.ts': '// a\n',
  'tools/ship/b.test.ts': '// b\n',
  'tools/lib/c.test.ts': '// c\n',
  'tools/scrub/d.test.ts': '// d\n',
  'tools/dco/e.test.ts': '// e\n',
  'tools/build/f.test.ts': '// f\n',
  'src/push-guard/g.test.ts': '// g\n',
  'src/hooks/guard.test.ts': "import { record } from '../push-guard/pass-record.ts';\n",
  'src/merge/plan.test.ts': "import type { Plan } from '../push-guard/plan.ts';\n",
  'tools/release/workflow.test.ts': "const text = readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8');\n",
  'tools/docs/hooks.test.ts': "const hook = read('.githooks/pre-push');\n",
  'tools/docs/package.test.ts': 'const pkg = read("package.json");\n',
  'src/cli/other.test.ts': "import { x } from './x.ts';\nconst y = `${root}/.github/workflows/release.yml`;\nconst z = 'plugins/teamrig/package.json';\n",
});
const GATE_FOLDER_SPECS = ['src/push-guard/g.test.ts', 'tools/build/f.test.ts', 'tools/ci/a.test.ts', 'tools/dco/e.test.ts', 'tools/lib/c.test.ts', 'tools/scrub/d.test.ts', 'tools/ship/b.test.ts'];

describe('gateSpecs (T7839, security G1 and G2)', () => {
  it('runs no spec when no file of the gate changed', () => {
    assert.deepEqual(gateSpecs([], TREE.specs, TREE.read), []);
  });

  for (const changed of ['.githooks/pre-push', '.github/workflows/ci.yml', 'tools/ci/x.ts', 'tools/ship/repos.json', 'tools/lib/x.ts', 'tools/scrub/x.ts', 'tools/dco/x.ts', 'tools/build/x.ts', 'src/push-guard/x.ts', 'package.json', 'package-lock.json', 'tsconfig.json']) {
    it(`runs every spec of the gate's folders when ${changed} changed, not only its own folder's`, () => {
      const run = gateSpecs([changed], TREE.specs, TREE.read);
      for (const spec of GATE_FOLDER_SPECS) assert.ok(run.includes(spec), `${spec} is left out`);
    });
  }

  it('adds the specs outside the gate folders that import a changed file of the gate', () => {
    assert.deepEqual(
      gateSpecs(['src/push-guard/pass-record.ts'], TREE.specs, TREE.read).filter((spec) => !GATE_FOLDER_SPECS.includes(spec)),
      ['src/hooks/guard.test.ts'],
    );
  });

  it('adds the specs that read a changed workflow, hook or package file by its path, from the root or from their own folder', () => {
    const outside = (changed: string): string[] => gateSpecs([changed], TREE.specs, TREE.read).filter((spec) => !GATE_FOLDER_SPECS.includes(spec));
    assert.deepEqual(outside('.github/workflows/release.yml'), ['tools/release/workflow.test.ts']);
    assert.deepEqual(outside('.githooks/pre-push'), ['tools/docs/hooks.test.ts']);
    assert.deepEqual(outside('package.json'), ['tools/docs/package.test.ts'], 'a path inside a longer path or a built string names another file');
  });

  it('lists each spec once, sorted', () => {
    const run = gateSpecs(['src/push-guard/pass-record.ts', 'src/push-guard/plan.ts', '.github/workflows/release.yml'], TREE.specs, TREE.read);
    assert.deepEqual(run, [...new Set(run)].sort());
    assert.deepEqual(run.filter((spec) => !GATE_FOLDER_SPECS.includes(spec)), ['src/hooks/guard.test.ts', 'src/merge/plan.test.ts', 'tools/release/workflow.test.ts']);
  });

  it('names a folder for each gate path pattern that can hold a spec, each a folder of the gate', () => {
    for (const folder of GATE_SPEC_FOLDERS) assert.deepEqual(gateChanges([`${folder}x.ts`]), [`${folder}x.ts`], folder);
    assert.deepEqual(GATE_SPEC_FOLDERS.filter((folder) => gateChanges([`${folder}x.test.ts`]).length === 0), []);
  });
});

describe('CI_WITNESS_SPECS (T8077)', () => {
  it('names specs of the gate that exist, each once, sorted', () => {
    assert.deepEqual(CI_WITNESS_SPECS, [...new Set(CI_WITNESS_SPECS)].sort());
    assert.deepEqual(npmSpecs(CI_WITNESS_SPECS), CI_WITNESS_SPECS);
    for (const spec of CI_WITNESS_SPECS) {
      assert.ok(GATE_SPEC_FOLDERS.some((folder) => spec.startsWith(folder)), `${spec} is no spec of the gate`);
      assert.ok(existsSync(new URL(`../../${spec}`, import.meta.url)), `${spec} is gone`);
    }
  });

  it('keeps each spec that holds CI to every spec on every OS, or the push to its checks', () => {
    const held = ['change-kind', 'change-kind-cli', 'check-scope', 'ci-workflow', 'every-check', 'every-check-cli', 'gate-specs', 'local-checks', 'local-gate', 'security-workflows', 'suite', 'suite-cli', 'suite-run'].map((name) => `tools/ci/${name}.test.ts`);
    for (const spec of [...held, 'tools/ship/repos.test.ts']) assert.ok(CI_WITNESS_SPECS.includes(spec), `${spec} is left out`);
  });
});

describe('npmSpecs (T7839)', () => {
  it("keeps the specs npm test runs: a .test.ts under src/ or tools/, never the plugin's mod specs", () => {
    assert.deepEqual(npmSpecs(['src/a.test.ts', 'src/a.ts', 'tools/b.test.ts', 'plugins/teamrig/hooks/c.test.ts', 'docs/d.test.ts', 'README.md']), ['src/a.test.ts', 'tools/b.test.ts']);
  });
});

describe('buildChanges (T7839, security G3)', () => {
  it('names the changed build tools, package and TypeScript configs, which the plugin build and its tests take in', () => {
    const build = ['tools/build/vendor.ts', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json'];
    assert.deepEqual(buildChanges(['tools/ci/local.ts', ...build, '.github/workflows/ci.yml', 'plugins/teamrig/package.json']), build);
  });
});
