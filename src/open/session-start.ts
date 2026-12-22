import { isAbsolute, relative, sep } from 'node:path';
import { isDefaultModel } from '../config/launch.ts';
import type { ConfigIssue } from '../config/reader.ts';
import type { LaunchConfig, LaunchRestriction } from '../config/types.ts';
import type { TeamPaths } from '../core/home.ts';
import type { ConfigEffort, ConfigPins, PinnedStart, ProjectLoosening, SandboxSetup, SessionStart, StartRestrictions } from '../ports/host/index.ts';

/**
 * What a launch asks of the host's session launcher: the session's settings and restriction with what this start adds
 * to them. The `default` model is teamrig's own config word for "the host's", which no host knows, so it names no
 * model here and the host keeps its own; the launcher spells every flag. It passes every pin: only `withConfigPins`
 * leaves them to the person's config.
 */
export function sessionStartOf(
  settings: LaunchConfig,
  restriction: LaunchRestriction,
  rest: Omit<SessionStart, 'model' | 'effort' | 'sandbox' | 'approval' | 'network' | 'pinsInConfig'>,
): SessionStart {
  const { model, effort } = settings;
  const { sandbox, approval, network } = restriction;
  return { ...rest, model: isDefaultModel(model) ? undefined : model, effort, sandbox, approval, network, pinsInConfig: false };
}

/**
 * The folders outside its project a team's session edits by itself: the team's task files (`teamrig files`). Never the
 * whole team folder: its config, rules and state writable would let a sandboxed session change its own restriction or
 * its team's rules past the lead's writer (T6077, T5989). Never the handover folder, nor a task folder holding it: it
 * keeps every session's `<id>.md` and `<id>.owner.md`, which a fresh start reads as its own next steps and as owner
 * orders, so one sandboxed session could speak as another or as the owner (security verdict T6381 C1). The task
 * folder is safe to share because its files are data to their readers: a hand step there runs only by its sha256 pin
 * (`teamrig audit` and the run line's hash check), so an edit stops its run; nothing may lean on task files being
 * trustworthy (T6381 N1). The one handover folder granted is `ownHandover`, the session's own (`handover/<id>`), which
 * holds its handover alone: every `.owner.md` stays in the handover folder above it (T6412, T6381 R1). A folder that
 * is not one name directly inside the handover folder is not granted, so a bad id never grants the folder above.
 */
export function teamWriteFoldersOf(paths: Pick<TeamPaths, 'tasks' | 'handover'>, ownHandover: string): readonly string[] {
  return [...(isSameOrInside(paths.handover, paths.tasks) ? [] : [paths.tasks]), ...(isChildOf(ownHandover, paths.handover) ? [ownHandover] : [])];
}

/** Whether `path` is one name directly inside `folder`, never the folder itself or the one above it. */
function isChildOf(path: string, folder: string): boolean {
  const rest = relative(folder, path);
  return rest !== '' && rest !== '.' && rest !== '..' && !isAbsolute(rest) && !rest.includes(sep) && !rest.includes('/');
}

/** Whether `path` is `folder` or lies inside it. */
function isSameOrInside(path: string, folder: string): boolean {
  const rest = relative(folder, path);
  return rest === '' || (!isAbsolute(rest) && rest !== '..' && !rest.startsWith(`..${sep}`));
}

/**
 * The parts of `restriction` a host whose launcher passes `passes` cannot pass, in words (`sandbox read-only`), empty
 * when it passes them all. A start with one left is refused: run on the host's own config, the session could run
 * looser than its team asked (T6012). The network is one only a workspace-write sandbox has, so a network set under
 * any other sandbox, or none, is pinned by nothing and left too (security verdict T6085 F4).
 */
export function unpassedRestriction(restriction: LaunchRestriction, passes: StartRestrictions | undefined): readonly string[] {
  const { sandbox, approval, network } = restriction;
  return [
    ...(sandbox === undefined || passes?.sandboxes.includes(sandbox) === true ? [] : [`sandbox ${sandbox}`]),
    ...(approval === undefined || passes?.approvals.includes(approval) === true ? [] : [`approval ${approval}`]),
    ...(network === undefined ? [] : unpassedNetwork(network, sandbox, passes)),
  ];
}

/** A set network in words when the start cannot pass it: the launcher pins none, or the sandbox is not workspace-write. */
function unpassedNetwork(network: boolean, sandbox: LaunchRestriction['sandbox'], passes: StartRestrictions | undefined): readonly string[] {
  const words = `network ${network ? 'on' : 'off'}`;
  if (passes?.network !== true) return [words];
  return sandbox === 'workspace-write' ? [] : [`${words} without sandbox workspace-write`];
}

/**
 * The first of a config load's issues that sits in `open.restriction`, or in the `open` section it hangs on: a part
 * that fails its check loads on its default, no restriction, so a start must refuse while one is there, never run
 * looser than the team asked for a typo (security verdict T6085 F2). An issue elsewhere in the config leaves it whole.
 */
export function restrictionIssueOf(issues: readonly ConfigIssue[]): ConfigIssue | undefined {
  return issues.find(({ path }) => path === 'open' || path === 'open.restriction' || path.startsWith('open.restriction.'));
}

/** A project config file that loosens a restricted start, and why. */
export interface LooseningFile {
  readonly file: string;
  readonly problem: string;
}

/**
 * The first of the host's project config files for `project` that loosens a start under `restriction` past what the
 * launcher pins, read with `read` (undefined for a file that is not there); undefined when the restriction sets
 * nothing, the host reads no such file, or none loosens it. A session's workspace holds these files, so a session
 * could plant one for the next restricted start there (T6012, security verdict T6079 E4).
 */
export async function looseningFileOf(
  restriction: LaunchRestriction,
  loosening: ProjectLoosening | undefined,
  where: { readonly project: string; readonly userHome: string },
  read: (file: string) => Promise<string | undefined>,
): Promise<LooseningFile | undefined> {
  const { sandbox, approval, network } = restriction;
  return firstLoosening({ sandbox, approval, network, pinsInConfig: false }, loosening, where, read);
}

/** The person's own config file of the host, and what a start's sandbox needs set in it. */
export interface MissingSetup {
  readonly file: string;
  readonly step: string;
}

/**
 * What the person's own config of the host lacks for it to run `restriction`'s sandbox as asked, read with `read`
 * (undefined for a file that is not there); undefined when the restriction sets no sandbox, the host needs no setting,
 * or the file holds it. Run without it, the host would start the session under another sandbox than the team asked
 * (Codex CLI on Windows: read-only, then an exit on the write folders, T7676).
 */
export async function missingSetupOf(
  restriction: LaunchRestriction,
  setup: SandboxSetup | undefined,
  userHome: string,
  read: (file: string) => Promise<string | undefined>,
): Promise<MissingSetup | undefined> {
  const { sandbox } = restriction;
  if (setup === undefined || sandbox === undefined) return undefined;
  const file = setup.ownFile(userHome);
  const step = setup.missing(await read(file), sandbox);
  return step === undefined ? undefined : { file, step };
}

/** The first of the host's project files that loosens a start under `pinned`; undefined when it pins nothing. */
async function firstLoosening(
  pinned: PinnedStart,
  loosening: ProjectLoosening | undefined,
  where: { readonly project: string; readonly userHome: string },
  read: (file: string) => Promise<string | undefined>,
): Promise<LooseningFile | undefined> {
  const { sandbox, approval, network } = pinned;
  if (loosening === undefined || (sandbox === undefined && approval === undefined && network === undefined)) return undefined;
  for (const file of loosening.files(where.project, where.userHome)) {
    const text = await read(file);
    const problem = text === undefined ? undefined : loosening.problem(file, text, pinned);
    if (problem !== undefined) return { file, problem };
  }
  return undefined;
}

/**
 * `start` leaving its sandbox's pins to the person's own config when that config holds each one as the pin sets it
 * and no project file the host may load over it sets one, each read with `read` (undefined for a file that is not
 * there). Otherwise, or for a host that names no such config, `start` as it is, passing every pin: a doubt never
 * refuses the start, it only costs the feature. A host whose start loses one to its pins (Codex CLI's wake, T6195)
 * then keeps it for a person who chose to hold them in their own config; a start never writes it, only `teamrig
 * install` does, under its preview and the person's yes (security verdict T6462 C1, C2; condition T6953 C6).
 */
export async function withConfigPins(
  start: SessionStart,
  configPins: ConfigPins | undefined,
  loosening: ProjectLoosening | undefined,
  where: { readonly project: string; readonly userHome: string },
  read: (file: string) => Promise<string | undefined>,
): Promise<SessionStart> {
  const { sandbox, approval, network } = start;
  if (configPins === undefined || (sandbox === undefined && approval === undefined && network === undefined)) return start;
  const pinned: PinnedStart = { sandbox, approval, network, pinsInConfig: true };
  const own = await read(configPins.ownFile(where.userHome));
  if (own === undefined || !configPins.holds(own, pinned)) return start;
  if ((await firstLoosening(pinned, loosening, where, read)) !== undefined) return start;
  return { ...start, pinsInConfig: true };
}

/**
 * `start` with no effort when the host's config already gives the session the one it sets: the person's own config
 * sets it and no file the host may load over theirs sets another, each read with `read` (undefined for a file that is
 * not there). Otherwise, or for a host that names no such files, `start` as it is. A host whose start loses a feature
 * to a passed effort (Codex CLI's wake, T6195) then keeps it for every session at the person's effort; one at another
 * effort still gets it passed.
 */
export async function withConfigEffort(
  start: SessionStart,
  configEffort: ConfigEffort | undefined,
  where: { readonly project: string; readonly userHome: string },
  read: (file: string) => Promise<string | undefined>,
): Promise<SessionStart> {
  const { effort } = start;
  if (configEffort === undefined || effort === undefined) return start;
  const effortIn = async (file: string): Promise<string | undefined> => {
    const text = await read(file);
    return text === undefined ? undefined : configEffort.effortOf(text);
  };
  if ((await effortIn(configEffort.ownFile(where.userHome))) !== effort) return start;
  for (const file of configEffort.overFiles(where.project, where.userHome)) {
    const over = await effortIn(file);
    if (over !== undefined && over !== effort) return start;
  }
  return { ...start, effort: undefined };
}
