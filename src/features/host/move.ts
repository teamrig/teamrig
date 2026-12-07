import type { HostGroup } from '../feature.ts';

/** A team's move from one machine to another. */
export const MOVE_FEATURES = {
  'move.host-files': { doc: "the AI CLI's files of a moved team: project memory and team skills", byDefault: 'on' },
} as const satisfies HostGroup<'move'>;
