import type { ConnectorDeclaration, Support } from '../../../plugin-api/index.ts';
import { CONFIG_KEYS } from './config.ts';

/** The one host the Bot API is reached at (Bot API, Making requests). */
export const API_HOST = 'api.telegram.org';

/** Built, with no live proof yet. */
const UNPROVED: Support = { kind: 'supported', proofs: [] };

/** Telegram holds messages: no issues and no code. */
const NOT_A_TRACKER: Support = { kind: 'unsupported', notice: 'Telegram is a chat app: issues need a tracker connector' };
const NOT_A_CODE_HOST: Support = { kind: 'unsupported', notice: 'Telegram is a chat app: pull requests, their checks and their reviews need a code host connector' };

/** What the Telegram connector says of itself: what this adapter does today, not what Telegram could do. */
export const declaration: ConnectorDeclaration = {
  apiVersion: '4.0.0',
  id: 'telegram',
  name: 'Telegram',
  kinds: ['chat'],
  refPrefix: 'telegram:',
  terms: ['Telegram'],
  configKeys: CONFIG_KEYS,
  chatHosts: [API_HOST],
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
    'tracker.discussion': NOT_A_TRACKER,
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
    'chat.send': UNPROVED,
    'chat.split': UNPROVED,
    'chat.start': {
      kind: 'partial',
      missing: 'a second reader on the same bot told as a conflict',
      notice: 'the Telegram connector checks its token at start; another program reading the same bot is found only once replies are read',
      proofs: [],
    },
    'chat.poll': { kind: 'unsupported', notice: 'the Telegram connector does not read replies yet: it only sends' },
  },
};
