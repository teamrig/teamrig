import { CREDENTIAL_NAME, type CredentialRead, type CredentialStore } from '../core/credentials.ts';
import type { JsonRecord } from '../core/guards.ts';
import type { Env } from '../core/home.ts';
import { isHostName } from '../core/host-label.ts';
import type { HttpClient } from '../core/http.ts';
import type { SecretScanner } from '../core/secrets.ts';
import { httpHeldTo, outboundKeyPrefix } from './outbound.ts';

/**
 * The `social` connector kind (#3933): a network a team's public posts go out on. The network's connector sends one
 * post and reports facts; it decides nothing. Which text goes out, who approved it, the secret scan, the media read
 * from disk and the daily cap are core's, written once for every network.
 */

/** A picture or clip of a post, read by core: its bytes, never an address to fetch. */
export interface SocialMedia {
  /** The file's own name, with no folder. */
  readonly name: string;
  /** Its media type, `image/png`. */
  readonly type: string;
  readonly bytes: Uint8Array;
  /** What it shows, for a reader who cannot see it. */
  readonly alt: string;
}

/** One post as it was approved. The connector never changes the text. */
export interface SocialPost {
  /**
   * The same for each try at this post of this approved batch on this network, and no other post's: a network that
   * takes an idempotency key is given it, so a post tried again never goes out twice.
   */
  readonly id: string;
  readonly text: string;
  readonly link?: string;
  readonly media: readonly SocialMedia[];
}

/** What the network says of the saved key. No kind ever holds the key, nor a header it was sent in. */
export type SocialCheck =
  /** The key works, and posts go out as `account`. */
  | { readonly kind: 'ready'; readonly account: string }
  | { readonly kind: 'key-missing'; readonly name: string }
  | { readonly kind: 'key-locked'; readonly reason: string }
  | { readonly kind: 'key-refused'; readonly reason: string }
  /** The network was not reached, or answered something else: it says nothing of the key. */
  | { readonly kind: 'failed'; readonly reason: string };

/**
 * What one publish came to. `failed` published nothing: the request never left, or the network answered an error.
 * `unknown` left and got no answer, so the post may be public: core reports it once and never sends it again.
 * `refused` is the network's no to this post.
 */
export type SocialPublish =
  | { readonly kind: 'published'; readonly url: string }
  | { readonly kind: 'retry-after'; readonly seconds: number }
  | { readonly kind: 'refused'; readonly reason: string }
  | { readonly kind: 'unknown'; readonly reason: string }
  | { readonly kind: 'failed'; readonly reason: string };

/** The port a social connector builds. */
export interface SocialPort {
  /** What stops `post` from fitting the network's limits, each as one line; empty when it fits. Sends nothing. */
  readonly problems: (post: SocialPost) => readonly string[];
  /** Asks the network whose account the key posts as. */
  readonly check: () => Promise<SocialCheck>;
  readonly publish: (post: SocialPost) => Promise<SocialPublish>;
}

/** The connector's one key. Core prints the command that saves it, so the connector gets its name and a read. */
export interface SocialKey {
  readonly name: string;
  readonly read: () => Promise<CredentialRead>;
}

/**
 * What a social connector is handed: as a chat connector, less than a tracker's. An https client held to `hosts`, its
 * one key, the secret scanner and the environment; no program runner and no other key.
 */
export interface SocialDeps {
  readonly http: HttpClient;
  /** The hosts `http` reaches, in lower case: the declaration's, or the one the team's config names. */
  readonly hosts: readonly string[];
  readonly key: SocialKey;
  readonly env: Env;
  readonly scanner: SecretScanner;
}

/**
 * Where a social connector posts: hosts that never change, or the key of its config section that names the one host
 * of a network each team picks its own server of.
 */
export type SocialHosts = readonly string[] | { readonly configKey: string };

/** The hosts a social connector may reach and the name of the one key it sends there. */
export interface SocialReach {
  readonly hosts: readonly string[];
  readonly keyName: string;
}

/** `reach`, or why the connector's section gives none: `key` is the section's key at fault. */
export type SocialReachRead =
  | { readonly kind: 'bound'; readonly reach: SocialReach }
  | { readonly kind: 'unset'; readonly key: string }
  | { readonly kind: 'invalid'; readonly key: string; readonly problem: string };

/**
 * The name of the social connector `id`'s key. With a `host` the config named, the name holds it: a changed host asks
 * for a key of its own, so a saved key never goes to a host it was not saved for. No connector id holds a `.`, so no
 * two connectors' keys share a name.
 */
export function socialKeyName(id: string, host?: string): string {
  const prefix = outboundKeyPrefix('social', id);
  return host === undefined ? prefix : `${prefix}.${host}`;
}

/** Where the social connector `id` posts, its host read from `section` when its config names it. */
export function socialReachOf(id: string, hosts: SocialHosts, section: JsonRecord): SocialReachRead {
  if (!('configKey' in hosts)) {
    return { kind: 'bound', reach: { hosts, keyName: socialKeyName(id) } };
  }
  const key = hosts.configKey;
  const host = section[key];
  if (host === undefined) {
    return { kind: 'unset', key };
  }
  if (typeof host !== 'string' || !isHostName(host)) {
    return { kind: 'invalid', key, problem: 'must be the name of one host in lower case (social.example), with no scheme, port or path' };
  }
  const keyName = socialKeyName(id, host);
  return CREDENTIAL_NAME.test(keyName)
    ? { kind: 'bound', reach: { hosts: [host], keyName } }
    : { kind: 'invalid', key, problem: `is too long a host name: no key can be saved as ${keyName}` };
}

/** The one key `name` of `store`, with no way to ask for another. */
export function oneKey(store: CredentialStore, name: string): SocialKey {
  return { name, read: () => store.read(name) };
}

/** `http` held to where the social connector posts: a request to any other host is a failed result, sent nowhere. */
export function socialHttp(http: HttpClient, hosts: readonly string[]): HttpClient {
  return httpHeldTo('social', http, hosts);
}

/** Core's own port for a connector with no host to post to: it answers `reason` to everything and reads no key. */
export function unboundSocialPort(reason: string): SocialPort {
  return {
    problems: () => [reason],
    check: () => Promise.resolve({ kind: 'failed', reason }),
    publish: () => Promise.resolve({ kind: 'failed', reason }),
  };
}
