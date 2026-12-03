import { dirname } from 'node:path';
import { claimKitAutoInstall, takeKitAutoInstalledNote, takeKitAutoUpdateHint, type KitAutoUpdateSuggestion } from '../../kit/kit-auto-install.ts';
import { readKitAutoUpdate } from '../../kit/kit-auto-update.ts';
import type { CliRuntime } from '../runtime.ts';

/** The command a session start runs hidden to install the channel's release by itself (`teamrig kit auto-install`). */
export const KIT_AUTO_INSTALL_ARGS = ['kit', 'auto-install'] as const;

/**
 * A session start's part of `teamrig kit auto-update` (T6180): tells the person once of a release an earlier start
 * installed by itself, then, when the person turned it on and no check ran in the last 6 hours
 * (`claimKitAutoInstall`), starts `kit auto-install` hidden, never waiting on it: cloning and checking a release
 * takes far longer than a start may. Off, it starts nothing, and shows once the channel the start's team suggests
 * [autoUpdate.suggestedChannel], if any. Returns the notes to show, one per line, if any.
 */
export async function trackKitAutoInstall(
  runtime: Pick<CliRuntime, 'files' | 'clock' | 'processes' | 'self' | 'env'>,
  kitHome: string,
  suggested: () => Promise<KitAutoUpdateSuggestion | undefined> = async () => undefined,
): Promise<string | undefined> {
  const note = await takeKitAutoInstalledNote(runtime.files, kitHome);
  const choice = await readKitAutoUpdate(runtime.files, kitHome);
  if (choice.kind !== 'on') {
    const suggestion = choice.kind === 'off' ? await suggested() : undefined;
    const hint = suggestion === undefined ? undefined : await takeKitAutoUpdateHint(runtime.files, kitHome, suggestion);
    return [note, hint].filter((line): line is string => line !== undefined).join('\n') || undefined;
  }
  if (!(await claimKitAutoInstall(runtime.files, kitHome, runtime.clock.now()))) return note;
  await runtime.processes.startHidden({
    command: runtime.self.node,
    args: [runtime.self.script, ...KIT_AUTO_INSTALL_ARGS],
    // Node's own folder, never the kit home: Windows refuses removing a folder a process runs in (T5882).
    cwd: dirname(runtime.self.node),
    env: runtime.env,
  });
  return note;
}
