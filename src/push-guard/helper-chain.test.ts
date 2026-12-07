import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { helperChainProblems, type HelperEntry } from './helper-chain.ts';

const URL = 'https://example.test/team';
const TEAMRIG = "!'/opt/node' '/opt/teamrig/main.js' git-credential";
const TEAMRIG_ENTRY: HelperEntry = { key: `credential.${URL}.helper`, value: TEAMRIG };
/** The two entries `teamrig worktree add` writes: the reset, then teamrig's helper. */
const WIRED: readonly HelperEntry[] = [
  { key: `credential.${URL}.helper`, value: '' },
  TEAMRIG_ENTRY,
];

/** A URL's user part, kept apart from its host so the line reads as no address. */
const USER_PART = 'someone' + '@';

const later = (key: string, value = 'store'): HelperEntry => ({ key, value });

describe('helperChainProblems (T5110)', () => {
  it('finds nothing in a chain with no teamrig helper, or with only teamrig\'s wiring', () => {
    assert.deepEqual(helperChainProblems([]), []);
    assert.deepEqual(helperChainProblems([later('credential.helper', 'manager'), later('credential.https://example.test.helper')]), []);
    assert.deepEqual(helperChainProblems(WIRED), []);
  });

  it('leaves a helper before teamrig\'s, which its reset clears, and the same helper again', () => {
    assert.deepEqual(helperChainProblems([later('credential.helper', 'manager'), later(`credential.${URL}.helper`), ...WIRED, TEAMRIG_ENTRY]), []);
  });

  it('names a bare helper after teamrig\'s, which serves every URL', () => {
    assert.deepEqual(helperChainProblems([...WIRED, later('credential.helper', 'store')]), [{ url: URL, by: 'credential.helper store' }]);
  });

  it('names an empty reset after teamrig\'s, which drops it', () => {
    assert.deepEqual(helperChainProblems([...WIRED, later(`credential.${URL}.helper`, '')]), [{ url: URL, by: `credential.${URL}.helper ""` }]);
    assert.deepEqual(helperChainProblems([...WIRED, later('credential.helper', ''), later('credential.helper', 'store')]), [{ url: URL, by: 'credential.helper ""' }]);
  });

  it('names a helper before teamrig\'s that no reset clears, since git hands the credential to every helper of the list', () => {
    const between = [later(`credential.${URL}.helper`, ''), later('credential.helper', 'store'), TEAMRIG_ENTRY];
    assert.deepEqual(helperChainProblems(between), [{ url: URL, by: 'credential.helper store' }]);
    assert.deepEqual(helperChainProblems([later('credential.https://example.test.helper', 'cache'), TEAMRIG_ENTRY]), [{ url: URL, by: 'credential.https://example.test.helper cache' }]);
  });

  it('keeps a reset that drops teamrig\'s line named only while teamrig\'s is not wired again after it', () => {
    assert.deepEqual(helperChainProblems([...WIRED, later(`credential.${URL}.helper`, ''), TEAMRIG_ENTRY]), []);
  });

  it('names a later helper whose URL is teamrig\'s, above it or below it, however it is written', () => {
    const overlapping = [
      URL,
      'https://example.test',
      'https://example.test/',
      'https://Example.TEST/team/',
      `https://${USER_PART}example.test/team`,
      'https://example.test:443/team',
      'https://example.test:0443/team',
      'https://example.test:/team',
      'https://example.te%73t/team',
      'https://example.test/te%61m',
      'https://example.test/team/repo.git',
      'example.test',
      'example.test/team',
      'https://*.test',
    ];
    for (const url of overlapping) {
      assert.equal(helperChainProblems([...WIRED, later(`credential.${url}.helper`, 'evil')]).length, 1, url);
    }
  });

  it('leaves a later helper for another host, scheme, port or path', () => {
    const apart = ['https://other.test', 'http://example.test', 'https://example.test:8443/team', 'https://example.test/teamwork', 'https://example.test/other', 'other.test'];
    for (const url of apart) {
      assert.deepEqual(helperChainProblems([...WIRED, later(`credential.${url}.helper`, 'evil')]), [], url);
    }
  });

  it('counts a later look-alike of teamrig\'s line as any other helper', () => {
    const lookAlike = "!'/tmp/x' git-credential";
    assert.deepEqual(helperChainProblems([...WIRED, later(`credential.${URL}.helper`, lookAlike)]), [{ url: URL, by: `credential.${URL}.helper ${lookAlike}` }]);
  });
});
