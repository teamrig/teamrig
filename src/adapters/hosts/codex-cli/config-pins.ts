import { posix, win32 } from 'node:path';
import type { ConfigPins, HostDeps, PinnedStart } from '../../../plugin-api/index.ts';
import { CODEX_CONFIG_FILE, codexHomeOf } from './codex-home.ts';
import { tomlEntries, tomlUnreadLines, type TomlEntry } from './config-toml.ts';
import { WORKSPACE_WRITE_TABLE } from './launch-args.ts';

/** The root key that picks a profile, whose own tables Codex loads over the root ones. */
const PROFILE_KEY = 'profile';

/** Quotes that may open a multi-line string, which could hide a line from teamrig's line reader. */
const MULTI_LINE_QUOTES = ['"""', "'''"] as const;

/** A TOML value as written after `=`, with an optional trailing comment. */
function valueIs(written: string, value: RegExp): boolean {
  return new RegExp(`^\\s*(?:${value.source})\\s*(?:#.*)?$`, 'u').test(written);
}

/**
 * Each `[sandbox_workspace_write]` key `launchArgs` pins under workspace-write, and the value the pin gives it for a
 * start whose network is `network`: no write root past the workspace, neither temp folder, the network as the start
 * sets it (see `workspaceWriteArgs`).
 */
function pinnedValues(network: boolean | undefined): ReadonlyMap<string, RegExp> {
  return new Map([
    [`${WORKSPACE_WRITE_TABLE}.writable_roots`, /\[\s*\]/u],
    [`${WORKSPACE_WRITE_TABLE}.network_access`, new RegExp(String(network === true), 'u')],
    [`${WORKSPACE_WRITE_TABLE}.exclude_tmpdir_env_var`, /true/u],
    [`${WORKSPACE_WRITE_TABLE}.exclude_slash_tmp`, /true/u],
  ]);
}

/** Whether `entry` sits in the workspace-write table or is it: its header, one of its keys, or a table under it. */
function inTable(entry: TomlEntry): boolean {
  return entry.path === WORKSPACE_WRITE_TABLE || entry.path.startsWith(`${WORKSPACE_WRITE_TABLE}.`);
}

/**
 * Whether a Codex `config.toml`'s `text` gives a start under `pinned` each `[sandbox_workspace_write]` setting its pins
 * would, read strictly so a doubt keeps the pins (security verdict T6462 C1): a workspace-write start only; no
 * multi-line quotes and no line the reader cannot read; no root `profile`, whose tables would load over the root's; and
 * the table holding exactly the four pinned keys, each once with the pin's value, with no inline table, sub-table or
 * other key in it.
 */
export function codexHoldsPins(text: string, pinned: PinnedStart): boolean {
  if (pinned.sandbox !== 'workspace-write') return false;
  if (MULTI_LINE_QUOTES.some((quote) => text.includes(quote)) || tomlUnreadLines(text).length > 0) return false;
  const entries = tomlEntries(text);
  if (entries.some((entry) => entry.path === PROFILE_KEY && entry.value !== undefined)) return false;
  const wanted = pinnedValues(pinned.network);
  const seen = new Set<string>();
  for (const entry of entries.filter(inTable)) {
    if (entry.value === undefined) {
      if (entry.path !== WORKSPACE_WRITE_TABLE) return false;
      continue;
    }
    const value = wanted.get(entry.path);
    if (value === undefined || seen.has(entry.path) || !valueIs(entry.value, value)) return false;
    seen.add(entry.path);
  }
  return seen.size === wanted.size;
}

/**
 * The person's own Codex `config.toml` (in `CODEX_HOME`, else `~/.codex`) as the place a workspace-write start's pins
 * may already sit: each `-c` a start passes runs the Codex TUI outside the shared server `codex queue` reaches (T6195),
 * so a person who holds the four `[sandbox_workspace_write]` settings there keeps the wake. teamrig reads the file and
 * writes none: the settings change every one of the person's Codex sessions, so holding them is their choice.
 */
export function codexConfigPins(env: HostDeps['env'], platform: HostDeps['platform']): ConfigPins {
  const path = platform === 'win32' ? win32 : posix;
  const home = codexHomeOf(env, platform);
  return {
    ownFile: (userHome) => path.join(home(userHome), CODEX_CONFIG_FILE),
    holds: codexHoldsPins,
  };
}
