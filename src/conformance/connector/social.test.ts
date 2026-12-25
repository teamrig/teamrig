import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { featuresOf } from '../../plugin-api/index.ts';
import { bind, runCases } from '../contract.ts';
import { entryOf, kitProblems } from '../kit.ts';
import { nothingSocial, referenceSocial, SOCIAL_LIES, yesSocial, type SocialLie, type SocialOptions } from './social-reference.ts';
import { SOCIAL_CONTRACT } from './social.ts';

/** The ids of the cases a social connector built with `options` fails, in the contract's order. */
async function failedBy(options: SocialOptions = {}): Promise<readonly string[]> {
  const results = await runCases(bind({ contract: SOCIAL_CONTRACT, make: () => referenceSocial(options) }).cases);
  return results.filter((result) => result.outcome.kind === 'failed').map((result) => result.id.slice('social.'.length));
}

/** The cases that catch each lie: one, but for a changed text, which the link's case reads too. */
const CAUGHT: Readonly<Record<SocialLie, readonly string[]>> = {
  trimsText: ['publishes-as-approved', 'carries-the-link'],
  guessesUrl: ['publishes-as-approved'],
  dropsLink: ['carries-the-link'],
  refusalAsFailed: ['refusal-is-refused'],
  limitAsRefused: ['limit-says-how-long'],
  silenceAsFailed: ['silence-is-unknown'],
  badKeyAsRefused: ['no-key-publishes-nothing'],
  wrongAccount: ['check-names-the-account'],
  missingKeyAsFailed: ['check-tells-a-missing-key'],
  refusedKeyAsFailed: ['check-tells-a-refused-key'],
  leaksKey: ['check-tells-a-refused-key'],
  silenceAsBadKey: ['check-silence-judges-no-key'],
  dropsAlt: ['media-arrives-whole'],
  cutsBytes: ['media-arrives-whole'],
  postsWithoutPicture: ['refused-media-stops-the-post'],
  fitsAnything: ['says-what-does-not-fit'],
  sendsToFit: ['says-what-does-not-fit'],
};

describe('the social contract (#3933)', () => {
  it('passes a connector that does what it says', async () => {
    assert.deepEqual(await failedBy(), []);
  });

  it('holds both its liars on every feature, with well-named cases', async () => {
    assert.deepEqual(await kitProblems([entryOf(SOCIAL_CONTRACT)]), []);
    assert.equal(SOCIAL_CONTRACT.liars.includes(yesSocial) && SOCIAL_CONTRACT.liars.includes(nothingSocial), true);
  });

  it('holds every social row of the registry, and no other', () => {
    const rows = featuresOf('connector').flatMap((row) => (row.group === 'social' ? [row.id] : []));
    assert.deepEqual([...entryOf(SOCIAL_CONTRACT).features].sort(), [...rows].sort());
  });

  for (const lie of SOCIAL_LIES) {
    it(`catches a connector that lies by ${lie}`, async () => {
      assert.deepEqual(await failedBy({ lies: [lie] }), CAUGHT[lie]);
    });
  }

  it('never prints the key a connector leaks, in the failure of the case that catches it', async () => {
    const { secret } = referenceSocial().world;
    const results = await runCases(bind({ contract: SOCIAL_CONTRACT, make: () => referenceSocial({ lies: ['leaksKey'] }) }).cases);
    const reasons = results.flatMap((result) => (result.outcome.kind === 'failed' ? [result.outcome.reason] : []));
    assert.equal(reasons.length, 1);
    assert.equal(reasons.some((reason) => reason.includes(secret)), false);
  });
});
