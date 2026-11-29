// The level labels a person's own output shows (design #2253 piece B4, T5205): their user file's `levels.names`, else
// the team's, where `auto` takes the words of the one tracker in use that declares them. Labels only: the register,
// commands and fields keep teamrig's own level words.
import { connectorLevelNames, teamConnectors } from '../composition/team-connectors.ts';
import { importModule, type ModuleImporter } from '../composition/loader.ts';
import { readUserFile, userFilePath } from '../config/user-file.ts';
import type { KitConfig } from '../config/types.ts';
import type { Task } from '../register/fold.ts';
import { AUTO_LEVEL_NAMES, DEFAULT_LEVEL_NAMES, levelNamesOf, type LevelNames } from '../register/level-names.ts';
import type { CliRuntime } from './runtime.ts';

/** Where the labels come from: the team's config and the kit home whose user file is the person's. */
export interface LevelLabelSources {
  readonly config: KitConfig;
  readonly kitHome: string;
}

/**
 * The labels for `tasks`' levels. A read with no task at a level prints no label, so it reads no file and loads no
 * adapter; nor does `auto` when the team uses no connector. A broken user file sets nothing: a NOTE on stderr says
 * why, and the team's names are shown.
 */
export async function levelLabelsFor(
  runtime: Pick<CliRuntime, 'files' | 'out'>,
  { config, kitHome }: LevelLabelSources,
  tasks: Iterable<Pick<Task, 'level'>>,
  importer: ModuleImporter = importModule,
): Promise<LevelNames> {
  if (![...tasks].some((task) => task.level !== null)) return DEFAULT_LEVEL_NAMES;
  const user = await readUserFile(runtime.files, kitHome);
  for (const issue of user.issues) {
    runtime.out.stderr(`NOTE ${userFilePath(kitHome)}: ${issue.path} ${issue.message}; your own level names are not used`);
  }
  const team = config.levels.names;
  const auto = (user.levelNames ?? team) === AUTO_LEVEL_NAMES && teamConnectors(config).size > 0;
  const connector = auto ? await connectorLevelNames(config, importer) : null;
  return levelNamesOf({ team, user: user.levelNames, connector });
}
