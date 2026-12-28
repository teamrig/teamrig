import { join } from 'node:path';
import type { Files } from '../core/files.ts';
import { stringField } from '../core/guards.ts';
import { ID_PATTERN } from '../core/ids.ts';
import { parseObject } from '../core/jsonl.ts';
import {
  askFileOf,
  CLAIM_END,
  CLAIM_HELD,
  CLAIM_TAKEN,
  CLAIM_WITHDRAWN,
  clearModeOf,
  heldSinceFileOf,
  holdWhyFileOf,
  outcomeFileOf,
  type ClaimOutcome,
  type ClearMode,
  type PersonHold,
} from '../mod/clear-hand.ts';

/**
 * The restart's ask that a tab run /clear: which team session and which request it is for, so the claim
 * can check that request is still pending. `askedAt` makes each ask's text new, so a tab that left one
 * ask (a turn ran) still acts on the next. `mode` says whether the claim lets the tab /clear or the
 * restart end the session (`clear` for an ask posted before the mode).
 */
export interface ClearAsk {
  readonly team: string;
  readonly id: string;
  readonly at: string;
  readonly askedAt: string;
  readonly mode: ClearMode;
}

/**
 * The ask as the restart posts it: with how the tab's mod holds the /clear for the person, how often the
 * restart asks again and when it gives up, which only the mod reads. A claim reads the ask without them, so an ask an older restart
 * posted is still claimed.
 */
export interface PostedClearAsk extends ClearAsk {
  readonly hold: PersonHold;
  /** The restart's quiet delay in ms (`refresh.restartDelaySeconds`): the mod's band stays until the next ask is overdue. */
  readonly askEveryMs: number;
  /** When the restart gives up, in milliseconds since the epoch: the mod tells by it a give-up from any other end. */
  readonly givesUpAt: number;
  /** The restart reads since when live helpers hold the ask, so the mod may say it; absent under no cap, and from an older restart. */
  readonly helpersSince?: true;
  /** Past this many ms of a hold by live helpers the mod runs the /clear through them; absent unless the team chose so. */
  readonly helperHoldMaxMs?: number;
}

/**
 * The asks folder, under the kit home and not a team's: the mod knows only its Claude Code session, so
 * an ask is found by that id alone and names its team itself.
 */
export function clearAskDir(kitHome: string): string {
  return join(kitHome, 'clear-asks');
}

function parseClearAsk(text: string): ClearAsk | undefined {
  const record = parseObject(text.trim());
  if (record === undefined) {
    return undefined;
  }
  const team = stringField(record, 'team');
  const id = stringField(record, 'id');
  const at = stringField(record, 'at');
  const askedAt = stringField(record, 'askedAt');
  // The team and the id become parts of paths, so only ids pass.
  if (team === undefined || id === undefined || at === undefined || askedAt === undefined || !ID_PATTERN.test(team) || !ID_PATTERN.test(id)) {
    return undefined;
  }
  return { team, id, at, askedAt, mode: clearModeOf(record['mode']) };
}

const OUTCOMES: readonly ClaimOutcome[] = [CLAIM_TAKEN, CLAIM_HELD, CLAIM_WITHDRAWN, CLAIM_END];

function outcomeOf(text: string): ClaimOutcome | undefined {
  return OUTCOMES.find((outcome) => outcome === text.trim());
}

/** The most of a hold's reason kept: one line, enough for any reason the mod gives. */
export const HOLD_WHY_MAX_CHARS = 200;

/** A hold's reason as one line of at most HOLD_WHY_MAX_CHARS; empty when it says nothing. */
function holdWhyLine(why: string): string {
  return why.replace(/\s+/g, ' ').trim().slice(0, HOLD_WHY_MAX_CHARS);
}

/** A time in whole milliseconds since the epoch that is not past `now`, as the mod gives it; undefined for anything else. */
export function pastTimeOf(text: string, now: number): number | undefined {
  const time = /^\d{1,15}$/.test(text) ? Number(text) : undefined;
  return time !== undefined && time <= now ? time : undefined;
}

/**
 * Each host session's ask and its outcome (`<session>.ask`, `<session>.outcome`). The outcome is
 * created once (`createExclusive`): the mod's claim writes `taken`, its hold (a helper, a draft, the person
 * or the band's count) `held`, the restart's withdraw `withdrawn`, and whichever comes later learns that it
 * lost, so a tab is never both cleared and ended, nor ended while it held the ask. A hold's reason goes in
 * `<session>.held` and since when live helpers hold it in `<session>.since` first, so the restart reads them once it
 * sees `held`. Callers check the session id with
 * `isClaudeSessionId` (src/mod/clear-hand.ts) first; an unsafe one throws.
 */
export class ClearAsks {
  private readonly files: Files;
  private readonly dir: string;

  constructor(files: Files, dir: string) {
    this.files = files;
    this.dir = dir;
  }

  /** Posts a new ask, first removing an outcome (and the hold's files) a run that stopped before its close left, so the ask starts unclaimed. */
  async post(hostSession: string, ask: PostedClearAsk): Promise<void> {
    await this.files.remove(this.outcomePath(hostSession));
    await this.files.remove(this.holdWhyPath(hostSession));
    await this.files.remove(this.heldSincePath(hostSession));
    await this.files.write(this.askPath(hostSession), `${JSON.stringify(ask)}\n`);
  }

  /** The session's ask; undefined when there is none or it is damaged. */
  async ask(hostSession: string): Promise<ClearAsk | undefined> {
    const text = await this.files.read(this.askPath(hostSession));
    return text === undefined ? undefined : parseClearAsk(text);
  }

  /** True when this claim won the ask; false when it was answered first (the restart withdrew it). */
  async claim(hostSession: string): Promise<boolean> {
    return this.files.createExclusive(this.outcomePath(hostSession), CLAIM_TAKEN);
  }

  /** True when this claim won an ask in `end` mode, so the restart ends the session and the tab runs no /clear; false when it was answered first. */
  async claimEnd(hostSession: string): Promise<boolean> {
    return this.files.createExclusive(this.outcomePath(hostSession), CLAIM_END);
  }

  /**
   * True when this hold won the ask, so the restart neither clears nor ends the session; false when it was
   * answered first. `why`, the mod's reason, and `since`, since when live helpers hold it, are written before the
   * outcome, so they are there when the restart sees `held`.
   */
  async hold(hostSession: string, why: string | undefined, since?: number): Promise<boolean> {
    const line = why === undefined ? '' : holdWhyLine(why);
    if (line !== '') {
      await this.files.write(this.holdWhyPath(hostSession), `${line}\n`);
    }
    if (since !== undefined) {
      await this.files.write(this.heldSincePath(hostSession), `${since}\n`);
    }
    return this.files.createExclusive(this.outcomePath(hostSession), CLAIM_HELD);
  }

  /** Since when live helpers hold the ask, in milliseconds since the epoch; undefined when the mod did not say, or gave no time up to `now`. */
  async heldSince(hostSession: string, now: number): Promise<number | undefined> {
    return pastTimeOf(((await this.files.read(this.heldSincePath(hostSession))) ?? '').trim(), now);
  }

  /** Why the tab held the ask; undefined when it gave no reason (a mod older than the reason) or did not hold it. */
  async heldWhy(hostSession: string): Promise<string | undefined> {
    const line = holdWhyLine((await this.files.read(this.holdWhyPath(hostSession))) ?? '');
    return line === '' ? undefined : line;
  }

  /** True when the ask was taken back unanswered; false when a tab claimed or held it first. */
  async withdraw(hostSession: string): Promise<boolean> {
    return this.files.createExclusive(this.outcomePath(hostSession), CLAIM_WITHDRAWN);
  }

  /** How the ask was answered; undefined while it is not (or the outcome is damaged). */
  async outcome(hostSession: string): Promise<ClaimOutcome | undefined> {
    const text = await this.files.read(this.outcomePath(hostSession));
    return text === undefined ? undefined : outcomeOf(text);
  }

  /** Removes the ask, then its outcome and the hold's files, so a tab looking meanwhile finds no ask before the outcome goes. */
  async close(hostSession: string): Promise<void> {
    await this.files.remove(this.askPath(hostSession));
    await this.files.remove(this.outcomePath(hostSession));
    await this.files.remove(this.holdWhyPath(hostSession));
    await this.files.remove(this.heldSincePath(hostSession));
  }

  private askPath(hostSession: string): string {
    return this.checked(askFileOf(this.dir, hostSession), hostSession);
  }

  private outcomePath(hostSession: string): string {
    return this.checked(outcomeFileOf(this.dir, hostSession), hostSession);
  }

  private holdWhyPath(hostSession: string): string {
    return this.checked(holdWhyFileOf(this.dir, hostSession), hostSession);
  }

  private heldSincePath(hostSession: string): string {
    return this.checked(heldSinceFileOf(this.dir, hostSession), hostSession);
  }

  private checked(path: string | undefined, hostSession: string): string {
    if (path === undefined) {
      throw new Error(`"${hostSession}" is not a host session id`);
    }
    return path;
  }
}
