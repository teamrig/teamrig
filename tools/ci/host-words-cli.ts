import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { coreCode } from './core-words.ts';
import { BASELINE_FILE, OWN_HOST_FOLDERS, hostWords } from './host-words.ts';
import { runWordCheck } from './word-check.ts';

process.exitCode = await runMain(
  'host-words',
  () =>
    runWordCheck(
      {
        name: 'host-words',
        baseline: 'tools/ci/host-words.json',
        baselineFile: BASELINE_FILE,
        files: (root) => coreCode(root, OWN_HOST_FOLDERS),
        filesNoun: 'core files',
        kind: 'host',
        riseHint: 'ask the host port, and let the adapter name the host',
        words: async () => hostWords(await readDeclarations()),
      },
      process.argv.slice(2),
    ),
  (line) => console.error(line),
);
