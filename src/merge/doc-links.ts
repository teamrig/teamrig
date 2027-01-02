import { printable } from '../core/printable.ts';
import { hasReasonTrailer, pathMatcher, unreadRange, type CommitLog } from '../push-guard/commit-size.ts';
import { reviewPathMatcher } from '../push-guard/review-paths.ts';
import type { MergeGit } from './git.ts';

/**
 * The doc links gate (`delivery.repos.<name>.docLinksGate`): a docs page says which code it describes, in a comment a
 * Markdown host hides (`<!-- describes: src/queue/**, src/cli/queue.ts -->`), and a branch that changes that code merges
 * only with a change to the page, or with a commit that says why the page still holds (`Docs-unchanged: <why>`).
 */

/** The commit trailer that says the pages were read and still hold; its reason is required. */
export const DOCS_UNCHANGED_TRAILER = 'Docs-unchanged';
/** What a page with a link holds, for git's own search; {@link docLinksOf} then reads which of them are links. */
export const LINK_WORD = 'describes:';
/** A link: at the start of a line, so one quoted in a sentence is no link. It may span lines. */
const LINK = /^ {0,3}<!--\s*describes:([\s\S]*?)-->/gm;
const HEADING = /^ {0,3}#{1,6}[ \t]+(\S.*)$/;
/** A line that opens a fenced block: its marks, and what follows them, which holds no backtick after a backtick fence. */
const FENCE_OPEN = /^ {0,3}(`{3,}(?=[^`]*$)|~{3,})/;
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

/** At most this many sections are named in a refusal, and this many changed paths for each; the rest are counted. */
const SECTIONS_MAX = 5;
const PATHS_MAX = 3;
const HEADING_MAX = 60;

/** One link of a page to the code it describes. */
export interface DocLink {
  /** The line the comment starts on, from 1. */
  readonly line: number;
  /** The nearest heading above it; undefined when the page has none before it. */
  readonly heading: string | undefined;
  /** The code, as repo path globs read like the review gate's. */
  readonly globs: readonly string[];
}

/** The branch the gate weighs. */
export interface DocLinkChange {
  /** What asked for the check, which the refusal names: the config key, or the check that ran it. */
  readonly heldBy: string;
  /** The branch's checkout. */
  readonly top: string;
  readonly branch: string;
  /** The branch's last commit: `HEAD`, or a pull request's own head where CI checks out its merge commit. */
  readonly head: string;
  /** What the branch merges into, as `<remote>/<branch>` or a commit. */
  readonly onto: string;
  /** The team's `commits.testPatterns`: a changed test changes no behaviour a page describes. */
  readonly testPatterns: readonly string[];
}

export interface DocLinkPorts {
  readonly git: Pick<MergeGit, 'mergeBase' | 'changedPaths' | 'pagesHolding' | 'filesAt'>;
  readonly commitLog: CommitLog;
}

/** A link whose code changed while its page did not. */
export interface StaleSection {
  readonly page: string;
  readonly link: DocLink;
  readonly paths: readonly string[];
}

/** The page's lines with each fenced block's blanked, so an example of a link or a heading there is not read as one. */
function proseLines(text: string): string[] {
  let fence: string | undefined;
  return text.split(/\r?\n/).map((line) => {
    if (fence === undefined) {
      fence = FENCE_OPEN.exec(line)?.[1];
      return fence === undefined ? line : '';
    }
    // The same mark, at least as long, closes a block; any other fence line is part of it.
    if (FENCE_CLOSE.exec(line)?.[1]?.startsWith(fence) === true) {
      fence = undefined;
    }
    return '';
  });
}

function headingAbove(lines: readonly string[], line: number): string | undefined {
  for (let at = line - 1; at > 0; at -= 1) {
    const heading = HEADING.exec(lines[at - 1] ?? '')?.[1];
    if (heading !== undefined) {
      return heading.trimEnd().replace(/[ \t]#+$/, '').trimEnd();
    }
  }
  return undefined;
}

/** The links of a Markdown page, in order. */
export function docLinksOf(text: string): readonly DocLink[] {
  const lines = proseLines(text);
  const prose = lines.join('\n');
  return [...prose.matchAll(LINK)].map((match) => {
    const line = prose.slice(0, match.index).split('\n').length;
    const globs = (match[1] ?? '').split(',').map((glob) => glob.trim()).filter((glob) => glob !== '');
    return { line, heading: headingAbove(lines, line), globs };
  });
}

/** The links of `pages`, by path and text, that name any of the changed `code`. */
export function staleSections(pages: ReadonlyMap<string, string>, code: readonly string[]): readonly StaleSection[] {
  return [...pages].flatMap(([page, text]) =>
    docLinksOf(text).flatMap((link) => {
      const matchers = link.globs.map(reviewPathMatcher);
      const paths = code.filter((path) => matchers.some((matches) => matches(path)));
      return paths.length === 0 ? [] : [{ page, link, paths }];
    }),
  );
}

/** `<page>:<line> "<heading>" (<changed paths>)`, safe to print. */
export function describeSection({ page, link, paths }: StaleSection): string {
  const heading = link.heading !== undefined && link.heading.length > HEADING_MAX ? `${link.heading.slice(0, HEADING_MAX - 1)}…` : link.heading;
  const title = heading === undefined ? '' : ` "${printable(heading)}"`;
  const more = paths.length > PATHS_MAX ? ` and ${paths.length - PATHS_MAX} more` : '';
  return `${printable(page)}:${link.line}${title} (${paths.slice(0, PATHS_MAX).map(printable).join(', ')}${more})`;
}

/**
 * Why the gate holds the branch: it changes code a page describes, leaves that page as it was, and no commit of it
 * says why the page still holds; undefined when it lets the branch through. Test files are not weighed, and a changed
 * page answers for all its sections. What git cannot tell holds the branch, saying so.
 */
export function docLinkHold(change: DocLinkChange, ports: DocLinkPorts): string | undefined {
  const { top, branch, head, onto } = change;
  const unread = (what: string): string => `could not read ${what}, so the doc links gate cannot clear it`;
  const base = ports.git.mergeBase(top, onto, head);
  const changed = base === undefined ? undefined : ports.git.changedPaths(top, base, head);
  if (base === undefined || changed === undefined) {
    return unread(`what ${branch} changes against ${onto}`);
  }
  const isTest = pathMatcher(change.testPatterns);
  const code = changed.filter((path) => !isTest(path));
  if (code.length === 0) {
    return undefined;
  }
  const touched = new Set(changed);
  const untouched = ports.git.pagesHolding(top, head, LINK_WORD)?.filter((page) => !touched.has(page));
  if (untouched?.length === 0) {
    return undefined;
  }
  const pages = untouched === undefined ? undefined : ports.git.filesAt(top, head, untouched);
  if (pages === undefined) {
    return unread(`the pages of ${branch} that say which code they describe`);
  }
  const stale = staleSections(pages, code);
  if (stale.length === 0) {
    return undefined;
  }
  const range = ports.commitLog.between(top, base, head);
  if (range.kind !== 'listed') {
    return `${unreadRange(range, `the commits of ${branch}`)}, so the doc links gate cannot look for a ${DOCS_UNCHANGED_TRAILER} line`;
  }
  if (range.commits.some((commit) => hasReasonTrailer(commit.body, DOCS_UNCHANGED_TRAILER))) {
    return undefined;
  }
  const more = stale.length > SECTIONS_MAX ? `; and ${stale.length - SECTIONS_MAX} more` : '';
  return (
    `${branch} changes code that these pages describe and leaves the pages as they were: ${stale.slice(0, SECTIONS_MAX).map(describeSection).join('; ')}${more}. ` +
    `Update each page on the branch, or, when they all still hold, say why in a commit message line "${DOCS_UNCHANGED_TRAILER}: <why>"; ` +
    `${change.heldBy} holds a branch until its pages are current`
  );
}
