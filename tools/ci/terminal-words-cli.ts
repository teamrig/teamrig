import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { coreCode } from './core-words.ts';
import { BASELINE_FILE, OWN_TERMINAL_FOLDERS, terminalWords } from './terminal-words.ts';
import { runWordCheck } from './word-check.ts';

process.exitCode = await runMain(
  'terminal-words',
  () =>
    runWordCheck(
      {
        name: 'terminal-words',
        baseline: 'tools/ci/terminal-words.json',
        baselineFile: BASELINE_FILE,
        files: (root) => coreCode(root, OWN_TERMINAL_FOLDERS),
        filesNoun: 'core files',
        kind: 'terminal',
        riseHint: 'ask the terminal port or the declared place, and let the adapter name the terminal',
        words: async () => terminalWords(await readDeclarations()),
      },
      process.argv.slice(2),
    ),
  (line) => console.error(line),
);
