import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contrast } from './colour.ts';
import { close, PictureReader } from './picture-reader.ts';
import { ascending, mediaIn } from './stylesheet.ts';
import { AGENTS, agentTop, MEMORY_HEIGHT, MEMORY_LINES, renderTeamwork, rowTop, TEAMWORK_CLOCK, TEAMWORK_HEIGHT, TEAMWORK_STEPS, TRAIL } from './teamwork.ts';
import { themeStyle, TOKENS } from './theme.ts';
import { FADE } from './timeline.ts';

const svg = renderTeamwork();
const picture = new PictureReader(svg, TEAMWORK_CLOCK);
const rows = TRAIL.map((_, i) => picture.find('data-row', String(i)));

describe('renderTeamwork', () => {
  it('draws the same bytes every time, as well-formed XML named for screen readers', () => {
    assert.equal(renderTeamwork(), svg);
    assert.equal(picture.root.attributes.get('role'), 'img');
    const label = picture.root.attributes.get('aria-label') ?? '';
    assert.match(label, /^Agents share one memory: the Lead, the API agent, the Web agent hand work to each other through it/);
    assert.match(label, /One decision, traced back: Decision: Signup becomes one page\. Why: .* Came of it: Drop-off down to 12%\.$/);
    assert.equal(picture.title(), label);
  });

  it('runs every animated class on keyframes that ascend from 0% to 100%, and stops for reduced motion', () => {
    assert.ok(picture.animations.size > 0);
    for (const [selector, name] of picture.animations) {
      const stops = picture.frames.get(name)?.stops ?? [];
      assert.ok(ascending(stops), `${selector}: ${stops.join(' ')}`);
      assert.deepEqual([stops[0], stops.at(-1)], [0, 100], selector);
    }
    assert.equal(mediaIn(picture.css).get('(prefers-reduced-motion:reduce)'), '*{animation:none!important}');
  });

  it('shows the agents, the memory, its links, then the trail row by row, and holds it all for at least 5 s', () => {
    const parts = [picture.find('data-step', 'agents'), picture.find('data-step', 'memory'), picture.find('data-step', 'links'), ...rows];
    const expected = [TEAMWORK_STEPS.agents, TEAMWORK_STEPS.memory, TEAMWORK_STEPS.links, ...rows.map((_, i) => TEAMWORK_STEPS.trail + i * TEAMWORK_STEPS.rowStep)];
    parts.forEach((part, i) => assert.ok(close(picture.shownAt(part), expected[i] ?? Number.NaN), `part ${i}: ${picture.shownAt(part)}`));
    const lastShown = expected.at(-1) ?? 0;
    assert.ok(TEAMWORK_CLOCK.end - FADE - (lastShown + FADE) >= 5);
  });

  it('shows the finished picture in its still, with every word', () => {
    assert.ok(picture.allStill());
    assert.deepEqual(picture.words(picture.find('data-step', 'agents')), ['Agents share one memory', ...AGENTS.flatMap((agent) => [agent.name, agent.role])]);
    assert.deepEqual(picture.words(picture.find('data-step', 'memory')), ['Shared memory', ...MEMORY_LINES]);
    assert.deepEqual(picture.words(picture.find('data-step', 'links')), ['hands off', 'picks up', 'asks']);
    assert.deepEqual(
      rows.map((row) => picture.words(row)),
      TRAIL.map((row) => [row.label, row.text]),
    );
  });

  it('traces one decision from what was decided, through why and its cause, to what it touched and what came of it', () => {
    assert.deepEqual(
      TRAIL.map((row) => row.label),
      ['Decision', 'Why', 'Caused by', 'Touched', 'Came of it'],
    );
  });

  it('lays the memory beside every agent, and the trail inside the picture', () => {
    const lastAgent = agentTop(AGENTS.length - 1);
    assert.ok(MEMORY_HEIGHT > lastAgent - agentTop(0));
    assert.ok(rowTop(TRAIL.length - 1) + 40 < TEAMWORK_HEIGHT);
  });

  it('opens its stylesheet with the theme, colours only with its tokens, and keeps its words readable', () => {
    assert.ok(picture.css.trimStart().startsWith(themeStyle().join('\n')));
    for (const [, name = ''] of picture.css.matchAll(/var\(--([\w-]+)\)/g)) assert.ok(Object.hasOwn(TOKENS, name), `--${name}`);
    for (const side of [0, 1] as const) {
      assert.ok(contrast(TOKENS.purple[side], TOKENS.bg[side]) >= 4.5, `trail labels on side ${side}`);
      assert.ok(contrast(TOKENS.muted[side], TOKENS.tint[side]) >= 4.5, `memory lines on side ${side}`);
      assert.ok(contrast(TOKENS.muted[side], TOKENS.tile[side]) >= 4.5, `agent roles on side ${side}`);
    }
  });
});
