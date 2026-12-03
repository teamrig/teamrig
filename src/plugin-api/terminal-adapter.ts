import { isRecord, isStringArray } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import type { TerminalProcesses } from '../open/processes.ts';
import { adapterEntry, declarationProblems, type AdapterDeclaration } from './declaration.ts';
import type { TerminalPort } from './terminal.ts';

/** How a terminal shows a pane beside the run's own: a split of that very pane, a tab of its window, or neither. */
export const BESIDE_KINDS = ['split', 'tab', 'none'] as const;
export type Beside = (typeof BESIDE_KINDS)[number];

/** The platforms node names, which a terminal declares where it runs by. */
export const PLATFORMS = ['aix', 'android', 'cygwin', 'darwin', 'freebsd', 'haiku', 'linux', 'netbsd', 'openbsd', 'sunos', 'win32'] as const satisfies readonly NodeJS.Platform[];

/** Every platform but Windows and macOS: those whose own terminal is one of the Unix desktop terminals. */
export const UNIX_DESKTOPS: readonly NodeJS.Platform[] = PLATFORMS.filter((platform) => platform !== 'win32' && platform !== 'darwin');

/**
 * Where a terminal stands among the others, declared so core picks one and names it without knowing any by name: the
 * words a person reads for a pane it opens, how a run finds it works inside it, where `auto` tries it, and how it
 * shows a pane beside the run's own.
 */
export interface TerminalPlace {
  /** A pane it opens as a person reads it, after "a new": `Windows Terminal tab`. */
  readonly label: string;
  /** The environment variable it sets in its panes, by which a run finds it works inside it; none when it sets none. */
  readonly inside?: string;
  /** The platforms teamrig drives it on; every one when left out. `auto` tries it first there when a run is inside it. */
  readonly platforms?: readonly NodeJS.Platform[];
  /** The platforms whose own terminal it is: `auto` tries it there, after any terminal the run is inside, in table order. */
  readonly defaultOn: readonly NodeJS.Platform[];
  /** How it shows a pane beside the run's own when the run is inside it; a split wins over a tab when a run is inside both. */
  readonly beside: Beside;
  /**
   * On Windows, the class of its top-level windows, each listing its panes as UI Automation tab items named by their
   * titles: the meeting spotlight finds the window holding a pane by it (plugin API 1.2.0). Without one, no spotlight
   * frames its panes.
   */
  readonly windowClass?: string;
}

/** What the adapter of a terminal says of itself. */
export interface TerminalDeclaration extends AdapterDeclaration<'terminal'> {
  /**
   * Where it stands among the others (plugin API 1.1.0). Without one `auto` never tries it, no run counts as inside
   * it, and a pane it opens reads as its name: it opens only when a person names it in `open.terminal`.
   */
  readonly place?: TerminalPlace;
}

/** What the loader hands a terminal adapter to build its port from: nothing else of teamrig reaches it. */
export interface TerminalDeps {
  readonly env: Env;
  readonly platform: NodeJS.Platform;
  /** The launchers it starts and the programs it runs, each with no shell in between. */
  readonly processes: TerminalProcesses;
  /** The folder a program it runs starts in, where the request names no pane's own: teamrig's working folder. */
  readonly cwd: string;
}

/** What a terminal adapter builds: its one port, absent while the adapter only declares what its terminal can do. */
export interface TerminalPorts {
  readonly terminal?: TerminalPort;
}

/** The adapter of one terminal: its declaration, and the port it builds once the loader has accepted it. */
export interface TerminalAdapter {
  readonly declaration: TerminalDeclaration;
  readonly create: (deps: TerminalDeps) => TerminalPorts;
}

/** The default export of a terminal adapter's entry. */
export function defineTerminal(adapter: TerminalAdapter): TerminalAdapter {
  return adapter;
}

/** A name every shell teamrig reads takes for an environment variable. */
const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isPlatforms(value: unknown): value is readonly NodeJS.Platform[] {
  return isStringArray(value) && new Set(value).size === value.length && value.every((name) => PLATFORMS.some((platform) => platform === name));
}

function isBeside(value: unknown): value is Beside {
  return BESIDE_KINDS.some((kind) => kind === value);
}

/** The longest window class name Windows registers, in characters. */
const MAX_WINDOW_CLASS = 256;

/** Whether `value` may be a place's window class: left out, or a class name Windows could register. */
function isWindowClass(value: unknown): boolean {
  return value === undefined || (typeof value === 'string' && value.trim() !== '' && value.length <= MAX_WINDOW_CLASS && !/[\r\n]/.test(value));
}

/** What is wrong with the place a terminal declares; a declaration that is no object is told so elsewhere. */
function placeProblems(value: unknown): readonly string[] {
  if (!isRecord(value)) {
    return [];
  }
  const place = value['place'];
  if (place === undefined) {
    return [];
  }
  if (!isRecord(place)) {
    return ['its place must say its label, defaultOn and beside'];
  }
  const label = place['label'];
  const inside = place['inside'];
  const platforms = place['platforms'];
  const defaultOn = place['defaultOn'];
  const runsEverywhere = platforms === undefined;
  return [
    ...(typeof label === 'string' && label.trim() !== '' && !label.includes('\n') ? [] : ['its place.label must be one line a person reads']),
    ...(inside === undefined || (typeof inside === 'string' && VARIABLE_NAME.test(inside)) ? [] : ['its place.inside must be the name of an environment variable']),
    ...(runsEverywhere || isPlatforms(platforms) ? [] : [`its place.platforms must name platforms of ${PLATFORMS.join(', ')}, each once`]),
    ...(isPlatforms(defaultOn) ? [] : [`its place.defaultOn must name platforms of ${PLATFORMS.join(', ')}, each once, an empty list when it is no platform's own`]),
    ...(isPlatforms(defaultOn) && isPlatforms(platforms) && !defaultOn.every((platform) => platforms.includes(platform)) ? ['its place.defaultOn must name only platforms of its place.platforms'] : []),
    ...(isBeside(place['beside']) ? [] : [`its place.beside must be one of ${BESIDE_KINDS.join(', ')}`]),
    ...(isWindowClass(place['windowClass']) ? [] : [`its place.windowClass must be a Windows window class name of 1 to ${MAX_WINDOW_CLASS} characters on one line`]),
  ];
}

export function terminalDeclarationProblems(value: unknown): readonly string[] {
  return [...declarationProblems('terminal', value), ...placeProblems(value)];
}

export function isTerminalDeclaration(value: unknown): value is TerminalDeclaration {
  return terminalDeclarationProblems(value).length === 0;
}

/** What stops `value` from being a terminal adapter's entry; empty when it is one. */
export function terminalAdapterProblems(value: unknown): readonly string[] {
  const entry = adapterEntry(value, 'create');
  return entry === undefined ? ['its entry is not made by defineTerminal: it needs a declaration and a create function'] : terminalDeclarationProblems(entry.declaration);
}

export function isTerminalAdapter(value: unknown): value is TerminalAdapter {
  return terminalAdapterProblems(value).length === 0;
}
