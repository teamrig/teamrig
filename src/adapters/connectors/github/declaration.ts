import type { ConnectorDeclaration, Support } from '../../../plugin-api/index.ts';

const NOT_A_CHAT_APP: Support = { kind: 'unsupported', notice: 'GitHub is no chat app: notices reach the user through a chat connector' };
const NOT_A_SOCIAL_NETWORK: Support = { kind: 'unsupported', notice: 'GitHub is no social network: public posts go out through a social connector' };

/**
 * What runs on GitHub today. A row with no proof yet shows built, not proven live on the parity page, and a row
 * proved on some operating systems shows unproved on the rest, until a live run there is recorded.
 */
const SUPPORTED: Support = { kind: 'supported', proofs: [] };

/**
 * A feature proved on Windows by the runs of 2026-11-23 (gh 2.101.0), its record under the feature id's heading in
 * docs/proofs/github.md (a heading's anchor drops the id's dot).
 */
function provedOnWindows(feature: string): Support {
  return {
    kind: 'supported',
    proofs: [{ os: 'windows', toolVersion: '2.101.0', date: '2026-11-23', evidence: `proofs/github.md#${feature.replaceAll('.', '')}` }],
  };
}

export const declaration: ConnectorDeclaration = {
  apiVersion: '5.0.0',
  id: 'github',
  name: 'GitHub',
  kinds: ['tracker', 'codehost'],
  refPrefix: 'gh:',
  terms: ['GitHub', 'gh', 'pull request'],
  steps: ['tracker.link-child', 'codehost.private-report', 'codehost.fetch-outside-change', 'codehost.private-report-fix'],
  // GitHub's first switch, from before every connector had one: `off` still turns it off on a machine.
  olderOffSwitches: ['TEAMRIG_GITHUB'],
  // GitHub's keys are still the team config's own `github` section, which the commands read.
  configKeys: {},
  // The words GitHub's own docs give each level (11-25): the same as the `github` preset of levels.names.
  levelNames: {
    goal: { singular: 'Milestone', plural: 'Milestones' },
    feature: { singular: 'Feature', plural: 'Features' },
    task: { singular: 'Issue', plural: 'Issues' },
    subtask: { singular: 'Sub-issue', plural: 'Sub-issues' },
  },
  manifest: {
    'tracker.issue-import': provedOnWindows('tracker.issue-import'),
    'tracker.issue-read': SUPPORTED,
    'tracker.thread-read': SUPPORTED,
    'tracker.comment-reads': SUPPORTED,
    'tracker.accept-label': SUPPORTED,
    'tracker.watch': provedOnWindows('tracker.watch'),
    'tracker.issue-open': SUPPORTED,
    'tracker.comment': SUPPORTED,
    'tracker.edit-body': SUPPORTED,
    'tracker.close': SUPPORTED,
    'tracker.reopen': SUPPORTED,
    'tracker.transfer': SUPPORTED,
    'tracker.labels': SUPPORTED,
    'tracker.status-push': SUPPORTED,
    'tracker.assign': SUPPORTED,
    'tracker.claims': SUPPORTED,
    'tracker.clocks': provedOnWindows('tracker.clocks'),
    'tracker.mentions': provedOnWindows('tracker.mentions'),
    'tracker.follow': SUPPORTED,
    'tracker.links': SUPPORTED,
    'tracker.fields': SUPPORTED,
    'tracker.similar': SUPPORTED,
    'tracker.search': SUPPORTED,
    'tracker.security-alert': SUPPORTED,
    'tracker.stamp': SUPPORTED,
    'tracker.hidden-mark': { kind: 'unsupported', notice: 'GitHub shows every mark on an issue to its readers: a mark there is a label or a comment' },
    'codehost.pull-news': provedOnWindows('codehost.pull-news'),
    'codehost.ci-excerpt': provedOnWindows('codehost.ci-excerpt'),
    'codehost.pr-conflicts': SUPPORTED,
    'codehost.pr-land': SUPPORTED,
    'codehost.review-posts': SUPPORTED,
    'codehost.linked-pulls': SUPPORTED,
    'codehost.pull-files': SUPPORTED,
    'codehost.branch-pulls': SUPPORTED,
    'chat.send': NOT_A_CHAT_APP,
    'chat.split': NOT_A_CHAT_APP,
    'chat.start': NOT_A_CHAT_APP,
    'chat.poll': NOT_A_CHAT_APP,
    'social.publish': NOT_A_SOCIAL_NETWORK,
    'social.check': NOT_A_SOCIAL_NETWORK,
    'social.media': NOT_A_SOCIAL_NETWORK,
    'social.fits': NOT_A_SOCIAL_NETWORK,
  },
};
