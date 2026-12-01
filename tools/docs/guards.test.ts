import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { contrast } from './colour.ts';
import { cardX, GUARDS, GUARDS_CLOCK, GUARDS_STEPS, renderGuards, VERDICT_WORDS } from './guards.ts';
import { close, PictureReader } from './picture-reader.ts';
import { ascending, mediaIn } from './stylesheet.ts';
import { themeStyle, TOKENS } from './theme.ts';
import { FADE } from './timeline.ts';

const svg = renderGuards();
const picture = new PictureReader(svg, GUARDS_CLOCK);
const cards = GUARDS.map((_, i) => picture.find('data-card', String(i)));
const verdicts = picture.places.filter((place) => place.element.attributes.has('data-verdict')).map((place) => place.element);

describe('renderGuards', () => {
  it('draws the same bytes every time, as well-formed XML named for screen readers', () => {
    assert.equal(renderGuards(), svg);
    assert.equal(picture.root.attributes.get('role'), 'img');
    const label = picture.root.attributes.get('aria-label') ?? '';
    assert.match(label, /^Safe by default: Force-push to main: Stopped\. .* Risky command: Approved\. The security reviewer checks it first, then it runs\.$/);
    assert.equal(picture.title(), label);
  });

  it('runs every animated class on keyframes that ascend from 0% to 100%, and stops for reduced motion', () => {
    assert.equal(picture.animations.size, 2 * GUARDS.length);
    for (const [selector, name] of picture.animations) {
      const stops = picture.frames.get(name)?.stops ?? [];
      assert.ok(ascending(stops), `${selector}: ${stops.join(' ')}`);
      assert.deepEqual([stops[0], stops.at(-1)], [0, 100], selector);
    }
    assert.equal(mediaIn(picture.css).get('(prefers-reduced-motion:reduce)'), '*{animation:none!important}');
  });

  it('shows the cards one by one, then their verdicts one by one, and holds them for at least 5 s', () => {
    cards.forEach((card, i) => assert.ok(close(picture.shownAt(card), GUARDS_STEPS.card + i * GUARDS_STEPS.step), `card ${i}`));
    verdicts.forEach((verdict, i) => assert.ok(close(picture.shownAt(verdict), GUARDS_STEPS.verdict + i * GUARDS_STEPS.step), `verdict ${i}`));
    const lastVerdict = GUARDS_STEPS.verdict + (GUARDS.length - 1) * GUARDS_STEPS.step;
    assert.ok(GUARDS_CLOCK.end - FADE - (lastVerdict + 0.4) >= 5);
  });

  it('shows the finished picture in its still, with every word and verdict', () => {
    assert.ok(picture.allStill());
    assert.deepEqual(
      cards.map((card) => picture.words(card)),
      GUARDS.map((guard) => [guard.title, ...guard.lines]),
    );
    assert.deepEqual(
      verdicts.map((verdict) => picture.words(verdict)),
      GUARDS.map((guard) => [VERDICT_WORDS[guard.verdict]]),
    );
  });

  it('stops a force-push, a secret and an unvetted package, and runs a risky command once reviewed', () => {
    assert.deepEqual(
      GUARDS.map((guard) => [guard.title, guard.verdict]),
      [
        ['Force-push to main', 'stopped'],
        ['Secret in a commit', 'stopped'],
        ['Unvetted package', 'stopped'],
        ['Risky command', 'approved'],
      ],
    );
  });

  it('fits the four cards in the picture, the last ending at its right edge', () => {
    assert.equal(cardX(0), 0);
    assert.equal(cardX(GUARDS.length - 1) + 222, 960);
  });

  it('opens its stylesheet with the theme, colours only with its tokens, and keeps the verdicts readable on a card', () => {
    assert.ok(picture.css.trimStart().startsWith(themeStyle().join('\n')));
    for (const [, name = ''] of picture.css.matchAll(/var\(--([\w-]+)\)/g)) assert.ok(Object.hasOwn(TOKENS, name), `--${name}`);
    for (const side of [0, 1] as const) {
      for (const colour of [TOKENS.amber[side], TOKENS.green[side], TOKENS.muted[side]]) assert.ok(contrast(colour, TOKENS.tile[side]) >= 4.5, `${colour} on side ${side}`);
    }
  });
});
