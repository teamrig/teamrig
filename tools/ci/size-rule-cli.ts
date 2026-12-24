import { DEFAULT_COMMITS } from '../../src/config/defaults.ts';
import { rangeCheckMain } from './range-check-main.ts';
import { checkCommitSizes } from './size-rule.ts';

process.exitCode = await rangeCheckMain('size-rule', (ends, deps) => checkCommitSizes(ends, { ...deps, rule: DEFAULT_COMMITS }));
