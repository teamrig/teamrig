import { processDeps, routeChildCoverage } from './child-coverage.ts';

// Loaded by the coverage run's `--import` in every test-file or shard process it starts (T5551).
routeChildCoverage(processDeps(process));
