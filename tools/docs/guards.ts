/**
 * The README's safe-by-default picture: four cards in a row, one guard each. Three stop a risky act (a force-push to
 * main, a secret in a commit, an unvetted package) and one lets a risky command run once the security reviewer approved
 * it. Each card stays true to a guard in the code: the push guard, the secret guard's commit scan, the package guard's
 * age and advisory check, and `teamrig exec`'s review. The cards fade in one by one, then their verdicts pop in, in one
 * CSS loop and no script, so GitHub shows it in an <img>. With motion turned off it is a still of the finished
 * picture. It follows the reader's light or dark colour scheme.
 */
import { escapeXml, renderSvg } from './svg.ts';
import { themeStyle } from './theme.ts';
import { Timeline, type Clock } from './timeline.ts';

const WIDTH = 960;
export const GUARDS_HEIGHT = 214;

/** 13.4 s a loop; the picture fades out at 12.6 s; the still shows 11.8 s, when it is finished. */
export const GUARDS_CLOCK: Clock = { loop: 13.4, end: 12.6, rest: 11.8 };

/** When the first card shows and its verdict pops in, in seconds; the next ones follow `step` apart. */
export const GUARDS_STEPS = { card: 0.6, verdict: 3.4, step: 0.6 } as const;

export type Verdict = 'stopped' | 'approved';

export interface Guard {
  readonly title: string;
  readonly verdict: Verdict;
  readonly lines: readonly string[];
}

export const GUARDS: readonly Guard[] = [
  { title: 'Force-push to main', verdict: 'stopped', lines: ['Pushes to your main', 'branch wait for your', 'approval.'] },
  { title: 'Secret in a commit', verdict: 'stopped', lines: ['Keys and tokens are', 'caught before they', 'are committed.'] },
  { title: 'Unvetted package', verdict: 'stopped', lines: ['A version too new or', 'with an advisory is', 'not installed.'] },
  { title: 'Risky command', verdict: 'approved', lines: ['The security reviewer', 'checks it first, then', 'it runs.'] },
];

export const VERDICT_WORDS: Readonly<Record<Verdict, string>> = { stopped: 'Stopped', approved: 'Approved' };

const CARD = { width: 222, height: 214, gap: 24, pad: 20 } as const;

/** A card's left edge. */
export const cardX = (i: number): number => i * (CARD.width + CARD.gap);

/** The verdict's mark on its chip: a barred circle when stopped, a tick when approved. */
function mark(verdict: Verdict, x: number, y: number): string {
  const cx = x + 22;
  const cy = y + 22;
  return verdict === 'stopped'
    ? `<circle cx="${cx}" cy="${cy}" r="11" class="mark stopped"/><path d="M${cx - 7.5} ${cy + 7.5}l15 -15" class="mark stopped"/>`
    : `<circle cx="${cx}" cy="${cy}" r="11" class="mark approved"/><path d="m${cx - 5.5} ${cy + 0.5} 3.8 3.8 7.2 -7.6" class="mark approved"/>`;
}

function card(guard: Guard, i: number, t: Timeline): string[] {
  const x = cardX(i);
  const left = x + CARD.pad;
  return [
    `<g data-card="${i}" class="${t.show(GUARDS_STEPS.card + i * GUARDS_STEPS.step, { motion: 'fade' })}">`,
    `<rect x="${x + 0.5}" y="0.5" width="${CARD.width - 1}" height="${CARD.height - 1}" rx="14" class="card"/>`,
    `<text x="${left}" y="104" class="cardtitle">${escapeXml(guard.title)}</text>`,
    ...guard.lines.map((line, j) => `<text x="${left}" y="${134 + j * 21}" class="sub">${escapeXml(line)}</text>`),
    `</g>`,
    `<g data-verdict="${guard.verdict}" class="${t.pop(GUARDS_STEPS.verdict + i * GUARDS_STEPS.step)}">`,
    `<rect x="${left}" y="${CARD.pad}" width="44" height="44" rx="12" class="chip ${guard.verdict}"/>`,
    mark(guard.verdict, left, CARD.pad),
    `<text x="${left + 58}" y="${CARD.pad + 28}" class="verdict ${guard.verdict}">${VERDICT_WORDS[guard.verdict]}</text>`,
    `</g>`,
  ];
}

/** The picture as an SVG file. */
export function renderGuards(): string {
  const t = new Timeline(GUARDS_CLOCK);
  // The cards register their steps on the timeline, so they are drawn before t.css() writes the animations.
  const body = GUARDS.flatMap((guard, i) => card(guard, i, t));
  return renderSvg({
    width: WIDTH,
    height: GUARDS_HEIGHT,
    label: 'Safe by default: ' + GUARDS.map((guard) => `${guard.title}: ${VERDICT_WORDS[guard.verdict]}. ${guard.lines.join(' ')}`).join(' '),
    style: [
      ...themeStyle(),
      '.cardtitle{font-size:17px;font-weight:700}.sub{font-size:14.5px;fill:var(--muted)}.verdict{font-size:16px;font-weight:700}',
      '.card{fill:var(--tile);stroke:var(--line)}.chip{fill-opacity:.14}',
      '.mark{fill:none;stroke-width:2.2;stroke-linecap:round;stroke-linejoin:round}',
      '.chip.stopped{fill:var(--amber)}.chip.approved{fill:var(--green)}',
      '.mark.stopped{stroke:var(--amber)}.mark.approved{stroke:var(--green)}',
      'text.stopped{fill:var(--amber)}text.approved{fill:var(--green)}',
      t.css(),
      '@media (prefers-reduced-motion:reduce){*{animation:none!important}}',
    ],
    body,
  });
}
