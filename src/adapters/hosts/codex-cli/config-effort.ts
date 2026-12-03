import { posix, win32 } from 'node:path';
import type { ConfigEffort, HostDeps } from '../../../plugin-api/index.ts';
import { CODEX_CONFIG_FILE, codexHomeOf } from './codex-home.ts';
import { rootString, tomlEntries } from './config-toml.ts';
import { projectLoosening } from './project-config.ts';

/** The root key Codex takes a session's effort from, the one `launchArgs` passes with `-c` (launch-args.ts). */
const EFFORT_KEY = 'model_reasoning_effort';

/**
 * The effort a Codex config file gives a session started with none: its root `model_reasoning_effort`. A root line
 * that sets it to anything but a plain string reads as its text as written, which equals no effort a start passes, so
 * a file teamrig cannot read never lets a start lean on the person's effort.
 */
export function codexEffortOf(text: string): string | undefined {
  const entry = tomlEntries(text).find((one) => one.path === EFFORT_KEY && one.value !== undefined);
  return entry?.value === undefined ? undefined : (rootString(text, EFFORT_KEY) ?? entry.value.trim());
}

/**
 * The Codex config files that give a session its effort: the person's own `config.toml` in Codex's folder
 * (`CODEX_HOME`, else `~/.codex`), and each project `.codex/config.toml` from the start folder up, which a trusted
 * project loads over it. A start passes `-c model_reasoning_effort`, which makes the Codex TUI run outside the shared
 * server `codex queue` reaches (T6195 slice 4 probe), only when these files give another effort. teamrig reads them and
 * writes none: the person's own config is read by their sessions outside teamrig too.
 */
export function codexConfigEffort(env: HostDeps['env'], platform: HostDeps['platform']): ConfigEffort {
  const path = platform === 'win32' ? win32 : posix;
  const home = codexHomeOf(env, platform);
  const project = projectLoosening(env, platform);
  return {
    ownFile: (userHome) => path.join(home(userHome), CODEX_CONFIG_FILE),
    overFiles: (folder, userHome) => project.files(folder, userHome).filter((file) => path.basename(file) === CODEX_CONFIG_FILE),
    effortOf: codexEffortOf,
  };
}
