import { SecretScanner } from '../../core/secrets.ts';
import { repliesBody, type Connector, type ReplyInput } from '../../interface/index.ts';
import { owedReplies, type OwedReply } from '../../sync/replies.ts';
import { readRepliesFile, repliesFilesOf, type RepliesFileRead } from '../replies-state.ts';
import { servedPathOf, stampsOf, type DocumentSource, type ReadScope } from './read-source.ts';

/**
 * `replies`: the replies the team owes on its trackers, as `teamrig replies` lists them, first due first; `--owner`
 * keeps the rows one session answers (`teamrig replies`), none serves the team's (`replies --all`). It reads the
 * replies file the sync keeps, or the older file an upgrade left, and the team config, whose targets set each `due`;
 * its revision covers those files. A file missing or damaged serves no reply and says why, never a refusal.
 */
export function repliesSource(connectors: readonly Connector[]): (scope: ReadScope) => DocumentSource {
  return (scope) => {
    const { runtime, kit, config, owner } = scope;
    return {
      async parts() {
        return {
          document: 'replies',
          args: [['owner', owner ?? '']],
          stamps: await stampsOf(runtime, [kit.load.path, ...repliesFilesOf(kit.paths)]),
        };
      },
      async build() {
        const file = await readRepliesFile(runtime.files, kit.paths);
        const clocks = file?.read.clocks ?? new Map();
        const rows = owedReplies(clocks, owner ?? undefined, runtime.clock.now(), config.replies).map(replyInputOf);
        return {
          body: repliesBody({ rows, connectors, shapes: new SecretScanner(config.register.secretPatterns) }),
          problems: problemsOf(scope, file),
        };
      },
    };
  };
}

function replyInputOf({ clock, answerer, due }: OwedReply): ReplyInput {
  return {
    ref: clock.ref,
    kind: clock.kind,
    title: clock.title,
    author: clock.author,
    active: clock.contributor,
    owner: clock.owner,
    assignedTo: clock.assignedTo === '' ? null : clock.assignedTo,
    answerer,
    since: clock.since,
    due,
  };
}

/** What the replies file's read left out, a fixed line per kind: the file's served name, never its text. */
function problemsOf({ kit }: ReadScope, file: RepliesFileRead | undefined): string[] {
  if (file === undefined) {
    return [`${servedPathOf(kit.paths, kit.paths.replies)}: not written yet, as no sync has read the team's trackers; no reply is served`];
  }
  const name = servedPathOf(kit.paths, file.path);
  const { state, leftOut } = file.read;
  if (state === 'newer') {
    return [`${name}: from a newer teamrig, so no reply is served; update teamrig`];
  }
  if (state === 'unreadable') {
    return [`${name}: unreadable, so no reply is served; the next sync writes it again`];
  }
  return leftOut > 0 ? [`${name}: ${leftOut} damaged row(s) left out`] : [];
}
