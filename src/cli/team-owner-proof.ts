import type { KitConfig } from '../config/types.ts';
import type { Kit } from './kit.ts';
import { proveOwnerAct, proveRefusalText, teamProofState } from './owner-proof-act.ts';
import { RefusedError, type CliRuntime } from './runtime.ts';

/** A team as a tree command reads it: its kit and its config. */
export interface ProvingTeam {
  readonly kit: Kit;
  readonly config: KitConfig;
}

/** Whether the owner's key signed the act, or no key is enrolled for either team, so it ran on the person's run alone. */
export type TeamActProof = 'signed' | 'off';

/**
 * Asks the owner's key to sign a tree command's write (`team detach`, `team moved`, `team unmove`, T7436): each changes
 * which machine's register takes the team's writes and answers its approvals, so once a key is enrolled the person's
 * run alone no longer writes it, as config set of an owner-gated key. The proof is the written team's; where that team
 * enrolled no key, the caller's own, the team its lead runs from, so a key enrolled above still holds the teams below.
 * A refused proof throws, naming the team as unchanged; an `off` state on both answers at once, asking nothing.
 */
export async function proveTeamAct(runtime: CliRuntime, written: ProvingTeam, caller: ProvingTeam, act: readonly string[], team: string): Promise<TeamActProof> {
  for (const holder of written.kit.paths.team === caller.kit.paths.team ? [written] : [written, caller]) {
    const state = await teamProofState(runtime, holder.kit.paths, holder.config);
    if (state.kind === 'off') continue;
    const outcome = await proveOwnerAct(runtime, holder.kit.paths, holder.config, state, { team: holder.kit.paths.team, act, commit: null, cardDigest: null });
    if (outcome.kind === 'refused') {
      throw new RefusedError(`${proveRefusalText(outcome.refusal)}; team ${team} is unchanged`);
    }
    return 'signed';
  }
  return 'off';
}

/** What a write line adds once the owner's key signed it. */
export function signedNote(proof: TeamActProof): string {
  return proof === 'signed' ? ", signed by the owner's key" : '';
}
