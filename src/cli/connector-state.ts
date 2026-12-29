import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import type { TeamPaths } from '../core/home.ts';
import { ADAPTER_ID } from '../plugin-api/index.ts';

/** The folder under the team's state that holds one folder per connector. */
const CONNECTORS_FOLDER = 'connectors';

/** The folder of every connector's state, which the team file inventory (team-move/inventory.ts) declares team data. */
export function connectorsFolder(paths: Pick<TeamPaths, 'state'>): string {
  return join(paths.state, CONNECTORS_FOLDER);
}

/** The ids of the connectors that keep state for the team, sorted; a name in the folder that is no adapter id is left out. */
export async function connectorIds(files: Pick<Files, 'list'>, paths: Pick<TeamPaths, 'state'>): Promise<string[]> {
  return (await files.list(connectorsFolder(paths))).filter((name) => ADAPTER_ID.test(name)).sort();
}

/**
 * Where one connector keeps what it remembers of a team between runs, all under its own folder so two connectors of
 * a team never share a file. The files are those an issue tracker's sync, watch and claims need.
 */
export interface ConnectorState {
  /** `<state>/connectors/<id>`: every path below is inside it. */
  readonly dir: string;
  /** The automatic sync's last start, finish and failing targets. */
  readonly sync: string;
  /** Held while a sync records its finish. */
  readonly syncLock: string;
  /** The end of each failed CI job's log of a session's own pull request, one file per pull request. */
  readonly ci: string;
  /** The automatic status push's writes per minute over the last hour. */
  readonly pushHour: string;
  /** The lease of the team's one watch of this connector: its pid and last beat. */
  readonly watch: string;
  /** Held while a hook claims the watch or the watch claims, renews or drops its lease. */
  readonly watchLock: string;
  /** The issues and pull requests each session follows. */
  readonly follows: string;
  /** The issue claims the sync made, the only assignees it may ever take off. */
  readonly claims: string;
  /** The import scope of each place a person last took with `--yes`, and the wider one the lead was last told of (scope-hold.ts). */
  readonly scope: string;
  /** The reporters whose issues the tracker's trust rule let in, as a person last took them with `--yes` (sync/reporters.ts). */
  readonly reporters: string;
  /** The area labels on each place's open issues at the last writing sync, which `check` holds to the area map (sync/area-labels.ts). */
  readonly areas: string;
  /** Each thread whose labels disagree with what is happening on it, as the last writing sync read it (sync/drift.ts). */
  readonly drift: string;
  /** Each outside pull request author's newest pull request time, for the active contributor clock (sync/contributors.ts). */
  readonly contributors: string;
}

/**
 * The state paths of the connector of an id. The id becomes a folder name, so one that is no adapter id (a `..`, a
 * separator, an upper-case letter that would name the same folder twice on a case-blind disk) is refused here, whoever
 * the caller is, rather than trusted to have been checked where the config was read.
 */
export function connectorState(paths: TeamPaths, id: string): ConnectorState {
  if (!ADAPTER_ID.test(id)) {
    throw new Error(`no connector state for ${JSON.stringify(id)}: a connector id is lower-case words joined by -`);
  }
  const dir = join(connectorsFolder(paths), id);
  return {
    dir,
    sync: join(dir, 'sync.json'),
    syncLock: join(dir, 'sync.lock'),
    ci: join(dir, 'ci'),
    pushHour: join(dir, 'push-hour.json'),
    watch: join(dir, 'watch.json'),
    watchLock: join(dir, 'watch.lock'),
    follows: join(dir, 'follows.json'),
    claims: join(dir, 'claims.json'),
    scope: join(dir, 'scope.json'),
    reporters: join(dir, 'reporters.json'),
    areas: join(dir, 'area-labels.json'),
    drift: join(dir, 'drift.json'),
    contributors: join(dir, 'contributors.json'),
  };
}
