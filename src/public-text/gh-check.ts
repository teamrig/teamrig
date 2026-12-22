import { folderReposOf, placementInDoubt, teamrigIssueCall, type GhWriteEnv } from '../hooks/gh-write-refusals.ts';
import { ghCallOf, mayBeGhCall } from '../hooks/gh-writes.ts';
import type { LineRuns } from '../package-guard/programs.ts';
import type { ShellWord } from '../push-guard/tokenizer.ts';
import { ghTextsOf, type GhText } from './gh-text.ts';
import { LINE_LOOKUP_MS, type Visibility } from './visibility.ts';
import { hitList, publicTextHits, type PublicWords } from './words.ts';

/**
 * The public-text check on raw gh calls (#3599 slice 1), run by the exec guard on the line it already reads: for each
 * gh write whose text reaches a public repository, the kinds and places of the private text it holds, and each piece
 * of text it cannot read. It warns only in this first release: the warning rides on the guard's reply as context and
 * nothing is refused, so it never weakens what teamrig's own post check refuses. A warning names the kind, the place
 * and the destination, never the matched text, and says what to do instead.
 */

/** What the check reads besides the line. */
export interface PublicTextEnv {
  readonly words: PublicWords;
  /** Whether a repository (`owner/name`, lowercase) is public; never fails open (public-text/visibility.ts). */
  readonly visibility: (repo: string) => Promise<Visibility>;
  /** A file's text, read at call time, `path` taken from `dir` when relative; undefined when it cannot be read. */
  readonly readFile: (path: string, dir: string | undefined) => string | undefined | Promise<string | undefined>;
  /** How long the line's lookups may take together; LINE_LOOKUP_MS unless a spec sets it. */
  readonly lookupMs?: number;
}

/** What a warning tells the session to do instead. */
const ROUTE = 'Reword it (`teamrig public-text check` shows each place), or post it to the team\'s private tracker instead.';

/** Where a write lands: one repository, or none the check can be sure of, which counts as public. */
type Destination = { readonly kind: 'repo'; readonly repo: string } | { readonly kind: 'unplaced'; readonly why: string };

/** Why a program only known when the line runs has no destination the check can trust. */
const OPAQUE = 'the program is only known when the line runs, and may carry its own repository flag';

/**
 * The one repository a gh write lands on; a call that may land on none or several counts as public. A program only
 * known when the line runs (`$GH`) may hold words of its own, `--repo` among them, so it is never placed.
 */
function destinationOf(args: readonly ShellWord[], dir: string | undefined, env: GhWriteEnv, doubt: boolean, opaque: boolean): Destination | undefined {
  const call = ghCallOf(args);
  if (call.kind === 'read') {
    return undefined;
  }
  if (call.kind === 'unplaced') {
    return { kind: 'unplaced', why: call.why };
  }
  if (opaque) {
    return { kind: 'unplaced', why: OPAQUE };
  }
  const folder = call.target.folder ? folderReposOf(dir, env, doubt) : [];
  if (folder === undefined) {
    return { kind: 'unplaced', why: 'the repository of the folder it runs in cannot be read' };
  }
  const repos = [...new Set([...call.target.repos, ...folder])];
  const [repo] = repos;
  return repos.length === 1 && repo !== undefined ? { kind: 'repo', repo } : { kind: 'unplaced', why: repos.length === 0 ? 'it names no repository' : 'it may reach more than one repository' };
}

/** What one piece of text holds: its hits, or why it cannot be read. */
async function findingOf(text: GhText, dir: string | undefined, env: PublicTextEnv): Promise<string | undefined> {
  if (text.kind === 'unreadable') {
    return `${text.source} cannot be read (${text.why}): write the text to a file and pass it with a file flag`;
  }
  let body: string | undefined;
  try {
    body = text.kind === 'text' ? text.text : await env.readFile(text.path, dir);
  } catch {
    body = undefined;
  }
  if (body === undefined) {
    return `${text.source} names a file the check cannot read`;
  }
  const hits = publicTextHits(body, env.words);
  return hits.length === 0 ? undefined : `${text.source} holds ${hitList(hits)}`;
}

/** A gh write that sends private or unreadable text, before its destination's visibility is known. */
interface Finding {
  readonly label: string;
  readonly destination: Destination;
  readonly findings: readonly string[];
}

/**
 * What one gh write sends that the check flags, or undefined when it sends nothing flagged. The text is read first,
 * so a write of clean text never asks the host anything.
 */
async function findingsOf(args: readonly ShellWord[], dir: string | undefined, opaque: boolean, ghEnv: GhWriteEnv, doubt: boolean, env: PublicTextEnv): Promise<Finding | undefined> {
  const texts = ghTextsOf(args);
  if (texts.length === 0) {
    return undefined;
  }
  const destination = destinationOf(args, dir, ghEnv, doubt, opaque);
  if (destination === undefined) {
    return undefined;
  }
  const findings = (await Promise.all(texts.map((text) => findingOf(text, dir, env)))).filter((finding) => finding !== undefined);
  return findings.length === 0 ? undefined : { label: labelOf(args, env.words), destination, findings };
}

/**
 * Each repository's visibility, all asked at once under one deadline for the line, so a line of many writes waits no
 * longer than one: the guards share the hook's time. A repository with no answer by then, or whose lookup throws, is
 * left out, which counts as public.
 */
async function visibilitiesOf(repos: readonly string[], env: PublicTextEnv): Promise<ReadonlyMap<string, Visibility>> {
  const answers = new Map<string, Visibility>();
  if (repos.length === 0) {
    return answers;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, env.lookupMs ?? LINE_LOOKUP_MS);
  });
  const lookups = Promise.all(
    repos.map(async (repo) => {
      try {
        answers.set(repo, await env.visibility(repo));
      } catch {
        // No answer counts as public.
      }
    }),
  );
  try {
    await Promise.race([lookups, deadline]);
  } finally {
    clearTimeout(timer);
  }
  // A copy: an answer that comes after the deadline does not count.
  return new Map(answers);
}

/** The warning for a flagged write. */
function warningOf(finding: Finding): string {
  const { destination } = finding;
  const where = destination.kind === 'repo' ? `${destination.repo}, a public repository` : `a repository the check cannot place (${destination.why}), so it counts as public`;
  return `teamrig public-text check (warn only): \`${finding.label}\` sends text to ${where}: ${finding.findings.join('; ')}. ${ROUTE}`;
}

/**
 * The call as a warning names it: its command words (`gh issue comment`, `gh api POST <endpoint>`), never a flag's
 * value, since `gh api` takes its fields before the endpoint too. A label that would itself hold private text is cut
 * to `gh`, so the warning never repeats what it warns of.
 */
function labelOf(args: readonly ShellWord[], words: PublicWords): string {
  const call = ghCallOf(args);
  const what = call.kind === 'read' ? 'gh' : call.what;
  return publicTextHits(what, words).length === 0 ? what : 'gh';
}

/**
 * The warnings for each raw gh write on the line: its `gh` runs, and each program only known when it runs whose words
 * read as a gh call, which has no folder the check can tell.
 */
export async function publicTextWarnings(runs: LineRuns, ghEnv: GhWriteEnv, env: PublicTextEnv): Promise<string[]> {
  const calls = [
    ...runs.programs.filter((run) => run.name === 'gh').map((run) => ({ args: run.args, dir: run.dir, opaque: false })),
    ...runs.opaque.filter((run) => mayBeGhCall(run.args) && !teamrigIssueCall(run.args)).map((run) => ({ args: run.args, dir: undefined, opaque: true })),
  ];
  if (calls.length === 0) {
    return [];
  }
  const doubt = placementInDoubt(runs);
  const flagged = (await Promise.all(calls.map(({ args, dir, opaque }) => findingsOf(args, dir, opaque, ghEnv, doubt, env)))).filter((finding) => finding !== undefined);
  const repos = [...new Set(flagged.flatMap(({ destination }) => (destination.kind === 'repo' ? [destination.repo] : [])))];
  const visibility = await visibilitiesOf(repos, env);
  return flagged.filter(({ destination }) => destination.kind !== 'repo' || visibility.get(destination.repo) !== 'private').map(warningOf);
}
