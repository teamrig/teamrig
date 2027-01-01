import { join } from 'node:path';
import { usagePoolOf } from '../budget/usage-pool.ts';
import { DEFAULT_HOST } from '../composition/adapters.ts';
import { USER_HOME } from './cli-harness.ts';

/** The usage pool of the login the CLI harness runs on: the shipped host's own folder in {@link USER_HOME}. */
export const HARNESS_POOL = usagePoolOf(DEFAULT_HOST, join(USER_HOME, '.claude'));
