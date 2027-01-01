import { onLocalDrive } from "../core/local-drive.js";
import { GIT_PLACING_VARIABLES, placementInDoubt } from "../hooks/gh-write-refusals.js";
import { noRuns, runsCutBefore } from "../package-guard/programs.js";
import { subcommandOf } from "../package-guard/runners.js";
import { GIT_BUILTINS, GIT_VALUED_OPTIONS } from "../push-guard/invocations.js";
import { gitBoolean, pushRemoteOf } from "../push-guard/mirror-remote.js";
import { mayChangeGitConfig, mayWriteGitFolder } from "./config-change.js";
import { onlyShowsConfig } from "./config-reads.js";
import { configSendsTracking, sendsTracking } from "./tracking-refs.js";
const LOCAL = { kind: 'local' };
const unplaced = (why) => ({ kind: 'unplaced', why });
const SUBMODULES = unplaced('the push may also reach repositories the line does not name');
/** True when every place is a folder on this host or a repository `isPrivate` knows as private: one other makes the push public. */
export function staysPrivate(places, isPrivate) {
    return places.length > 0 && places.every((place) => place.kind === 'local' || (place.kind === 'repo' && isPrivate(place.repo)));
}
/** What leaves a push's place in doubt; `HOME` and the like move the user's config, which may rewrite an address. */
const PUSH_PLACING = {
    variables: [...GIT_PLACING_VARIABLES, 'GIT_COMMON_DIR', 'GIT_CONFIG_NOSYSTEM', 'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'XDG_CONFIG_HOME'],
    gitWords: 'subcommand',
};
const PUSH_COMMANDS = new Set(['push', 'send-pack', 'http-push']);
/** Git commands that check out another branch. */
const BRANCH_MOVES = new Set(['checkout', 'switch', 'rebase', 'bisect', 'symbolic-ref']);
/**
 * Git commands that change the current branch's remote, or its name, only by an option: its letter, alone or among
 * others in one word, and its long names. `-o` of a push takes the rest of its word. `-u` of a fetch is another option.
 */
const BRANCH_SETTERS = new Map([
    ['branch', { short: /^-[^-]*[umM]/, long: ['set-upstream-to', 'unset-upstream', 'move'] }],
    ['push', { short: /^-[^-o]*u/, long: ['set-upstream'] }],
    ['pull', { long: ['set-upstream'] }],
    ['fetch', { long: ['set-upstream'] }],
]);
/** The gh commands that may add or rename a remote of the folder, or change which repository its address names. */
const GH_REMOTES = ['gh repo rename', 'gh repo fork', 'gh repo create', 'gh repo new'];
/** The gh commands that check out a pull request's branch. */
const GH_CHECKOUTS = ['gh pr checkout', 'gh co'];
/** Commands of other programs that make commits, or bring them in. */
const COMMIT_MAKERS = [
    ...['npm version', 'pnpm version', 'yarn version', 'bun pm version', 'lerna version', 'lerna publish', 'cargo release', 'cz bump'],
    ...['release-it', 'standard-version', 'semantic-release', 'bump2version', 'bumpversion', 'bump-my-version bump', 'gh repo sync', ...GH_CHECKOUTS],
];
/** True when `run` is `command`: its words stand together, after nothing but options and their values. */
function runsCommand({ name, args }, command) {
    const [program, ...words] = command.split(' ');
    if (name !== program || words.length === 0) {
        return name === program;
    }
    const isOption = (word) => word?.text.startsWith('-') === true;
    const start = args.findIndex((_, at) => words.every((word, index) => args[at + index]?.text === word));
    return start !== -1 && args.slice(0, start).every((word, index) => isOption(word) || isOption(args[index - 1]));
}
function gitCommandOf(run) {
    return run.name === 'git' ? subcommandOf(run.args, GIT_VALUED_OPTIONS).name : undefined;
}
function isPush(run) {
    const command = gitCommandOf(run);
    return command !== undefined && (PUSH_COMMANDS.has(command) || (command === 'subtree' && run.args.some((word) => word.text === 'push')));
}
/** `--delete-branch` of `gh pr merge`, or its letter, alone or among others up to one that takes a value, not set to false. */
const DELETE_BRANCH = /^(?:--delete-branch|-[^-=AFRbt]*d)(?!=(?:0|f|F|false|FALSE|False)$)/;
/** True for a `gh pr merge` that deletes the merged branch: it checks out the base branch and pulls it. */
function deletesBranch(run) {
    return runsCommand(run, 'gh pr merge') && run.args.some((word) => DELETE_BRANCH.test(word.text));
}
/** True for a gh command that changes a remote, or whether its repository is public, which the check asks before the line runs. */
function changesRemote(run) {
    const edits = runsCommand(run, 'gh repo edit') && run.args.some((word) => word.dynamic || word.text.startsWith('--visibility'));
    return edits || GH_REMOTES.some((command) => runsCommand(run, command));
}
function changesBranch(run) {
    if (run.name !== 'git') {
        return GH_CHECKOUTS.some((checkout) => runsCommand(run, checkout)) || deletesBranch(run);
    }
    const { name, rest } = subcommandOf(run.args, GIT_VALUED_OPTIONS);
    if (name === undefined) {
        return false;
    }
    const setter = BRANCH_SETTERS.get(name);
    const sets = ({ text }) => {
        // git takes any beginning of a long option that fits no other, and stops at one that fits several.
        const [, given] = /^--([a-z][a-z-]*)/.exec(text) ?? [];
        return setter?.short?.test(text) === true || (given !== undefined && setter?.long.some((option) => option.startsWith(given)) === true);
    };
    return BRANCH_MOVES.has(name) || runsCommand(run, 'git stash branch') || rest.some(sets);
}
/**
 * Git's own commands known to move no ref of the clone, whatever their words; every other one counts, one git adds later
 * too, but for those {@link changesRefs} reads the words of. A command that is there to run another program, or to set the
 * refs another repository sends, is not known to: `bisect`, `difftool`, `help` with its manual viewer, `receive-pack`.
 */
const STILL_COMMANDS = new Set([
    // They read, or print.
    ...['annotate', 'archive', 'blame', 'bugreport', 'cat-file', 'check-attr', 'check-ignore', 'check-mailmap', 'check-ref-format', 'cherry', 'column'],
    ...['count-objects', 'describe', 'diagnose', 'diff', 'diff-files', 'diff-index', 'diff-tree', 'fast-export', 'fmt-merge-msg', 'for-each-ref', 'format-patch'],
    ...['fsck', 'get-tar-commit-id', 'grep', 'interpret-trailers', 'log', 'ls-files', 'ls-remote', 'ls-tree', 'mailinfo', 'mailsplit', 'merge-base', 'name-rev'],
    ...['patch-id', 'range-diff', 'request-pull', 'rev-list', 'rev-parse', 'shortlog', 'show', 'show-branch', 'show-index', 'show-ref', 'status', 'stripspace'],
    ...['var', 'verify-commit', 'verify-pack', 'verify-tag', 'version', 'whatchanged'],
    // They change files, the index or the config.
    ...['add', 'apply', 'checkout-index', 'clean', 'config', 'credential', 'merge-file', 'mv', 'read-tree', 'rerere', 'restore', 'rm', 'sparse-checkout', 'stage'],
    ...['unpack-file', 'update-index'],
    // They write or tidy objects, and lists of the refs as they are.
    ...['backfill', 'bundle', 'commit-graph', 'commit-tree', 'fetch-pack', 'gc', 'hash-object', 'index-pack', 'merge-tree', 'mktag', 'mktree', 'multi-pack-index'],
    ...['pack-objects', 'pack-redundant', 'pack-refs', 'prune', 'prune-packed', 'repack', 'unpack-objects', 'update-server-info', 'write-tree'],
    // They make another repository, or send to one.
    ...['clone', 'imap-send', 'send-email', 'upload-archive', 'upload-pack'],
    // beforePushes weighs these by where they go.
    ...PUSH_COMMANDS,
]);
/** The options with which `git branch` and `git tag` list, whatever names follow. */
const LIST_OPTION = /^(?:-l|--(?:list|show-current|(?:no-)?(?:contains|merged)|points-at))(?:=|$)/;
/** The options that go with a listing, or list by themselves when no name follows. */
const LISTING_OPTION = /^(?:-[arv]+|-n\d*|--(?:all|remotes|verbose|(?:no-)?(?:column|color)|format|sort|ignore-case)(?:=.*)?)$/;
/** The actions of git commands that make no commit and move no ref, for the commands whose first word that is no option is one. */
const STILL_ACTIONS = new Map([
    ['refs', new Set(['list', 'exists', 'verify'])],
    ['submodule', new Set(['status', 'summary', 'init', 'deinit', 'sync', 'set-url', 'set-branch'])],
    ['worktree', new Set(['list', 'lock', 'unlock', 'move', 'remove', 'prune', 'repair'])],
    ['remote', new Set(['show', 'get-url', 'set-url', 'set-branches'])],
]);
/** `git remote add`'s option that fetches at once. */
const FETCH_OPTION = /^-(?:-f|[a-z]*f)/;
/** True when `run` is a git command that may make an object or move a ref, not a form of one that only shows them. */
function changesRefs(run) {
    if (run.name !== 'git') {
        return false;
    }
    const { name, rest, options } = subcommandOf(run.args, GIT_VALUED_OPTIONS);
    if (name === undefined || !GIT_BUILTINS.has(name)) {
        // An alias, a program of another maker, or a word only known when the line runs may do anything.
        return options.rest.length > 0;
    }
    const still = STILL_ACTIONS.get(name);
    if (still !== undefined) {
        const action = rest.find((word) => word.dynamic || !word.text.startsWith('-'));
        const addsOnly = name === 'remote' && action?.text === 'add' && !run.args.some((word) => word.dynamic || FETCH_OPTION.test(word.text));
        return action !== undefined && !addsOnly && !still.has(action.text);
    }
    if (name === 'stash' || name === 'notes') {
        const [action] = rest;
        return action === undefined ? name === 'stash' : !['list', 'show', 'get-ref'].includes(action.text);
    }
    if (name === 'reflog') {
        // With an option first, or no word, it shows.
        const [action] = rest;
        return action !== undefined && (action.dynamic || !/^(?:-.*|show|list|exists|HEAD)$/.test(action.text));
    }
    if (name === 'branch' || name === 'tag') {
        const lists = rest.some((word) => LIST_OPTION.test(word.text));
        return !rest.every((word) => !word.dynamic && (word.text.startsWith('-') ? LIST_OPTION.test(word.text) || LISTING_OPTION.test(word.text) : lists));
    }
    return !STILL_COMMANDS.has(name);
}
/** `before` with what `runs` add to it. */
function and(before, runs) {
    return {
        placing: before.placing || placementInDoubt({ ...runs, programs: runs.programs.filter((run) => !onlyShowsConfig(run)) }, PUSH_PLACING) || mayChangeGitConfig(runs) || runs.programs.some(changesRemote),
        branch: before.branch || runs.programs.some(changesBranch),
        commits: before.commits || mayWriteGitFolder(runs) || runs.programs.some((run) => changesRefs(run) || deletesBranch(run) || COMMIT_MAKERS.some((maker) => runsCommand(run, maker))),
        otherConfig: before.otherConfig || runs.programs.some((run) => run.otherConfig),
    };
}
/** How many earlier pushes of a line are placed to tell whether one goes into a folder; with more, one is taken to. */
const EARLIER_READ = 4;
/** How many commands a push pipes its output through are read; with more, all the line does counts. */
const PIPED_READ = 8;
/**
 * The programs behind `run` in its pipeline, which run beside it; undefined when one cannot be named, or is in a loop,
 * a group or an `if`, or holds a substitution, whose other commands it does not name. A push inside a group that is
 * itself piped on has no pipe of its own here, so what stands behind the group counts as after it. That must close
 * before any caller refuses, or leaves out another check, because of a push's place.
 */
function pipedInto(run) {
    const behind = [];
    for (let { pipe } = run; pipe !== undefined;) {
        const { into, more } = pipe;
        if (into === undefined || more || into.late || behind.length === PIPED_READ) {
            return undefined;
        }
        behind.push(into);
        ({ pipe } = into);
    }
    return behind;
}
/**
 * What the line does before each of its `pushes`, which the push reader found in the same text, in their order. Only
 * what comes before a push, or stands behind it in its pipeline, bears on it, but all the line does counts for one in a
 * loop, a function's body, a `trap` handler or a list in the background, which may run after what stands behind it. When
 * the two readers do not count the same pushes, as with one behind an alias, it cannot tell which comes when, so all the
 * line does counts for each.
 */
export function beforePushes(command, context, pushes) {
    const parts = runsCutBefore(command, context, isPush);
    const each = [];
    let before = { placing: false, branch: false, commits: false, otherConfig: false };
    for (const part of parts) {
        before = and(before, part);
        each.push(before);
    }
    const counted = parts.length === pushes.length + 1;
    const all = before;
    const read = pushes.map((push, index) => {
        // The part a push opens has that push as its first program.
        const run = counted ? parts[index + 1]?.programs[0] : undefined;
        const late = run === undefined || run.late;
        const beside = late ? undefined : pipedInto(run);
        const ahead = beside === undefined ? all : (each[index] ?? all);
        const doubts = beside === undefined || beside.length === 0 ? ahead : and(ahead, { ...noRuns(), programs: beside });
        return { push, index, late, before: { ...doubts, otherConfig: run === undefined ? all.otherConfig : run.otherConfig } };
    });
    // One more than is counted, as a late push leaves itself out.
    const senders = read.filter(({ push }) => !push.dryRun && !push.help).slice(0, EARLIER_READ + 2);
    return read.map(({ index, late, before: own }) => ({
        ...own,
        earlier: senders.filter((sender) => (late ? sender.index !== index : sender.index < index)).slice(0, EARLIER_READ + 1),
    }));
}
/**
 * True when what comes before `later` may make commits or move refs of the clone that it sends. An earlier push counts
 * when its place is a folder on this host, or is not known; one to a code host moves the clone's remote-tracking refs
 * alone, so it counts when `later` may send such a ref.
 */
export async function refsMayMove(later, before, reads) {
    const { commits, earlier } = before;
    if (commits || earlier.length > EARLIER_READ) {
        return true;
    }
    const remotes = new Set();
    for (const { push, before: doubts } of earlier) {
        const ahead = { ...doubts, earlier };
        const remote = push.dir === undefined ? undefined : remoteOf(push, push.dir, ahead, reads.repo);
        if (remote?.kind !== 'remote' || (await placesOf(push, ahead, reads)).some(({ kind }) => kind === 'local' || kind === 'unplaced')) {
            return true;
        }
        if (!isAddress(remote.name) && (await movesOtherRefs(remote.name, push.dir, reads))) {
            return true;
        }
        remotes.add(remote.name);
    }
    return earlier.length > 0 && (await maySendTracking(later, remotes, before, reads));
}
/**
 * True when a push to `remote` may move refs of the clone outside `refs/remotes`: git also moves the local ref the
 * remote's fetch refspec maps the pushed one to, a branch included. What git cannot tell counts.
 */
async function movesOtherRefs(remote, dir, reads) {
    if (dir === undefined) {
        return true;
    }
    const { status, stdout } = await reads.git(dir, ['config', '-z', '--get-regexp', String.raw `^remote\..*\.fetch$`]);
    const maps = entriesOf(stdout).filter(({ key }) => key === `remote.${remote}.fetch`);
    // git exits 1 when no key matches.
    return (status !== 0 && status !== 1) || maps.some(({ value = '' }) => /:(?!refs\/remotes\/|$)/.test(value));
}
/** The keys that name the refs of a push whose line names none. */
const SENT_KEYS = String.raw `^remote\..*\.(push|mirror)$`;
/**
 * True when `later` may send a remote-tracking ref, by its words or by its remote's config; what git cannot tell counts.
 * `remotes` are those the earlier pushes go to.
 */
async function maySendTracking(later, remotes, before, reads) {
    const said = sendsTracking(later, remotes);
    if (said !== 'by config') {
        return said;
    }
    if (later.dir === undefined || !onLocalDrive(later.dir, reads.platform ?? process.platform)) {
        return true;
    }
    const remote = remoteOf(later, later.dir, before, reads.repo);
    if (remote.kind === 'unplaced') {
        return true;
    }
    const { status, stdout } = await reads.git(later.dir, ['config', '-z', '--get-regexp', SENT_KEYS]);
    // git exits 1 when no key matches.
    return (status !== 0 && status !== 1) || configSendsTracking(entriesOf(stdout), remote.name, remotes);
}
/** Every place `push` goes, with `before` what the line does ahead of it. */
export async function pushDestination(push, before, reads) {
    const places = await placesOf(push, before, reads);
    const { recurseSubmodules } = push.sends;
    const alone = recurseSubmodules === undefined || (!recurseSubmodules.dynamic && ['no', 'check'].includes(recurseSubmodules.text));
    return { places: alone ? places : [...places, SUBMODULES], textUnread: await refsMayMove(push, before, reads) };
}
/**
 * True when a value of `push.recurseSubmodules` or `submodule.recurse` may have submodules sent; undefined is a key that
 * stands with no `=`, which is true to git. An empty value is false to it.
 */
export function sendsSubmodules(value) {
    return value !== 'check' && value !== '' && (value === undefined || gitBoolean(value) !== false);
}
async function placesOf(push, before, reads) {
    if (before.placing) {
        return [unplaced('an earlier command on the line may change where git pushes')];
    }
    if (before.otherConfig) {
        return [unplaced("another user's or another system's git config says where it goes")];
    }
    if (push.configOverride) {
        return [unplaced('the line sets git config for the push')];
    }
    if (push.dir === undefined) {
        return [unplaced('the folder it runs in is only known when the line runs')];
    }
    if (!onLocalDrive(push.dir, reads.platform ?? process.platform)) {
        return [unplaced("the folder it runs in is off this host's drives, so git was not asked")];
    }
    const remote = remoteOf(push, push.dir, before, reads.repo);
    if (remote.kind === 'unplaced') {
        return [remote];
    }
    const [config, address] = await Promise.all([
        reads.git(push.dir, ['config', '-z', '--get-regexp', PLACE_KEYS]),
        isAddress(remote.name) ? undefined : reads.git(push.dir, ['remote', 'get-url', '--push', '--all', '--end-of-options', remote.name]),
    ]);
    // git exits 1 when no key matches.
    const entries = config.status === 0 || config.status === 1 ? entriesOf(config.stdout) : undefined;
    const named = address === undefined ? [typedPlace(remote.name, push.rewrites, entries, reads)] : namedPlaces(remote.name, address, entries, reads);
    const places = push.sends.receivePack ? named.map(receivedByProgram) : named;
    // The last of both keys wins. The commands that apply no address rules (send-pack, http-push) read neither key.
    const recurse = entries?.findLast(({ key }) => key === 'push.recursesubmodules' || key === 'submodule.recurse');
    const more = push.rewrites && push.sends.recurseSubmodules === undefined && recurse !== undefined && sendsSubmodules(recurse.value);
    return more ? [...places, SUBMODULES] : places;
}
/** `place` for a push that a program of its own takes: a folder on this host does not name the place then. */
function receivedByProgram(place) {
    return place.kind === 'local' ? unplaced('a program of its own takes the push in that folder') : place;
}
/**
 * True when one of the `earlier` pushes may set the remote of the branch: under `push.autoSetupRemote` git does so for a
 * push that names a remote and no ref. One that names no remote either goes where the next such push goes.
 */
function setsUpstream(earlier, dir, repo) {
    const setters = earlier.filter(({ push }) => {
        const namesRemote = push.remoteUnsettled || (push.remote ?? push.sends.repo) !== undefined;
        // A word only known when the line runs may turn out to be none.
        return namesRemote && !push.all && !push.sends.tags && push.refspecs.every((word) => word.dynamic);
    });
    if (setters.length === 0 && earlier.length <= EARLIER_READ) {
        return false;
    }
    const value = repo.config(dir, 'push.autosetupremote');
    return setters.some(({ push }) => push.configOverride) || value.kind === 'unreadable' || (value.kind === 'set' && gitBoolean(value.value) !== false);
}
/** The remote a push goes to, a name or an address: the line's, else its `--repo` value, else the one git picks for the branch. */
export function remoteOf(push, dir, before, repo) {
    const cannot = (why) => ({ kind: 'unplaced', why });
    if (push.remoteUnsettled) {
        return cannot('the remote is only known when the line runs');
    }
    const named = push.remote ?? push.sends.repo;
    if (named !== undefined) {
        return named.text === '' ? cannot('the line names an empty remote') : { kind: 'remote', name: named.text };
    }
    if (before.branch) {
        return cannot('an earlier command on the line may change the branch, which picks the remote');
    }
    if (setsUpstream(before.earlier, dir, repo)) {
        return cannot('an earlier push on the line may set the remote of the branch');
    }
    const branch = repo.branch(dir);
    const picked = branch.ok ? pushRemoteOf(repo, dir, branch.value) : undefined;
    return picked?.kind === 'name' ? { kind: 'remote', name: picked.name } : cannot('git could not tell which remote the push goes to');
}
/** True for an address or a path rather than a remote's name: git takes `.` and any word with a separator so. */
const isAddress = (word) => /[/\\:]/.test(word) || word === '.' || word === '..';
/**
 * What the config says of where a push goes, in one read: the rewrites of push addresses (`url.<base>.insteadOf`), the
 * names of the remotes, with an address or a program of their own, one that does the push (`remote.<name>.vcs`) or one
 * that takes it on the other side (`remote.<name>.receivepack`), and whether submodules go too.
 */
const PLACE_KEYS = String.raw `^(url\..*\.(insteadof|pushinsteadof)|remote\..*\.(url|pushurl|vcs|receivepack)|push\.recursesubmodules|submodule\.recurse)$`;
function entriesOf(stdout) {
    const texts = stdout.split('\0').filter((text) => text !== '');
    return texts.map((text) => {
        const end = text.indexOf('\n');
        return end === -1 ? { key: text, value: undefined } : { key: text.slice(0, end), value: text.slice(end + 1) };
    });
}
/** The places a named remote's push addresses name, as git resolves them, address rewrites included; `entries` is undefined when git could not read its config. */
function namedPlaces(name, { status, stdout }, entries, reads) {
    if (status !== 0) {
        return [unplaced('git could not tell the address of the remote')];
    }
    if (entries === undefined) {
        return [unplaced('git could not tell whether the remote names a program of its own')];
    }
    if (entries.some(({ key }) => key === `remote.${name}.vcs`)) {
        return [unplaced('a program of its own does the push to the remote')];
    }
    const places = stdout.replace(/\r?\n$/, '').split(/\r?\n/).map((url) => placeOf(url, reads));
    return entries.some(({ key }) => key === `remote.${name}.receivepack`) ? places.map(receivedByProgram) : places;
}
/** The place an address typed on the line names once git has rewritten it; `entries` is undefined when git could not read its config. */
function typedPlace(address, rewrites, entries, reads) {
    if (entries === undefined) {
        return unplaced('git could not tell whether its config rewrites the address');
    }
    const insteadOf = new Map();
    const pushInsteadOf = new Map();
    for (const { key, value } of entries) {
        const [, section, middle, field] = /^(url|remote)\.(.*)\.([a-z]+)$/.exec(key) ?? [];
        if (middle === undefined) {
            continue;
        }
        if (value === undefined) {
            return unplaced('the git config holds an address rule with no value');
        }
        if (section === 'remote') {
            if (middle === address) {
                return unplaced('a remote of the repository has the address as its name');
            }
            continue;
        }
        const rules = field === 'pushinsteadof' ? pushInsteadOf : insteadOf;
        rules.set(middle, [...(rules.get(middle) ?? []), value]);
    }
    const target = rewritten(address, pushInsteadOf) ?? rewritten(address, insteadOf);
    return target !== undefined && !rewrites ? unplaced('the config rewrites the address, but not for this push command') : placeOf(target ?? address, reads);
}
/** `address` with its longest prefix that `rules` hold replaced, the first of equals; undefined when they hold none. */
function rewritten(address, rules) {
    let best;
    for (const [base, prefixes] of rules) {
        for (const prefix of prefixes) {
            if (address.startsWith(prefix) && (best === undefined || prefix.length > best.length)) {
                best = { base, length: prefix.length };
            }
        }
    }
    return best === undefined ? undefined : best.base + address.slice(best.length);
}
/** The place one address names, as git resolved it. */
export function placeOf(url, { codeHost, platform = process.platform }) {
    if (/^[A-Za-z0-9+.-]+::/.test(url)) {
        return unplaced('the address names a remote helper');
    }
    const [, scheme, rest] = /^([A-Za-z][A-Za-z0-9+.-]*):\/\/([^]*)$/.exec(url) ?? [];
    if (scheme === 'file') {
        const path = platform === 'win32' ? rest?.replace(/^\/(?=[A-Za-z]:)/, '') : rest;
        return path !== undefined && onLocalDrive(path, platform) ? LOCAL : unplaced('the file address names another host');
    }
    if (scheme === 'https' || scheme === 'ssh') {
        const [, login, host, port, path] = /^(?:([^@/]*)@)?([^:/@]+)(?::(\d+))?\/([^]*)$/.exec(rest ?? '') ?? [];
        return host === undefined || path === undefined ? unplaced(UNREADABLE) : hostPlace({ scheme, login, host: host.toLowerCase(), port, path }, codeHost);
    }
    if (scheme !== undefined) {
        return unplaced('the address is no https, ssh or file address');
    }
    // As git reads it: a colon before any slash makes it host:path, but for a drive letter on Windows.
    if (/^[^/]*:/.test(url) && !(platform === 'win32' && /^[A-Za-z]:/.test(url))) {
        const [, login, host, path] = /^(?:([^@:/]*)@)?([^:/@]+):([^]*)$/.exec(url) ?? [];
        return host === undefined || path === undefined ? unplaced(UNREADABLE) : hostPlace({ scheme: 'scp', login, host: host.toLowerCase(), port: undefined, path }, codeHost);
    }
    const absolute = /^[\\/]|^[A-Za-z]:/.test(url);
    return url !== '' && (!absolute || onLocalDrive(url, platform)) ? LOCAL : unplaced("the path is off this host's drives");
}
const UNREADABLE = 'the address has a form the check cannot read';
/** The characters a login may hold with one reading only: a `#`, `?` or `\` may end the host for one program and not for another. */
const PLAIN_LOGIN = /^[\w.~%:+=!$&'()*,;-]*$/;
/** A host's full name or IPv4 address. A bare word, or an ending no public name has, is an alias of the ssh config, which names any host. */
const FULL_HOST = /^(?:[a-z0-9][a-z0-9-]*\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$|^\d{1,3}(?:\.\d{1,3}){3}$/;
const PLAIN_HOST = /^[a-z0-9][a-z0-9.-]*$/;
const PATH_PART = /^[\w.-]+$/;
/** The place an address on a host names. */
function hostPlace({ scheme, login, host, port, path }, codeHost) {
    if (login !== undefined && (!PLAIN_LOGIN.test(login) || login.toLowerCase().includes(codeHost))) {
        return unplaced('the login of the address looks like a host');
    }
    if (!(scheme === 'https' ? PLAIN_HOST : FULL_HOST).test(host)) {
        return unplaced(scheme === 'https' ? UNREADABLE : 'the host may be an alias of the ssh config');
    }
    const onCodeHost = host === codeHost;
    const parts = (onCodeHost ? path : path.replace(/^\//, '')).replace(/\/$/, '').split('/');
    const name = parts.at(-1)?.replace(/\.git$/, '') ?? '';
    const owners = parts.slice(0, -1);
    if (owners.length === 0 || ![...owners, name].every((part) => PATH_PART.test(part) && part !== '.' && part !== '..')) {
        return unplaced('the address names no plain owner and repository');
    }
    const owner = owners.join('/');
    if (!onCodeHost) {
        return { kind: 'other-host', host, port, owner, name };
    }
    const plain = owners.length === 1 && port === undefined && (scheme === 'https' || login === 'git');
    return plain ? { kind: 'repo', repo: `${owner}/${name}`.toLowerCase() } : unplaced('the address reaches the code host in a form the check does not read');
}
