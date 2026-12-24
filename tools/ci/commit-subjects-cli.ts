import { checkCommitSubjects } from './commit-subjects.ts';
import { rangeCheckMain } from './range-check-main.ts';

process.exitCode = await rangeCheckMain('commit-subjects', checkCommitSubjects);
