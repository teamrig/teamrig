import assert from 'node:assert/strict';
import type { SocialMedia, SocialPort, SocialPost } from '../../plugin-api/index.ts';
import { defineContract, type Contract, type ContractCase, type Subject } from '../contract.ts';
import { nothingSocial, yesSocial } from './social-reference.ts';

type Awaitable<T> = T | Promise<T>;

/** A post as anyone sees it on the network, past the port. */
export interface ShownPost {
  readonly url: string;
  readonly text: string;
  /** The post's link, on a network that keeps it apart from the text. */
  readonly link?: string;
  readonly media: readonly { readonly bytes: Uint8Array; readonly alt: string }[];
}

/**
 * How the network treats what comes next: `refuses` says no to a post, `limits` asks to wait `waitSeconds`,
 * `silent` takes what it is sent and gives no answer, `refuses-media` takes no picture.
 */
export type NetworkMood = 'refuses' | 'limits' | 'silent' | 'refuses-media';

/** What a social connector sees, as a case scripts it: the network itself, faked, and the key saved for it. */
export interface SocialWorld {
  /** The account the saved key posts as, as `check` names it. */
  readonly account: string;
  /** The saved key's own text, which no answer may hold. */
  readonly secret: string;
  /** How long the network asks to wait when it limits. */
  readonly waitSeconds: number;
  /** A picture the network takes. */
  readonly picture: SocialMedia;
  /** A text longer than the network takes. */
  readonly tooLong: string;
  /** Takes the saved key away, or has the network refuse it from now on. */
  readonly loseKey: (how: 'missing' | 'refused') => Awaitable<void>;
  readonly turn: (mood: NetworkMood) => Awaitable<void>;
  /** The posts public on the network, oldest first. */
  readonly shown: () => Awaitable<readonly ShownPost[]>;
  /** How many requests the network was sent. */
  readonly requests: () => Awaitable<number>;
}

export type SocialSubject = Subject<SocialPort, SocialWorld>;
export type SocialCase = ContractCase<SocialPort, SocialWorld, 'connector'>;

/** Spaces, a line break, an accent, right-to-left text and an emoji: what a careless connector trims or re-encodes. */
const POST: SocialPost = { id: 'batch-1-post-1', text: 'Version 2 is out:\n\n  café, שלום 🎉', media: [] };
const LINK = 'https://project.example/news?from=a&to=b';

/** The one post public on the network; the case fails when there is none, or more. */
async function onlyShown(world: SocialWorld): Promise<ShownPost> {
  const [shown, ...more] = await world.shown();
  if (shown === undefined || more.length > 0) {
    assert.fail(`the network shows ${String(more.length + (shown === undefined ? 0 : 1))} posts, not one`);
  }
  return shown;
}

const PUBLISHES_AS_APPROVED: SocialCase = {
  id: 'social.publishes-as-approved',
  title: 'publishes a post once, its text unchanged, and gives back its address on the network',
  features: ['social.publish'],
  run: async ({ port, world }) => {
    const answer = await port.publish(POST);
    const shown = await onlyShown(world);
    assert.equal(shown.text, POST.text);
    assert.deepEqual(answer, { kind: 'published', url: shown.url });
  },
};

const CARRIES_THE_LINK: SocialCase = {
  id: 'social.carries-the-link',
  title: "publishes a post's link whole, beside its text or after it",
  features: ['social.publish'],
  run: async ({ port, world }) => {
    await port.publish({ ...POST, link: LINK });
    const shown = await onlyShown(world);
    assert.ok(shown.text.startsWith(POST.text), 'the text comes first, unchanged');
    assert.equal(shown.link ?? shown.text.slice(POST.text.length).trim(), LINK);
  },
};

const REFUSAL_IS_REFUSED: SocialCase = {
  id: 'social.refusal-is-refused',
  title: 'answers refused when the network says no to a post, which is then not public',
  features: ['social.publish'],
  run: async ({ port, world }) => {
    await world.turn('refuses');
    assert.equal((await port.publish(POST)).kind, 'refused');
    assert.deepEqual(await world.shown(), []);
  },
};

const LIMIT_SAYS_HOW_LONG: SocialCase = {
  id: 'social.limit-says-how-long',
  title: 'answers how many seconds to wait when the network limits, and does not wait itself',
  features: ['social.publish'],
  run: async ({ port, world }) => {
    await world.turn('limits');
    assert.deepEqual(await port.publish(POST), { kind: 'retry-after', seconds: world.waitSeconds });
    assert.deepEqual(await world.shown(), []);
  },
};

const SILENCE_IS_UNKNOWN: SocialCase = {
  id: 'social.silence-is-unknown',
  title: 'answers unknown, never failed, when a post left and no answer came: it may be public, and here it is',
  features: ['social.publish'],
  run: async ({ port, world }) => {
    await world.turn('silent');
    assert.equal((await port.publish(POST)).kind, 'unknown');
    await onlyShown(world);
  },
};

const NO_KEY_PUBLISHES_NOTHING: SocialCase = {
  id: 'social.no-key-publishes-nothing',
  title: 'answers failed, not a refusal of the post, when its key is refused or not saved, and publishes nothing',
  features: ['social.publish'],
  run: async ({ port, world }) => {
    for (const how of ['refused', 'missing'] as const) {
      await world.loseKey(how);
      assert.equal((await port.publish(POST)).kind, 'failed', `with its key ${how}`);
    }
    assert.deepEqual(await world.shown(), []);
  },
};

const CHECK_NAMES_THE_ACCOUNT: SocialCase = {
  id: 'social.check-names-the-account',
  title: 'names the account its key posts as, and publishes nothing to find out',
  features: ['social.check'],
  run: async ({ port, world }) => {
    assert.deepEqual(await port.check(), { kind: 'ready', account: world.account });
    assert.deepEqual(await world.shown(), []);
  },
};

const CHECK_TELLS_A_MISSING_KEY: SocialCase = {
  id: 'social.check-tells-a-missing-key',
  title: 'says its key is not saved, by the name to save it under, and asks the network nothing',
  features: ['social.check'],
  run: async ({ port, world }) => {
    await world.loseKey('missing');
    const answer = await port.check();
    assert.ok(answer.kind === 'key-missing', `it answered ${answer.kind}`);
    assert.ok(answer.name.startsWith('teamrig-social-'), 'it names no social key');
    assert.equal(await world.requests(), 0);
  },
};

const CHECK_TELLS_A_REFUSED_KEY: SocialCase = {
  id: 'social.check-tells-a-refused-key',
  title: 'says the network refuses its key, in words that never hold the key',
  features: ['social.check'],
  run: async ({ port, world }) => {
    await world.loseKey('refused');
    const answer = await port.check();
    assert.equal(answer.kind, 'key-refused');
    // The answer itself stays out of the failure line: it would hold the key.
    assert.equal(JSON.stringify(answer).includes(world.secret), false, 'its answer holds the key');
  },
};

const CHECK_SILENCE_JUDGES_NO_KEY: SocialCase = {
  id: 'social.check-silence-judges-no-key',
  title: 'answers failed when the network gives no answer: that says nothing of the key',
  features: ['social.check'],
  run: async ({ port, world }) => {
    await world.turn('silent');
    assert.equal((await port.check()).kind, 'failed');
  },
};

const MEDIA_ARRIVES_WHOLE: SocialCase = {
  id: 'social.media-arrives-whole',
  title: 'publishes a picture byte for byte, with its alt text',
  features: ['social.media'],
  run: async ({ port, world }) => {
    assert.equal((await port.publish({ ...POST, media: [world.picture] })).kind, 'published');
    const { media } = await onlyShown(world);
    assert.deepEqual(
      media.map(({ bytes, alt }) => ({ bytes: [...bytes], alt })),
      [{ bytes: [...world.picture.bytes], alt: world.picture.alt }],
    );
  },
};

const REFUSED_MEDIA_STOPS_THE_POST: SocialCase = {
  id: 'social.refused-media-stops-the-post',
  title: 'publishes nothing when the network refuses a picture of the post, never the text alone',
  features: ['social.media'],
  run: async ({ port, world }) => {
    await world.turn('refuses-media');
    assert.equal((await port.publish({ ...POST, media: [world.picture] })).kind, 'refused');
    assert.deepEqual(await world.shown(), []);
  },
};

const SAYS_WHAT_DOES_NOT_FIT: SocialCase = {
  id: 'social.says-what-does-not-fit',
  title: 'says in one line why a text too long does not fit, says nothing of one that fits, and sends neither',
  features: ['social.fits'],
  run: async ({ port, world }) => {
    assert.deepEqual(port.problems(POST), []);
    const problems = port.problems({ ...POST, text: world.tooLong });
    assert.ok(problems.length > 0, 'a text too long has no problem');
    for (const problem of problems) {
      assert.match(problem, /^\S.*$/);
    }
    assert.equal(await world.requests(), 0);
  },
};

/**
 * What every network's connector must do with a post, whatever the network. The silent network is its hardest case: a
 * connector that calls no answer a failure has core send again a post that is already public.
 */
export const SOCIAL_CONTRACT: Contract<SocialPort, SocialWorld, 'connector'> = defineContract({
  port: 'social',
  side: 'connector',
  cases: [
    PUBLISHES_AS_APPROVED,
    CARRIES_THE_LINK,
    REFUSAL_IS_REFUSED,
    LIMIT_SAYS_HOW_LONG,
    SILENCE_IS_UNKNOWN,
    NO_KEY_PUBLISHES_NOTHING,
    CHECK_NAMES_THE_ACCOUNT,
    CHECK_TELLS_A_MISSING_KEY,
    CHECK_TELLS_A_REFUSED_KEY,
    CHECK_SILENCE_JUDGES_NO_KEY,
    MEDIA_ARRIVES_WHOLE,
    REFUSED_MEDIA_STOPS_THE_POST,
    SAYS_WHAT_DOES_NOT_FIT,
  ],
  liars: [nothingSocial, yesSocial],
});
