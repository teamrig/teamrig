import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../core/lock.ts';

/** How long an open code may be swapped for a cookie: long enough for a browser to start, short enough to age out. */
export const OPEN_CODE_MS = 60_000;

/** The most browser cookies held at once; past it the oldest is forgotten and its browser opens again. */
export const MAX_COOKIES = 64;

/** A fresh random value, base64url: the token, an open code or a cookie value. */
export type Mint = () => string;

/** 32 random bytes, base64url. */
export const mintRandom: Mint = () => randomBytes(32).toString('base64url');

/**
 * What the service holds to tell its own callers from anyone else (docs/design/serve.md, Security). The start's token
 * is for a program holding `serve.json` (a bearer). A browser never sees it: the opener gets a one-time open code,
 * valid for 60 s, which `/open` swaps for a cookie value minted for that browser. Codes and cookies are kept only as
 * sha256 hashes, so a dump of the service's memory gives none of them back, and each comparison takes the same time.
 */
export class ServeCredentials {
  private readonly tokenHash: Buffer;
  /** Open codes by hash, each with the clock time it stops being valid. */
  private readonly codes = new Map<string, number>();
  /** Minted cookie values by hash, oldest first. */
  private readonly cookies = new Set<string>();

  private readonly token: string;
  private readonly clock: Clock;
  private readonly mint: Mint;

  constructor(token: string, clock: Clock, mint: Mint = mintRandom) {
    this.token = token;
    this.clock = clock;
    this.mint = mint;
    this.tokenHash = hashOf(token);
  }

  /** Whether `given` is the start's token, in time that tells nothing of either. */
  isToken(given: string | null | undefined): boolean {
    return given !== null && given !== undefined && timingSafeEqual(hashOf(given), this.tokenHash);
  }

  /** A new open code, good for one swap within {@link OPEN_CODE_MS}. */
  issueOneTimeCode(): string {
    this.dropExpired();
    const code = this.mint();
    this.codes.set(keyOf(code), this.clock.now() + OPEN_CODE_MS);
    return code;
  }

  /** Swaps a live open code for a new cookie value, spending the code; undefined for an unknown, spent or old one. */
  redeemOneTimeCode(code: string | null | undefined): string | undefined {
    if (code === null || code === undefined) {
      return undefined;
    }
    this.dropExpired();
    const key = keyOf(code);
    if (!this.codes.delete(key)) {
      return undefined;
    }
    const cookie = this.mint();
    this.cookies.add(keyOf(cookie));
    if (this.cookies.size > MAX_COOKIES) {
      const oldest = this.cookies.values().next();
      if (oldest.done !== true) {
        this.cookies.delete(oldest.value);
      }
    }
    return cookie;
  }

  /** Whether `given` is a cookie value this service minted. */
  isCookie(given: string | undefined): boolean {
    return given !== undefined && this.cookies.has(keyOf(given));
  }

  /** The proof a second start asks for before it trusts this service: an HMAC of its nonce under the token. */
  proofOf(nonce: string): string {
    return proofOf(this.token, nonce);
  }

  private dropExpired(): void {
    const now = this.clock.now();
    for (const [key, until] of this.codes) {
      if (until <= now) {
        this.codes.delete(key);
      }
    }
  }
}

/** The HMAC-SHA256 of `nonce` under `token`, base64url: what a recorded service must answer to be reused. */
export function proofOf(token: string, nonce: string): string {
  return createHmac('sha256', token).update(nonce).digest('base64url');
}

/** Whether `given` is the proof of `nonce` under `token`, compared in constant time. */
export function isProof(token: string, nonce: string, given: string): boolean {
  return timingSafeEqual(hashOf(given), hashOf(proofOf(token, nonce)));
}

function hashOf(value: string): Buffer {
  return createHash('sha256').update(value).digest();
}

/**
 * A map key for a value: its hash, hex. A lookup by hash leaks at most which hash bucket matched, never the value's
 * bytes, since the value an attacker sends is hashed before it meets the held one.
 */
function keyOf(value: string): string {
  return hashOf(value).toString('hex');
}
