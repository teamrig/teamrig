import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { GhWriteEnv } from '../hooks/gh-write-refusals.ts';
import { runsOf } from '../package-guard/programs.ts';
import { publicTextWarnings, type PublicTextEnv } from './gh-check.ts';
import type { Visibility } from './visibility.ts';
import { publicWordsOf } from './words.ts';

/** Run from the checkout C:/w of acme/web; acme/notes is private, every other repository public. */
const GH: GhWriteEnv = {
  github: { kind: 'none' },
  remotesOf: (dir) => (dir.replaceAll('\\', '/') === 'C:/w' ? ['acme/web'] : undefined),
  ghRepo: undefined,
};

const FILES: Readonly<Record<string, string>> = { 'C:/w/note.md': 'about bluefin', 'C:/w/clean.md': 'all good' };

function env(visibility: (repo: string) => Promise<Visibility> = (repo) => Promise.resolve(repo === 'acme/notes' ? 'private' : 'public')): PublicTextEnv {
  return {
    words: publicWordsOf([{ id: 'web-dev', name: undefined }], ['acme/web'], { words: ['bluefin'], allow: [] }),
    visibility,
    readFile: (path, dir) => FILES[path.includes(':') ? path : `${(dir ?? '?').replaceAll('\\', '/')}/${path}`],
  };
}

function warnings(line: string, ghEnv: GhWriteEnv = GH, textEnv: PublicTextEnv = env()): Promise<string[]> {
  return publicTextWarnings(runsOf(line, { cwd: 'C:/w', home: 'C:/u', dialect: 'bash' }), ghEnv, textEnv);
}

async function one(line: string, ghEnv?: GhWriteEnv, textEnv?: PublicTextEnv): Promise<string> {
  const found = await warnings(line, ghEnv, textEnv);
  assert.equal(found.length, 1, `${line}: ${found.join(' | ')}`);
  return found[0] ?? '';
}

describe('publicTextWarnings: each body source of a gh write to a public repository (#3599 slice 1, condition 13)', () => {
  it('warns for private text in --body, --title, --body-file, and gh api -f, -F @file and --input', async () => {
    for (const [line, finding] of [
      ['gh issue comment 7 --body "for bluefin"', '--body holds owner word at 1:5'],
      ['gh issue create --title T900007 --body ok', '--title holds task id at 1:1'],
      ['gh pr comment 3 --body-file note.md', '--body-file holds owner word at 1:7'],
      ['gh api repos/acme/web/issues -f "body=asked web-dev"', '-f holds session name at 1:7'],
      ['gh api repos/acme/web/issues -F body=@note.md', '-F holds owner word at 1:7'],
      ['gh api repos/acme/web/issues --input note.md', '--input holds owner word at 1:7'],
    ] as const) {
      const why = await one(line);
      assert.ok(why.includes(finding), `${line}: ${why}`);
      assert.ok(why.startsWith('teamrig public-text check (warn only): `gh '), why);
      assert.ok(why.includes('acme/web, a public repository'), why);
      assert.ok(!why.includes('bluefin') && !why.includes('web-dev') && !why.includes('T900007'), `the warning repeats the text: ${why}`);
      assert.ok(why.endsWith("Reword it (`teamrig public-text check` shows each place), or post it to the team's private tracker instead."), why);
    }
  });

  it('names the first ten hits of each text and counts the rest, so a warning stays short', async () => {
    const why = await one(`gh issue create --title "${'T900007 '.repeat(11)}" --body "${'bluefin '.repeat(300)}"`);
    assert.ok(why.includes('--title holds task id at 1:1, '), why);
    assert.ok(why.includes('task id at 1:73, and 1 more; --body holds owner word at 1:1, '), why);
    assert.ok(why.includes('owner word at 1:73, and 290 more. '), why);
  });

  it('labels the call by its command words, never by a field given before the endpoint (condition 5)', async () => {
    for (const [line, label] of [
      ['gh api --field=body=bluefin repos/acme/web/issues', '`gh api POST repos/acme/web/issues`'],
      ['gh api -fbody=bluefin repos/acme/web/issues', '`gh api POST repos/acme/web/issues`'],
      ['gh api --raw-field=body=bluefin repos/acme/web/issues', '`gh api POST repos/acme/web/issues`'],
      ['gh api -f body=bluefin repos/acme/web/issues', '`gh api POST repos/acme/web/issues`'],
      ['gh issue comment 7 --body bluefin', '`gh issue comment`'],
    ] as const) {
      const why = await one(line);
      assert.ok(why.includes(label), `${line}: ${why}`);
      assert.ok(!why.includes('bluefin'), `the warning repeats the text: ${why}`);
    }
  });

  it('cuts a label that would hold private text to `gh`', async () => {
    const why = await one('gh api -f body=bluefin orgs/bluefin/teams');
    assert.ok(why.startsWith('teamrig public-text check (warn only): `gh` sends text to '), why);
    assert.ok(!why.includes('bluefin'), why);
  });

  it('warns that text from stdin or built when the line runs cannot be read', async () => {
    for (const [line, finding] of [
      ['gh issue comment 7 --body-file - < note.md', '--body-file cannot be read (it is read from stdin)'],
      ['gh api repos/acme/web/issues -F body=@-', '-F cannot be read (it is read from stdin)'],
      ['gh issue comment 7 --body "$(cat note.md)"', '--body cannot be read (it is built when the line runs)'],
      ['gh pr create --fill', '--fill cannot be read (gh builds it from the commits)'],
      ['gh pr new --fill -R acme/web', '--fill cannot be read (gh builds it from the commits)'],
      ['gh release create v1 --notes-from-tag', "--notes-from-tag cannot be read (gh builds it from the tag's message)"],
    ] as const) {
      assert.ok((await one(line)).includes(finding), line);
    }
  });

  it('says nothing for clean text, a read, or a call that sends no text', async () => {
    for (const line of ['gh issue comment 7 --body fine', 'gh pr comment 3 --body-file clean.md', 'gh issue view 7', 'gh issue close 7', 'echo bluefin']) {
      assert.deepEqual(await warnings(line), [], line);
    }
  });
});

describe('publicTextWarnings: the destination (#3599 slice 1, condition 2)', () => {
  it('passes a write to a private repository, named or the folder’s', async () => {
    assert.deepEqual(await warnings('gh issue comment 7 --body bluefin -R acme/notes'), []);
    assert.deepEqual(await warnings('gh issue comment 7 --body bluefin', { ...GH, remotesOf: () => ['acme/notes'] }), []);
    assert.deepEqual(await warnings('gh api repos/acme/notes/issues -f body=bluefin'), []);
  });

  it('checks a write named to a public repository by -R, URL or api path, and the folder’s own', async () => {
    for (const line of [
      'gh issue comment 7 --body bluefin -R acme/web',
      'gh issue comment 7 --body bluefin -R https://github.com/acme/web',
      'gh api repos/acme/web/issues -f body=bluefin',
      'gh issue comment 7 --body bluefin',
      'GH_REPO=acme/notes gh issue comment 7 --body bluefin',
    ]) {
      assert.equal((await warnings(line)).length, 1, line);
    }
  });

  it('counts a call it cannot place on one repository as public', async () => {
    for (const [line, ghEnv, why] of [
      ['gh issue comment 7 --body bluefin', { ...GH, remotesOf: () => undefined }, 'the repository of the folder it runs in cannot be read'],
      ['gh issue comment 7 --body bluefin', { ...GH, remotesOf: () => ['acme/notes', 'acme/web'] }, 'it may reach more than one repository'],
      ['gh gist create --desc bluefin', GH, 'it writes on the GitHub account, outside any one repository'],
      ['$GH issue comment 7 --body bluefin -R acme/notes', GH, 'the program is only known when the line runs, and may carry its own repository flag'],
    ] as const) {
      const warning = await one(line, ghEnv);
      assert.ok(warning.includes(`a repository the check cannot place (${why}), so it counts as public`), `${line}: ${warning}`);
    }
  });

  it('asks visibility only for a call that sends flagged text, and counts a failed lookup as public (condition 4)', async () => {
    const asked: string[] = [];
    const counting = env((repo) => {
      asked.push(repo);
      return Promise.resolve('public');
    });
    await warnings('gh issue close 7 -R acme/notes', GH, counting);
    await warnings('gh issue comment 7 --body fine -R acme/web', GH, counting);
    await warnings('gh pr comment 3 --body-file clean.md', GH, counting);
    assert.deepEqual(asked, []);
    await warnings('gh issue comment 7 --body bluefin -R acme/web; gh issue comment 8 --body bluefin -R acme/web', GH, counting);
    assert.deepEqual(asked, ['acme/web']);
    const failing = env(() => Promise.reject(new Error('offline')));
    assert.equal((await warnings('gh issue comment 7 --body bluefin -R acme/notes', GH, failing)).length, 1);
  });

  it('bounds the whole line by one deadline, an unanswered lookup counting as public (conditions 4 and 8)', async () => {
    const line = Array.from({ length: 8 }, (_, index) => `gh issue comment ${index + 1} --body bluefin -R acme/r${index}`).join('; ');
    const slow = { ...env(() => new Promise<Visibility>((resolve) => setTimeout(() => resolve('private'), 500))), lookupMs: 100 };
    const started = Date.now();
    const found = await warnings(line, GH, slow);
    const took = Date.now() - started;
    assert.equal(found.length, 8);
    assert.ok(took < 400, `8 writes took ${took} ms, past one deadline`);
    const quick = { ...env(() => new Promise<Visibility>((resolve) => setTimeout(() => resolve('private'), 20))), lookupMs: 1_000 };
    assert.deepEqual(await warnings(line, GH, quick), []);
  });
});
