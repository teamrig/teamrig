import type { LineRuns } from '../package-guard/programs.ts';
import { scriptsRunBy } from '../scripts/entries.ts';
import type { ScriptTexts } from '../scripts/texts.ts';
import { scriptCredentialFindings } from './credential-reads.ts';
import type { SecretFinding } from './findings.ts';

/**
 * The saved credentials the script files a line starts read (T3038): each script `scriptsRunBy` finds, matched for
 * the store commands, store APIs and teamrig's token names. A script it leaves out (a word only known when the line
 * runs, a path off this host's drives, a file `scripts` cannot read) holds no finding.
 */
export function scriptReadFindings(runs: Pick<LineRuns, 'programs' | 'files'>, scripts: ScriptTexts, home: string): SecretFinding[] {
  return scriptsRunBy(runs, scripts, home).flatMap((script) => scriptCredentialFindings(script.text, script.word.text));
}
