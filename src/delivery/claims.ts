import { join } from 'node:path';
import { isTemporaryName, type Files } from '../core/files.ts';
import { isRecord, numberField, stringField } from '../core/guards.ts';
import { parkedOf, type ParkedStep } from './parked.ts';

/** The folder of claims, inside the detached folder (`detachedDirOf`): apart, so no run-record or parked listing sees one. */
export const CLAIMS_DIR = 'claims';

/** The suffix of a claim's file. */
export const CLAIM_SUFFIX = '.claim.json';

/** The claim's format; a field added is a new format (CONTRIBUTING, Stored files). */
export const CLAIM_FORMAT = 1;

/**
 * A dispatcher's claim on a parked step it took (T7748): written before the parked file is removed and kept until
 * the step's run ends, so a step is always named by a claim or a run record. A newer dispatcher reads it to adopt a
 * step still waiting for its turn in an older one, which it then retires: one dispatcher runs every step.
 */
export interface Claim {
  readonly v: typeof CLAIM_FORMAT;
  /** The dispatcher holding the step: the pid in the file's name too, so two dispatchers never write one file. */
  readonly pid: number;
  /** The teamrig release the holder runs (`KIT_VERSION`): only a newer release adopts its steps. */
  readonly version: string;
  /** The holder's entry script (`runtime.self.script`). */
  readonly script: string;
  /** An ISO time: when it took the step. */
  readonly claimedAt: string;
  /** The step as it was parked: what an adopter runs. */
  readonly step: ParkedStep;
}

/**
 * Ends a run whose step a newer dispatcher adopted while it waited (T7748): the adopter runs the step under the same
 * id, so this run writes no refusal, end record or line of its own.
 */
export class AdoptedError extends Error {
  override readonly name = 'AdoptedError';

  constructor() {
    super('its step was adopted by a newer dispatcher, which runs it under the same id');
  }
}

/** A claim read from the claims folder, with the file it was read from. */
export interface ClaimFile {
  readonly path: string;
  readonly claim: Claim;
}

/** The claims folder of the detached folder `detachedDir`. */
export function claimsDirOf(detachedDir: string): string {
  return join(detachedDir, CLAIMS_DIR);
}

/** The file of the claim of the dispatcher `pid` on the step `id`, in the claims folder `dir`. */
export function claimPathOf(dir: string, id: string, pid: number): string {
  return join(dir, `${id}.${pid}${CLAIM_SUFFIX}`);
}

export function formatClaim(claim: Claim): string {
  return `${JSON.stringify(claim)}\n`;
}

/** The claim in `text`, or undefined when it is not one. */
export function parseClaim(text: string): Claim | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value['v'] !== CLAIM_FORMAT) {
    return undefined;
  }
  const [pid, version, script, claimedAt] = [numberField(value, 'pid'), stringField(value, 'version'), stringField(value, 'script'), stringField(value, 'claimedAt')];
  const step = parkedOf(value['step']);
  if (pid === undefined || !Number.isSafeInteger(pid) || version === undefined || script === undefined || claimedAt === undefined || step === undefined) {
    return undefined;
  }
  return { v: CLAIM_FORMAT, pid, version, script, claimedAt, step };
}

/** Writes `claim` whole (write then rename) in the claims folder `dir`, so no reader sees half of it; its path. */
export async function writeClaim(files: Pick<Files, 'write'>, dir: string, claim: Claim): Promise<string> {
  const path = claimPathOf(dir, claim.step.id, claim.pid);
  await files.write(path, formatClaim(claim));
  return path;
}

/**
 * Every claim in the claims folder `dir`, oldest first. A file is a claim only when its name says the step and pid
 * its text holds: a file named for another dispatcher's claim is never read as one, so no adopter removes it.
 */
export async function listClaims(files: Pick<Files, 'list' | 'read'>, dir: string): Promise<readonly ClaimFile[]> {
  const found: ClaimFile[] = [];
  for (const name of await files.list(dir)) {
    if (!name.endsWith(CLAIM_SUFFIX) || isTemporaryName(name)) {
      continue;
    }
    const path = join(dir, name);
    const text = await files.read(path);
    const claim = text === undefined ? undefined : parseClaim(text);
    if (claim !== undefined && claimPathOf(dir, claim.step.id, claim.pid) === path) {
      found.push({ path, claim });
    }
  }
  return found.sort((a, b) => a.claim.claimedAt.localeCompare(b.claim.claimedAt));
}
