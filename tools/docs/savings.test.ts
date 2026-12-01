import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contrast, mix } from './colour.ts';
import { close, PictureReader } from './picture-reader.ts';
import { ALONE, CAPTION, renderSavings, SAVINGS_CLOCK, SAVINGS_STEPS, segmentsOf, totalOf, WITH_TEAMRIG, type UsageBar } from './savings.ts';
import { ascending, mediaIn, valueOf } from './stylesheet.ts';
import { themeStyle, TOKENS } from './theme.ts';
import { FADE } from './timeline.ts';

const svg = renderSavings();
const picture = new PictureReader(svg, SAVINGS_CLOCK);
const workShare = (bar: UsageBar): number => bar.shares.filter((share) => share.work).reduce((sum, share) => sum + share.share, 0);

describe('renderSavings', () => {
  it('draws the same bytes every time, as well-formed XML named for screen readers', () => {
    assert.equal(renderSavings(), svg);
    assert.equal(picture.root.attributes.get('role'), 'img');
    const label = picture.root.attributes.get('aria-label') ?? '';
    assert.match(label, /^The same subscription, twice\. Agents alone: work, done twice, idle loops, noise\. With teamrig: mostly work/);
    assert.ok(label.endsWith(CAPTION));
    assert.equal(picture.title(), label);
  });

  it('runs every animated class on keyframes that ascend from 0% to 100%, and stops for reduced motion', () => {
    assert.equal(picture.animations.size, 3);
    for (const [selector, name] of picture.animations) {
      const stops = picture.frames.get(name)?.stops ?? [];
      assert.ok(ascending(stops), `${selector}: ${stops.join(' ')}`);
      assert.deepEqual([stops[0], stops.at(-1)], [0, 100], selector);
    }
    assert.equal(mediaIn(picture.css).get('(prefers-reduced-motion:reduce)'), '*{animation:none!important}');
  });

  it('shows the bar of agents alone, then the bar with teamrig, then the caption, and holds them for at least 5 s', () => {
    const parts = ['alone', 'teamrig', 'caption'].map((step) => picture.find('data-step', step));
    const expected = [SAVINGS_STEPS.alone, SAVINGS_STEPS.teamrig, SAVINGS_STEPS.caption];
    parts.forEach((part, i) => assert.ok(close(picture.shownAt(part), expected[i] ?? Number.NaN), `part ${i}: ${picture.shownAt(part)}`));
    assert.ok(SAVINGS_CLOCK.end - FADE - (SAVINGS_STEPS.caption + FADE) >= 5);
  });

  it('shows the finished picture in its still, with every word', () => {
    assert.ok(picture.allStill());
    assert.deepEqual(picture.words(picture.find('data-step', 'alone')), ['Agents alone', 'same subscription', 'Work', 'Done twice', 'Idle loops', 'Noise']);
    assert.deepEqual(picture.words(picture.find('data-step', 'teamrig')), ['With teamrig', 'same subscription', 'Work', 'Handoffs']);
    assert.deepEqual(picture.words(picture.find('data-step', 'caption')), [CAPTION]);
  });

  it('draws both bars as the whole subscription, and more of it as work with teamrig', () => {
    assert.equal(totalOf(ALONE), 100);
    assert.equal(totalOf(WITH_TEAMRIG), 100);
    assert.ok(workShare(WITH_TEAMRIG) > workShare(ALONE));
    for (const bar of [ALONE, WITH_TEAMRIG]) {
      const segments = segmentsOf(bar);
      const last = segments.at(-1);
      assert.ok(last !== undefined && close(last.x + last.width, 960), bar.name);
    }
  });

  it('lays a bar out end to end, each segment as wide as its share', () => {
    const bar: UsageBar = {
      name: 'test',
      shares: [
        { title: 'a', share: 25, work: true },
        { title: 'b', share: 75, work: false },
      ],
    };
    const [first, second] = segmentsOf(bar);
    assert.ok(first !== undefined && second !== undefined);
    assert.ok(close(first.x + first.width, second.x));
    assert.ok(close(second.width, first.width * 3));
  });

  it('opens its stylesheet with the theme, colours only with its tokens, and keeps the work words readable', () => {
    assert.ok(picture.css.trimStart().startsWith(themeStyle().join('\n')));
    for (const [, name = ''] of picture.css.matchAll(/var\(--([\w-]+)\)/g)) assert.ok(Object.hasOwn(TOKENS, name), `--${name}`);
    const shade = Number(valueOf(picture.rules.get('.work') ?? '', 'fill-opacity'));
    for (const side of [0, 1] as const) assert.ok(contrast(TOKENS.fg[side], mix(TOKENS.purple[side], TOKENS.bg[side], shade)) >= 4.5, `side ${side}`);
  });
});
