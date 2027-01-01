import type { TimeZone } from '../core/zone.ts';
import type { UnreadUpdate } from '../update/check.ts';
import type { UnreadReason } from '../update/unread.ts';

/** How doctor words one reason the update check read no published version: what stood in the way, and what to do. */
interface UnreadWords {
  readonly why: string;
  readonly fix: string;
}

const WORDS: Readonly<Record<UnreadReason, UnreadWords>> = {
  'marketplace-unknown': {
    why: "the AI CLI's marketplace list does not name that marketplace",
    fix: 'add the marketplace again, or install the plugin from one the list names',
  },
  'no-clone-address': {
    why: "the AI CLI's copy of the marketplace names no git remote called origin",
    fix: 'remove the marketplace and add it again',
  },
  'no-repository': {
    why: 'teamrig could not make the git repository it asks through',
    fix: "check that git runs and that the teamrig home's updates folder can be written",
  },
  'not-asked': {
    why: 'git got no answer from its repository',
    fix: 'check the network and that git can read the repository without asking for a login; a later check tries again',
  },
  'no-marketplace-file': {
    why: 'the marketplace holds no marketplace.json',
    fix: 'check that it is the right marketplace, or tell its owner',
  },
  'not-listed': {
    why: 'the marketplace does not list the plugin, or lists it from a kind of source teamrig does not read',
    fix: 'look for a newer version in the marketplace yourself, or install the plugin from one that lists it',
  },
  'branch-missing': {
    why: 'the branch the plugin is published on is not in its repository',
    fix: 'update the marketplace, as it may name another branch by now, or tell its owner',
  },
  'no-version': {
    why: "the published plugin.json is missing or names no release version",
    fix: "tell the marketplace's owner",
  },
};

/** One installed plugin whose published version the last update check did not read, as doctor tells it (T5376). */
export function updateUnreadText({ plugin, marketplace, installed, reason, checkedAt }: UnreadUpdate, zone: TimeZone): string {
  const { why, fix } = WORDS[reason];
  return (
    `${plugin} ${installed} (marketplace ${marketplace}): the update check of ${zone.shortMinute(new Date(checkedAt))} read no published version, ` +
    `as ${why}, so a newer one can be out unseen: ${fix}`
  );
}
