import { formatUtcDay } from '../core/time.ts';
import { printable } from '../core/printable.ts';
import { pathMatcher } from '../push-guard/commit-size.ts';
import { describeSection, docLinksOf, LINK_WORD, staleSections, type StaleSection } from './doc-links.ts';
import type { MergeGit, PageChange } from './git.ts';

/**
 * The doc links sweep (`teamrig docs stale`): at one commit, the linked pages (doc-links.ts) whose code differs from
 * what it was when the page last changed. It compares two trees, so code changed and changed back is not listed, and
 * it holds nothing back: a listed page may still be right, and is for a person or session to read.
 */

export interface DocSweepRequest {
  /** Any folder of the repository. */
  readonly dir: string;
  /** The commit to read, by any name git knows. */
  readonly ref: string;
  /** The team's `commits.testPatterns`: a changed test changes no behaviour a page describes. */
  readonly testPatterns: readonly string[];
}

/** A linked page whose code moved since it last changed. */
export interface StalePage {
  readonly page: string;
  readonly changed: PageChange;
  readonly sections: readonly StaleSection[];
}

export type DocSweep =
  | {
      readonly kind: 'read';
      /** How many pages say which code they describe. */
      readonly linked: number;
      /** The page left as it was the longest first. */
      readonly stale: readonly StalePage[];
      /** The Markdown pages with no link, by path. */
      readonly unlinked: readonly string[];
    }
  | { readonly kind: 'unread'; readonly reason: string };

type SweepGit = Pick<MergeGit, 'changedPaths' | 'pagesHolding' | 'filesAt' | 'pageChanges'>;

function byText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** What moved in the code between two commits, tests left out, with one git read for each commit pages last changed at. */
function codeSince(git: SweepGit, { dir, ref, testPatterns }: DocSweepRequest): (commit: string) => readonly string[] | undefined {
  const isTest = pathMatcher(testPatterns);
  const read = new Map<string, readonly string[] | undefined>();
  return (commit) => {
    if (!read.has(commit)) {
      read.set(commit, git.changedPaths(dir, commit, ref)?.filter((path) => !isTest(path)));
    }
    return read.get(commit);
  };
}

/** Reads the linked pages at a commit and which of them their code left behind; `unread` says what git could not tell. */
export function sweepDocLinks(request: DocSweepRequest, git: SweepGit): DocSweep {
  const { dir, ref } = request;
  const unread = (what: string): DocSweep => ({ kind: 'unread', reason: `could not read ${what}` });
  const all = git.pagesHolding(dir, ref, '');
  const holding = git.pagesHolding(dir, ref, LINK_WORD);
  const texts = holding === undefined ? undefined : git.filesAt(dir, ref, holding);
  if (all === undefined || texts === undefined) {
    return unread(`the Markdown pages at ${ref}`);
  }
  const linked = new Map([...texts].filter(([, text]) => docLinksOf(text).length > 0));
  const unlinked = all.filter((page) => !linked.has(page)).sort(byText);
  const changes = linked.size === 0 ? new Map<string, PageChange>() : git.pageChanges(dir, ref);
  if (changes === undefined) {
    return unread(`when the pages at ${ref} last changed`);
  }
  const since = codeSince(git, request);
  const stale: StalePage[] = [];
  for (const [page, text] of linked) {
    const changed = changes.get(page);
    const code = changed === undefined ? undefined : since(changed.commit);
    if (changed === undefined || code === undefined) {
      return unread(changed === undefined ? `when ${printable(page)} last changed` : `what changed since ${changed.commit}, where ${printable(page)} last changed`);
    }
    const sections = staleSections(new Map([[page, text]]), code);
    if (sections.length > 0) {
      stale.push({ page, changed, sections });
    }
  }
  stale.sort((a, b) => a.changed.at.getTime() - b.changed.at.getTime() || byText(a.page, b.page));
  return { kind: 'read', linked: linked.size, stale, unlinked };
}

/** One line for each section left behind, with the day (UTC) its page last changed. */
export function describeStalePage({ changed, sections }: StalePage): readonly string[] {
  return sections.map((section) => `${formatUtcDay(changed.at)} ${describeSection(section)}`);
}
