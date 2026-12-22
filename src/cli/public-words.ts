import { teamReposOf } from '../composition/repo-visibility.ts';
import type { KitConfig } from '../config/types.ts';
import { publicWordsOf, type PublicWords } from '../public-text/words.ts';
import { rosterOf, type Kit } from './kit.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The public-text list of a team (#3599): its roster's session words, less what its repositories show anyway, and the
 * owner's `publicText` words and allow list. The exec guard's check and `teamrig public-text check` read it alike.
 */
export async function teamPublicWordsOf(runtime: Pick<CliRuntime, 'files'>, kit: Kit, config: KitConfig): Promise<PublicWords> {
  const roster = await rosterOf(runtime, kit, config);
  return publicWordsOf(
    roster.ids.map((id) => ({ id, name: roster.nameOf(id) })),
    teamReposOf(config),
    config.publicText,
  );
}
