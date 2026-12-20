import { randomBytes } from 'node:crypto';
import { isTerminalId } from '../composition/adapters.ts';
import { terminalPortOf } from '../composition/terminal-ports.ts';
import { readTerminalDeclarations, type ModuleImporter } from '../composition/loader.ts';
import type { TerminalChoice } from '../config/types.ts';
import { launchEnvOf, type HostVariables } from '../core/child-env.ts';
import type { Env } from '../core/home.ts';
import type { TerminalDeclaration } from '../plugin-api/index.ts';
import type { Processes } from './processes.ts';
import { keepShellArgv } from './tab-shell.ts';
import { autoOrder, besideTerminal, insideVariables, paneLabel, windowClassAmong } from './terminal-places.ts';
import type { TabRequest, Terminal } from './terminals.ts';

/**
 * A tab opened in `terminal`, with the terminal's own id of it and the words a person reads for it (`paneLabel`), and
 * `focusLost` when the terminal could not hand the focus back after an open that kept it; or none, with why each
 * terminal tried could not open it.
 */
export type OpenOutcome =
  | { readonly kind: 'opened'; readonly terminal: Terminal; readonly label: string; readonly pane: string; readonly focusLost?: true }
  | { readonly kind: 'none'; readonly reasons: readonly string[] };

/** A split of the run's own window opened in `terminal`, or none, with why. */
export type SplitOutcome = { readonly kind: 'opened'; readonly terminal: Terminal } | { readonly kind: 'none'; readonly reasons: readonly string[] };

/**
 * The built-in terminals' declarations, in table order: their files alone, read with teamrig's own importer, as they
 * ship with it. One that does not load places nothing; its adapter's own load says why when it is asked to open.
 */
async function placedTerminals(): Promise<readonly TerminalDeclaration[]> {
  const loads = await readTerminalDeclarations();
  return loads.flatMap((load) => (load.kind === 'loaded' ? [load.value] : []));
}

/** The terminal a run works in that shows a pane beside the run's own, and whether it splits its pane or opens a tab in its window. */
export interface Beside {
  readonly terminal: Terminal;
  readonly beside: 'split' | 'tab';
}

/** The variables a terminal sets in its panes that tells a run it works inside it: a hook run elsewhere carries them (T7567). */
export async function terminalInsideVariables(): Promise<readonly string[]> {
  return insideVariables(await placedTerminals());
}

/** The terminal this run works in that shows a pane beside it, as the terminals declare it (`besideTerminal`); undefined when none does. */
export async function besideOf(env: Env): Promise<Beside | undefined> {
  const found = besideTerminal(await placedTerminals(), env);
  return found === undefined || !isTerminalId(found.id) ? undefined : { terminal: found.id, beside: found.beside };
}

/**
 * An opened tab in words for a log: `windows-terminal opened it`, and that the focus did not come back when the port
 * says so, so the log counts how often the hand-back fails (T6723).
 */
export function openedWords(outcome: Extract<OpenOutcome, { kind: 'opened' }>): string {
  return `${outcome.terminal} opened it${focusLostNote(outcome.focusLost)}`;
}

/** What a line about an opened tab adds when the terminal lost the focus to it, one wording for every log to count by (T6723). */
export const FOCUS_LOST_NOTE = '; the focus did not come back to the window the person worked in';

/** `FOCUS_LOST_NOTE` when the focus was lost, else nothing. */
export function focusLostNote(focusLost: true | undefined): string {
  return focusLost === true ? FOCUS_LOST_NOTE : '';
}

export interface OpenTabDeps {
  readonly processes: Processes;
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  /** The folder a program a terminal runs starts in, where the request names no tab's own. */
  readonly cwd: string;
  /** Loads the terminal adapters; the real import unless a spec serves its own. */
  readonly importer?: ModuleImporter;
}

/**
 * What opens a tab or a split: `hostVariables`, those of a host the new tab must not inherit of `env` (`launchEnvOf`),
 * so a tab a session's tool opens is neither taken for that session nor drawn without color (T7479), in every terminal.
 */
export interface TabOpenerDeps extends OpenTabDeps {
  readonly hostVariables: HostVariables;
}

/** The terminals a choice tries, in order: the one chosen, those `auto` finds by their declarations (`autoOrder`), or none for `print`. */
export async function candidatesOf(choice: TerminalChoice, deps: Pick<OpenTabDeps, 'env' | 'platform'>): Promise<readonly Terminal[]> {
  switch (choice) {
    case 'auto':
      return autoOrder(await placedTerminals(), deps.env, deps.platform).filter(isTerminalId);
    case 'print':
      return [];
    default:
      return [choice];
  }
}

/**
 * The class of the windows of the first terminal `choice` tries whose declaration names one (`windowClassAmong`), so a
 * tool can find that terminal's window; undefined when none it tries does.
 */
export async function windowClassOf(choice: TerminalChoice, deps: Pick<OpenTabDeps, 'env' | 'platform'>): Promise<string | undefined> {
  return windowClassAmong(await placedTerminals(), await candidatesOf(choice, deps));
}

/** The token a new pane's wakes must carry: 32 random bytes, so no other pane's token and no guess allows a wake of it. */
export function mintWakeToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Opens the tab in the chosen terminal, or the first `auto` finds that opens it; `print` tries none. */
export async function openTab(deps: TabOpenerDeps, choice: TerminalChoice, tab: TabRequest): Promise<OpenOutcome> {
  const reasons: string[] = [];
  const terminalDeps = { env: launchEnvOf(deps.env, deps.hostVariables), platform: deps.platform, processes: deps.processes, cwd: deps.cwd };
  // The tables of profiles and shells stay here: only the rows of the terminal that opens the tab go to its port.
  const { profiles, shells, ...pane } = tab;
  for (const terminal of await candidatesOf(choice, deps)) {
    const reach = await terminalPortOf(terminal, terminalDeps, deps.importer);
    if (reach.kind === 'refused') {
      reasons.push(`${terminal}: ${reach.why}`);
      continue;
    }
    const profile = profiles?.[terminal];
    const shell = shells?.[terminal];
    const argv = shell === undefined ? pane.argv : keepShellArgv(shell, pane.argv);
    const answer = await reach.port.open({ ...pane, argv, ...(profile === undefined ? {} : { profile }), identity: {}, wakeToken: mintWakeToken() });
    switch (answer.kind) {
      case 'opened':
        return { kind: 'opened', terminal, label: paneLabel(reach.declaration), pane: answer.pane, ...(answer.focusLost === true ? { focusLost: true } : {}) };
      case 'unserved':
        reasons.push(`${terminal} opens no tab`);
        break;
      case 'failed':
        reasons.push(`${terminal}: ${answer.why}`);
        break;
    }
  }
  return { kind: 'none', reasons: reasons.length === 0 ? ['the terminal setting is print'] : reasons };
}

/** Why no split opened when the run works in no terminal that splits its own pane. */
export const NO_SPLIT = 'this run works in no terminal that splits its own pane';

/**
 * Splits the pane this run works in and runs the tab's command in the new pane (T5105, T5236): only a terminal the run
 * works in whose declaration splits the run's own pane (`besideOf`), whatever `open.terminal` says. The terminal's port
 * serves the split; how it keeps the focus is the port's own.
 */
export async function openSplit(deps: TabOpenerDeps, tab: TabRequest): Promise<SplitOutcome> {
  const beside = await besideOf(deps.env);
  if (beside?.beside !== 'split') {
    return { kind: 'none', reasons: [NO_SPLIT] };
  }
  const { terminal } = beside;
  const reach = await terminalPortOf(terminal, { env: launchEnvOf(deps.env, deps.hostVariables), platform: deps.platform, processes: deps.processes, cwd: deps.cwd }, deps.importer);
  if (reach.kind === 'refused') {
    return { kind: 'none', reasons: [`${terminal}: ${reach.why}`] };
  }
  const { title, folder, argv, focus } = tab;
  const answer = await reach.port.split({ title, folder, argv, focus, identity: {}, wakeToken: mintWakeToken() });
  switch (answer.kind) {
    case 'split':
      return { kind: 'opened', terminal };
    case 'unserved':
      return { kind: 'none', reasons: [`${terminal} splits no pane`] };
    case 'failed':
      return { kind: 'none', reasons: [`${terminal}: ${answer.why}`] };
  }
}
