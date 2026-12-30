import type { GitRead } from '../core/git-run.ts';
import { onLocalDrive } from '../core/local-drive.ts';
import { gitBoolean } from '../push-guard/mirror-remote.ts';
import type { PushCommand } from '../push-guard/push.ts';
import { globs } from '../push-guard/tokenizer.ts';
import { refsMayMove, remoteOf, sendsSubmodules, type BeforePush, type PushReads } from './push-destination.ts';

/**
 * Which refs a push sends, for the public-text check (#3599 slice 2a): each name it gives a ref on the other side, with
 * the object that ref will hold, as git works them out (builtin/push.c, remote.c `match_push_refs`). It reads the clone
 * only, and no object's text. What it cannot read it says so, in a reason that names no ref and holds none of git's words.
 */

/** One ref a push sends. */
export interface SentRef {
  /** The full name on the other side, which is what a reader there sees, not the local one. */
  readonly dst: string;
  /** The full id as the local ref holds it: a tag's own id, not the commit it leads to. */
  readonly id: string;
  /**
   * What the other side must look like for git to send it, undefined when it always goes:
   * - `known`: it has a ref of this name already;
   * - `missing`: it has none of this name;
   * - `reached`: it has none of this name, and one of its refs leads to what the tag names once the push is done.
   */
  readonly only: 'known' | 'missing' | 'reached' | undefined;
}

export type PushRefs =
  /** `submodules`: the push sends submodules too, whose refs are not listed. A push that sends no ref has an empty list. */
  | { readonly kind: 'refs'; readonly refs: readonly SentRef[]; readonly submodules: boolean }
  | { readonly kind: 'unreadable'; readonly why: string };

/** A ref of the clone. */
interface LocalRef {
  readonly name: string;
  readonly id: string;
  readonly type: string;
  /** The type of what a tag names, empty for every other object. */
  readonly peeled: string;
  /** The ref a symbolic one stands for, else empty. */
  readonly target: string;
}
type LocalRefs = ReadonlyMap<string, LocalRef>;

/** What a refspec's source names: its object, and the ref that holds it when it names one. */
interface Source {
  readonly id: string;
  readonly ref: LocalRef | undefined;
}

interface Refspec {
  /** `^`: leaves out the refs it names. */
  readonly negative: boolean;
  /** Empty for a deletion. */
  readonly src: string;
  readonly dst: string | undefined;
  /** True for a name alone on the line, which the config may send to another one. */
  readonly mapped: boolean;
}

/** The git config that says what a push to one remote sends. */
interface PushConfig {
  readonly pushDefault: string;
  readonly refspecs: readonly Refspec[];
  readonly mirror: boolean;
  readonly followTags: boolean;
  readonly submodules: boolean;
  /** The one upstream ref of `branch` when its remote is the push's own, else undefined. */
  readonly upstreamOf: (branch: string) => string | undefined;
}

const failed = (reason: string): { readonly ok: false; readonly reason: string } => ({ ok: false, reason });
const read = <T>(value: T): GitRead<T> => ({ ok: true, value });
const HEADS = 'refs/heads/';
const TAGS = 'refs/tags/';
const MATCHING: Refspec = { negative: false, src: ':', dst: undefined, mapped: false };
const UNSETTLED = 'what it sends is only known when the line runs';
const BAD_REFSPEC = 'a refspec has a form git refuses';
const BAD_CONFIG = 'the git config holds a push setting the check cannot read';
const DETACHED = 'no branch is checked out, so the name it gives the commit is not known';

/** The refs `push` sends, with `before` what the line does ahead of it. */
export async function pushRefs(push: PushCommand, before: BeforePush, reads: PushReads): Promise<PushRefs> {
  if (push.help || push.dryRun) {
    return { kind: 'refs', refs: [], submodules: false };
  }
  const found = await sentBy(push, before, reads);
  return found.ok ? { kind: 'refs', ...found.value } : { kind: 'unreadable', why: found.reason };
}

async function sentBy(push: PushCommand, before: BeforePush, reads: PushReads): Promise<GitRead<{ readonly refs: readonly SentRef[]; readonly submodules: boolean }>> {
  const { dir, sends } = push;
  if (before.placing || before.otherConfig || push.configOverride || (await refsMayMove(push, before, reads))) {
    return failed('an earlier command or a setting on the line may change what it sends');
  }
  if (dir === undefined || !onLocalDrive(dir, reads.platform)) {
    return failed('the folder it runs in is not known, or off this host');
  }
  // The names a `--delete` is given send nothing, whatever they are; the tags that follow still go.
  if (sends.unsettledOptions || (!push.delete && push.refspecs.some((word) => word.dynamic || globs(word)))) {
    return failed(UNSETTLED);
  }
  if (!push.mapsNamed && push.rewrites) {
    return failed('a subtree push makes the commits it sends');
  }
  const remote = remoteOf(push, dir, before, reads.repo);
  if (remote.kind === 'unplaced') {
    return failed(remote.why);
  }
  // send-pack and http-push read none of the config.
  const config = push.mapsNamed ? await configOf(remote.name, dir, reads.git) : read(NO_CONFIG);
  if (!config.ok) {
    return config;
  }
  const refs = await localRefs(dir, reads.git);
  if (!refs.ok) {
    return refs;
  }
  const head = reads.repo.branch(dir);
  const specs = push.delete ? read([]) : specsOf(push, config.value, head);
  if (!specs.ok) {
    return specs;
  }
  if (specs.value === undefined) {
    return read({ refs: [], submodules: false });
  }
  const asked = specs.value;
  const sent = new Map<string, SentRef>();
  for (const spec of asked.filter(({ negative, src }) => !negative && src !== '' && src !== ':' && !src.includes('*'))) {
    const source = await sourceOf(spec.src, refs.value, head, (args) => reads.git(dir, args));
    const dst = source.ok ? landingOf(spec, source.value, config.value) : undefined;
    if (!source.ok || dst === undefined) {
      return source.ok ? failed('the name it gives a ref on the other side cannot be told') : source;
    }
    sent.set(dst, { dst, id: source.value.id, only: undefined });
  }
  for (const ref of everyMatch(asked, refs.value, { mirror: push.mirror || config.value.mirror, all: push.all })) {
    if (!sent.has(ref.dst)) {
      sent.set(ref.dst, ref);
    }
  }
  // Before the left out ones go: git has the tags follow those too.
  const followed = (sends.followTags ?? config.value.followTags) ? await followedTags(sent, refs.value, dir, reads.git) : read([]);
  const { recurseSubmodules: option } = sends;
  const submodules = option === undefined ? config.value.submodules : option.dynamic || sendsSubmodules(option.text);
  return followed.ok ? read({ refs: [...sent.values(), ...followed.value].filter(({ dst }) => !leftOut(asked, dst)), submodules }) : followed;
}

/** The refspecs a push goes by: the line's, else the remote's own, else the one `push.default` stands for; undefined for none, which git refuses. */
function specsOf(push: PushCommand, config: PushConfig, head: GitRead<string | undefined>): GitRead<readonly Refspec[] | undefined> {
  if (push.all || push.matching) {
    return read([MATCHING]);
  }
  const texts = push.refspecs.map((word) => word.text);
  const specs: (Refspec | undefined)[] = push.sends.tags ? [parseRefspec(`${TAGS}*`, false)] : [];
  for (let index = 0; index < texts.length; index += 1) {
    const isTag = push.mapsNamed && texts[index] === 'tag';
    index += isTag ? 1 : 0;
    const text = texts[index];
    specs.push(text === undefined ? undefined : parseRefspec(isTag ? TAGS + text : text, push.mapsNamed && !isTag));
  }
  if (!specs.every((spec) => spec !== undefined)) {
    return failed(BAD_REFSPEC);
  }
  if (specs.length > 0 || config.refspecs.length > 0) {
    return read(specs.length > 0 ? specs : config.refspecs);
  }
  if (push.mirror || config.mirror || config.pushDefault === 'matching') {
    return read([MATCHING]);
  }
  if (config.pushDefault === 'nothing') {
    return read(undefined);
  }
  if (!head.ok || head.value === undefined) {
    return failed(head.ok ? DETACHED : 'git could not tell the branch');
  }
  const own = HEADS + head.value;
  // Where git refuses (no upstream, or one of another name under `simple`), the branch's own name is the most it could send.
  const dst = config.pushDefault === 'upstream' ? (config.upstreamOf(head.value) ?? own) : own;
  return read([{ negative: false, src: own, dst, mapped: false }]);
}

/** A refspec as git reads it; undefined for a form it refuses. */
function parseRefspec(text: string, named: boolean): Refspec | undefined {
  const body = text.replace(/^[+^]/, '');
  if (body === ':' && !text.startsWith('^')) {
    return MATCHING;
  }
  const colon = body.lastIndexOf(':');
  const src = colon === -1 ? body : body.slice(0, colon);
  const dst = colon === -1 ? undefined : body.slice(colon + 1);
  const stars = (side: string): number => side.split('*').length - 1;
  const refused = dst === '' || (dst !== undefined && text.startsWith('^')) || body === '' || stars(src) > 1 || (dst !== undefined && stars(dst) !== stars(src));
  return refused ? undefined : { negative: text.startsWith('^'), src: src === '@' ? 'HEAD' : src, dst, mapped: named && text === body && dst === undefined };
}

/** The name `spec` gives the ref `name` on the other side; undefined when it does not name that ref in full. */
function renamed({ src, dst }: Refspec, name: string): string | undefined {
  const [start = '', end] = src.split('*');
  if (end === undefined) {
    return name === src ? (dst ?? src) : undefined;
  }
  const fits = name.length >= start.length + end.length && name.startsWith(start) && name.endsWith(end);
  const [before = '', behind = ''] = (dst ?? src).split('*');
  return fits ? before + name.slice(start.length, name.length - end.length) + behind : undefined;
}

/** True when a `^` refspec leaves out `name`, which git compares in full with the name on the other side, not the local one. */
function leftOut(specs: readonly Refspec[], name: string): boolean {
  return specs.some((spec) => spec.negative && renamed(spec, name) !== undefined);
}

/** The object a refspec's source names, by the one ref git would pick for it, else as any name of an object. */
async function sourceOf(src: string, refs: LocalRefs, head: GitRead<string | undefined>, git: (args: readonly string[]) => ReturnType<PushReads['git']>): Promise<GitRead<Source>> {
  const names = new Set([src, `refs/${src}`, TAGS + src, HEADS + src, `refs/remotes/${src}`, `refs/remotes/${src}/HEAD`]);
  const matches = [...names].map((name) => refs.get(name)).filter((ref) => ref !== undefined);
  // A branch, a tag or a name written in full wins over a match in any other folder.
  const strong = matches.filter(({ name }) => name === src || name === `refs/${src}` || name.startsWith(HEADS) || name.startsWith(TAGS));
  const [ref, ...more] = strong.length > 0 ? strong : matches;
  if (more.length > 0) {
    return failed('a refspec names more than one ref');
  }
  if (ref !== undefined) {
    return read({ id: ref.id, ref });
  }
  const { status, stdout } = await git(['rev-parse', '--verify', '--end-of-options', `${src}^{object}`]);
  const id = stdout.trim();
  if (status !== 0 || !/^[0-9a-f]{40,64}$/.test(id)) {
    return failed('a refspec names no object git can tell');
  }
  return read({ id, ref: src === 'HEAD' && head.ok && head.value !== undefined ? refs.get(HEADS + head.value) : undefined });
}

/** The full name `spec` gives its source on the other side; undefined when git would refuse it. */
function landingOf(spec: Refspec, { ref }: Source, config: PushConfig): string | undefined {
  const mapped = spec.mapped && spec.src !== 'HEAD' && ref !== undefined ? mappedName(ref.name, config) : undefined;
  const dst = spec.dst ?? mapped ?? (ref?.target === '' ? ref.name : ref?.target);
  if (dst === undefined || dst.startsWith('refs/')) {
    return dst;
  }
  // A short name takes the kind of its source; where the other side has it as another kind it goes there, by the same word.
  const kind = [HEADS, TAGS].find((folder) => ref?.name.startsWith(folder));
  return kind === undefined ? undefined : kind + dst;
}

/** Where the config sends a ref the line names alone (builtin/push.c `refspec_append_mapped`), if it says so. */
function mappedName(name: string, { refspecs, pushDefault, upstreamOf }: PushConfig): string | undefined {
  // git tests a `^` here on the local name a wildcard would bring back for `name`, taken as one on the other side.
  const left = refspecs.some((spec) => {
    const { negative, src, dst = src } = spec;
    const back = renamed(src.includes('*') ? { ...spec, src: dst, dst: src } : { ...spec, dst: src }, name);
    return !negative && back !== undefined && leftOut(refspecs, back);
  });
  const by = left ? undefined : refspecs.find((spec) => !spec.negative && spec.dst !== undefined && renamed(spec, name) !== undefined);
  return by === undefined ? (pushDefault === 'upstream' && name.startsWith(HEADS) ? upstreamOf(name.slice(HEADS.length)) : undefined) : renamed(by, name);
}

/** Every local ref the wildcards of `specs`, or a refspec for the matching branches, send. */
function everyMatch(specs: readonly Refspec[], refs: LocalRefs, { mirror, all }: { readonly mirror: boolean; readonly all: boolean }): SentRef[] {
  const wildcards = specs.filter(({ negative, src }) => !negative && src.includes('*'));
  const matching = specs.includes(MATCHING);
  const found: SentRef[] = [];
  for (const { name, id } of refs.values()) {
    const dst = wildcards.map((spec) => renamed(spec, name)).find((to) => to !== undefined);
    if (dst !== undefined) {
      found.push({ dst, id, only: undefined });
    } else if (matching && (mirror || name.startsWith(HEADS))) {
      found.push({ dst: name, id, only: mirror || all ? undefined : 'known' });
    }
  }
  return found;
}

/** How many ids one git call is given, well under the length a Windows command line may have. */
const IDS_PER_CALL = 200;

/**
 * The annotated tags git adds for `--follow-tags`: each one the other side lacks that a ref there reaches after the
 * push, so one that only its own refs reach counts too.
 */
async function followedTags(sent: ReadonlyMap<string, SentRef>, refs: LocalRefs, dir: string, git: PushReads['git']): Promise<GitRead<readonly SentRef[]>> {
  const tags = [...refs.values()].filter(({ name, type, peeled }) => name.startsWith(TAGS) && type === 'tag' && !['tree', 'blob'].includes(peeled) && !sent.has(name));
  const noCommit = new Set([...refs.values()].filter(({ type, peeled }) => [type, peeled].some((kind) => kind === 'tree' || kind === 'blob')).map(({ id }) => id));
  const tips = [...new Set([...sent.values()].filter(({ only, id }) => only === undefined && !noCommit.has(id)).map(({ id }) => id))];
  const reached = new Set<string>();
  for (let start = 0; tags.length > 0 && start < tips.length; start += IDS_PER_CALL) {
    const { status, stdout } = await git(dir, ['for-each-ref', '--format=%(refname)', ...tips.slice(start, start + IDS_PER_CALL).map((id) => `--merged=${id}`), TAGS]);
    if (status !== 0) {
      return failed('git could not tell which tags follow what it sends');
    }
    stdout.split(/\r?\n/).forEach((name) => reached.add(name));
  }
  return read(tags.map(({ name, id }) => ({ dst: name, id, only: reached.has(name) ? 'missing' : 'reached' })));
}

const REF_FIELDS = '%(refname)%00%(objectname)%00%(objecttype)%00%(*objecttype)%00%(symref)';

/** Every ref of the clone, in one read. */
async function localRefs(dir: string, git: PushReads['git']): Promise<GitRead<LocalRefs>> {
  const { status, stdout } = await git(dir, ['for-each-ref', `--format=${REF_FIELDS}`]);
  const rows = stdout.split(/\r?\n/).filter((row) => row !== '');
  const refs = rows.map((row): readonly [string, LocalRef] => {
    const [name = '', id = '', type = '', peeled = '', target = ''] = row.split('\0');
    return [name, { name, id, type, peeled, target }];
  });
  return status === 0 ? read(new Map(refs)) : failed('git could not list the refs of the repository');
}

const PUSH_KEYS = String.raw`^(push\.(default|followtags|recursesubmodules)|submodule\.recurse|remote\..*\.(push|mirror|vcs)|branch\..*\.(remote|merge))$`;
/** The values of `push.default`; `tracking` is git's old name for `upstream`. */
const PUSH_DEFAULTS: ReadonlyMap<string, string> = new Map([...['nothing', 'matching', 'simple', 'current', 'upstream'].map((name): [string, string] => [name, name]), ['tracking', 'upstream']]);
const NO_CONFIG: PushConfig = { pushDefault: 'simple', refspecs: [], mirror: false, followTags: false, submodules: false, upstreamOf: () => undefined };

/** What the config says of a push to `remote`, in one read. */
async function configOf(remote: string, dir: string, git: PushReads['git']): Promise<GitRead<PushConfig>> {
  const { status, stdout } = await git(dir, ['config', '-z', '--get-regexp', PUSH_KEYS]);
  // git exits 1 when no key matches.
  if (status !== 0 && status !== 1) {
    return failed('git could not read its push settings');
  }
  const entries = stdout.split('\0').filter((entry) => entry !== '').map((entry) => {
    const end = entry.indexOf('\n');
    return end === -1 ? { key: entry, value: undefined } : { key: entry.slice(0, end), value: entry.slice(end + 1) };
  });
  const valuesOf = (...keys: readonly string[]): (string | undefined)[] => entries.filter(({ key }) => keys.includes(key)).map(({ value }) => value);
  /** A key with no value is true to git, and an empty value false. */
  const flag = (key: string): boolean | undefined => {
    const [last = 'true'] = valuesOf(key).slice(-1);
    return valuesOf(key).length === 0 || last === '' ? false : gitBoolean(last);
  };
  if (valuesOf(`remote.${remote}.vcs`).length > 0) {
    return failed('the remote is reached by a program of its own');
  }
  const refspecs = valuesOf(`remote.${remote}.push`).map((value) => parseRefspec(value ?? '', false));
  const pushDefault = PUSH_DEFAULTS.get(['simple', ...valuesOf('push.default')].at(-1) ?? '');
  const [mirror, followTags] = [flag(`remote.${remote}.mirror`), flag('push.followtags')];
  if (pushDefault === undefined || mirror === undefined || followTags === undefined || !refspecs.every((spec) => spec !== undefined)) {
    return failed(BAD_CONFIG);
  }
  const submodules = valuesOf('push.recursesubmodules', 'submodule.recurse');
  const upstreamOf = (branch: string): string | undefined => {
    const [merge, ...more] = valuesOf(`branch.${branch}.merge`);
    return more.length === 0 && valuesOf(`branch.${branch}.remote`).at(-1) === remote ? merge : undefined;
  };
  return read({ pushDefault, refspecs, mirror, followTags, submodules: submodules.length > 0 && sendsSubmodules(submodules.at(-1)), upstreamOf });
}
