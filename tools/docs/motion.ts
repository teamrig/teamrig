/**
 * Which drawn pictures move. Most are read beside the text, so they stand still; only the two that tell the README's
 * story play it once and stop on the finished state: the hero (an ask becomes tasks, a question, done) and the task's
 * trip (a task added, taken, merged). Owner, T6410: an always-moving picture is an annoyance, not a help.
 */
import type { Playback } from './timeline.ts';

export const PLAYBACK = {
  hero: 'once',
  'task-flow': 'once',
  growth: 'still',
  guards: 'still',
  'lead-meeting': 'still',
  'lead-morning': 'still',
  plan: 'still',
  reboot: 'still',
  savings: 'still',
  skill: 'still',
  teamwork: 'still',
} as const satisfies Record<string, Playback>;

/** A picture drawn on a timeline, by its file's name in docs/images without `.svg`. */
export type TimedPicture = keyof typeof PLAYBACK;
