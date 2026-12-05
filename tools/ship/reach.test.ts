import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CARRIER_FORMS, carrierGap, carriesToUsers, hasCarrier, parseReach, REACH_VALUES, reachGate, reachRefusal, reachValueOf } from './reach.ts';

describe('reachValueOf', () => {
  it('reads a Reach line anywhere in the note', () => {
    assert.equal(reachValueOf('Reach: plugin: a hook every team runs\n\n## What\n- x'), 'plugin: a hook every team runs');
    assert.equal(reachValueOf('## What\n- x\r\nReach: team\r\n'), 'team');
  });

  it('reads the first line of a ## Reach section, past blanks and the template comment', () => {
    assert.equal(reachValueOf('## Reach\n<!-- All users ... -->\n\ncontributors (CI)\n## Changes'), 'contributors (CI)');
  });

  it('skips a template comment that spans lines, a heading inside it included (T6552)', () => {
    assert.equal(reachValueOf('## Reach\n<!-- Start with one word:\nplugin, contributors,\n## not a heading\ndev-only or team. -->\n\nteam: our rules\n## Changes'), 'team: our rules');
    assert.equal(reachValueOf('## Reach\r\n<!--\r\nwrapped\r\n-->\r\nplugin\r\n'), 'plugin');
    assert.equal(reachValueOf('## Reach\n<!-- never closed\nplugin'), '');
  });

  it('gives an empty value for an empty section, and null when the note names no reach', () => {
    assert.equal(reachValueOf('## Reach\n<!-- fill me -->\n\n## Changes\n- x'), '');
    assert.equal(reachValueOf('## Reach'), '');
    assert.equal(reachValueOf('Reach:'), '');
    assert.equal(reachValueOf('## What\n- the reach of a hook\nOut of reach: none'), null);
  });
});

describe('parseReach', () => {
  it('takes each of the four values, with any words after them', () => {
    assert.deepEqual(parseReach('plugin'), { kind: 'reach', reach: 'plugin' });
    assert.deepEqual(parseReach('contributors: the PR template'), { kind: 'reach', reach: 'contributors' });
    assert.deepEqual(parseReach('team (one team rules file)'), { kind: 'reach', reach: 'team' });
    assert.deepEqual(parseReach('dev-only (only the release host runs it)'), { kind: 'reach', reach: 'dev-only' });
    assert.deepEqual(parseReach('dev-only(the maintainers ship tool)'), { kind: 'reach', reach: 'dev-only' });
  });

  it('refuses dev-only with no reason in parentheses', () => {
    for (const value of ['dev-only', 'dev-only ()', 'dev-only (  )', 'dev-only: ship tool']) {
      const parsed = parseReach(value);
      assert.equal(parsed.kind, 'refused', value);
      assert.match(parsed.kind === 'refused' ? parsed.why : '', /dev-only with no reason/);
    }
  });

  it('refuses a word that only starts like a value, naming the four values', () => {
    for (const value of ['teamrig development only', 'plugins', 'all users', 'contributor']) {
      const parsed = parseReach(value);
      assert.deepEqual(parsed, { kind: 'refused', why: `its Reach "${value}" is none of ${REACH_VALUES}` }, value);
    }
  });
});

describe('hasCarrier', () => {
  it('takes an issue number or none with its reason', () => {
    assert.equal(hasCarrier('Reach: dev-only (x)\nPlugin carrier: #123'), true);
    assert.equal(hasCarrier('Plugin carrier: #123, the queue flag'), true);
    assert.equal(hasCarrier('Plugin carrier: none: only the release host runs it'), true);
  });

  it('refuses a missing line, an empty one, a bare none and a number that is not an issue', () => {
    for (const note of ['Reach: dev-only (x)', 'Plugin carrier:', 'Plugin carrier: none', 'Plugin carrier: none:', 'Plugin carrier: #12a', 'Plugin carrier: 123']) {
      assert.equal(hasCarrier(note), false, note);
    }
  });
});

describe('carriesToUsers', () => {
  it('is the repository tooling and its dev skills only', () => {
    assert.equal(carriesToUsers('tools/ship/merge.ts'), true);
    assert.equal(carriesToUsers('.claude/skills/dev-ship-change/SKILL.md'), true);
    assert.equal(carriesToUsers('.claude/skills/other/SKILL.md'), false);
    assert.equal(carriesToUsers('src/cli/run.ts'), false);
    assert.equal(carriesToUsers('docs/tools/x.md'), false);
  });
});

describe('reachRefusal', () => {
  it('refuses a note with no reach or an empty one, naming the four values', () => {
    for (const note of ['## What\n- x', 'Reach:', '## Reach\n<!-- x -->\n## Changes']) {
      assert.equal(reachRefusal(note, ['src/a.ts']), `the pull request note states no reach: start it with "Reach: ${REACH_VALUES}"`, note);
    }
  });

  it('refuses an unknown value and a dev-only with no reason', () => {
    assert.match(reachRefusal('Reach: teamrig development', ['tools/a.ts']) ?? '', /is none of plugin \| contributors/);
    assert.match(reachRefusal('Reach: dev-only ()', ['docs/a.md']) ?? '', /dev-only with no reason/);
  });

  it('refuses a dev-only change of the tooling that names no plugin carrier, naming the file and both forms', () => {
    const refusal = reachRefusal('Reach: dev-only (the release host only)', ['docs/a.md', '.claude/skills/dev-x/SKILL.md', 'tools/b.ts']);
    assert.equal(
      refusal,
      'the pull request note is dev-only and the change touches .claude/skills/dev-x/SKILL.md, but it names no plugin carrier: add "Plugin carrier: #<n>" (the issue that brings it to every user) or "Plugin carrier: none: <why no user needs it>", at a line\'s start'
    );
  });

  it('names the line of a carrier wrapped mid-line, so the fix is to start a line with it (T6542)', () => {
    // T3442's note wrapped its carrier onto the end of a prose line and was refused as naming none.
    const note = '## Reach\n\ndev-only (the ship tool) and the scrub runs first. Plugin carrier:\nnone: only maintainers ship';
    assert.equal(
      reachRefusal(note, ['tools/ship/merge.ts']),
      `the pull request note is dev-only and the change touches tools/ship/merge.ts, but its "Plugin carrier:" sits mid-line on line 3: add ${CARRIER_FORMS}, at a line's start`
    );
  });

  it('quotes a carrier line in neither form', () => {
    assert.equal(carrierGap('Reach: dev-only (x)\nPlugin carrier: none'), 'its "Plugin carrier:" line reads "none", neither form');
  });

  it('passes a dev-only change of the tooling with its carrier, and one that touches no tooling', () => {
    assert.equal(reachRefusal('Reach: dev-only (x)\nPlugin carrier: #123', ['tools/a.ts']), null);
    assert.equal(reachRefusal('Reach: dev-only (x)\nPlugin carrier: none: only the release host runs it', ['tools/a.ts']), null);
    assert.equal(reachRefusal('Reach: dev-only (x)', ['CONTRIBUTING.md']), null);
  });

  it('needs no carrier for a plugin, contributors or team change', () => {
    for (const reach of ['plugin', 'contributors', 'team']) assert.equal(reachRefusal(`Reach: ${reach}`, ['tools/a.ts']), null, reach);
  });
});

describe('reachGate', () => {
  const unread = (): readonly string[] => assert.fail('read the changed files of a repo that asks for no reach');

  it('checks the reach only for a repo whose template asks for a Reach section, reading files only then', () => {
    assert.match(reachGate('Reach: all users', ['Reach', 'Risks'], () => ['src/a.ts']) ?? '', /is none of plugin/);
    assert.match(reachGate('Reach: dev-only (x)', ['Reach'], () => ['tools/a.ts']) ?? '', /names no plugin carrier/);
    assert.equal(reachGate('Reach: all users', ['Risks'], unread), null);
    assert.equal(reachGate('Reach: all users', [], unread), null);
  });

  it('leaves a missing note to the sections check, and passes a good reach', () => {
    assert.equal(reachGate(null, ['Reach'], unread), null);
    assert.equal(reachGate('## Reach\nplugin\n## Risks\nnone', ['Reach', 'Risks'], () => ['src/a.ts']), null);
  });
});
