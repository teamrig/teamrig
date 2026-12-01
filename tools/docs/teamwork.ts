/**
 * The README's working-together picture, in two halves. On the left, three agents hand work to each other over one
 * shared memory (tasks, decisions, handovers); on the right, one decision traced back: what was decided, why, what
 * caused it, what it touched and what came of it. The agents, the memory, its links and then the trail's rows fade in
 * one after another and hold, in one CSS loop and no script, so GitHub shows it in an <img>. With motion turned off
 * it is a still of the finished picture. It follows the reader's light or dark colour scheme.
 */
import { escapeXml, renderSvg } from './svg.ts';
import { themeStyle } from './theme.ts';
import { Timeline, type Clock } from './timeline.ts';

const WIDTH = 960;
export const TEAMWORK_HEIGHT = 306;

/** 15.4 s a loop; the picture fades out at 14.6 s; the still shows 13.8 s, when it is finished. */
export const TEAMWORK_CLOCK: Clock = { loop: 15.4, end: 14.6, rest: 13.8 };

/** When each part shows, in seconds: the agents, the memory, its links, the first trail row (the next ones follow `rowStep` apart). */
export const TEAMWORK_STEPS = { agents: 0.6, memory: 1.4, links: 2.2, trail: 3.6, rowStep: 0.9 } as const;

export interface Agent {
  readonly name: string;
  readonly role: string;
  /** What the agent does with the shared memory, written over its link. */
  readonly link: string;
}

export const AGENTS: readonly Agent[] = [
  { name: 'Lead', role: 'plans and assigns', link: 'hands off' },
  { name: 'API agent', role: 'builds the API', link: 'picks up' },
  { name: 'Web agent', role: 'builds the page', link: 'asks' },
];

export const MEMORY_LINES: readonly string[] = ['Tasks and owners', 'Decisions and why', 'Handovers'];

export interface TrailRow {
  /** What the row answers, in small muted words. */
  readonly label: string;
  readonly text: string;
}

/** One decision, from what was decided back to its cause and forward to its result. */
export const TRAIL: readonly TrailRow[] = [
  { label: 'Decision', text: 'Signup becomes one page' },
  { label: 'Why', text: 'Fewer steps lose fewer new users' },
  { label: 'Caused by', text: 'A report: 40% quit at step 3' },
  { label: 'Touched', text: 'The signup API and the signup page' },
  { label: 'Came of it', text: 'Drop-off down to 12%' },
];

/** The left half: the agents' column and the memory to their right. */
const AGENT_BOX = { x: 0.5, width: 160, height: 58, top: 66, gap: 22 } as const;
const MEMORY_BOX = { x: 270.5, width: 180, top: 66 } as const;
/** The right half: where the trail starts, a row's height, and the rail its dots sit on. */
const TRAIL_BOX = { x: 520, top: 58, row: 49, rail: 527 } as const;
const HEAD_Y = 30;

/** An agent tile's top edge. */
export const agentTop = (i: number): number => AGENT_BOX.top + i * (AGENT_BOX.height + AGENT_BOX.gap);
/** The memory spans every agent tile, so each agent's link is one straight line. */
export const MEMORY_HEIGHT = agentTop(AGENTS.length - 1) + AGENT_BOX.height - MEMORY_BOX.top;

function agents(t: Timeline): string[] {
  return [
    `<g data-step="agents" class="${t.show(TEAMWORK_STEPS.agents, { motion: 'fade' })}">`,
    `<text x="0" y="${HEAD_Y}" class="head">Agents share one memory</text>`,
    ...AGENTS.flatMap((agent, i) => {
      const top = agentTop(i);
      return [
        `<rect x="${AGENT_BOX.x}" y="${top + 0.5}" width="${AGENT_BOX.width}" height="${AGENT_BOX.height}" rx="10" class="tile"/>`,
        `<text x="16" y="${top + 25}" class="name">${escapeXml(agent.name)}</text>`,
        `<text x="16" y="${top + 46}" class="sub">${escapeXml(agent.role)}</text>`,
      ];
    }),
    `</g>`,
  ];
}

function memory(t: Timeline): string[] {
  const middle = MEMORY_BOX.x + MEMORY_BOX.width / 2;
  const top = MEMORY_BOX.top + MEMORY_HEIGHT / 2 - 50;
  return [
    `<g data-step="memory" class="${t.show(TEAMWORK_STEPS.memory, { motion: 'fade' })}">`,
    `<rect x="${MEMORY_BOX.x}" y="${MEMORY_BOX.top + 0.5}" width="${MEMORY_BOX.width}" height="${MEMORY_HEIGHT}" rx="14" class="memory"/>`,
    `<text x="${middle}" y="${top}" text-anchor="middle" class="name">Shared memory</text>`,
    ...MEMORY_LINES.map((line, i) => `<text x="${middle}" y="${top + 32 + i * 24}" text-anchor="middle" class="sub">${escapeXml(line)}</text>`),
    `</g>`,
  ];
}

function links(t: Timeline): string[] {
  const from = AGENT_BOX.x + AGENT_BOX.width + 8;
  const to = MEMORY_BOX.x - 8;
  return [
    `<g data-step="links" class="${t.show(TEAMWORK_STEPS.links, { motion: 'fade' })}">`,
    ...AGENTS.flatMap((agent, i) => {
      const y = agentTop(i) + AGENT_BOX.height / 2 + 0.5;
      return [
        `<path d="M${from} ${y}H${to}m-7 -6l7 6l-7 6M${from + 7} ${y - 6}l-7 6l7 6" class="link"/>`,
        `<text x="${(from + to) / 2}" y="${y - 10}" text-anchor="middle" class="note">${escapeXml(agent.link)}</text>`,
      ];
    }),
    `</g>`,
  ];
}

/** A trail row's top edge. */
export const rowTop = (i: number): number => TRAIL_BOX.top + i * TRAIL_BOX.row;

function trail(t: Timeline): string[] {
  const lastDot = rowTop(TRAIL.length - 1) + 24;
  return [
    `<g data-step="trail">`,
    `<text x="${TRAIL_BOX.x}" y="${HEAD_Y}" class="head ${t.show(TEAMWORK_STEPS.trail, { motion: 'fade' })}">One decision, traced back</text>`,
    `<path d="M${TRAIL_BOX.rail} ${rowTop(0) + 24}V${lastDot}" class="rail ${t.show(TEAMWORK_STEPS.trail, { motion: 'fade' })}"/>`,
    ...TRAIL.flatMap((row, i) => {
      const top = rowTop(i);
      return [
        `<g data-row="${i}" class="${t.show(TEAMWORK_STEPS.trail + i * TEAMWORK_STEPS.rowStep, { motion: 'fade' })}">`,
        `<circle cx="${TRAIL_BOX.rail}" cy="${top + 24}" r="6" class="${i === 0 ? 'dot first' : 'dot'}"/>`,
        `<text x="${TRAIL_BOX.x + 24}" y="${top + 15}" class="label">${escapeXml(row.label)}</text>`,
        `<text x="${TRAIL_BOX.x + 24}" y="${top + 36}" class="row">${escapeXml(row.text)}</text>`,
        `</g>`,
      ];
    }),
    `</g>`,
  ];
}

/** The picture as an SVG file. */
export function renderTeamwork(): string {
  const t = new Timeline(TEAMWORK_CLOCK);
  const body = [...agents(t), ...memory(t), ...links(t), ...trail(t)];
  return renderSvg({
    width: WIDTH,
    height: TEAMWORK_HEIGHT,
    label:
      `Agents share one memory: ${AGENTS.map((agent) => `the ${agent.name}`).join(', ')} hand work to each other through it, ` +
      `holding ${MEMORY_LINES.map((line) => line.toLowerCase()).join(', ')}. One decision, traced back: ` +
      TRAIL.map((row) => `${row.label}: ${row.text}.`).join(' '),
    style: [
      ...themeStyle(),
      '.head{font-size:17px;font-weight:600}.name{font-size:16px;font-weight:600}.sub{font-size:14px;fill:var(--muted)}',
      '.note{font-size:13px;fill:var(--muted)}.label{font-size:13px;font-weight:600;fill:var(--purple)}.row{font-size:16px}',
      '.tile{fill:var(--tile);stroke:var(--line)}.memory{fill:var(--tint);stroke:var(--purple);stroke-width:1.4}',
      '.link{fill:none;stroke:var(--muted);stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}',
      '.rail{fill:none;stroke:var(--line);stroke-width:2}.dot{fill:var(--bg);stroke:var(--purple);stroke-width:2}.first{fill:var(--purple)}',
      t.css(),
      '@media (prefers-reduced-motion:reduce){*{animation:none!important}}',
    ],
    body,
  });
}
