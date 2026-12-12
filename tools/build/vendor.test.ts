import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';
import { DIST_DIR } from './dist-dir.ts';

const CLI = fileURLToPath(new URL('./vendor.ts', import.meta.url));
const VENDOR = `${DIST_DIR}/node_modules`;

/** An installed package: its package.json, with the given version and dependencies, under node_modules. */
function install(repo: TempRepo, name: string, version: string, dependencies: Readonly<Record<string, string>> = {}): void {
  repo.write(`node_modules/${name}/package.json`, `${JSON.stringify({ name, version, license: 'Apache-2.0', dependencies })}\n`);
}

describe('vendor', () => {
  let repo: TempRepo;
  beforeEach(() => {
    repo = new TempRepo('vendor');
  });
  afterEach(() => repo.remove());

  it("copies each runtime dependency's package.json, compiled .js and license into the dist, and nothing else of it", () => {
    repo.write('package.json', `${JSON.stringify({ dependencies: { '@scope/a': '1.2.3', b: '0.5.2' } })}\n`);
    install(repo, '@scope/a', '1.2.3', { b: '^0.5.0' });
    repo.write('node_modules/@scope/a/dist/index.js', 'exports.a = 1;\n');
    repo.write('node_modules/@scope/a/dist/deep/x.js', 'exports.x = 1;\n');
    repo.write('node_modules/@scope/a/dist/index.d.ts', 'export {};\n');
    repo.write('node_modules/@scope/a/README.md', '# a\n');
    repo.write('node_modules/@scope/a/LICENSE', 'Apache License\n');
    repo.write('node_modules/@scope/a/node_modules/c/index.js', 'exports.c = 1;\n');
    install(repo, 'b', '0.5.2');
    repo.write('node_modules/b/LICENSE.txt', 'b license\n');
    repo.write('node_modules/b/index.js', 'exports.b = 1;\n');
    repo.write('node_modules/unused/index.js', 'exports.u = 1;\n');

    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);

    for (const path of ['@scope/a/package.json', '@scope/a/dist/index.js', '@scope/a/dist/deep/x.js', '@scope/a/LICENSE', 'b/package.json', 'b/index.js', 'b/LICENSE.txt']) {
      assert.ok(repo.has(`${VENDOR}/${path}`), `${path} is copied`);
    }
    for (const path of ['@scope/a/dist/index.d.ts', '@scope/a/README.md', '@scope/a/node_modules/c/index.js', 'unused/index.js']) {
      assert.equal(repo.has(`${VENDOR}/${path}`), false, `${path} is left out`);
    }
  });

  it('writes a license notice for a package that ships no license file', () => {
    repo.write('package.json', `${JSON.stringify({ dependencies: { a: '4.1.4' } })}\n`);
    install(repo, 'a', '4.1.4');
    repo.write('node_modules/a/dist/index.js', 'exports.a = 1;\n');

    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);
    const notice = readFileSync(join(repo.dir, VENDOR, 'a/LICENSE'), 'utf8');
    assert.match(notice, /^a 4\.1\.4 is licensed under Apache-2\.0: https:\/\/spdx\.org\/licenses\/Apache-2\.0\.html$/m);
  });

  it('fails when the installed version is not the exact one package.json pins', () => {
    repo.write('package.json', `${JSON.stringify({ dependencies: { a: '^4.1.4' } })}\n`);
    install(repo, 'a', '4.1.5');

    const result = repo.run(CLI);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /a: package\.json pins \^4\.1\.4, node_modules holds 4\.1\.5/);
    assert.equal(repo.has(VENDOR), false);
  });

  it("fails when a runtime dependency needs a package that package.json's dependencies do not list", () => {
    repo.write('package.json', `${JSON.stringify({ dependencies: { a: '1.0.0' } })}\n`);
    install(repo, 'a', '1.0.0', { b: '^2.0.0' });

    const result = repo.run(CLI);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /a needs b, which package\.json's dependencies do not list/);
  });

  it('fails on a package.json or an installed manifest it cannot read a pinned dependency from', () => {
    const cases: readonly { what: string; root: string; installed?: string; error: RegExp }[] = [
      { what: 'a root that is no object', root: '[]', error: /package\.json is not a JSON object/ },
      { what: 'dependencies that are no object', root: '{"dependencies":"a"}', error: /package\.json: dependencies is not an object/ },
      { what: 'a dependency with no version', root: '{"dependencies":{"a":1}}', error: /package\.json: a names no version/ },
      { what: 'an installed manifest that is no object', root: '{"dependencies":{"a":"1.0.0"}}', installed: '[]', error: /a: package\.json pins 1\.0\.0, node_modules holds undefined/ },
    ];
    for (const { what, root, installed, error } of cases) {
      repo.write('package.json', `${root}\n`);
      if (installed !== undefined) repo.write('node_modules/a/package.json', `${installed}\n`);
      const result = repo.run(CLI);
      assert.notEqual(result.status, 0, what);
      assert.match(result.stderr, error, what);
      assert.equal(repo.has(VENDOR), false, what);
    }
  });

  it('fails on a package that ships no license file and names no license', () => {
    repo.write('package.json', `${JSON.stringify({ dependencies: { a: '1.0.0' } })}\n`);
    repo.write('node_modules/a/package.json', `${JSON.stringify({ name: 'a', version: '1.0.0' })}\n`);

    const result = repo.run(CLI);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /a ships no license file and names no license/);
  });

  it('copies nothing when package.json lists no runtime dependency', () => {
    repo.write('package.json', `${JSON.stringify({ devDependencies: { typescript: '6.0.0' } })}\n`);

    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(repo.has(VENDOR), false);
  });
});
