import type { SignedClearance } from '../issues/read.ts';
import { readOwnerActs, type OwnerActLine } from '../owner-acts/log.ts';
import { NonceLedgerError } from '../owner-proof/nonce-store.ts';
import type { ProofState } from '../owner-proof/state.ts';
import type { FileLockRuntime } from './file-locks.ts';
import { ownerActRefusal, type OwnerActCheck } from './owner-act-refusal.ts';
import type { GateTeam } from './owner-gate-check.ts';
import { ownerProofReader } from './owner-proof-act.ts';
import type { CliRuntime } from './runtime.ts';

/**
 * The words the owner's key signs to clear a held text: its thread (issues/host.ts targetText, in lower case) and the
 * hash of the text itself (outside-text/hash.ts heldTextHash). No comment's number is in them, as a deleted comment
 * moves the numbers of those after it.
 */
export function issueClearAct(thread: string, hash: string): readonly string[] {
  return ['issue', 'clear', thread, '--sha256', hash];
}

/**
 * Whether the owner's key signed a held text free, by the team's owner-act log: a line whose words are the ones
 * `issue clear` signs for that very text, its proof checked again here (ownerActRefusal), as any process of the
 * owner's user can write a line. Undefined unless the proof is on: with it off the accept label clears, and one turned
 * down clears nothing. The log is read once, at the first held text. A nonce ledger that cannot be read clears
 * nothing, and one NOTE line on stderr says so.
 */
export function signedClearanceOf(runtime: FileLockRuntime & Pick<CliRuntime, 'out'>, { paths, config }: GateTeam, proof: ProofState['kind']): SignedClearance | undefined {
  if (proof !== 'on') {
    return undefined;
  }
  const check: OwnerActCheck = { team: paths.team, pins: config.owner.proof.pins, reads: ownerProofReader(runtime, paths, config) };
  let log: Promise<readonly OwnerActLine[]> | undefined;
  let told = false;
  return async (thread, hash) => {
    log ??= runtime.files.read(paths.ownerActs).then((text) => readOwnerActs(text ?? '').flatMap((entry) => (entry.kind === 'act' ? [entry.line] : [])));
    const words = issueClearAct(thread, hash);
    const lines = (await log).filter(({ act }) => act.length === words.length && act.every((word, index) => word === words[index]));
    try {
      for (const line of lines) {
        if ((await ownerActRefusal(check, line)) === undefined) {
          return true;
        }
      }
    } catch (error) {
      if (!(error instanceof NonceLedgerError)) {
        throw error;
      }
      if (!told) {
        runtime.out.stderr(`NOTE the texts the owner cleared stay held: ${error.message}`);
        told = true;
      }
    }
    return false;
  };
}
