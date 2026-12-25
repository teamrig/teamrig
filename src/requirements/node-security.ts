// Written by tools/release/node-security-cli.ts --write from nodejs.org's release index: never edit a row by hand.

/** A Node.js major's latest security release: the version and the day it came out. */
export interface NodeSecurityRow {
  readonly major: number;
  readonly version: string;
  readonly released: string;
}

/**
 * The latest security release of each Node.js major teamrig runs on, as of this teamrig release. It is compiled in, so
 * no user's machine reads the network to learn that its Node.js misses a security fix (T7510).
 */
export const NODE_SECURITY: readonly NodeSecurityRow[] = [
  { major: 22, version: '22.24.0', released: '2026-12-07' },
  { major: 23, version: '23.11.1', released: '2025-05-14' },
  { major: 24, version: '24.24.0', released: '2026-12-07' },
  { major: 25, version: '25.8.2', released: '2026-03-24' },
  { major: 26, version: '26.15.0', released: '2026-12-07' },
];
