import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { TempRepo } from '../lib/temp-repo.ts';

const CLI = fileURLToPath(new URL('./node-security-cli.ts', import.meta.url));

describe('node-security CLI', () => {
  let repo: TempRepo;

  beforeEach(() => {
    repo = new TempRepo('node-security-cli');
  });

  afterEach(() => repo.remove());

  it('refuses an option it does not know, before it reads the network', () => {
    const result = repo.run(CLI, ['--publish']);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /^node-security: /u);
  });
});
