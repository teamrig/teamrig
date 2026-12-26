import { runMain } from '../lib/run-main.ts';
import { readDeclarations } from '../../src/composition/loader.ts';
import { hostWords } from '../ci/host-words.ts';
import { runWordCheck } from '../ci/word-check.ts';
import { BASELINE, BASELINE_FILE, countedPages } from './doc-host-words.ts';

process.exitCode = await runMain(
  'doc-host-words',
  () =>
    runWordCheck(
      {
        name: 'doc-host-words',
        baseline: BASELINE,
        baselineFile: BASELINE_FILE,
        files: countedPages,
        filesNoun: 'pages',
        kind: 'host',
        riseHint: 'say the step for every AI CLI, and leave what differs per host to docs/parity.md',
        words: async () => hostWords(await readDeclarations()),
      },
      process.argv.slice(2),
    ),
  (line) => console.error(line),
);
