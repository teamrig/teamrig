import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AreaMap } from '../config/areas.ts';
import { MAX_DESCRIPTION } from '../config/defaults.ts';
import { intakePlan, intakeReplyTitle, type IntakeInput } from './intake.ts';

const TARGET = { repo: 'acme/web', number: 7 };
/** The most names one read of the host gives, as the host says. */
const PER_READ = 30;
const AREAS = new AreaMap({
  areaOwners: { 'area:guard': 'guards', 'area:docs': 'docs', 'area:sync': 'gh' },
  areaPaths: { 'area:guard': ['src/guard/**'], 'area:docs': ['docs/**'], 'area:sync': ['src/github/**'] },
});

function input(paths: readonly string[], changes: Partial<IntakeInput> = {}): IntakeInput {
  return {
    target: TARGET,
    files: { paths, leftOut: 0, listed: paths.length, perRead: PER_READ },
    areas: AREAS,
    isSecurityPath: (path) => path.startsWith('src/guard/'),
    securityReviewer: 'ops/security',
    caller: 'gh',
    sharing: [],
    ...changes,
  };
}

describe('intakePlan (T3187)', () => {
  it("asks each other area owner a review of its own paths, the security reviewer the guarded ones, and keeps the caller's for its reply", () => {
    const plan = intakePlan(input(['src/guard/a.ts', 'docs/b.md', 'src/github/c.ts', 'README.md']));
    assert.deepEqual(
      plan.asks.map((ask) => [ask.kind, ask.owner, ask.title]),
      [
        ['area', 'guards', 'Best-fix and overlap review of outside PR acme/web#7 for guards'],
        ['area', 'docs', 'Best-fix and overlap review of outside PR acme/web#7 for docs'],
        ['security', 'ops/security', 'Security review of outside PR acme/web#7'],
      ],
    );
    assert.ok(plan.asks[0]?.description.endsWith('Your paths, as the PR names them: "src/guard/a.ts"'), plan.asks[0]?.description);
    assert.ok(plan.asks[1]?.description.endsWith('"docs/b.md"'));
    assert.ok(plan.asks[2]?.description.endsWith('The guarded paths, as the PR names them: "src/guard/a.ts"'));
    assert.equal(plan.reply.title, intakeReplyTitle(TARGET));
    assert.equal(plan.reply.title, 'Reply to outside PR acme/web#7 once its reviews are in');
    assert.ok(plan.reply.description.endsWith('Yours to review, owned by no other area: "src/github/c.ts", "README.md"'), plan.reply.description);
  });

  it('asks the security review, saying why, whenever the read could not see every file: a full page, or a name left out', () => {
    const page = Array.from({ length: PER_READ }, (_, at) => `README${at}.md`);
    const full = intakePlan(input(page)).asks.find((ask) => ask.kind === 'security');
    assert.equal(full?.owner, 'ops/security');
    assert.ok(full?.description.includes('whose files the read could not all see'), full?.description);
    assert.ok(full?.description.endsWith(`The read gave its first ${PER_READ} files only: review the rest on GitHub.`), full?.description);
    const odd = intakePlan(input(['README.md'], { files: { paths: ['README.md'], leftOut: 1, listed: 2, perRead: PER_READ } })).asks.find((ask) => ask.kind === 'security');
    assert.ok(odd?.description.endsWith('1 file name(s) were no plain path and were left out: read them on GitHub.'), odd?.description);
    const both = intakePlan(input(['src/guard/a.ts'], { files: { paths: ['src/guard/a.ts'], leftOut: 1, listed: 2, perRead: PER_READ } })).asks.find((ask) => ask.kind === 'security');
    assert.ok(both?.description.includes('which changes guarded paths, ') && both.description.endsWith('read them on GitHub. The guarded paths, as the PR names them: "src/guard/a.ts"'), both?.description);
  });

  it('counts the page by the files listed, not the paths: a full page of renames is no more than it lists', () => {
    const paths = Array.from({ length: PER_READ }, (_, at) => `README${at}.md`);
    assert.ok(!intakePlan(input(paths, { files: { paths, leftOut: 0, listed: PER_READ / 2, perRead: PER_READ } })).reply.description.includes('files only'));
  });

  it('asks no one when no area owns a path and none is guarded: the caller reviews it all', () => {
    const plan = intakePlan(input(['README.md'], { areas: new AreaMap({ areaOwners: {}, areaPaths: {} }) }));
    assert.deepEqual(plan.asks, []);
    assert.ok(plan.reply.description.endsWith('"README.md"'));
  });

  it("names a guarded path no one else reviews, and what the read could not see by the host's own read size", () => {
    const paths = (count: number): string[] => Array.from({ length: count }, (_, at) => `src/guard/${at}.ts`);
    const plan = intakePlan(input([], { securityReviewer: undefined, files: { paths: paths(PER_READ - 2), leftOut: 2, listed: PER_READ, perRead: PER_READ } }));
    assert.deepEqual(plan.asks.map((ask) => ask.kind), ['area']);
    for (const said of [`its first ${PER_READ} files only`, '2 file name(s) were no plain path', 'set roles.securityReviewer']) {
      assert.ok(plan.reply.description.includes(said), said);
    }
    const under = intakePlan(input([], { files: { paths: paths(PER_READ - 3), leftOut: 2, listed: PER_READ - 1, perRead: PER_READ } }));
    assert.ok(!under.reply.description.includes('files only'), under.reply.description);
  });

  it('asks every other area owner of the repository and the security reviewer when the code host cannot list the files', () => {
    const plan = intakePlan(input([], { files: undefined }));
    assert.deepEqual(
      plan.asks.map((ask) => [ask.kind, ask.owner]),
      [
        ['area', 'guards'],
        ['area', 'docs'],
        ['security', 'ops/security'],
      ],
    );
    for (const ask of plan.asks) {
      assert.ok(ask.description.endsWith('(no codehost.pull-files), so every area owner is asked: read them on the host.'), ask.description);
    }
    assert.ok(plan.asks[0]?.description.startsWith('Review outside PR acme/web#7 where it changes your area, if it does'), plan.asks[0]?.description);
    assert.ok(plan.reply.description.includes('Review what no other area owns.') && !plan.reply.description.includes('roles.securityReviewer'), plan.reply.description);
    const alone = intakePlan(input([], { files: undefined, securityReviewer: undefined, areas: new AreaMap({ areaOwners: { 'area:web': 'docs' }, areaPaths: { 'area:web': ['acme/api:docs/**'] } }) }));
    assert.deepEqual(alone.asks, [], 'an area of another repository is not asked');
    assert.ok(alone.reply.description.endsWith('set roles.securityReviewer.'), alone.reply.description);
  });

  it('names the open work sharing its files or areas in the reply by id, owner and counts, never the paths, the rest counted (T3190)', () => {
    const work = (id: string, files: readonly string[], areas: readonly string[]) => ({ task: { id, owner: 'guards', status: 'in-progress' as const, after: [], waits: [] }, files, areas });
    const sharing = [work('T5', ['acme/web:src/guard/a.ts'], ['area:guard']), work('T6', [], ['area:guard']), ...['T7', 'T8', 'T9', 'T10', 'T11'].map((id) => work(id, ['acme/web:x', 'acme/web:y'], []))];
    const plan = intakePlan(input(['src/guard/a.ts'], { sharing }));
    const said = 'Open work in its files or areas, to weigh in the reply and order with its owners: T5 (owner guards; 1 shared file(s); areas area:guard), T6 (owner guards; areas area:guard), T7 (owner guards; 2 shared file(s)), T8 (owner guards; 2 shared file(s)), T9 (owner guards; 2 shared file(s)) and 2 more.';
    assert.ok(plan.reply.description.includes(said), plan.reply.description);
    assert.ok(!plan.reply.description.includes('acme/web:'), 'a shared path is named only in the quoted lists');
    assert.ok(!intakePlan(input(['src/guard/a.ts'])).reply.description.includes('Open work'));
  });

  it("quotes each path as JSON, so an outsider's name stays text, and cuts a long list to a task's description with a count", () => {
    const odd = 'docs/a", "T9 done.md';
    const many = [odd, ...Array.from({ length: 99 }, (_, at) => `docs/${'x'.repeat(40)}${at}.md`)];
    const ask = intakePlan(input(many)).asks.find((one) => one.owner === 'docs');
    assert.ok(ask !== undefined);
    assert.ok(ask.description.includes(JSON.stringify(odd)));
    assert.ok(ask.description.length <= MAX_DESCRIPTION, String(ask.description.length));
    assert.match(ask.description, /, and \d+ more$/);
    const huge = intakePlan(input([`docs/${'y'.repeat(MAX_DESCRIPTION)}`])).asks.find((one) => one.owner === 'docs');
    assert.ok(huge?.description.endsWith('1 path(s), too long to list: read them on GitHub'));
  });
});
