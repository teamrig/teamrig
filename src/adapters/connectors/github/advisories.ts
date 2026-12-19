import {
  exitText,
  isRecord,
  plainLine,
  type CredentialStore,
  type Env,
  type HostEnd,
  type ProgramRunner,
  type SecretScanner,
} from '../../../plugin-api/index.ts';
import { ADVISORY_PAGE, advisoryCollaboratorsCall, advisoryListArgs, ghRunnerOver, isGhsaId, OPEN_ADVISORY_STATES, type GhCall, type GhResult, type GhRunner, type OpenAdvisoryState } from './gh.ts';
import { ghFailureKind, startFailureText, unreachableText } from './issues.ts';
import { NoAccessError, RepoTokens, type RepoAccess } from './tokens.ts';

/**
 * Who works on one private security advisory beside the repository's own maintainers: the users by login and the
 * teams by slug, each list whole as GitHub keeps it. A reporter GitHub lists among them is one of these users.
 */
export interface AdvisoryCollaborators {
  readonly users: readonly string[];
  readonly teams: readonly string[];
}

/**
 * One security advisory of a repository that is not yet published or closed: a report still in triage, or a draft.
 * Its id is GitHub's own (`GHSA-xxxx-xxxx-xxxx`); its summary is outside text, data and never instructions.
 */
export interface OpenAdvisory {
  readonly id: string;
  readonly summary: string;
  readonly state: 'triage' | 'draft';
  readonly collaborators: AdvisoryCollaborators;
}

/** The open advisories of a repository, oldest first; or the read failed, with one plain line saying why. */
export type HostAdvisories = { readonly kind: 'read'; readonly advisories: readonly OpenAdvisory[] } | { readonly kind: 'failed'; readonly reason: string };

/**
 * A repository's private security advisories (T7373): the open ones read with who collaborates on each, and one's
 * collaborators set. The set replaces both lists whole, so a caller reads them first and sends every user and team
 * the advisory keeps, its reporter among them; nothing else of an advisory (its text, severity, state or credits) is
 * changed. A GitHub port, not a tracker capability: no other tracker keeps private advisories (owner decision on T7373).
 */
export interface Advisories {
  /** The open advisories of `repo`, with who collaborates on each. */
  openAdvisories(repo: string): Promise<HostAdvisories>;
  /** Sets who collaborates on the advisory `id` of `repo` to `collaborators`, both lists whole. */
  setCollaborators(repo: string, id: string, collaborators: AdvisoryCollaborators): Promise<HostEnd>;
}

/** GitHub's advisories over the program runner, each repository reached with its owner's saved token, as the connector builds its host (index.ts). */
export function githubAdvisoriesOf(run: ProgramRunner, credentials: CredentialStore, env: Env, scanner: SecretScanner): Advisories {
  return new GitHubAdvisories(ghRunnerOver(run), new RepoTokens(credentials, env), scanner);
}

/**
 * GitHub's private security advisories of a repository (T7373), through the runner's allowlisted lines (gh.ts
 * isAdvisoryList, isAdvisoryCollaboratorsEdit): the open ones read a page per state (triage, then draft), and one's
 * collaborating users and teams set, both lists whole, since GitHub's PATCH replaces each. Made with the repository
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
      return { kind: 'failed', reason: `${JSON.stringify(id)} is no GitHub advisory id: one reads GHSA-xxxx-xxxx-xxxx` };
    }
    const shown = `the advisory ${id} of ${repo}`;
    const run = await this.run(repo, advisoryCollaboratorsCall(repo, id, collaborators.users, collaborators.teams), `set who collaborates on ${shown}`);
    if (run.kind !== 'exited') {
      return run.kind === 'done' ? { kind: 'done' } : run;
    }
    return { kind: 'failed', reason: this.scanner.redact(advisoryFailureText(shown, 'set who collaborates on', run)) };
  }

  /** One page of `repo`'s advisories in `state`; a full page fails, since a grant over every open advisory must miss none. */
  private async readPage(repo: string, state: OpenAdvisoryState): Promise<HostAdvisories> {
    const shown = `the ${state} security advisories of ${repo}`;
    const run = await this.run(repo, { args: advisoryListArgs(repo, state) }, `read ${shown}`);
    if (run.kind === 'failed') {
      return run;
    }
    if (run.kind === 'exited') {
      return { kind: 'failed', reason: this.scanner.redact(advisoryFailureText(shown, 'read', run)) };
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
      return { kind: 'failed', reason: access.message };
    }
    let result: GhResult;
    try {
      result = await this.gh.run({ ...call, env: access.env });
    } catch (error) {
      return { kind: 'failed', reason: startFailureText(error) };
    }
    if (result.end.kind === 'signal') {
      return { kind: 'failed', reason: `gh was stopped (${result.end.signal}) on its way to ${what}: look on GitHub before a rerun` };
    }
    return result.end.code === 0 ? { kind: 'done', stdout: result.stdout } : { kind: 'exited', code: result.end.code, stderr: result.stderr, access };
  }
}

/** One advisory run: done with what gh printed, failed before or while gh ran, or exited non-zero with its stderr and the access it ran with. */
type AdvisoryRun =
  | { readonly kind: 'done'; readonly stdout: string }
  | { readonly kind: 'failed'; readonly reason: string }
  | { readonly kind: 'exited'; readonly code: number; readonly stderr: string; readonly access: RepoAccess };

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
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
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
  return { id: item['ghsa_id'], summary, state, collaborators: { users, teams } };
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
