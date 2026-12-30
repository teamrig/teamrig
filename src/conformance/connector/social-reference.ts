import type { SocialCheck, SocialMedia, SocialPort, SocialPost, SocialPublish } from '../../plugin-api/index.ts';
import type { NetworkMood, ShownPost, SocialSubject, SocialWorld } from './social.ts';

/** The ways a reference social connector can be told to lie, each one a mistake a real adapter could make. */
export const SOCIAL_LIES = [
  'trimsText',
  'guessesUrl',
  'dropsLink',
  'refusalAsFailed',
  'limitAsRefused',
  'silenceAsFailed',
  'badKeyAsRefused',
  'wrongAccount',
  'missingKeyAsFailed',
  'refusedKeyAsFailed',
  'leaksKey',
  'silenceAsBadKey',
  'dropsAlt',
  'cutsBytes',
  'postsWithoutPicture',
  'fitsAnything',
  'sendsToFit',
] as const;
export type SocialLie = (typeof SOCIAL_LIES)[number];

/** How a reference social connector departs from an honest one. */
export interface SocialOptions {
  /**
   * trimsText: collapses the text's spaces. guessesUrl: gives an address the network never gave. dropsLink: leaves the
   * link out. refusalAsFailed, limitAsRefused, silenceAsFailed, badKeyAsRefused: a publish answers the wrong kind.
   * wrongAccount: names another account. missingKeyAsFailed, refusedKeyAsFailed, silenceAsBadKey: a check answers the
   * wrong kind. leaksKey: quotes the key it was refused with. dropsAlt, cutsBytes: a picture arrives without its alt
   * text, or not whole. postsWithoutPicture: publishes the text alone when its picture is refused. fitsAnything: finds
   * no text too long. sendsToFit: asks the network whether a post fits.
   */
  readonly lies?: readonly SocialLie[];
}

const ACCOUNT = 'social.example/project';
const SECRET = 'the-saved-key';
const KEY_NAME = 'teamrig-social-reference';
const WAIT_SECONDS = 90;
const MAX_TEXT = 300;

/** The start of a PNG and two bytes that are no UTF-8 text, so a picture read as text does not arrive whole. */
const PICTURE: SocialMedia = {
  name: 'release.png',
  type: 'image/png',
  bytes: Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff),
  alt: 'The new board, in dark mode',
};

/** The text a network with no field for a link shows: the link on a line of its own, after the text. */
function shownText(post: SocialPost, lies: ReadonlySet<SocialLie>): string {
  const text = lies.has('trimsText') ? post.text.replace(/\s+/g, ' ') : post.text;
  return post.link === undefined || lies.has('dropsLink') ? text : `${text}\n\n${post.link}`;
}

/**
 * A social connector and its network held in memory, doing what the contract asks: what the kit's own spec runs the
 * cases against. Its lies make it wrong one way at a time, so a spec can show which case catches which.
 */
export function referenceSocial(options: SocialOptions = {}): SocialSubject {
  const lies = new Set(options.lies ?? []);
  const posts: ShownPost[] = [];
  let key: 'works' | 'missing' | 'refused' = 'works';
  let mood: NetworkMood | undefined;
  let requests = 0;

  /** The network takes the post: from here on it is public. */
  const show = (post: SocialPost, media: readonly SocialMedia[]): string => {
    const url = `https://social.example/posts/${String(posts.length + 1)}`;
    posts.push({
      url,
      text: shownText(post, lies),
      media: media.map(({ bytes, alt }) => ({ bytes: lies.has('cutsBytes') ? bytes.slice(1) : bytes, alt: lies.has('dropsAlt') ? '' : alt })),
    });
    return url;
  };

  const publish = (post: SocialPost): SocialPublish => {
    if (key === 'missing') {
      return { kind: 'failed', reason: `no key is saved as ${KEY_NAME}` };
    }
    requests += 1;
    if (key === 'refused') {
      return { kind: lies.has('badKeyAsRefused') ? 'refused' : 'failed', reason: 'the network refuses the saved key' };
    }
    switch (mood) {
      case 'refuses':
        return { kind: lies.has('refusalAsFailed') ? 'failed' : 'refused', reason: 'the network takes no such post' };
      case 'limits':
        return lies.has('limitAsRefused') ? { kind: 'refused', reason: 'too many posts' } : { kind: 'retry-after', seconds: WAIT_SECONDS };
      case 'silent':
        show(post, post.media);
        return { kind: lies.has('silenceAsFailed') ? 'failed' : 'unknown', reason: 'the network gave no answer' };
      case 'refuses-media':
        if (post.media.length > 0) {
          return lies.has('postsWithoutPicture') ? { kind: 'published', url: show(post, []) } : { kind: 'refused', reason: 'the network takes no such picture' };
        }
        break;
      case undefined:
        break;
    }
    const url = show(post, post.media);
    return { kind: 'published', url: lies.has('guessesUrl') ? 'https://social.example/posts/latest' : url };
  };

  const check = (): SocialCheck => {
    if (key === 'missing') {
      return lies.has('missingKeyAsFailed') ? { kind: 'failed', reason: 'there is no key' } : { kind: 'key-missing', name: KEY_NAME };
    }
    requests += 1;
    if (mood === 'silent') {
      return { kind: lies.has('silenceAsBadKey') ? 'key-refused' : 'failed', reason: 'the network gave no answer' };
    }
    if (key === 'refused') {
      return { kind: lies.has('refusedKeyAsFailed') ? 'failed' : 'key-refused', reason: `the network refuses the saved key${lies.has('leaksKey') ? ` ${SECRET}` : ''}` };
    }
    return { kind: 'ready', account: lies.has('wrongAccount') ? 'social.example/someone' : ACCOUNT };
  };

  const problems = (post: SocialPost): readonly string[] => {
    if (lies.has('sendsToFit')) {
      requests += 1;
    }
    const length = shownText(post, lies).length;
    return length <= MAX_TEXT || lies.has('fitsAnything') ? [] : [`its text is ${String(length)} characters long, and the network takes ${String(MAX_TEXT)}`];
  };

  const world: SocialWorld = {
    account: ACCOUNT,
    secret: SECRET,
    waitSeconds: WAIT_SECONDS,
    picture: PICTURE,
    tooLong: 'x'.repeat(MAX_TEXT + 1),
    loseKey: (how) => {
      key = how;
    },
    turn: (next) => {
      mood = next;
    },
    shown: () => [...posts],
    requests: () => requests,
  };
  return { port: { problems, check: () => Promise.resolve(check()), publish: (post) => Promise.resolve(publish(post)) }, world };
}

/** A liar that makes every mistake at once. */
export function yesSocial(): SocialSubject {
  return referenceSocial({ lies: SOCIAL_LIES });
}

/** A liar that claims the port and can do none of it: it publishes nothing, and finds nothing wrong with any post. */
export function nothingSocial(): SocialSubject {
  const reason = 'not built';
  const port: SocialPort = {
    problems: () => [],
    check: () => Promise.resolve({ kind: 'failed', reason }),
    publish: () => Promise.resolve({ kind: 'failed', reason }),
  };
  return { port, world: referenceSocial().world };
}
