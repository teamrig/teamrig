import { resolve } from 'node:path';
import { hitLabel, publicTextHits, publicWordsOf, type PublicWords } from '../../public-text/words.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { teamPublicWordsOf } from '../public-words.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { guardLoadOf } from './hook-guard-load.ts';

/** Outside a team, or with a config that cannot be read, the check still reads task ids and the private shapes. */
const NO_TEAM_WORDS: PublicWords = publicWordsOf([], [], { words: [], allow: [] });

/**
 * `public-text check [file]`: the private text a file, or stdin with no file, holds before it goes to a public place
 * (#3599), read from the same list as the exec guard's public-text check. Each hit is named by kind and place, never
 * by its text, so the output never repeats what it keeps out. Exit 1 on a hit, else 0.
 */
export async function check(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const [file, extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}"`);
  }
  const path = file === undefined || file === '-' ? undefined : resolve(runtime.cwd, file);
  const text = path === undefined ? await runtime.readStdin() : await runtime.files.read(path);
  if (text === undefined) {
    throw new Error(`no file at ${path ?? 'stdin'}`);
  }
  const source = path ?? 'stdin';
  const hits = publicTextHits(text, await wordsOf(runtime));
  if (hits.length === 0) {
    runtime.out.stdout(`OK no private text in ${source}`);
    return EXIT.ok;
  }
  runtime.out.stdout(`FOUND ${hits.length} private match(es) in ${source}, named by kind and place, never by text:`);
  for (const hit of hits) {
    runtime.out.stdout(`  ${hitLabel(hit)}`);
  }
  runtime.out.stdout('Fix: reword each, or post it to the team\'s private tracker instead.');
  return EXIT.failed;
}

/** The team's list, found from the folder as the guards find it, or task ids and shapes alone outside a team. */
async function wordsOf(runtime: CliRuntime): Promise<PublicWords> {
  const guard = await guardLoadOf(undefined, runtime);
  const load = guard?.load;
  if (guard?.kit === undefined || load === undefined || load.status !== 'loaded') {
    return NO_TEAM_WORDS;
  }
  return teamPublicWordsOf(runtime, guard.kit, load.config);
}
