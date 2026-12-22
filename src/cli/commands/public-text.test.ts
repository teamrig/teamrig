import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { APP, CliHarness, TEAM, type CliResult } from '../../testing/cli-harness.ts';
import { EXIT } from '../runtime.ts';

// An email is built at run time, so no private shape sits in this file; a documentation domain would pass.
const EMAIL = ['mona', '@', 'acme-mail', '.', 'io'].join('');
const OWNED_TEAM = { ...TEAM, publicText: { enabled: false, words: ['Bluefin Labs'], allow: [] } };
const output = (result: CliResult): string => [...result.stdout, ...result.stderr].join('\n');

describe('teamrig public-text check', () => {
  it('names each owner word, task id and private shape a file holds by kind and place, never by text, and exits 1', async () => {
    const kit = new CliHarness(OWNED_TEAM);
    await kit.files.write(join(APP, 'post.md'), `Thanks to Bluefin Labs.\nFixed in T900012; ask ${EMAIL}.`);
    const result = await kit.run(['public-text', 'check', 'post.md']);
    assert.equal(result.code, EXIT.failed, output(result));
    assert.deepEqual(result.stdout, [
      `FOUND 3 private match(es) in ${join(APP, 'post.md')}, named by kind and place, never by text:`,
      '  owner word at 1:11',
      '  task id at 2:10',
      '  email at 2:23',
      "Fix: reword each, or post it to the team's private tracker instead.",
    ]);
    assert.doesNotMatch(output(result), /bluefin|T900012|mona/iu);
  });

  it('reads stdin with no file, and passes a text that holds nothing private', async () => {
    const kit = new CliHarness(OWNED_TEAM);
    const clean = await kit.run(['public-text', 'check'], { stdin: 'Login fails after a reset.' });
    assert.equal(clean.code, EXIT.ok, output(clean));
    assert.deepEqual(clean.stdout, ['OK no private text in stdin']);
    const hit = await kit.run(['public-text', 'check', '-'], { stdin: 'Seen at bluefin labs' });
    assert.equal(hit.code, EXIT.failed, output(hit));
    assert.equal(hit.stdout[1], '  owner word at 1:9');
  });

  it('reads task ids and private shapes outside a team, where no owner word is known', async () => {
    const kit = new CliHarness(null, null);
    const result = await kit.run(['public-text', 'check'], { stdin: 'Bluefin Labs fixed T900012.' });
    assert.equal(result.code, EXIT.failed, output(result));
    assert.deepEqual(result.stdout.slice(1, -1), ['  task id at 1:20']);
  });

  it('refuses a second file', async () => {
    const result = await new CliHarness(TEAM).run(['public-text', 'check', 'a.md', 'b.md']);
    assert.equal(result.code, EXIT.usage, output(result));
  });
});
