/** The adapters of one side: each id beside its folder, a module specifier relative to this folder. */
export type AdapterTable = Readonly<Record<string, string>>;

/**
 * The adapters teamrig ships with. This folder is the one place that names them: the rest of teamrig reaches a
 * tool through the ports the loader hands it, so a new adapter is a folder, a row here and its files' rows in its side's
 * `modules.ts`. The path is built from the id, so a host's word is written once in the list.
 */
export const HOST_ADAPTERS: AdapterTable = Object.fromEntries(
  ['claude-code', 'codex-cli', 'antigravity-cli', 'opencode'].map((id) => [id, `../adapters/hosts/${id}`]),
);

/** The host teamrig asks its host ports of, until a team's config names another. */
export const DEFAULT_HOST = 'claude-code';

export const CONNECTOR_ADAPTERS: AdapterTable = {
  github: '../adapters/connectors/github',
  jira: '../adapters/connectors/jira',
  local: '../adapters/connectors/local',
};

export const TERMINAL_ADAPTERS = {
  tmux: '../adapters/terminals/tmux',
  'windows-terminal': '../adapters/terminals/windows-terminal',
  'windows-console': '../adapters/terminals/windows-console',
  'macos-terminal': '../adapters/terminals/macos-terminal',
  iterm2: '../adapters/terminals/iterm2',
  'gnome-terminal': '../adapters/terminals/gnome-terminal',
  konsole: '../adapters/terminals/konsole',
  'x-terminal-emulator': '../adapters/terminals/x-terminal-emulator',
  headless: '../adapters/terminals/headless',
} as const satisfies AdapterTable;

/** A terminal teamrig ships an adapter for, by the id of its row. */
export type TerminalId = keyof typeof TERMINAL_ADAPTERS;

export function isTerminalId(value: unknown): value is TerminalId {
  return typeof value === 'string' && Object.hasOwn(TERMINAL_ADAPTERS, value);
}

/** The terminal ids in table order: the order `open.terminal` lists them in, and `auto` breaks ties by (T6335). */
export const TERMINAL_IDS: readonly TerminalId[] = Object.keys(TERMINAL_ADAPTERS).filter(isTerminalId);
