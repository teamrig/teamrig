import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { runCoreWordCheck } from './core-words-check.ts';
import { BASELINE_FILE, OWN_HOST_FOLDERS, hostWords } from './host-words.ts';

process.exitCode = await runMain(
  'host-words',
  () =>
    runCoreWordCheck(
      {
        name: 'host-words',
        baseline: 'tools/ci/host-words.json',
        baselineFile: BASELINE_FILE,
        ownFolders: OWN_HOST_FOLDERS,
        kind: 'host',
        riseHint: 'ask the host port, and let the adapter name the host',
        words: async () => hostWords(await readDeclarations()),
      },
      process.argv.slice(2),
    ),
  (line) => console.error(line),
);
