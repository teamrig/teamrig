// The overlay's task view read from the register (docs/design/overlay.md, T6118): each time the overlay opens it reads
// the register afresh, as the start note's live-task block does, so the view shows what `list` would. A register it
// cannot read gives a notice in the view, never a throw: the overlay must still open and close over the AI CLI.
import type { KitConfig } from '../config/types.ts';
import { errorMessage } from '../core/guards.ts';
import { KIT_NAME, type TeamPaths } from '../core/home.ts';
import type { TimeZone } from '../core/zone.ts';
import type { OverlayContent, OverlayView } from '../overlay/overlay-terminal.ts';
import { taskViewSections } from '../overlay/task-view.ts';
import { readLiveTree } from './commands/live-tasks.ts';
import type { CliRuntime } from './runtime.ts';

/** Session `id`'s task view, read from its team's register at each open, its times in the team's `zone`. */
export function registerOverlayView(runtime: CliRuntime, paths: TeamPaths, config: KitConfig, id: string, zone: TimeZone): OverlayView {
  const title = `${KIT_NAME} · ${id}`;
  return {
    async read(): Promise<OverlayContent> {
      try {
        const { tasks, tree } = await readLiveTree(runtime, paths, config, zone);
        return { title, sections: taskViewSections({ tasks, owner: id, tree }) };
      } catch (error) {
        return { title, sections: [], notice: `${KIT_NAME} could not read the register (${errorMessage(error)}); run \`${KIT_NAME} list --session ${id}\`.` };
      }
    },
  };
}
