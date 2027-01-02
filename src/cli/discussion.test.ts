import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import type { JsonRecord } from '../core/guards.ts';
import { discussionCreateFields, isDiscussionCreate } from '../adapters/connectors/github/gh.ts';
import { APP, CliHarness, EVENTS_PATH, TEAM, teamStamped } from '../testing/cli-harness.ts';
import { FakeGh } from '../testing/fake-gh.ts';
import { EXIT } from './runtime.ts';

const GITHUB_TEAM: JsonRecord = { ...TEAM, github: { repos: ['acme/web'] } };
const AS_LEAD = { env: { TEAMRIG_SESSION: 'lead' } };
const LOGIN = 'ACCESS acme: writes with the token saved as teamrig-gh-acme';
const BODY = join(APP, 'post.md');
const TEXT = 'The new release is out.';

/** The command line that posts post.md in acme/web's Announcements, with the flags of `changed` in place of its own. */
function create(changed: { readonly repo?: string; readonly category?: string; readonly title?: string; readonly file?: string } = {}): string[] {
  const { repo = 'acme/web', category = 'Announcements', title = 'Release notes', file = 'post.md' } = changed;
  return ['github', 'discussion', 'create', repo, '--category', category, '--title', title, '--body-file', file];
}

/** A team on acme/web whose post.md holds `text`. */
async function postKit(text: string = TEXT, config: JsonRecord = GITHUB_TEAM): Promise<CliHarness> {
  const kit = new CliHarness(config);
  await kit.files.write(BODY, text);
  return kit;
}

/** A gh whose acme/web has its discussions on, in two categories. */
function forum(): FakeGh {
  return new FakeGh().hasDiscussions('acme/web', ['General', 'Announcements']);
}

describe('teamrig github discussion create (T7756)', () => {
  it('opens the discussion in the category named in any case, its text stamped, and adds no task', async () => {
    const kit = await postKit();
    const gh = forum();
    const result = await kit.run(create({ category: ' announcements ' }), { ...AS_LEAD, gh });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(result.stdout, [LOGIN, 'OPENED https://github.com/acme/web/discussions/1: Release notes']);
    const sent = gh.ran.filter(isDiscussionCreate).map((call) => discussionCreateFields(call.input));
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.category, 'DIC_kw2');
    assert.equal(sent[0]?.title, 'Release notes');
    assert.equal(sent[0]?.body, teamStamped(TEXT));
    assert.equal(kit.files.get(EVENTS_PATH) ?? '', '');
  });

  it('refuses, writing nothing, a category the repository lacks, naming those it has, and a repository with discussions off', async () => {
    const refusals: ReadonlyArray<readonly [FakeGh, string, RegExp]> = [
      [forum(), 'Newz', /REFUSED acme\/web has no discussion category "Newz": it has General, Announcements; nothing was opened/u],
      [new FakeGh().holds('acme/web', []), 'Announcements', /REFUSED acme\/web has its discussions turned off: .*; nothing was opened/u],
    ];
    for (const [gh, category, error] of refusals) {
      const kit = await postKit();
      const refused = await kit.run(create({ category }), { ...AS_LEAD, gh });
      assert.equal(refused.code, EXIT.refused, category);
      assert.match([...refused.stdout, ...refused.stderr].join('\n'), error);
      assert.deepEqual(gh.ran.filter(isDiscussionCreate), [], category);
    }
  });

  it('refuses before any call a text that may not be posted, a file the secret guard keeps, no file or a repository not the team\'s, never printing the secret', async () => {
    /** Built at runtime so no secret-shaped or home-path literal sits in the source; a placeholder user name would pass the check. */
    const secret = ['ghp', '_', 'a'.repeat(36)].join('');
    const home = ['C:', 'Users', 'jsmith', 'notes.txt'].join('\\');
    const refusals: ReadonlyArray<readonly [readonly string[], string, RegExp]> = [
      [create({ repo: 'other/app' }), TEXT, /other\/app is not one of the team's repositories/u],
      [create({ title: ' ' }), TEXT, /the title is one line of 1 to 256 characters/u],
      [create({ title: 'Ask the lead' }), TEXT, /--title names "the lead"/u],
      [create(), ' ', /the new discussion: the body is empty/u],
      [create(), `key ${secret}`, /--body-file looks like it holds a secret/u],
      [create(), `see ${home}`, /--body-file holds private data/u],
      [create(), 'Fixed in T12.', /names the task id T12/u],
      [create(), 'The security reviewer checks it.', /--body-file names "security reviewer"/u],
      [create({ file: '.env' }), TEXT, /--body-file names a file the secret guard keeps/u],
      [create({ file: 'none.md' }), TEXT, /no file .*none\.md: --body-file takes the file holding the new body/u],
    ];
    for (const [argv, text, error] of refusals) {
      const kit = await postKit(text);
      const gh = forum();
      const refused = await kit.run([...argv], { ...AS_LEAD, gh });
      const printed = [...refused.stdout, ...refused.stderr].join('\n');
      assert.equal(refused.code, EXIT.refused, `expected ${error.source}`);
      assert.match(printed, error);
      assert.ok(!printed.includes(secret));
      assert.deepEqual(gh.ran, [], argv.join(' '));
    }
  });

  it('fails with exit 1 when the write fails', async () => {
    const kit = await postKit();
    const gh = forum().failsWrite({ end: { kind: 'exited', code: 1 }, stdout: '', stderr: 'HTTP 502\n' });
    const result = await kit.run(create(), { ...AS_LEAD, gh });
    assert.equal(result.code, EXIT.failed);
    assert.match(result.stdout.at(-1) ?? '', /^FAILED acme\/web: /u);
  });

  it('runs no gh while GitHub is off on the machine', async () => {
    const kit = await postKit();
    const gh = forum();
    const result = await kit.run(create(), { gh, env: { TEAMRIG_SESSION: 'lead', TEAMRIG_GITHUB: 'off' } });
    assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
    assert.deepEqual(gh.ran, []);
  });
});
