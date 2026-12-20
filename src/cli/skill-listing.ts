import { join } from 'node:path';
import type { Roster } from '../config/roster.ts';
import type { KitConfig, OtherAreaListing } from '../config/types.ts';
import { stampFooter } from '../core/stamp.ts';
import { listingOverrides } from '../skills/listing.ts';
import { SkillDir } from '../skills/store.ts';
import type { Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';
import { loadTree } from './tree.ts';

/** What a launch adds for the session: the settings file the host loads, and a note on the skill listing for its start line. */
export interface LaunchListing {
  /** The file written for this start; undefined when it would hold nothing (every skill listed in full, no attribution). */
  readonly settingsFile: string | undefined;
  /** `; N skills of other areas listed ...`, or empty when every skill is listed in full. */
  readonly note: string;
}

/** The host's `attribution` settings: the line it adds to a pull request it opens and to a commit it makes. */
export interface LaunchAttribution {
  readonly pr?: string;
  readonly commit?: string;
}

const LISTED: Readonly<Record<OtherAreaListing, string>> = {
  on: 'in full',
  'name-only': 'by name only',
  'user-invocable-only': 'only as /name commands',
  off: 'not at all',
};

/**
 * The attribution a session is launched with (#1455): a pull request it opens ends with teamrig's footer, as each text
 * teamrig posts does (the stamp setting off leaves the host's own line), and [commits.coAuthor] drop empties the commit
 * line, so the host adds no credit of its own; the footer's hidden marker names `team` (#3673); the Made-with and Made-by trailers stay, as the commit-msg hook adds them.
 * Built at each launch, so a new version's footer reaches every session that starts after it.
 */
export function launchAttribution(config: KitConfig, team: string): LaunchAttribution {
  return {
    ...(config.github.stamp ? { pr: stampFooter(undefined, team) } : {}),
    ...(config.commits.coAuthor === 'drop' ? { commit: '' } : {}),
  };
}

/**
 * Writes `<state>/launch/<id>.settings.json` with the session's `attribution` (launchAttribution) and the
 * `skillOverrides` for its skill listing ([skills.otherAreas]), and returns its path, which the host's launcher spells
 * the argument for; nothing when both are empty. The file is per session, so the user's own settings stay untouched.
 * A skill's area is a session of any team of the kit home sharing this team's skills folder, so another team's skills
 * there are another area's too. A file, not inline JSON, so no shell quoting touches it.
 */
export async function launchListing(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, id: string): Promise<LaunchListing> {
  const otherAreas = config.skills.otherAreas;
  const overrides = otherAreas === 'on' ? {} : await otherAreaOverrides(runtime, kit, config, roster, id);
  const count = Object.keys(overrides).length;
  const attribution = launchAttribution(config, kit.paths.team);
  const settings = {
    ...(Object.keys(attribution).length === 0 ? {} : { attribution }),
    ...(count === 0 ? {} : { skillOverrides: overrides }),
  };
  if (Object.keys(settings).length === 0) {
    return { settingsFile: undefined, note: '' };
  }
  // Written for every host: a launcher that takes no settings file leaves it unread. #3288 moves the write
  // behind the launcher.
  const path = join(kit.paths.launchSettings, `${id}.settings.json`);
  await runtime.files.write(path, `${JSON.stringify(settings, null, 2)}\n`);
  const skillsWord = count === 1 ? 'skill' : 'skills';
  return { settingsFile: path, note: count === 0 ? '' : `; ${count} ${skillsWord} of other areas listed ${LISTED[otherAreas]} (skills.otherAreas)` };
}

async function otherAreaOverrides(runtime: CliRuntime, kit: Kit, config: KitConfig, roster: Roster, id: string): Promise<ReturnType<typeof listingOverrides>> {
  const { teams } = await loadTree(runtime);
  const sharing = [...teams.values()].filter((team) => team.kit.paths.skills === kit.paths.skills).flatMap((team) => team.roster.ids);
  const skills = await new SkillDir(runtime.files, kit.paths.skills).readAll();
  return listingOverrides(skills, { session: id, areas: [...new Set([...roster.ids, ...sharing])], sharedPrefix: config.skills.sharedPrefix, otherAreas: config.skills.otherAreas });
}
