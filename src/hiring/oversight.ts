import type { AncestorRole } from '../config/roster.ts';

/**
 * The oversight roles a team needs a holder for (T5477): a security reviewer and a delivery owner on every team, and a
 * performance owner on a team large enough to gain from one (T8466). `hire --role` takes the word a person types for
 * one, and fills the hire's job from the brief here, so a lead adding the missing role writes no job text of its own;
 * `check` names the same word in its ROLE-MISSING fix.
 */

export const OVERSIGHT_WORDS = ['security', 'delivery', 'performance'] as const;

export type OversightWord = (typeof OVERSIGHT_WORDS)[number];

export interface OversightRole {
  /** The key under `roles` it fills. */
  readonly role: AncestorRole;
  /** What people call it, in a line of text. */
  readonly title: string;
  /** The job a hire for it gets as its scope, unless the lead gives its own. */
  readonly brief: string;
  /** How many sessions a team has, its lead included, before `check` says it misses a holder. */
  readonly missingFrom: number;
}

/** A role no team is too small for. */
const EVERY_TEAM = 1;

/**
 * Below this many sessions, one more for performance alone costs a large part of what it could save. A judgment, not a
 * measurement.
 */
const PERFORMANCE_MISSING_FROM = 10;

export const OVERSIGHT_ROLES: Readonly<Record<OversightWord, OversightRole>> = {
  security: {
    role: 'securityReviewer',
    title: 'security reviewer',
    brief:
      'Security reviewer (roles.securityReviewer): reviews the privileged commands sessions ask to run (exec), audits each hand step file before the human runs it, and takes the secret and security findings; its asks come first and it never holds anyone for budget',
    missingFrom: EVERY_TEAM,
  },
  delivery: {
    role: 'deliveryOwner',
    title: 'delivery owner',
    brief: 'Delivery owner (roles.deliveryOwner): owns the delivery flow (the queue, merges, deploys and their proofs) and fleet health (sessions, room on the host, restores, alerts)',
    missingFrom: EVERY_TEAM,
  },
  performance: {
    role: 'performanceOwner',
    title: 'performance owner',
    brief:
      "Performance owner (roles.performanceOwner): owns what the team's product and its tools cost to run (CPU, memory, disk, network, tokens, waiting time): measures before and after a change, keeps one ranked list of root fixes, and reviews each design for its cost before it is agreed; it switches off no guard or check to save load without the security reviewer's yes",
    missingFrom: PERFORMANCE_MISSING_FROM,
  },
};

export function isOversightWord(text: string): text is OversightWord {
  return OVERSIGHT_WORDS.some((word) => word === text);
}

/** Each role's word, written out so the compiler refuses a role that has none. */
const WORD_OF_ROLE: Readonly<Record<AncestorRole, OversightWord>> = {
  deliveryOwner: 'delivery',
  securityReviewer: 'security',
  performanceOwner: 'performance',
};

/** The word `hire --role` takes for a role. */
export function oversightWordOf(role: AncestorRole): OversightWord {
  return WORD_OF_ROLE[role];
}
