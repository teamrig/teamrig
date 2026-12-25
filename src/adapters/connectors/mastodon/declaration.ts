import type { ConnectorDeclaration, Support } from '../../../plugin-api/index.ts';
import { CONFIG_KEYS } from './config.ts';

/** Built, with no live proof yet. */
const UNPROVED: Support = { kind: 'supported', proofs: [] };

const NOT_A_TRACKER: Support = { kind: 'unsupported', notice: 'Mastodon is a social network: issues need a tracker connector' };
const NOT_A_CODE_HOST: Support = { kind: 'unsupported', notice: 'Mastodon is a social network: pull requests need a code host connector' };
const NOT_A_CHAT_APP: Support = { kind: 'unsupported', notice: 'Mastodon carries public posts here: notices reach the user through a chat connector' };

export const declaration: ConnectorDeclaration = {
  apiVersion: '4.0.0',
  id: 'mastodon',
  name: 'Mastodon',
  kinds: ['social'],
  refPrefix: 'mastodon:',
  terms: ['Mastodon'],
  configKeys: CONFIG_KEYS,
  // Every team's account lives on a server of its own choice, so the config names the one host the key is sent to.
  socialHosts: { configKey: 'instance' },
  manifest: {
    'tracker.issue-import': NOT_A_TRACKER,
    'tracker.issue-read': NOT_A_TRACKER,
    'tracker.thread-read': NOT_A_TRACKER,
    'tracker.comment-reads': NOT_A_TRACKER,
    'tracker.accept-label': NOT_A_TRACKER,
    'tracker.watch': NOT_A_TRACKER,
    'tracker.issue-open': NOT_A_TRACKER,
    'tracker.comment': NOT_A_TRACKER,
    'tracker.edit-body': NOT_A_TRACKER,
    'tracker.close': NOT_A_TRACKER,
    'tracker.reopen': NOT_A_TRACKER,
    'tracker.transfer': NOT_A_TRACKER,
    'tracker.labels': NOT_A_TRACKER,
    'tracker.status-push': NOT_A_TRACKER,
    'tracker.assign': NOT_A_TRACKER,
    'tracker.claims': NOT_A_TRACKER,
    'tracker.clocks': NOT_A_TRACKER,
    'tracker.mentions': NOT_A_TRACKER,
    'tracker.follow': NOT_A_TRACKER,
    'tracker.links': NOT_A_TRACKER,
    'tracker.fields': NOT_A_TRACKER,
    'tracker.similar': NOT_A_TRACKER,
    'tracker.search': NOT_A_TRACKER,
    'tracker.security-alert': NOT_A_TRACKER,
    'tracker.stamp': NOT_A_TRACKER,
    'tracker.hidden-mark': NOT_A_TRACKER,
    'codehost.pull-news': NOT_A_CODE_HOST,
    'codehost.ci-excerpt': NOT_A_CODE_HOST,
    'codehost.pr-conflicts': NOT_A_CODE_HOST,
    'codehost.pr-land': NOT_A_CODE_HOST,
    'codehost.review-posts': NOT_A_CODE_HOST,
    'codehost.linked-pulls': NOT_A_CODE_HOST,
    'codehost.pull-files': NOT_A_CODE_HOST,
    'codehost.branch-pulls': NOT_A_CODE_HOST,
    'chat.send': NOT_A_CHAT_APP,
    'chat.split': NOT_A_CHAT_APP,
    'chat.start': NOT_A_CHAT_APP,
    'chat.poll': NOT_A_CHAT_APP,
    'social.publish': UNPROVED,
    'social.check': {
      kind: 'partial',
      missing: 'a server older than Mastodon 4.3',
      notice: 'the check asks whose account the key is by the profile scope, which Mastodon has since 4.3',
      proofs: [],
    },
    'social.media': {
      kind: 'partial',
      missing: 'GIFs, clips and sound',
      notice: 'JPEG, PNG and WebP pictures are posted: a server works on a GIF or a clip after its upload, which the connector does not wait for yet',
      proofs: [],
    },
    'social.fits': {
      kind: 'partial',
      missing: "the server's own limits",
      notice: "a post is held to connectors.mastodon.maxCharacters and Mastodon's usual picture limits: a server that takes less refuses the post, and nothing is posted",
      proofs: [],
    },
  },
};
