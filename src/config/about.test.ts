import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ABOUT_TEXT_LIMITS, PROJECT_ACCENTS } from './about.ts';
import { parseConfig } from './parse.ts';

const ROOT = { sessions: ['alpha'], roles: { lead: 'alpha' }, team: { id: 'web' } };
const TEXT_KEYS = ['name', 'description', 'group'] as const;

describe('about (T8088)', () => {
  it('reads the four keys on a root team, and on a team with no team block', () => {
    const about = { name: 'Web shop', description: 'The shop and its checkout.', group: 'Retail', accent: 'teal' };
    for (const raw of [{ ...ROOT, about }, { sessions: ['alpha'], roles: { lead: 'alpha' }, about }]) {
      const { config, issues, warnings } = parseConfig(raw);
      assert.deepEqual([issues, warnings], [[], []]);
      assert.deepEqual(config.about, about);
    }
  });

  it('is unset when the block is missing or empty', () => {
    assert.equal(parseConfig(ROOT).config.about, undefined);
    const empty = parseConfig({ ...ROOT, about: {} });
    assert.deepEqual([empty.config.about, empty.issues], [undefined, []]);
  });

  it('refuses it on a child team, naming the parent, and leaves it out', () => {
    const { config, issues } = parseConfig({ ...ROOT, team: { id: 'web', parent: 'app' }, about: { name: 'Web shop' } });
    assert.deepEqual(issues, [{ path: 'about', message: 'is read only on a root team, and this team is under app: set it on the root of the tree and delete it here' }]);
    assert.equal(config.about, undefined);
  });

  it('takes a text at its longest and refuses one past it', () => {
    for (const key of TEXT_KEYS) {
      const max = ABOUT_TEXT_LIMITS[key];
      const longest = 'x'.repeat(max);
      assert.deepEqual(parseConfig({ ...ROOT, about: { [key]: longest } }).config.about, { [key]: longest }, key);
      const over = parseConfig({ ...ROOT, about: { [key]: `${longest}x` } });
      assert.deepEqual(over.issues, [{ path: `about.${key}`, message: `expected at most ${max} characters, got ${max + 1}` }]);
      assert.equal(over.config.about, undefined, key);
    }
  });

  it('refuses a text that could hide or reorder what is printed beside it, without repeating it', () => {
    for (const key of TEXT_KEYS) {
      for (const mark of ['\n', '\t', '\x1b', '\u202e', '\u200b']) {
        const { config, issues } = parseConfig({ ...ROOT, about: { [key]: `Web${mark}shop` } });
        assert.deepEqual(issues.map((issue) => issue.path), [`about.${key}`]);
        assert.ok(!issues[0]?.message.includes(mark));
        assert.equal(config.about, undefined);
      }
    }
  });

  it('keeps a joiner that an emoji needs', () => {
    const name = 'Dev \u{1f469}\u200d\u{1f4bb}';
    assert.deepEqual(parseConfig({ ...ROOT, about: { name } }).config.about, { name });
  });

  it('refuses a blank text, one with a space at an edge, and a value of another type, keeping the keys that are fine', () => {
    for (const name of ['', '  ', ' Web', 'Web ', 7]) {
      const { config, issues } = parseConfig({ ...ROOT, about: { name, group: 'Retail' } });
      assert.deepEqual(issues.map((issue) => issue.path), ['about.name'], String(name));
      assert.deepEqual(config.about, { group: 'Retail' });
    }
    assert.deepEqual(parseConfig({ ...ROOT, about: 'Web shop' }).issues.map((issue) => issue.path), ['about']);
  });

  it('takes every accent, and warns of one it does not know, as a newer teamrig may', () => {
    for (const accent of PROJECT_ACCENTS) {
      assert.deepEqual(parseConfig({ ...ROOT, about: { accent } }).config.about, { accent });
    }
    const { config, issues, warnings } = parseConfig({ ...ROOT, about: { name: 'Web shop', accent: 'mauve\u202e' } });
    assert.deepEqual(issues, []);
    assert.deepEqual(config.about, { name: 'Web shop' });
    assert.deepEqual(warnings, [{ path: 'about.accent', message: `"mauve\\u202e" is no accent this teamrig knows, so none is used: take one of ${PROJECT_ACCENTS.join(', ')}` }]);
  });
});
