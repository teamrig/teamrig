import { stringField, type SocialCheck, type SocialDeps, type SocialMedia, type SocialPort, type SocialPost, type SocialPublish } from '../../../plugin-api/index.ts';
import { MastodonClient, type MastodonAnswer } from './client.ts';
import type { MastodonConfig } from './config.ts';
import { postProblems, statusText } from './limits.ts';

const WHOSE_KEY = '/api/v1/accounts/verify_credentials';
const MEDIA = '/api/v2/media';
const STATUSES = '/api/v1/statuses';

/** An access token as a header can carry it: printable, with no space or line end. */
const TOKEN = /^[\x21-\x7e]+$/;

type NoKey = Extract<SocialCheck, { kind: 'key-missing' | 'key-locked' | 'key-refused' }>;
type SignIn = { readonly kind: 'signed-in'; readonly client: MastodonClient } | NoKey;
type Uploaded = { readonly kind: 'uploaded'; readonly id: string } | Exclude<SocialPublish, { kind: 'published' | 'unknown' }>;

function noKeyReason(answer: NoKey): string {
  return answer.kind === 'key-missing' ? `no key is saved as ${answer.name}` : answer.reason;
}

/** `value` when it is an https address, the only kind given back as a post's page. */
function pageOf(value: string | undefined): string | undefined {
  return value !== undefined && URL.canParse(value) && new URL(value).protocol === 'https:' ? value : undefined;
}

/** A Mastodon account the team's posts go out on: one server, one key, one post at a time. */
export class MastodonSocial implements SocialPort {
  private readonly deps: SocialDeps;
  private readonly host: string;
  private readonly config: MastodonConfig;
  private readonly now: () => number;

  constructor(deps: SocialDeps, config: MastodonConfig, now: () => number) {
    const [host] = deps.hosts;
    if (host === undefined) {
      throw new Error('the Mastodon connector was handed no host');
    }
    this.deps = deps;
    this.host = host;
    this.config = config;
    this.now = now;
  }

  readonly problems = (post: SocialPost): readonly string[] => postProblems(post, this.config.maxCharacters);

  readonly check = async (): Promise<SocialCheck> => {
    const signIn = await this.signIn();
    if (signIn.kind !== 'signed-in') {
      return signIn;
    }
    const answer = await signIn.client.get(WHOSE_KEY);
    switch (answer.kind) {
      case 'ok': {
        const name = stringField(answer.body, 'username');
        return name !== undefined && /^[\w.-]+$/.test(name) ? { kind: 'ready', account: `@${name}@${this.host}` } : { kind: 'failed', reason: `${this.host} named no account for the key` };
      }
      case 'key-refused':
        return { kind: 'key-refused', reason: `${answer.reason}; the key needs the scopes profile, write:statuses and write:media, and a server older than Mastodon 4.3 has no profile scope, so no key of it can be checked` };
      case 'limited':
        return { kind: 'failed', reason: `${this.host} is limiting requests: ask again in ${String(answer.seconds)} s` };
      case 'refused':
      case 'not-taken':
      case 'unsure':
        return { kind: 'failed', reason: answer.reason };
    }
  };

  /** Uploads each picture, then posts: until that last request nothing is public, so an end before it is `failed`. */
  readonly publish = async (post: SocialPost): Promise<SocialPublish> => {
    const signIn = await this.signIn();
    if (signIn.kind !== 'signed-in') {
      return { kind: 'failed', reason: noKeyReason(signIn) };
    }
    const ids: string[] = [];
    for (const media of post.media) {
      const uploaded = await this.upload(signIn.client, media);
      if (uploaded.kind !== 'uploaded') {
        return uploaded;
      }
      ids.push(uploaded.id);
    }
    const fields = new URLSearchParams({ status: statusText(post), visibility: this.config.visibility });
    if (this.config.language !== undefined) {
      fields.set('language', this.config.language);
    }
    for (const id of ids) {
      fields.append('media_ids[]', id);
    }
    // A server gives the first post back for a key it saw within the hour, so a post tried again is not made twice.
    return this.published(await signIn.client.postForm(STATUSES, fields, { 'idempotency-key': encodeURIComponent(post.id) }));
  };

  private async signIn(): Promise<SignIn> {
    const { name, read } = this.deps.key;
    const key = await read();
    switch (key.kind) {
      case 'missing':
        return { kind: 'key-missing', name };
      case 'failed':
        return { kind: 'key-locked', reason: `the key ${name} could not be read: ${key.reason}` };
      case 'found': {
        const secret = key.secret.trim();
        return TOKEN.test(secret)
          ? { kind: 'signed-in', client: new MastodonClient(this.deps.http, this.host, secret, this.deps.scanner, this.now) }
          : { kind: 'key-refused', reason: `what is saved as ${name} is no access token: one has no space or line end` };
      }
    }
  }

  private async upload(client: MastodonClient, media: SocialMedia): Promise<Uploaded> {
    const answer = await client.postMultipart(MEDIA, [
      { name: 'description', text: media.alt },
      { name: 'file', fileName: media.name, type: media.type, bytes: media.bytes },
    ]);
    switch (answer.kind) {
      case 'ok': {
        const id = stringField(answer.body, 'id');
        // 202: the server took the file and still works on it, so the post would go out with no picture to show.
        return answer.status === 202 || id === undefined ? { kind: 'failed', reason: `${this.host} did not finish taking ${media.name}, so nothing was posted` } : { kind: 'uploaded', id };
      }
      case 'limited':
        return { kind: 'retry-after', seconds: answer.seconds };
      case 'refused':
        return { kind: 'refused', reason: `${media.name}: ${answer.reason}` };
      case 'key-refused':
      case 'not-taken':
      case 'unsure':
        return { kind: 'failed', reason: `${media.name}: ${answer.reason}` };
    }
  }

  private published(answer: MastodonAnswer): SocialPublish {
    switch (answer.kind) {
      case 'ok': {
        const url = pageOf(stringField(answer.body, 'url'));
        return url === undefined ? { kind: 'unknown', reason: `${this.host} took the post and gave no address for it` } : { kind: 'published', url };
      }
      case 'limited':
        return { kind: 'retry-after', seconds: answer.seconds };
      case 'refused':
        return { kind: 'refused', reason: answer.reason };
      case 'key-refused':
      case 'not-taken':
        return { kind: 'failed', reason: answer.reason };
      case 'unsure':
        return { kind: 'unknown', reason: answer.reason };
    }
  }
}
