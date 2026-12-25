import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { CliHarness, EVENTS_PATH, TEAM, TEAM_HOME, type CliResult } from '../../testing/cli-harness.ts';
import { EXIT } from '../runtime.ts';
import { VIEW_MAX_LINES } from './view.ts';

const INCIDENTS = join(TEAM_HOME, 'state', 'secret-incidents.jsonl');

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

  it('files a rotation task for a known session alone; with none it logs the leak and asks for the rotation', async () => {
    const unknown = await harnessWith({ [EXEC_LOG]: `token=${FAKE_TOKEN}\n` });
    const asked = await unknown.run(['view', EXEC_LOG]);
    assert.match(asked.stderr.at(-1) ?? '', /ask lead to rotate it with a register task \(filing one failed: this tab's session is not known\)\./);
    assert.equal(unknown.files.get(EVENTS_PATH), undefined);
    assert.match(unknown.files.get(INCIDENTS) ?? '', /"tool":"view"/);
    assert.equal((unknown.files.get(INCIDENTS) ?? '').includes(FAKE_TOKEN), false);

    const known = await harnessWith({ [EXEC_LOG]: `token=${FAKE_TOKEN}\n` });
    const filed = await known.run(['view', EXEC_LOG], { env: { TEAMRIG_SESSION: 'alpha' } });
    assert.match(filed.stderr.at(-1) ?? '', /lead rotates it in T1\./);
  });

  it('refuses a path in no guarded place, and a link in one that leads out of it', async () => {
    const harness = await harnessWith({ '/work/app/notes.md': 'notes\n', '/u/notes/kept.md': 'private\n' });
    harness.files.link(`${HOST_COPIES}/notes.md`, '/u/notes/kept.md');
    for (const path of ['/work/app/notes.md', `${HOST_COPIES}/notes.md`]) {
      const result = await harness.run(['view', path]);
      assert.equal(result.code, EXIT.refused, path);
      assert.equal(result.stdout.length, 1, path);
      assert.match(result.stdout[0] ?? '', /^REFUSED .* in none of them: read it with your AI CLI's own file tool\.$/, path);
      assert.equal(result.stdout.join('\n').includes('private'), false, path);
    }
  });

  it('refuses a secret file in a guarded place, by its name or by where a link to it leads, printing none of it', async () => {
    const harness = new CliHarness({ ...TEAM, pluginDirs: ['~/plugins/kit'] });
    await harness.files.write('/u/plugins/kit/.env', 'API_VALUE=plain-words-no-shape\n');
    await harness.files.write('/u/plugins/kit/README.md', 'readme\n');
    harness.files.link('/work/app/notes.md', '/u/plugins/kit/.env');
    harness.files.link('/u/plugins/kit/.env.local', '/u/plugins/kit/README.md');
    assert.deepEqual(printed(await harness.run(['view', '/u/plugins/kit/README.md'])), ['1\treadme']);
    for (const path of ['/u/plugins/kit/.env', '/work/app/notes.md', '/u/plugins/kit/.env.local']) {
      const result = await harness.run(['view', path]);
      assert.equal(result.code, EXIT.refused, path);
      assert.match(result.stdout.join('\n'), /^REFUSED teamrig secret guard: this call would print the content of .*\[secretGuard\.secretReads\]$/, path);
      assert.equal(result.stdout.join('\n').includes('plain-words-no-shape'), false, path);
      assert.equal(result.stdout.join('\n').includes('readme'), false, path);
    }
  });

  it('prints a secret file in a guarded place when the team lets secret reads through', async () => {
    const harness = new CliHarness({ ...TEAM, pluginDirs: ['~/plugins/kit'], secretGuard: { secretReads: 'allow' } });
    await harness.files.write('/u/plugins/kit/.env', 'API_VALUE=plain-words-no-shape\n');
    assert.deepEqual(printed(await harness.run(['view', '/u/plugins/kit/.env'])), ['1\tAPI_VALUE=plain-words-no-shape']);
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
