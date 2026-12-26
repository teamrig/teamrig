import { hitLine, invisibleHits } from '../ci/invisible-chars.ts';
import { EXIT_CLEAN, EXIT_FINDINGS, EXIT_USAGE } from '../lib/exit.ts';
import { addedEntries, commitId, commitsNotOn, type GitFeed, readObjects, type TreeEntry, treeEntries } from '../lib/git-objects.ts';
import type { ScrubRule } from './rules.ts';
import { type ScrubDeps, scrubRules } from './run.ts';
import { formatFinding, scanText } from './scan.ts';
import { isBinary, pathInput } from './sources.ts';

/**
 * The scan of what a push makes public (T8107): the whole tree of the pushed commit, every version the commits its
 * remote's main lacks add, even when a later one removes it, and their messages, for private data (rules.ts and the
 * private denylist) and for raw invisible characters. It reads git's objects through a few gits, so it takes seconds
 * where one disk read per file took minutes on a loaded host, and it needs no checkout of the commit.
 */

export interface PushedOptions {
  /** The commit pushed. */
  readonly tip: string;
  /** The name of the remote pushed to: its remote-tracking refs say which commits its main lacks. */
  readonly remote: string;
  /** Explicit denylist path; otherwise git config `teamrig.scrubDenylist`, if set. */
  readonly denylistPath: string | undefined;
}

export interface PushedDeps extends ScrubDeps {
  readonly feed: GitFeed;
}

/** An object to scan, and what a finding in it is named. */
interface Named {
  readonly id: string;
  readonly source: string;
}

const short = (id: string): string => id.slice(0, 12);

export async function scrubPushed(options: PushedOptions, deps: PushedDeps): Promise<number> {
  const rules = await scrubRules(options.denylistPath, deps);
  if (typeof rules === 'string') {
    deps.out(`scrub: ${rules}`);
    return EXIT_USAGE;
  }
  const prefix = `refs/remotes/${options.remote}/`;
  const branches = (await deps.git.text(['for-each-ref', '--format=%(refname)', prefix])).split('\n').filter((ref) => ref !== '');
  if (branches.length === 0) {
    // Without them every commit back to the first would count as new: name the fix instead of scanning them all.
    deps.out(`scrub: no branch of ${options.remote} is known here, so the commits this push adds cannot be told: run \`git fetch ${options.remote}\`, then push again (to a remote by its name, not its URL)`);
    return EXIT_USAGE;
  }
  const tip = await commitId(deps.git, options.tip);
  // Commits already on a topic branch are read again: a term the denylist gained since, or a first push from a clone
  // with no denylist, would else reach main unseen, as CI has no private denylist.
  const main = `${prefix}main`;
  const hasMain = branches.includes(main);
  const commits = await commitsNotOn(deps.git, tip, hasMain ? [main] : branches);
  const tree = await treeEntries(deps.git, tip);
  const added = await addedEntries(deps.feed, commits);

  const findings: string[] = [];
  for (const path of new Set([...tree, ...added].map((entry) => entry.path))) {
    const input = pathInput(path);
    findings.push(...hits(input.source, path, rules));
  }
  const inTree = named(tree, (entry) => entry.path, new Set());
  const inCommits = named(added, (entry) => `${entry.path} (as commit ${short(entry.commit)} adds it)`, new Set(inTree.map((object) => object.id)));
  const versions = [...inTree, ...inCommits];
  let binaries = 0;
  let at = 0;
  for await (const content of readObjects(deps.feed, versions.map((version) => version.id))) {
    const source = versions[at]?.source ?? '';
    at += 1;
    if (isBinary(content)) binaries += 1;
    else findings.push(...hits(source, content.toString('utf8'), rules));
  }
  at = 0;
  for await (const commit of readObjects(deps.feed, commits)) {
    findings.push(...hits(`commit ${short(commits[at] ?? '')} message`, messageOf(commit), rules));
    at += 1;
  }

  for (const finding of findings) deps.out(finding);
  const scope = `${short(tip)}: ${tree.length} path(s) of its tree, ${commits.length} commit(s) not on ${hasMain ? `${options.remote}/main` : `a branch of ${options.remote}`} with ${inCommits.length} more version(s), ${binaries} binary skipped, ${rules.length} rule(s)`;
  deps.out(findings.length === 0 ? `scrub: clean (${scope})` : `scrub: ${findings.length} finding(s) (${scope})`);
  return findings.length === 0 ? EXIT_CLEAN : EXIT_FINDINGS;
}

/** Each object once, under the first name it has, leaving out the `seen` ones and submodules, which have no content here. */
function named<E extends TreeEntry>(entries: readonly E[], sourceOf: (entry: E) => string, seen: ReadonlySet<string>): Named[] {
  const sources = new Map<string, string>();
  for (const entry of entries) {
    if (!entry.submodule && !seen.has(entry.id) && !sources.has(entry.id)) sources.set(entry.id, sourceOf(entry));
  }
  return [...sources].map(([id, source]) => ({ id, source }));
}

/** The findings in one text: private data, then raw invisible characters. */
function hits(source: string, text: string, rules: readonly ScrubRule[]): string[] {
  return [...scanText(source, text, rules).map(formatFinding), ...invisibleHits([{ path: source, text }]).map((hit) => `${hitLine(hit)} raw invisible character: spell its escape`)];
}

/** A commit object's message: what follows its headers, which end at the first empty line. */
function messageOf(commit: Buffer): string {
  const end = commit.indexOf('\n\n');
  return end === -1 ? '' : commit.toString('utf8', end + 2);
}
