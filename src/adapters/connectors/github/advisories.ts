import {
  type AdvisoryCollaborators,
  type AdvisoryComment,
  type AdvisoryCommentRead,
  type Advisories,
  type AdvisoryThread,
  type AnswerEnd,
  type HostAdvisories,
  type OpenAdvisory,
  errorCode,
  exitText,
  isRecord,
  openPostText,
  outsideText,
  plainLine,
  type CredentialStore,
  type Env,
  type HostEnd,
  type PostText,
  type ProgramRunner,
  type SecretScanner,
} from '../../../plugin-api/index.ts';
import { ADVISORY_PAGE, advisoryAcceptCall, advisoryCollaboratorsCall, advisoryCommentArgs, advisoryCommentCall, advisoryCommentsArgs, advisoryListArgs, ghRunnerOver, isGhsaId, OPEN_ADVISORY_STATES, type GhCall, type GhResult, type GhRunner, type OpenAdvisoryState } from './gh.ts';
import { ghFailureKind, startFailureText, unreachableText } from './issues.ts';
import { NoAccessError, RepoTokens, type RepoAccess } from './tokens.ts';

/** GitHub's advisories over the program runner, each repository reached with its owner's saved token, as the connector builds its host (index.ts). */
export function githubAdvisoriesOf(run: ProgramRunner, credentials: CredentialStore, env: Env, scanner: SecretScanner): Advisories {
  return new GitHubAdvisories(ghRunnerOver(run), new RepoTokens(credentials, env), scanner);
}

/**
 * GitHub's private security advisories of a repository (T7373), through the runner's allowlisted lines (gh.ts
 * isAdvisoryList, isAdvisoryCollaboratorsEdit, isAdvisoryAccept, isAdvisoryThreadRead, isAdvisoryComment): the open ones
 * read a page per state (triage, then draft), one's collaborating users and teams set, both lists whole, since GitHub's
 * PATCH replaces each, a report in triage accepted as a draft (T7616), and one's private thread read and answered with
 * one comment (T8118). Made with the repository
 * owner's saved token, as every GitHub call is; a token needs Repository security advisories to read or write them.
 */
export class GitHubAdvisories implements Advisories {
  private readonly gh: GhRunner;
  private readonly tokens: RepoTokens;
  private readonly scanner: SecretScanner;

  constructor(gh: GhRunner, tokens: RepoTokens, scanner: SecretScanner) {
    this.gh = gh;
    this.tokens = tokens;
    this.scanner = scanner;
  }

  async openAdvisories(repo: string): Promise<HostAdvisories> {
    const advisories: OpenAdvisory[] = [];
    for (const state of OPEN_ADVISORY_STATES) {
      const page = await this.readPage(repo, state);
      if (page.kind === 'failed') {
        return page;
      }
      advisories.push(...page.advisories);
    }
    return { kind: 'read', advisories };
  }

  async setCollaborators(repo: string, id: string, collaborators: AdvisoryCollaborators): Promise<HostEnd> {
    if (!isGhsaId(id)) {
      return { kind: 'failed', reason: badIdText(id) };
    }
    const shown = `the advisory ${id} of ${repo}`;
    const run = await this.run(repo, advisoryCollaboratorsCall(repo, id, collaborators.users, collaborators.teams), `set who collaborates on ${shown}`);
    return run.kind === 'done' ? { kind: 'done' } : { kind: 'failed', reason: this.reasonOf(run, shown, 'set who collaborates on') };
  }

  async acceptReport(repo: string, id: string): Promise<HostEnd> {
    if (!isGhsaId(id)) {
      return { kind: 'failed', reason: badIdText(id) };
    }
    const shown = `the report ${id} of ${repo}`;
    const run = await this.run(repo, advisoryAcceptCall(repo, id), `accept ${shown}`);
    return run.kind === 'done' ? { kind: 'done' } : { kind: 'failed', reason: this.reasonOf(run, shown, 'accept') };
  }

  /** The thread's one page; a full page fails, since an answer already posted could stand on the next one. */
  async readThread(repo: string, id: string): Promise<AdvisoryThread> {
    if (!isGhsaId(id)) {
      return { kind: 'failed', reason: badIdText(id) };
    }
    const shown = `the private thread of the advisory ${id} of ${repo}`;
    const run = await this.run(repo, { args: advisoryCommentsArgs(repo, id) }, `read ${shown}`);
    if (run.kind !== 'done') {
      return { kind: 'failed', reason: this.reasonOf(run, shown, 'read') };
    }
    const comments = commentsIn(run.stdout);
    if (comments === undefined) {
      return { kind: 'failed', reason: `gh printed no list of comments for ${shown}` };
    }
    if (comments.length >= ADVISORY_PAGE) {
      return { kind: 'failed', reason: `${shown} holds ${String(ADVISORY_PAGE)} or more comments, more than one read takes: answer on the advisory's page on GitHub` };
    }
    return { kind: 'read', comments };
  }

  async readAnswer(repo: string, id: string, commentId: number): Promise<AdvisoryCommentRead> {
    if (!isGhsaId(id)) {
      return { kind: 'failed', reason: badIdText(id) };
    }
    const shown = `the comment ${String(commentId)} of the advisory ${id} of ${repo}`;
    const run = await this.run(repo, { args: advisoryCommentArgs(repo, id, commentId) }, `read ${shown}`);
    if (run.kind !== 'done') {
      return { kind: 'failed', reason: this.reasonOf(run, shown, 'read') };
    }
    const comment = commentOf(parsedJson(run.stdout));
    return comment?.id === commentId ? { kind: 'read', comment } : { kind: 'failed', reason: `gh printed something other than ${shown}` };
  }

  async postAnswer(repo: string, id: string, text: PostText): Promise<AnswerEnd> {
    if (!isGhsaId(id)) {
      return { kind: 'refused', reason: badIdText(id) };
    }
    const shown = `the private thread of the advisory ${id} of ${repo}`;
    const run = await this.run(repo, advisoryCommentCall(repo, id, openPostText(text)), `answer in ${shown}`);
    if (run.kind !== 'done') {
      return { kind: neverPosted(run) ? 'refused' : 'unsure', reason: this.reasonOf(run, shown, 'answer in') };
    }
    const comment = commentOf(parsedJson(run.stdout));
    return comment === undefined ? { kind: 'unsure', reason: `gh ended well but named no comment posted in ${shown}` } : { kind: 'posted', commentId: comment.id };
  }

  /** The one plain line saying why `run`, which was to `verb` what `shown` names, failed; what gh printed has its secrets taken out. */
  private reasonOf(run: FailedRun, shown: string, verb: string): string {
    return run.kind === 'failed' ? run.reason : this.scanner.redact(advisoryFailureText(shown, verb, run));
  }

  /** One page of `repo`'s advisories in `state`; a full page fails, since a grant over every open advisory must miss none. */
  private async readPage(repo: string, state: OpenAdvisoryState): Promise<HostAdvisories> {
    const shown = `the ${state} security advisories of ${repo}`;
    const run = await this.run(repo, { args: advisoryListArgs(repo, state) }, `read ${shown}`);
    if (run.kind !== 'done') {
      return { kind: 'failed', reason: this.reasonOf(run, shown, 'read') };
    }
    const advisories = advisoriesIn(run.stdout, state);
    if (advisories === undefined) {
      return { kind: 'failed', reason: `gh printed no list of advisories for ${shown}` };
    }
    if (advisories.length >= ADVISORY_PAGE) {
      return { kind: 'failed', reason: `${repo} has ${String(ADVISORY_PAGE)} or more ${state} advisories, more than one read takes: close some on GitHub first` };
    }
    return { kind: 'read', advisories };
  }

  /** One gh run with the token for `repo`: printed on a clean end, failed before or while gh ran, or exited non-zero. */
  private async run(repo: string, call: GhCall, what: string): Promise<AdvisoryRun> {
    const access = await this.tokens.accessFor(repo);
    if (access instanceof NoAccessError) {
      return { kind: 'failed', ran: false, reason: access.message };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ ...call, env: access.env });
    } catch (error) {
      return { kind: 'failed', ran: errorCode(error) !== 'ENOENT', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', ran: true, reason: `gh was stopped (${result.end.signal}) on its way to ${what}: look on GitHub before a rerun` };
    }
    return result.end.code === 0 ? { kind: 'done', stdout: result.stdout } : { kind: 'exited', code: result.end.code, stderr: result.stderr, access };
  }
}

/** A run that did not end well: failed before or while gh ran (`ran`: it may have), or exited non-zero with its stderr and the access it ran with. */
type FailedRun =
  | { readonly kind: 'failed'; readonly ran: boolean; readonly reason: string }
  | { readonly kind: 'exited'; readonly code: number; readonly stderr: string; readonly access: RepoAccess };

/** One advisory run: done with what gh printed, or failed. */
type AdvisoryRun = { readonly kind: 'done'; readonly stdout: string } | FailedRun;

/** gh's word for a request GitHub itself turned down: any 4xx but 408, a timeout, which says nothing of what was taken in. */
const TURNED_DOWN = /\(HTTP 4(?!08)\d\d\)/u;

/** Whether a failed post surely left nothing on GitHub: gh never ran, had no login, or GitHub turned the request down. Any other end may have posted. */
function neverPosted(run: FailedRun): boolean {
  return run.kind === 'failed' ? !run.ran : ghFailureKind(run.code, run.stderr) === 'no-login' || TURNED_DOWN.test(run.stderr);
}

function badIdText(id: string): string {
  return `${JSON.stringify(id)} is no GitHub advisory id: one reads GHSA-xxxx-xxxx-xxxx`;
}

/** What gh printed, read as JSON; undefined when it is none. */
function parsedJson(stdout: string): unknown {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return parsed;
  } catch {
    return undefined;
  }
}

/** The comments in a page of a thread GitHub printed; undefined when it is no list, or one of them is no comment, so no posted answer is missed. */
export function commentsIn(stdout: string): AdvisoryComment[] | undefined {
  const parsed = parsedJson(stdout);
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const comments: AdvisoryComment[] = [];
  for (const item of parsed) {
    const comment = commentOf(item);
    if (comment === undefined) {
      return undefined;
    }
    comments.push(comment);
  }
  return comments;
}

function commentOf(item: unknown): AdvisoryComment | undefined {
  if (!isRecord(item)) {
    return undefined;
  }
  const { id, body } = item;
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 && typeof body === 'string' ? { id, body: outsideText(body) } : undefined;
}

/** Why an advisory read or write failed, with the fix when it is a known one: a refused token, a missing permission, an advisory not there. */
export function advisoryFailureText(shown: string, verb: string, run: { readonly code: number; readonly stderr: string; readonly access: RepoAccess }): string {
  const token = `the token saved as ${run.access.credential}`;
  switch (ghFailureKind(run.code, run.stderr)) {
    case 'unreachable':
      return unreachableText(token);
    case 'no-login':
      return `GitHub refused ${token} (expired or revoked?): create a new one and save it again with: ${run.access.save}`;
    case 'no-permission':
      return `${token} may not ${verb} ${shown}: on GitHub, edit that token and set Repository security advisories to Read and write; its text stays the same, so nothing needs saving again`;
    case 'not-visible':
      return `${shown} is not there for ${token}: check the id, and that the token reaches the repository with Repository security advisories`;
    case undefined:
      return plainLine(`gh api to ${verb} ${shown} ${exitText(run.code, run.stderr)}`);
  }
}

/**
 * The advisories in a page GitHub printed, each in `state`: its id, summary and who collaborates on it (users by
 * login, teams by slug; GitHub gives null for none); undefined when the page is not a list of advisories, or one
 * holds no GHSA id, another state, or a collaborator with no name, so a write never starts from a list it misread.
 */
export function advisoriesIn(stdout: string, state: OpenAdvisoryState): OpenAdvisory[] | undefined {
  const parsed = parsedJson(stdout);
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const advisories: OpenAdvisory[] = [];
  for (const item of parsed) {
    const advisory = advisoryOf(item, state);
    if (advisory === undefined) {
      return undefined;
    }
    advisories.push(advisory);
  }
  return advisories;
}

function advisoryOf(item: unknown, state: OpenAdvisoryState): OpenAdvisory | undefined {
  if (!isRecord(item) || typeof item['ghsa_id'] !== 'string' || !isGhsaId(item['ghsa_id']) || item['state'] !== state) {
    return undefined;
  }
  const users = namesIn(item['collaborating_users'], 'login');
  const teams = namesIn(item['collaborating_teams'], 'slug');
  if (users === undefined || teams === undefined) {
    return undefined;
  }
  const summary = typeof item['summary'] === 'string' ? item['summary'] : '';
  const author = item['author'];
  const reporter = isRecord(author) && typeof author['login'] === 'string' && author['login'] !== '' ? { reporter: author['login'] } : {};
  return { id: item['ghsa_id'], summary: outsideText(summary), state, collaborators: { users, teams }, ...reporter };
}

/** The `key` of each entry of a collaborator list GitHub printed: none for null, undefined when an entry has no such name. */
function namesIn(value: unknown, key: 'login' | 'slug'): string[] | undefined {
  if (value === null || value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    return undefined;
  }
  const names: string[] = [];
  for (const entry of value) {
    const name: unknown = isRecord(entry) ? entry[key] : undefined;
    if (typeof name !== 'string' || name === '') {
      return undefined;
    }
    names.push(name);
  }
  return names;
}
