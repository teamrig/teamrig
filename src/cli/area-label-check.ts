import type { KitConfig } from '../config/types.ts';
import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { plainLine } from '../core/printable.ts';
import { formatAreaLabels, mergeAreaLabels, parseAreaLabels, unmappedAreaLabels, type AreaRead } from '../sync/area-labels.ts';
import { fileLockOf } from './file-locks.ts';
import { githubState } from './github-state.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import type { UnownedWarning } from './unowned.ts';

/**
 * AREA-UNMAPPED (T5797, design #2596 item 5): an `area:*` label on an open GitHub issue that `github.areaOwners` does
 * not map. Such an issue goes to the repository's session or the lead, one thread at a time, so the lead is told once
 * per label and fixes the map instead. A writing sync keeps the labels it saw (recordAreaLabels); `check` reads that
 * file against the config as it is now, so it costs no GitHub call and a label mapped since stops at once.
 */

const KEY_WORD = 'area-unmapped';

/** Keeps the area labels of the repositories a writing sync read, under the sync's lock, so two syncs never lose one's write. */
export async function recordAreaLabels(runtime: CliRuntime, kit: Kit, config: KitConfig, read: ReadonlyMap<string, AreaRead>): Promise<void> {
  const state = githubState(kit.paths);
  await fileLockOf(runtime, state.syncLock, config.lock).run(async () => {
    const before = parseAreaLabels((await runtime.files.read(state.areas)) ?? '');
    await runtime.files.write(state.areas, formatAreaLabels(mergeAreaLabels(before, read)));
  });
}

/** One warning for the lead per area label the last writing syncs saw that `areaOwners` does not map. */
export async function areaLabelWarnings(files: Pick<Files, 'read'>, paths: TeamPaths, areaOwners: Readonly<Record<string, string>>): Promise<UnownedWarning[]> {
  const labels = parseAreaLabels((await files.read(githubState(paths).areas)) ?? '');
  return unmappedAreaLabels(labels, new Map(Object.entries(areaOwners))).map(({ label, ref }) => {
    const shown = plainLine(label);
    return {
      key: `${KEY_WORD} ${shown}`,
      source: 'the area map [github.areaOwners]',
      text: `AREA-UNMAPPED ${shown} is on open issues (first ${ref}) but github.areaOwners maps it to no session, so each goes to its repository's session or the lead: add "${shown}": "<session>" under github.areaOwners`,
    };
  });
}
