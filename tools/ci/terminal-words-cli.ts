import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { runCoreWordCheck } from './core-words-check.ts';
import { BASELINE_FILE, OWN_TERMINAL_FOLDERS, terminalWords } from './terminal-words.ts';

process.exitCode = await runMain(
  'terminal-words',
  () =>
    runCoreWordCheck(
      {
        name: 'terminal-words',
        baseline: 'tools/ci/terminal-words.json',
        baselineFile: BASELINE_FILE,
        ownFolders: OWN_TERMINAL_FOLDERS,
        kind: 'terminal',
        riseHint: 'ask the terminal port or the declared place, and let the adapter name the terminal',
        words: async () => terminalWords(await readDeclarations()),
      },
      process.argv.slice(2),
    ),
  (line) => console.error(line),
);
