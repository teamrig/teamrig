import { ENV, resolveKitHome } from '../../core/home.ts';
import { ID_PATTERN } from '../../core/ids.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { INBOX_ADD_LAUNCHER_SCRIPT, inboxAddLauncherPath } from '../../inbox/host-launcher.ts';
import type { HookEvent } from '../../ports/host/index.ts';
import { dayProbePath, dayProbeReleaseLine, type DayProbeReply } from '../../restore/day-probe.ts';
import { DayProbeStore } from '../../restore/day-probe-store.ts';
import { apiGaveUpLine, apiRetriesSpentOn } from '../../restore/api-error.ts';
import { cliLauncherFolder, cliLauncherPath } from '../../restore/cli-launcher.ts';
import { cliOnPathNote, cliOnPathSteps, cliShimSteps, isDefaultKitHome } from '../../restore/cli-on-path.ts';
import { applyEvent, type PromptBy, type RestoreEntry, type TrackEvent, type TrackFacts } from '../../restore/entry.ts';
import { LAUNCHER_REFRESH_LOCK, launcherRecordPath, refreshLaunchers } from '../../restore/launcher-refresh.ts';
import { LOGIN_LOCK, loginLogLine, loginMarkerPath, type LoginEvent } from '../../restore/login.ts';
import { LoginStore } from '../../restore/login-store.ts';
import { PromptMarks, promptMarksDir, type PromptMarkKey } from '../../restore/prompt-marks.ts';
import { RestoreRegistry, restoreLogPath, restoreSessionsDir } from '../../restore/registry.ts';
import { errorNameOf, TURN_TAIL_BYTES, turnErrorOf } from '../../restore/turn-error.ts';
import type { UserPath } from '../../restore/user-path.ts';
import { LAUNCHER_SCRIPT, launcherPath } from '../../statusline/launcher.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import type { ScopeLookup } from '../cut-off.ts';
import { fileLockOf } from '../file-locks.ts';
import { openKit } from '../kit.ts';
import { DEFAULT_HOST } from '../../composition/adapters.ts';
import { hostIdOf, hostModesOnResume, hostStartModesOf, identityOf, transcriptsIfKept, turnFailureOf } from '../host.ts';
import { loginPageLogLine, loginPageOf, sendLoginPage, type LoginPage } from '../login-page.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hookParentSession, hookSession } from '../session-process.ts';
import { hookScopeOf, readHookInput, type HookOrigin, type SessionScope } from './hook-input.ts';
import { writeReply } from '../hook-reply.ts';
import { startOldKitSweep } from './kit-sweep.ts';
import { trackKitSelfInstall, type KitVersionTracked } from './kit-self-install.ts';
import { trackKitAutoInstall } from './kit-auto-install.ts';
import type { KitAutoUpdateSuggestion } from '../../kit/kit-auto-install.ts';

/**
 * What a hook event reports to the tracker; undefined for one the tracker skips. A session start that follows a
 * compaction (`start: compacted`) is skipped: it comes mid-turn in the same process, and must not mark a working
 * session ready.
 */
export function trackEventOf(event: Pick<HookEvent, 'name' | 'start' | 'helper' | 'error' | 'reason'>): TrackEvent | undefined {
  switch (event.name) {
    case 'session-start':
      return event.start === 'compacted' ? undefined : { kind: 'start' };
    case 'prompt':
      return { kind: 'working' };
    case 'tool-end':
    case 'tool-failed':
      // A helper's tool call carries the helper's id.
      return { kind: 'tool', mainThread: event.helper?.id === undefined };
    case 'stop':
      return { kind: 'ready' };
    case 'stop-failed':
      // Its class, and an error the event does not name, are added once, by `trackRestore` (`codedEvent`).
      return { kind: 'error', code: event.error };
    case 'session-end':
      return { kind: 'end', reason: event.reason };
    default:
      return undefined;
  }
}

/** A non-empty value; undefined for an unset or blank one. */
function present(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed === undefined || trimmed === '' ? undefined : trimmed;
}

/** A team or session id from the environment; undefined unless it is one, so no other text reaches a command line. */
function envId(runtime: CliRuntime, name: string): string | undefined {
  const value = present(runtime.env[name]);
  return value !== undefined && ID_PATTERN.test(value) ? value : undefined;
}

type TeamSession = Pick<TrackFacts, 'team' | 'session'>;

/** Finds a hand-opened tab's team and session; called only where one is needed. */
type TeamLookup = () => Promise<TeamSession>;

/**
 * The team session the event comes from, undefined when finding it fails. It reads the team's files, so it runs once at
 * most, and only when a log line, a login page or a cut-off note needs it.
 */
function scopeLookupOf(runtime: CliRuntime, origin: HookOrigin): ScopeLookup {
  let found: Promise<SessionScope | undefined> | undefined;
  return () => {
    found ??= hookScopeOf(runtime, origin).catch(() => undefined);
    return found;
  };
}

/**
 * For a tab a person opened by hand, the team and session the tab title hook finds for it (its project's team, and
 * the session that read its inbox from this tab), so its log lines name it and its login failure pages its team
 * (#820); neither is set unless both are found. Only the page and the labels use them: the entry keeps the tab's own
 * `$TEAMRIG_TEAM`/`$TEAMRIG_SESSION`, as a restore reopens an entry naming both through `teamrig launch`.
 */
function teamLookupOf(scopeOf: ScopeLookup): TeamLookup {
  return async () => {
    const scope = await scopeOf();
    return scope === undefined ? { team: undefined, session: undefined } : { team: scope.kit.paths.team, session: scope.id };
  };
}

/** The facts with the found team and session when `$TEAMRIG_TEAM` named none: a launched tab's environment wins. */
async function namedFacts(facts: TrackFacts, lookup: TeamLookup): Promise<TrackFacts> {
  return facts.team !== undefined ? facts : { ...facts, ...(await lookup()) };
}

/**
 * Writes the event into its session's restore entry, which was `before`, or removes it at an end the person chose. A turn that
 * failed on an API error with no retry left, or one that gets none (src/restore/api-error.ts), is logged as left for the
 * person, named by the lookup's team and session when its environment names none.
 */
async function trackEntry(
  event: TrackEvent,
  facts: TrackFacts,
  registry: RestoreRegistry,
  before: Promise<RestoreEntry | undefined>,
  lookup: TeamLookup,
  runtime: CliRuntime,
  kitHome: string,
): Promise<void> {
  const change = applyEvent(await before, event, facts);
  switch (change.kind) {
    case 'write': {
      await registry.write(change.entry);
      const spentOn = event.kind === 'error' ? apiRetriesSpentOn(change.entry) : undefined;
      if (spentOn !== undefined) {
        const label = tabLabelOf(await namedFacts(facts, lookup));
        await runtime.files.append(restoreLogPath(kitHome), `${new Date(facts.at).toISOString()} ${apiGaveUpLine(label, spentOn)}\n`);
      }
      return;
    }
    case 'remove':
      await registry.remove(facts.hostSession);
      return;
    case 'none':
      return;
  }
}

/**
 * The event with a failed turn's error, read from the transcript when the hook event named none
 * (src/restore/turn-error.ts), and the class the host sorts it into; a transcript that cannot be read names none, and
 * never keeps the entry from its update. An error that is no plain word is taken as unnamed (`errorNameOf`).
 */
async function codedEvent(event: TrackEvent, facts: TrackFacts, runtime: CliRuntime): Promise<TrackEvent> {
  const { transcriptPath } = facts;
  if (event.kind !== 'error') {
    return event;
  }
  const tailOf = async (): Promise<string | undefined> => (transcriptPath === undefined ? undefined : runtime.files.readTail(transcriptPath, TURN_TAIL_BYTES));
  const code = errorNameOf(await turnErrorOf(transcriptsIfKept(runtime), event.code, tailOf).catch(() => undefined));
  return { kind: 'error', code, failure: turnFailureOf(runtime, code) };
}

/**
 * Who submitted the prompt of a turn's start (#921): teamrig when it marked this text for the tab, or for the team
 * session a fresh `launch` started (src/restore/prompt-marks.ts), else the owner. A mark that cannot be read proves
 * nothing, so the prompt reads as the owner's; a payload with no prompt stamps nothing.
 */
async function promptEvent(prompt: string | undefined, event: TrackEvent, facts: TrackFacts, runtime: CliRuntime, kitHome: string): Promise<TrackEvent> {
  if (event.kind !== 'working' || prompt === undefined) {
    return event;
  }
  const { hostSession, team, session } = facts;
  const keys: PromptMarkKey[] = [{ tab: hostSession }, ...(team === undefined || session === undefined ? [] : [{ team, session }])];
  const marked = await new PromptMarks(runtime.files, promptMarksDir(kitHome)).take(keys, prompt, facts.at).catch(() => false);
  const by: PromptBy = marked ? 'teamrig' : 'owner';
  return { kind: 'working', by };
}

/** Removes the tab's prompt mark at its session's end (#921): a prompt that never reached it can no longer come. */
async function trackPromptMark(event: TrackEvent, facts: TrackFacts, runtime: CliRuntime, kitHome: string): Promise<void> {
  if (event.kind === 'end') {
    await new PromptMarks(runtime.files, promptMarksDir(kitHome)).forget({ tab: facts.hostSession });
  }
}

/** The login event a turn end reports: a good one answered, a failed one failed on the login; undefined for any other. */
function loginEventOf(event: TrackEvent, facts: TrackFacts): LoginEvent | undefined {
  const { hostSession, at } = facts;
  switch (event.kind) {
    case 'ready':
      return { kind: 'answered', hostSession, at };
    case 'error':
      return event.failure === 'login' ? { kind: 'auth-failed', hostSession, at } : undefined;
    default:
      return undefined;
  }
}

/** How the restore log names a tab: its team and session when they are known, and its host session. */
function tabLabelOf(facts: TrackFacts): string {
  return facts.team === undefined || facts.session === undefined ? facts.hostSession : `${facts.team}/${facts.session} (${facts.hostSession})`;
}

/**
 * The page a failure of this tab would send: only a tab of a team, whose config or a team's above it names a page
 * webhook. A config that cannot be read pages no one and keeps the marker from no update.
 */
async function pageOf(event: LoginEvent, facts: TrackFacts, runtime: CliRuntime): Promise<LoginPage | undefined> {
  if (event.kind !== 'auth-failed' || facts.team === undefined) {
    return undefined;
  }
  return loginPageOf(runtime, facts.team, facts.session, event.at).catch(() => undefined);
}

/**
 * Follows the login through turn ends (src/restore/login.ts); each change with a note goes to the restore log. The
 * failure that claims an expiry's page posts it to the owner outside the marker's lock, a slow chat holding no other
 * tab, and gives the claim back when the post fails, so the next failure pages.
 */
async function trackLogin(event: TrackEvent, facts: TrackFacts, lookup: TeamLookup, runtime: CliRuntime, kitHome: string): Promise<void> {
  const loginEvent = loginEventOf(event, facts);
  if (loginEvent === undefined) {
    return;
  }
  const page = loginEvent.kind === 'auth-failed' ? await pageOf(loginEvent, await namedFacts(facts, lookup), runtime) : undefined;
  const path = loginMarkerPath(kitHome);
  const store = new LoginStore(runtime.files, path, fileLockOf(runtime, `${path}.lock`, LOGIN_LOCK));
  const { change, pageClaimed } = await store.apply(loginEvent, { claimPage: page !== undefined });
  const log = restoreLogPath(kitHome);
  if (change.kind === 'write' && change.note !== undefined) {
    const line = loginLogLine(change.note, tabLabelOf(await namedFacts(facts, lookup)), change.marker);
    await runtime.files.append(log, `${new Date(facts.at).toISOString()} ${line}\n`);
  }
  if (!pageClaimed || page === undefined) {
    return;
  }
  const problem = await sendLoginPage(page, runtime);
  await runtime.files.append(log, `${new Date(runtime.clock.now()).toISOString()} ${loginPageLogLine(page, problem)}\n`);
  if (problem !== undefined) {
    await store.releasePage(loginEvent.at);
  } else if (facts.team !== undefined) {
    // Beside the webhook page, once per claimed expiry (#2806); a released claim pages both again.
    // Loaded here, as this hook runs at every tool end and pages at almost none.
    const { raiseChatPage } = await import('../chat-raise.ts');
    await raiseChatPage(runtime, facts.team, { source: hostIdOf(runtime), failure: 'login-expired' });
  }
}

/** The reply an event shows the login works by: a good turn end, or a tool end of the tab's own turn; undefined for any other. */
function dayProbeReplyOf(event: TrackEvent, facts: TrackFacts): DayProbeReply | undefined {
  if (event.kind === 'ready') {
    return { kind: 'answered', tab: facts.hostSession, at: facts.at };
  }
  return event.kind === 'tool' && event.mainThread ? { kind: 'tool', tab: facts.hostSession, at: facts.at } : undefined;
}

/** Releases the day-start probe (src/restore/day-probe.ts) at a reply that shows the login works, and logs it. */
async function trackDayProbe(event: TrackEvent, facts: TrackFacts, lookup: TeamLookup, runtime: CliRuntime, kitHome: string): Promise<void> {
  const reply = dayProbeReplyOf(event, facts);
  if (reply === undefined) {
    return;
  }
  const path = dayProbePath(kitHome);
  const released = await new DayProbeStore(runtime.files, path, fileLockOf(runtime, `${path}.lock`, LOGIN_LOCK)).release(reply);
  if (released !== undefined) {
    const label = tabLabelOf(await namedFacts(facts, lookup));
    await runtime.files.append(restoreLogPath(kitHome), `${new Date(facts.at).toISOString()} ${dayProbeReleaseLine(label, reply, released)}\n`);
  }
}

/**
 * Whether a session start of `team` puts teamrig on the user's PATH [cliOnPath.enabled]: always for a session of no
 * team; for a team's, unless its config turns it off or cannot be read, so a broken config writes nothing a user
 * may have turned off.
 */
async function putsCliOnPath(runtime: CliRuntime, team: string | undefined): Promise<boolean> {
  if (team === undefined) {
    return true;
  }
  const { load } = await openKit(runtime, team);
  return load.status === 'loaded' && load.config.cliOnPath.enabled;
}

/** `userPath`, keeping in `added` each folder its `add` put on the PATH. */
function addRecorded(userPath: UserPath, added: string[]): UserPath {
  return {
    where: userPath.where,
    holds: (folder) => userPath.holds(folder),
    add: async (folder) => {
      await userPath.add(folder);
      added.push(folder);
    },
    names: (folder) => userPath.names(folder),
    remove: (folder) => userPath.remove(folder),
  };
}

/**
 * At a session start, brings what a restore install and the status line install left on the machine up to date with
 * this plugin version (src/restore/launcher-refresh.ts): the logon entry and the shortcuts are run by this hook's Node,
 * the stable program the host starts its hooks with. Returns the note saying this start put teamrig on the user's
 * PATH, only on the start that did: a later one finds the folder there and adds nothing. A start in a kit home other
 * than the default one writes that home's shims and leaves the PATH alone (`isDefaultKitHome`).
 */
async function trackLaunchers(
  event: TrackEvent,
  facts: TrackFacts,
  kit: Promise<KitVersionTracked | undefined>,
  runtime: CliRuntime,
  kitHome: string,
): Promise<string | undefined> {
  if (event.kind !== 'start') {
    return undefined;
  }
  const { files, restore, platform } = runtime;
  const added: string[] = [];
  const userPath = addRecorded(restore.userPath, added);
  // The PATH must never name a folder whose `teamrig.mjs` is missing. Only the kit install writes it, under its lock
  // (`trackKitVersion`), so the PATH part waits for this start's install; with no launcher yet (another start holds
  // the install lock, or no intact version is current) it fails the refresh, which writes no record, so the next
  // session start tries again.
  const cliOnPath = (await putsCliOnPath(runtime, facts.team))
    ? [
        async () => {
          await kit;
          const launcher = cliLauncherPath(kitHome);
          if ((await files.read(launcher)) === undefined) {
            throw new Error(`the kit launcher ${launcher} is not written yet, so ${cliLauncherFolder(kitHome)} stays off the PATH`);
          }
          const shims = { files, kitHome, platform, markExecutable: restore.markExecutable };
          return isDefaultKitHome(kitHome, runtime.userHome, platform) ? cliOnPathSteps({ ...shims, userPath }) : cliShimSteps(shims);
        },
      ]
    : [];
  await refreshLaunchers({
    machine: { files, kitHome, node: runtime.self.node, userHome: runtime.userHome, logon: restore.logon, shortcuts: restore.shortcuts },
    others: [
      { path: launcherPath(kitHome), text: LAUNCHER_SCRIPT },
      { path: inboxAddLauncherPath(kitHome), text: INBOX_ADD_LAUNCHER_SCRIPT, create: true },
    ],
    parts: cliOnPath,
    lock: fileLockOf(runtime, `${launcherRecordPath(kitHome)}.lock`, LAUNCHER_REFRESH_LOCK),
    version: KIT_VERSION,
    now: runtime.clock.now(),
  });
  const folder = added[0];
  return folder === undefined ? undefined : cliOnPathNote(folder, userPath.where);
}

/**
 * At a session start, keeps the running client in the kit home's `versions/` and current, and the kit launcher the
 * current version's (`trackKitSelfInstall`): settled, it logs as the install would; a copy goes to a hidden
 * `teamrig kit self-install`. Returns the note of a pinned install, which names the pin at every start.
 */
async function trackKitVersion(event: TrackEvent, runtime: CliRuntime, kitHome: string): Promise<KitVersionTracked | undefined> {
  return event.kind !== 'start' ? undefined : trackKitSelfInstall(runtime, kitHome);
}

/**
 * After a start, a prompt or a turn's end, starts the sweep of what an older version left running
 * (`startOldKitSweep`): at once once the start's install made this version current, else at most every 10 minutes,
 * so a tab an old pane still runs in is swept within that.
 */
async function trackOldKitSweep(event: TrackEvent, kit: Promise<KitVersionTracked | undefined>, runtime: CliRuntime, kitHome: string): Promise<boolean> {
  if (event.kind !== 'start' && event.kind !== 'working' && event.kind !== 'ready') {
    return false;
  }
  return startOldKitSweep(runtime, kitHome, (await kit)?.installed === true);
}

/** The channel the start's team suggests [autoUpdate.suggestedChannel]; none for a tab of no team or a config that cannot be read. */
async function suggestionOf(runtime: CliRuntime, team: string | undefined): Promise<KitAutoUpdateSuggestion | undefined> {
  if (team === undefined) {
    return undefined;
  }
  const { load } = await openKit(runtime, team);
  const channel = load.status === 'loaded' ? load.config.autoUpdate.suggestedChannel : undefined;
  return channel === undefined ? undefined : { team, channel };
}

/**
 * At a start, once its own install is done, tells of a release installed by itself and starts the next check when
 * the person turned `kit auto-update` on, else shows once the channel its team suggests (`trackKitAutoInstall`);
 * other events do nothing.
 */
async function trackAutoInstall(
  event: TrackEvent,
  facts: TrackFacts,
  lookup: TeamLookup,
  kit: Promise<KitVersionTracked | undefined>,
  runtime: CliRuntime,
  kitHome: string,
): Promise<string | undefined> {
  if (event.kind !== 'start') {
    return undefined;
  }
  await kit;
  return trackKitAutoInstall(runtime, kitHome, async () => suggestionOf(runtime, (await namedFacts(facts, lookup)).team).catch(() => undefined));
}

/** The start's notes joined one per line; undefined when it has none. */
function joinedNotes(notes: readonly (string | undefined)[]): string | undefined {
  const present = notes.filter((note): note is string => note !== undefined);
  return present.length === 0 ? undefined : present.join('\n');
}

/**
 * Keeps the session's cut-off note at a failed turn, and at the first good end after one, which `before` (its restore
 * entry before the event) marks `cutOff`. What writes the note is loaded only then: a tool's end and an ordinary turn
 * end come through here too, and must not pay for it.
 */
async function trackCutOffNote(event: TrackEvent, facts: TrackFacts, before: Promise<RestoreEntry | undefined>, scopeOf: ScopeLookup, runtime: CliRuntime): Promise<void> {
  if (event.kind !== 'error' && event.kind !== 'ready') {
    return;
  }
  const entry = await before;
  if (event.kind === 'error' || entry?.cutOff === true) {
    const { trackCutOff } = await import('../cut-off.ts');
    await trackCutOff(event, facts, entry, scopeOf, runtime);
  }
}

/**
 * Records what the hook event `hook` reports in its session's restore entry, at a turn's end in the login marker and, for
 * a turn that failed or the first good one after it, in the session's cut-off note (`trackCutOffNote`), at
 * a reply in the day-start probe, and at a session start refreshes the launchers and installs the running client into
 * the kit home; an event of no session, or one it skips, writes nothing. A marker, note, probe, refresh or install that
 * cannot be written (its lock busy) never keeps the entry from its update; an entry that cannot be written fails the
 * call once they are done. Returns the notes of a start that put teamrig on the user's PATH (`trackLaunchers`), found
 * the install pinned (`trackKitVersion`) or follows a release installed by itself (`trackAutoInstall`), else undefined.
 */
export async function trackRestore(hook: HookEvent, runtime: CliRuntime): Promise<string | undefined> {
  const hostSession = hook.session;
  const reported = trackEventOf(hook);
  if (hostSession === undefined || reported === undefined) {
    return undefined;
  }
  const told = identityOf(runtime);
  const host = hostIdOf(runtime);
  // A resume of a host session no entry holds runs in modes this environment cannot tell (T6500): none is recorded.
  const { modes } = hostStartModesOf(runtime, reported.kind === 'start' ? hook.start : undefined, undefined);
  const facts: TrackFacts = {
    hostSession,
    at: runtime.clock.now(),
    // The folder the session started in, which stays put through a `cd` or a worktree: the one to resume from.
    projectDir: told.projectDir ?? present(hook.cwd),
    transcriptPath: present(hook.transcript),
    entrypoint: told.startedAs,
    sessionKind: told.sessionKind,
    // The hook's parent where the host starts hooks itself; behind a shell, found at a start only, as finding it lists
    // the machine's processes: an event naming none keeps the entry's pid.
    pid: reported.kind === 'start' ? await hookSession(runtime) : hookParentSession(runtime),
    team: envId(runtime, ENV.team),
    session: envId(runtime, ENV.session),
    // So a restore reopens it in the host it ran in; the default host is left out, as in the session's record.
    ...(host === DEFAULT_HOST ? {} : { host }),
    // So a restore resumes it in the modes it ran in (T6048), whatever the restoring command's environment.
    ...(modes === undefined ? {} : { modes }),
    modesOnResume: hostModesOnResume(runtime),
  };
  const scopeOf = scopeLookupOf(runtime, hook);
  const lookup = teamLookupOf(scopeOf);
  const kitHome = resolveKitHome(runtime.env, runtime.userHome);
  const event = await promptEvent(hook.prompt, await codedEvent(reported, facts, runtime), facts, runtime, kitHome);
  const login = trackLogin(event, facts, lookup, runtime, kitHome).catch(() => undefined);
  const dayProbe = trackDayProbe(event, facts, lookup, runtime, kitHome).catch(() => undefined);
  const promptMark = trackPromptMark(event, facts, runtime, kitHome).catch(() => undefined);
  const kit = trackKitVersion(event, runtime, kitHome).catch(() => undefined);
  const launchers = trackLaunchers(event, facts, kit, runtime, kitHome).catch(() => undefined);
  const sweep = trackOldKitSweep(event, kit, runtime, kitHome).catch(() => false);
  const autoInstall = trackAutoInstall(event, facts, lookup, kit, runtime, kitHome).catch(() => undefined);
  const registry = new RestoreRegistry(runtime.files, restoreSessionsDir(kitHome));
  const before = registry.read(hostSession);
  const cutOff = trackCutOffNote(event, facts, before, scopeOf, runtime).catch(() => undefined);
  try {
    await trackEntry(event, facts, registry, before, lookup, runtime, kitHome);
  } finally {
    await Promise.all([login, dayProbe, promptMark, launchers, kit, sweep, autoInstall, cutOff]);
  }
  return joinedNotes([await launchers, (await kit)?.note, await autoInstall]);
}

/**
 * SessionStart, UserPromptSubmit, Stop, StopFailure and SessionEnd: records the session in the restore
 * registry (`<kit home>/restore/sessions`), in a team or not, so the restore after a reboot knows which tabs
 * it closed and what each was doing (a tool's end comes through `hook tool-end`). A prompt also stamps who submitted
 * it, teamrig by the mark it set (`<kit home>/restore/prompts`, taken here, the tab's removed at its session's end) or
 * the owner, for `meeting end` (#921). At a turn's end it also follows the login (`<kit home>/restore/login.json`):
 * which tabs a turn that ended on Login expired left stuck, and when a good turn showed the login works again; the first failure of an expiry pages the owner through the webhook the
 * team's `alerts.pageWebhookFile` or `alerts.pageWebhookEnv` names. A good turn end also releases the day-start probe
 * (`<kit home>/restore/day-probe.json`), as does the probe tab's tool end. A turn that failed on a transient API error
 * after the wake check's last retry logs `api-error: gave up on <tab>` to the restore log. The first session start of a
 * newer plugin version rewrites the launchers, logon entry and shortcuts an install left that are out of date, and
 * logs each change as `launchers: <old> -> <new>: <change>` (src/restore/launcher-refresh.ts). A session start also
 * copies the running plugin into `<kit home>/versions/<v>` and names it current unless `teamrig kit use` pinned another,
 * logging `kit: ...` (src/kit/kit-self-install.ts). It prints nothing but the note of the start that put teamrig on the
 * user's PATH or found the install pinned, to the person and the model, and on any error it exits 0
 * having written nothing: a tracker must never hold up a turn.
 */
export async function restoreTrack(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const { event } = await readHookInput(runtime);
  if (event !== undefined) {
    const note = await trackRestore(event, runtime).catch(() => undefined);
    if (note !== undefined) {
      // Only a start returns a note (`trackLaunchers`, `trackKitVersion`).
      writeReply(runtime, 'session-start', { context: note, notice: note });
    }
  }
  return EXIT.ok;
}
