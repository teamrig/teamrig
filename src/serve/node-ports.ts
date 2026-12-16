import { browserOpenerOf } from '../core/browser-opener.ts';
import type { Files } from '../core/files.ts';
import type { Sleep } from '../core/lock.ts';
import type { ProgramRunner } from '../core/program-runner.ts';
import { mintRandom } from './credentials.ts';
import { nodeAskOneTimeCode, nodeAskProof, nodeLocalListener } from './node-listener.ts';
import type { ServePorts } from './ports.ts';
import { nodeServeRecordStore } from './record.ts';

/** What the real serve ports are built on: the filesystem the record is read and removed through, and the opener's runner. */
export interface NodeServeDeps {
  readonly files: Pick<Files, 'read' | 'remove'>;
  readonly sleep: Sleep;
  readonly programs: ProgramRunner;
  readonly platform: NodeJS.Platform;
}

/** `teamrig serve`'s ports on node: the 127.0.0.1 listener, the user-only record, the proof and code asks, the system's browser opener. */
export function nodeServePorts(deps: NodeServeDeps): ServePorts {
  return {
    listener: nodeLocalListener,
    recordAt: (path) => nodeServeRecordStore(path, deps.files, deps.sleep),
    askProof: nodeAskProof,
    askOneTimeCode: nodeAskOneTimeCode,
    openBrowser: browserOpenerOf(deps.programs, deps.platform),
    mint: mintRandom,
  };
}
