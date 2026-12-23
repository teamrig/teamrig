import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { readDeclarations } from '../../src/composition/loader.ts';

/**
 * Every `--host <id>` a page tells a reader to type for an install or a setup names an AI CLI teamrig ships, by its
 * adapter id: the README's Codex line named one `teamrig install` refused (T7714).
 */

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const TYPED_HOST = /(?:install-teamrig\.ts|teamrig install|setup hooks|setup skills)[^`|\n]*? --host ([a-z][a-z0-9-]*)/gu;

/** The host names `text` tells a reader to type, a `<name>` placeholder left out. */
function typedHosts(text: string): readonly string[] {
  return [...text.matchAll(TYPED_HOST)].map((found) => found[1] ?? '');
}

const pages = ['README.md', ...readdirSync(join(ROOT, 'docs'), { recursive: true, encoding: 'utf8' }).filter((path) => path.endsWith('.md')).map((path) => join('docs', path))];

describe('the --host names of the docs', () => {
  it('reads the name a line tells the reader to type, and no placeholder', () => {
    assert.deepEqual(typedHosts('node Downloads/install-teamrig.ts --host codex --yes\n`teamrig setup hooks --host <name>`\n`teamrig setup skills --yes --host some-cli`'), ['codex', 'some-cli']);
  });

  it('names only AI CLIs teamrig ships, by adapter id, in the README and every page of docs', async () => {
    const shipped = new Set((await readDeclarations()).hosts.map((host) => host.id));
    const typed = pages.flatMap((page) => typedHosts(readFileSync(join(ROOT, page), 'utf8')).map((name) => ({ page, name })));
    assert.ok(typed.some(({ page }) => page === 'README.md'), 'the README names a host to type');
    assert.deepEqual(typed.filter(({ name }) => !shipped.has(name)), []);
  });
});
