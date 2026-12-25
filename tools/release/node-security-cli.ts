import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { nodeFiles } from '../../src/core/files.ts';
import { nodeHttpClient } from '../../src/core/http.ts';
import { realSleep, systemClock } from '../../src/core/lock.ts';
import { NODE_SECURITY } from '../../src/requirements/node-security.ts';
import { MIN_NODE } from '../../src/requirements/requirements.ts';
import { runMain } from '../lib/run-main.ts';
import { checkNodeSecurity } from './node-security.ts';

const TABLE = fileURLToPath(new URL('../../src/requirements/node-security.ts', import.meta.url));

/** Run by hand before a release (skill dev-ship-release): it reads one public page and, with --write, one file. */
async function main(): Promise<number> {
  const { values } = parseArgs({ options: { write: { type: 'boolean', default: false } }, strict: true, allowPositionals: false });
  const ports = { http: nodeHttpClient(), clock: systemClock, files: nodeFiles(realSleep), print: console.log };
  return checkNodeSecurity(ports, { current: NODE_SECURITY, tablePath: TABLE, oldestMajor: MIN_NODE.major, write: values.write });
}

process.exitCode = await runMain('node-security', main, console.error);
