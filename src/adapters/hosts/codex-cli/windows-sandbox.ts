import { win32 } from 'node:path';
import type { HostDeps, SandboxSetup, StartSandbox } from '../../../plugin-api/index.ts';
import { CODEX_CONFIG_FILE, codexHomeOf } from './codex-home.ts';
import { rootString } from './config-toml.ts';

/** The key that picks Codex's sandbox on Windows, in its `[windows]` table. */
const WINDOWS_SANDBOX_KEY = 'windows.sandbox';

/** The root key that picks a profile, whose own tables Codex loads over the root ones. */
const PROFILE_KEY = 'profile';

/** The values of `[windows] sandbox` that make Codex run workspace-write as asked (Codex CLI 0.172). */
const WINDOWS_SANDBOXES: ReadonlySet<string> = new Set(['unelevated', 'elevated']);

/**
 * The Windows sandbox a Codex `config.toml`'s `text` picks: the chosen profile's `[profiles.<name>.windows] sandbox`
 * where the root `profile` names one that sets it, as Codex loads a profile's tables over the root ones, else the root
 * `[windows] sandbox`; undefined when neither sets it to a plain string.
 */
export function codexWindowsSandboxOf(text: string): string | undefined {
  const profile = rootString(text, PROFILE_KEY);
  const profiled = profile === undefined ? undefined : rootString(text, `profiles.${profile}.${WINDOWS_SANDBOX_KEY}`);
  return profiled ?? rootString(text, WINDOWS_SANDBOX_KEY);
}

/**
 * What a Codex start under `sandbox` needs in the person's `config.toml`, its text being `text`: workspace-write needs a
 * Windows sandbox picked, as Codex CLI 0.172 on Windows otherwise runs `--sandbox workspace-write` as read-only and
 * exits 1 on the start's `--add-dir` ("effective permissions do not allow additional writable roots", T7676). Read-only
 * and full access need none. `unelevated` is the one to name: `elevated` first needs Codex's own setup as an
 * administrator.
 */
export function codexWindowsSandboxMissing(text: string | undefined, sandbox: StartSandbox): string | undefined {
  if (sandbox !== 'workspace-write') return undefined;
  const picked = text === undefined ? undefined : codexWindowsSandboxOf(text);
  if (picked !== undefined && WINDOWS_SANDBOXES.has(picked)) return undefined;
  return 'Codex CLI on Windows runs workspace-write as read-only unless its config picks a Windows sandbox; add a [windows] table with sandbox = "unelevated" (or "elevated", once Codex has set that one up as an administrator)';
}

/**
 * The person's own Codex `config.toml` (in `CODEX_HOME`, else `~/.codex`) as the place a workspace-write start on
 * Windows needs its sandbox picked. teamrig only reads it: which sandbox runs every Codex session of the person's is
 * their choice. Other systems run workspace-write as asked, so the launcher names no setup there.
 */
export function codexWindowsSandbox(env: HostDeps['env']): SandboxSetup {
  const home = codexHomeOf(env, 'win32');
  return {
    ownFile: (userHome) => win32.join(home(userHome), CODEX_CONFIG_FILE),
    missing: codexWindowsSandboxMissing,
  };
}
