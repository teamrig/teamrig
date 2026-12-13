import { COLLECT_FROM_ENV, collectCoverageFiles } from './coverage-collect.ts';

/** Entry point run by `coverage-cli.ts` after all shards exit to hand every raw V8 coverage file to Node's merge pass. */
collectCoverageFiles(process.env[COLLECT_FROM_ENV], process.env['NODE_V8_COVERAGE']);
