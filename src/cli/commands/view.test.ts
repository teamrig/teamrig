import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CliHarness, type CliResult } from '../../testing/cli-harness.ts';
import { EXIT } from '../runtime.ts';
import { VIEW_MAX_LINES } from './view.ts';

const FAKE_TOKEN = ['ghp', '_1234567890abcdefghijklmnopqrstuvwxyz'].join('');
const EXEC_LOG = '/kit/teams/app/exec/audit.jsonl';
const HOST_COPIES = '/kit/teams/app/terminal-hosts';

/** Every line the run printed on stdout, one print of several lines split into its lines. */
function printed(result: CliResult): string[] {
  return result.stdout.flatMap((text) => text.split('\n'));
}

async function harnessWith(files: Readonly<Record<string, string>>): Promise<CliHarness> {
  const harness = new CliHarness();
  for (const [path, text] of Object.entries(files)) {
    await harness.files.write(path, text);
  }
  return harness;
}

describe('teamrig view', () => {
  it("prints a team's exec log as numbered lines", async () => {
    const harness = await harnessWith({ [EXEC_LOG]: 'first\nsecond\nthird\n' });
    const result = await harness.run(['view', EXEC_LOG]);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(printed(result), ['1\tfirst', '2\tsecond', '3\tthird']);
  });

  it("prints a team's config, a file of teamrig's install and a pass record", async () => {
    const harness = await harnessWith({ '/kit/versions/1.0.0/README.md': 'installed\n', '/work/app/.git/local-ci/push.json': '{"pass":true}\n' });
    const config = await harness.run(['view', '/kit/teams/app/config.json']);
    assert.equal(config.code, EXIT.ok, config.stderr.join('\n'));
    assert.match(printed(config)[0] ?? '', /^1\t\{/);
    assert.deepEqual(printed(await harness.run(['view', '/kit/versions/1.0.0/README.md'])), ['1\tinstalled']);
    assert.deepEqual(printed(await harness.run(['view', '/work/app/.git/local-ci/push.json'])), ['1\t{"pass":true}']);
  });

  it('keeps only the lines --lines names and those --grep matches, numbered as in the file', async () => {
    const harness = await harnessWith({ [EXEC_LOG]: 'alpha\nbeta\nAlphabet\ngamma\n' });
    assert.deepEqual(printed(await harness.run(['view', EXEC_LOG, '--lines', '2-3'])), ['2\tbeta', '3\tAlphabet']);
    assert.deepEqual(printed(await harness.run(['view', EXEC_LOG, '--grep', '^alpha'])), ['1\talpha', '3\tAlphabet']);
    assert.deepEqual(printed(await harness.run(['view', EXEC_LOG, '--lines', '2-4', '--grep', 'a$'])), ['2\tbeta', '4\tgamma']);
  });

  it('cuts a long file at its line cap and names the --lines that read on', async () => {
    const lines = Array.from({ length: VIEW_MAX_LINES + 5 }, (_, index) => `line ${index + 1}`);
    const harness = await harnessWith({ [EXEC_LOG]: `${lines.join('\n')}\n` });
    const shown = printed(await harness.run(['view', EXEC_LOG]));
    assert.equal(shown.length, VIEW_MAX_LINES + 1);
    assert.equal(shown[VIEW_MAX_LINES - 1], `${VIEW_MAX_LINES}\tline ${VIEW_MAX_LINES}`);
    assert.equal(shown.at(-1), `[cut at line ${VIEW_MAX_LINES + 1}: read on with --lines ${VIEW_MAX_LINES + 1}-${2 * VIEW_MAX_LINES}]`);
  });

  it("lists a guarded folder's entries", async () => {
    const harness = await harnessWith({ [`${HOST_COPIES}/one/run.json`]: '{}', [`${HOST_COPIES}/two.json`]: '{}' });
    const result = await harness.run(['view', HOST_COPIES]);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.deepEqual(printed(result).sort(), ['one', 'two.json']);
  });

  it('masks a secret in what it prints', async () => {
    const harness = await harnessWith({ [EXEC_LOG]: `token=${FAKE_TOKEN}\n` });
    const result = await harness.run(['view', EXEC_LOG]);
    assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
    assert.equal(result.stdout.join('\n').includes(FAKE_TOKEN), false);
    assert.match(result.stdout.join('\n'), /\[redacted /);
  });

  it('refuses a path in no guarded place, and a link in one that leads out of it', async () => {
    const harness = await harnessWith({ '/work/app/notes.md': 'notes\n', '/u/.ssh/id_ed25519': 'private\n' });
    harness.files.link(`${HOST_COPIES}/key`, '/u/.ssh/id_ed25519');
    for (const path of ['/work/app/notes.md', `${HOST_COPIES}/key`]) {
      const result = await harness.run(['view', path]);
      assert.equal(result.code, EXIT.refused, path);
      assert.equal(result.stdout.length, 1, path);
      assert.match(result.stdout[0] ?? '', /^REFUSED .* in none of them: read it with your AI CLI's own file tool\.$/, path);
      assert.equal(result.stdout.join('\n').includes('private'), false, path);
    }
  });

  it('refuses a path where nothing is', async () => {
    const result = await new CliHarness().run(['view', `${HOST_COPIES}/gone.json`]);
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, [`REFUSED nothing is at ${HOST_COPIES}/gone.json`]);
  });

  it('takes --lines only as <first>-<last> from 1, and --grep only as a regular expression', async () => {
    const harness = await harnessWith({ [EXEC_LOG]: 'line\n' });
    for (const lines of ['0-2', '5-2', '3', 'a-b']) {
      const result = await harness.run(['view', EXEC_LOG, '--lines', lines]);
      assert.equal(result.code, EXIT.usage, lines);
      assert.match(result.stderr.join('\n'), /--lines takes <first>-<last>/, lines);
    }
    const grep = await harness.run(['view', EXEC_LOG, '--grep', '(']);
    assert.equal(grep.code, EXIT.usage);
    assert.match(grep.stderr.join('\n'), /--grep takes a regular expression/);
  });
});
