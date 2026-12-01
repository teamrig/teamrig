/**
 * The README's fewer-tokens picture: the same subscription twice, as two bars of the same length. Agents left on their
 * own spend much of it on waste (work done twice, idle agents looping, noisy messages); with teamrig most of it goes
 * into work and a thin slice into handoffs. The bars' shares are an illustration, not a measurement. The first bar,
 * the second and then the caption fade in and hold, in one CSS loop and no script, so GitHub shows it in an <img>.
 * With motion turned off it is a still of the finished picture. It follows the reader's light or dark colour scheme.
 */
import { escapeXml, renderSvg } from './svg.ts';
import { themeStyle } from './theme.ts';
import { Timeline, type Clock } from './timeline.ts';

const WIDTH = 960;
export const SAVINGS_HEIGHT = 226;

/** 12.4 s a loop; the picture fades out at 11.6 s; the still shows 10.8 s, when it is finished. */
export const SAVINGS_CLOCK: Clock = { loop: 12.4, end: 11.6, rest: 10.8 };

/** When each part shows, in seconds. */
export const SAVINGS_STEPS = { alone: 0.6, teamrig: 2.6, caption: 4.4 } as const;

export interface Share {
  readonly title: string;
  /** The share of the subscription, in percent. */
  readonly share: number;
  /** True for the work itself; the rest is waste or upkeep. */
  readonly work: boolean;
}

export interface UsageBar {
  readonly name: string;
  readonly shares: readonly Share[];
}

export const ALONE: UsageBar = {
  name: 'Agents alone',
  shares: [
    { title: 'Work', share: 40, work: true },
    { title: 'Done twice', share: 22, work: false },
    { title: 'Idle loops', share: 20, work: false },
    { title: 'Noise', share: 18, work: false },
  ],
};

export const WITH_TEAMRIG: UsageBar = {
  name: 'With teamrig',
  shares: [
    { title: 'Work', share: 88, work: true },
    { title: 'Handoffs', share: 12, work: false },
  ],
};

export const CAPTION = 'Same usage, more done: no task done twice, idle agents stop, messages short and batched.';

/** The bars run from x0 to x1; each row's top, the bar's height, and the caption's baseline. */
const BAR = { x0: 180, x1: 960, height: 64 } as const;
const ROW_TOPS = [24, 114] as const;
const CAPTION_Y = 216;
/** A segment sits this far inside its share, on every side. */
const INSET = 2;

/** A share's segments laid end to end from the bar's left edge, each as wide as its share. */
export interface Segment {
  readonly share: Share;
  readonly x: number;
  readonly width: number;
}

export function segmentsOf(bar: UsageBar): Segment[] {
  let before = 0;
  return bar.shares.map((share) => {
    const x = BAR.x0 + ((BAR.x1 - BAR.x0) * before) / 100;
    before += share.share;
    return { share, x, width: ((BAR.x1 - BAR.x0) * share.share) / 100 };
  });
}

/** The total of a bar's shares, in percent: each bar is the whole subscription. */
export const totalOf = (bar: UsageBar): number => bar.shares.reduce((sum, share) => sum + share.share, 0);

function row(bar: UsageBar, top: number, step: string, cls: string): string[] {
  return [
    `<g data-step="${step}" class="${cls}">`,
    `<text x="0" y="${top + 28}" class="name">${escapeXml(bar.name)}</text>`,
    `<text x="0" y="${top + 50}" class="sub">same subscription</text>`,
    ...segmentsOf(bar).flatMap((segment) => [
      `<rect x="${(segment.x + INSET).toFixed(1)}" y="${top + INSET}" width="${(segment.width - 2 * INSET).toFixed(1)}" height="${BAR.height - 2 * INSET}" rx="6" class="${segment.share.work ? 'work' : 'waste'}"/>`,
      `<text x="${(segment.x + 14).toFixed(1)}" y="${top + 38}" class="${segment.share.work ? 'title' : 'title waste-words'}">${escapeXml(segment.share.title)}</text>`,
    ]),
    `</g>`,
  ];
}

/** The picture as an SVG file. */
export function renderSavings(): string {
  const t = new Timeline(SAVINGS_CLOCK);
  const words = (bar: UsageBar): string => bar.shares.map((share) => share.title.toLowerCase()).join(', ');
  const body = [
    ...row(ALONE, ROW_TOPS[0], 'alone', t.show(SAVINGS_STEPS.alone, { motion: 'fade' })),
    ...row(WITH_TEAMRIG, ROW_TOPS[1], 'teamrig', t.show(SAVINGS_STEPS.teamrig, { motion: 'fade' })),
    `<text x="0" y="${CAPTION_Y}" data-step="caption" class="caption ${t.show(SAVINGS_STEPS.caption, { motion: 'fade' })}">${escapeXml(CAPTION)}</text>`,
  ];
  return renderSvg({
    width: WIDTH,
    height: SAVINGS_HEIGHT,
    label: `The same subscription, twice. ${ALONE.name}: ${words(ALONE)}. ${WITH_TEAMRIG.name}: mostly work, a little for handoffs. ${CAPTION}`,
    style: [
      ...themeStyle(),
      '.name{font-size:17px;font-weight:600}.sub{font-size:14px;fill:var(--muted)}.title{font-size:16px;font-weight:600}.caption{font-size:16px}',
      '.work{fill:var(--purple);fill-opacity:0.3}',
      '.waste{fill:none;stroke:var(--muted);stroke-width:1.4;stroke-dasharray:6 4}.waste-words{fill:var(--muted)}',
      t.css(),
      '@media (prefers-reduced-motion:reduce){*{animation:none!important}}',
    ],
    body,
  });
}
