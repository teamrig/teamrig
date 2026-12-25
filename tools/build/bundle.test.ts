import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';
import { BUNDLE_ENTRIES } from './bundle-plan.ts';
import { DIST_DIR } from './dist-dir.ts';

const CLI = fileURLToPath(new URL('./bundle.ts', import.meta.url));

/** A tsc tree: every entry a one-line script, cli/main.js importing a helper, a lazy module and the kit launcher. */
function tree(repo: TempRepo): void {
  repo.write('plugins/teamrig/package.json', `${JSON.stringify({ type: 'module' })}\n`);
  for (const entry of BUNDLE_ENTRIES) repo.write(`${DIST_DIR}/${entry}`, `console.log(${JSON.stringify(entry)});\n`);
  repo.write(
    `${DIST_DIR}/cli/main.js`,
    [
      "import { helper } from '../core/helper.js';",
      "import { launch } from '../kit/launcher.js';",
      'console.log(helper(), typeof launch);',
      "if (process.argv[2] === 'lazy') console.log((await import('../core/lazy.js')).lazy);",
      '',
    ].join('\n'),
  );
  repo.write(`${DIST_DIR}/core/helper.js`, "export function helper() { return 'helped'; }\n");
  repo.write(`${DIST_DIR}/core/lazy.js`, "console.log('lazy runs');\nexport const lazy = 'lazy value';\n");
  repo.write(`${DIST_DIR}/kit/launcher.js`, "export function launch() {}\nconsole.log('launcher runs');\n");
}

describe('bundle', () => {
  let repo: TempRepo;
  beforeEach(() => {
    repo = new TempRepo('bundle');
  });
  afterEach(() => repo.remove());

  it('rebuilds each entry in place as one file, a lazy import lazy and a tree script imported from the tree', () => {
    tree(repo);

    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);

    const main = readFileSync(join(repo.dir, DIST_DIR, 'cli/main.js'), 'utf8');
    assert.match(main, /return "helped"/, 'the helper is inlined');
    assert.match(main, /from "\.\.\/kit\/launcher\.js"/, 'the kit launcher is imported from the tree');
    assert.doesNotMatch(main, /teamrig-tree:/, 'no placeholder is left');
    assert.doesNotMatch(main, /launcher runs/, 'the kit launcher is not inlined');
    assert.deepEqual(readdirSync(join(repo.dir, DIST_DIR, 'cli')).sort(), ['guard-main.js', 'guard-worker.js', 'main.js']);

    const plain = repo.runOutside(join(repo.dir, DIST_DIR, 'cli/main.js'));
    assert.equal(plain.status, 0, plain.stderr);
    assert.equal(plain.stdout, 'launcher runs\nhelped function\n', 'the lazy module does not run unasked');
    const lazy = repo.runOutside(join(repo.dir, DIST_DIR, 'cli/main.js'), ['lazy']);
    assert.equal(lazy.status, 0, lazy.stderr);
    assert.equal(lazy.stdout, 'launcher runs\nhelped function\nlazy runs\nlazy value\n');
  });

  it('refuses a bundle with an entry inside another, and writes nothing', () => {
    tree(repo);
    repo.write(`${DIST_DIR}/cli/guard-main.js`, "import './main.js';\n");

    const result = repo.run(CLI);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /the bundle cannot ship/);
    assert.match(result.stderr, /cli\/guard-main\.js holds the entry cli\/main\.js, whose top-level code would run there/);
    assert.equal(readFileSync(join(repo.dir, DIST_DIR, 'cli/guard-main.js'), 'utf8'), "import './main.js';\n");
  });
});
