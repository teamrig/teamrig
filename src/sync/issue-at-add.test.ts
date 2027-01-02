import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { writtenDraft } from '../testing/fake-issue-host.ts';
import { openPostGate, type WrittenDraft } from '../testing/open-post-gate.ts';
import { addIssuePlan, type AddIssueAsk, type AddIssuePlan } from './issue-at-add.ts';
import type { LocalOnlyRule } from './local-only.ts';

const NONE: AddIssueAsk = { title: undefined, body: undefined, repo: undefined, local: undefined, later: undefined, ref: undefined, type: undefined, priority: 2, owner: 'alpha', critical: false };
/** The team's security reviewer and critical owners (local-only.ts). */
const OFF_RULE: LocalOnlyRule = { securityReviewer: 'security', criticalOwners: [] };
const ONE_REPO = { repos: ['acme/web'] };
const TWO_REPOS = { repos: ['acme/web', 'acme/api'] };
const AT_ADD = { repos: ['acme/web', 'acme/api'], issueAtAdd: 'acme/api' };
const ISSUE = { title: ' Add a health check ', body: 'Why it is needed.\n' };

function planned(ask: Partial<AddIssueAsk>, github: { readonly repos: readonly string[]; readonly issueAtAdd?: string }): AddIssuePlan {
  const verdict = addIssuePlan({ ...NONE, ...ask }, github, openPostGate({ sessions: ['web-dev'] }), OFF_RULE);
  assert.ok(verdict.ok, verdict.ok ? '' : verdict.error);
  return verdict.value;
}

/** The plan of an add that opens an issue, its draft as text. */
function opened(ask: Partial<AddIssueAsk>, github: { readonly repos: readonly string[]; readonly issueAtAdd?: string }): Omit<Extract<AddIssuePlan, { readonly kind: 'open' }>, 'draft'> & { readonly draft: WrittenDraft } {
  const plan = planned(ask, github);
  assert.ok(plan.kind === 'open');
  return { ...plan, draft: writtenDraft(plan.draft) };
}

function refused(ask: Partial<AddIssueAsk>, github: { readonly repos: readonly string[]; readonly issueAtAdd?: string }): string {
  const verdict = addIssuePlan({ ...NONE, ...ask }, github, openPostGate({ sessions: ['web-dev'] }), OFF_RULE);
  assert.ok(!verdict.ok, 'expected a refusal');
  return verdict.error;
}

describe('addIssuePlan', () => {
  it('asks nothing while github.issueAtAdd is unset and the add names no issue', () => {
    assert.deepEqual(planned({}, TWO_REPOS), { kind: 'none' });
    assert.deepEqual(planned({ ref: 'notes/plan.md' }, { repos: [] }), { kind: 'none' });
  });

  it('refuses an add with neither an issue nor a reason while github.issueAtAdd is set, unless --ref names an issue', () => {
    assert.match(
      refused({}, AT_ADD),
      /^github\.issueAtAdd is acme\/api: give the task's public issue with --issue <title> --issue-body <text>, why it stays local with --local <reason>, or why its issue opens later with --issue-later <reason>$/u,
    );
    assert.match(refused({ ref: 'notes/plan.md' }, AT_ADD), /^github\.issueAtAdd is acme\/api/u);
    assert.deepEqual(planned({ ref: 'gh:acme/web#7' }, AT_ADD), { kind: 'none' });
  });

  it('opens the issue in --issue-repo, else issueAtAdd, else the only repository, labelled by type and priority', () => {
    assert.deepEqual(opened({ ...ISSUE, repo: 'Acme/Web', type: 'bug', priority: 0 }, AT_ADD), {
      kind: 'open',
      draft: { repo: 'acme/web', title: 'Add a health check', body: 'Why it is needed.', labels: ['bug', 'p1'] },
      notes: [],
    });
    assert.deepEqual(opened({ ...ISSUE, priority: 2 }, AT_ADD), {
      kind: 'open',
      draft: { repo: 'acme/api', title: 'Add a health check', body: 'Why it is needed.', labels: ['enhancement', 'p2'] },
      notes: [],
    });
    assert.deepEqual(opened({ ...ISSUE, type: 'task', priority: 3 }, ONE_REPO), {
      kind: 'open',
      draft: { repo: 'acme/web', title: 'Add a health check', body: 'Why it is needed.', labels: ['enhancement', 'p3'] },
      notes: [],
    });
  });

  it('refuses an issue with no repository to open it in, or one outside github.repos', () => {
    assert.equal(refused(ISSUE, TWO_REPOS), '--issue-repo names the repository: github.repos has 2 (acme/web, acme/api) and github.issueAtAdd names none');
    assert.equal(refused(ISSUE, { repos: [] }), 'github.repos names no repository to open the issue in');
    assert.equal(refused({ ...ISSUE, repo: 'acme/other' }, TWO_REPOS), '--issue-repo acme/other is not one of github.repos (acme/web, acme/api)');
  });

  it('refuses half an issue, an issue with --ref, and wording that is not public', () => {
    const together = "--issue and --issue-body come together: the issue's public title and body";
    assert.equal(refused({ title: 'Only a title' }, ONE_REPO), together);
    assert.equal(refused({ body: 'Only a body' }, ONE_REPO), together);
    assert.equal(refused({ repo: 'acme/web' }, ONE_REPO), together);
    assert.equal(refused({ ...ISSUE, ref: 'gh:acme/web#7' }, ONE_REPO), "--issue points the task's ref at its new issue; give --issue or --ref, not both");
    assert.match(refused({ ...ISSUE, body: 'Follows T12.' }, ONE_REPO), /^the new task's body names the task id T12/u);
    assert.match(refused({ ...ISSUE, title: 'two\nlines' }, ONE_REPO), /^the new task: the title is one line/u);
  });

  it("refuses wording naming a session, and notes a role's name beside the draft, never in it", () => {
    assert.match(refused({ ...ISSUE, body: 'Ask web-dev.' }, ONE_REPO), /^the new task's body names "web-dev"/u);
    const plan = planned({ ...ISSUE, title: 'Show who the lead is' }, ONE_REPO);
    assert.ok(plan.kind === 'open');
    assert.deepEqual(Object.keys(plan.draft), ['repo', 'title', 'body', 'labels']);
    assert.equal(plan.notes.length, 1);
    assert.match(plan.notes[0] ?? '', /^the new task's title names "the lead"/u);
  });

  it('refuses wording holding private data of each shape, naming the shape but never the text', () => {
    /** Built at runtime so no private-shaped literal sits in the source. */
    const shapes = [
      { text: ['/', 'home/dana/notes'].join(''), shape: 'absolute path inside a user home folder' },
      { text: ['dana', '@', 'acme.io'].join(''), shape: 'e-mail address' },
      { text: ['10', '20', '30', '40'].join('.'), shape: 'IPv4 address outside the loopback and documentation ranges' },
      { text: ['build', 'corp'].join('.'), shape: 'internal host name' },
    ];
    for (const { text, shape } of shapes) {
      const error = refused({ ...ISSUE, body: `Fails at ${text} today.` }, ONE_REPO);
      assert.equal(error, `the new task's body holds private data (${shape}): take it out, as a post may be read by anyone`);
      assert.ok(!error.includes(text));
    }
  });

  it('takes wording naming a whole private block, and still refuses an address beside it', () => {
    const body = 'The rule for 10.0.0.0/8 is missing.';
    assert.equal(planned({ ...ISSUE, body }, ONE_REPO).kind, 'open');
    assert.match(refused({ ...ISSUE, body: `${body} Seen on ${['10', '1', '2', '3'].join('.')}.` }, ONE_REPO), /holds private data \(IPv4 address/u);
  });

  it('keeps a task local with its reason as its ref, and refuses a reason with an issue, a ref or no text', () => {
    assert.deepEqual(planned({ local: ' names an unfixed weakness ' }, AT_ADD), { kind: 'local', ref: 'local: names an unfixed weakness' });
    assert.equal(refused({ local: 'why', title: 'An issue' }, AT_ADD), '--local keeps the task off GitHub, so it takes no --issue, --issue-body or --issue-repo');
    assert.equal(refused({ local: 'why', ref: 'notes/plan.md' }, AT_ADD), "--local writes the task's ref as the reason; give --local or --ref, not both");
    assert.equal(refused({ local: '  ' }, AT_ADD), '--local is one line saying why the task gets no issue');
    assert.equal(refused({ local: 'two\nlines' }, AT_ADD), '--local is one line saying why the task gets no issue');
  });

  it("refuses an issue for a critical bug or the security reviewer's task, pointing at --local (T3349)", () => {
    assert.equal(refused({ ...ISSUE, type: 'bug', critical: true }, AT_ADD), 'the new task gets no public issue: it is critical, and its issue could tell a security hole; add it with --local <reason>');
    assert.equal(refused({ ...ISSUE, owner: 'security' }, AT_ADD), 'the new task gets no public issue: the security reviewer (security) owns it; add it with --local <reason>');
    assert.deepEqual(planned({ local: 'a hole', owner: 'security' }, AT_ADD), { kind: 'local', ref: 'local: a hole' });
  });

  it('leaves the issue for later with its reason as its ref, and refuses it with an issue, a ref, --local or no text (T5457)', () => {
    assert.deepEqual(planned({ later: ' the github role opens it ' }, AT_ADD), { kind: 'later', ref: 'issue later: the github role opens it' });
    assert.equal(
      refused({ later: 'why', title: 'An issue' }, AT_ADD),
      "--issue-later leaves the task's issue to the holder of the issue migrate role, so it takes no --issue, --issue-body or --issue-repo",
    );
    assert.equal(refused({ later: 'why', ref: 'notes/plan.md' }, AT_ADD), "--issue-later writes the task's ref as the reason; give --issue-later or --ref, not both");
    assert.equal(refused({ later: 'why', local: 'why' }, AT_ADD), '--local keeps the task off GitHub and --issue-later opens its issue later; give one');
    assert.equal(refused({ later: ' ' }, AT_ADD), "--issue-later is one line saying why the task's issue opens later");
  });
});
