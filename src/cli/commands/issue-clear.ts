import { clearingLabelOf, screenReadingOf } from '../../composition/outside-reader.ts';
import { KIT_NAME } from '../../core/home.ts';
import { readHeldText, type HeldTextRead } from '../../issues/held-text.ts';
import { targetText } from '../../issues/host.ts';
import { heldTextHash } from '../../outside-text/hash.ts';
import type { ProofState } from '../../owner-proof/state.ts';
import type { ParsedArgs } from '../args.ts';
import { proveOwnerAct, proveRefusalText, recordOwnerAct, teamProofState } from '../owner-proof-act.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { issueClearAct, signedClearanceOf } from '../signed-clearance.ts';
import { targetOf } from './issue.ts';
import { openTeam } from './register-team.ts';
import { hostsAfter, repoKindOf } from './team-repo.ts';

/**
 * `issue clear <owner/name#n> [--comment <n>]` (T7895): the person reads one held text of a thread whole, with its flags,
 * and their owner key signs it free for every session: the comment `--comment` numbers as `issue show --comments` does,
 * or else a pull request's title and body. The signature is over the very text just shown, so an edit holds it again,
 * and it goes to the team's owner-act log, which `issue show` reads. It prints what the sessions are kept from, so it
 * is a person writer, refused before it loads where an agent runs it (src/core/settings-writers.ts), and refused here
 * off a terminal, as a script may clear the host's mark but rarely holds one; no boundary against a process running as
 * the owner. Refused too while no key is enrolled, when the accept label clears instead.
 * A text that holds nothing back and one signed already ask no gesture. Exit 1 when the text could not be read.
 */
export async function issueClear(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  if (!runtime.interactive) {
    throw new RefusedError(`${KIT_NAME} issue clear prints a held text for the owner alone, so it runs only typed at a terminal: its input and output must both be one, not a pipe, a file or a script's`);
  }
  const target = targetOf(args);
  const comment = commentOf(args.flags.get('comment'));
  const team = await openTeam(runtime, 'read');
  const { config, paths } = team;
  const kind = repoKindOf(config, target.repo);
  if (!config.outsideText.hold) {
    throw new RefusedError('outsideText.hold is off in the team config, so no text is held and there is nothing to clear');
  }
  const proof = await teamProofState(runtime, paths, config);
  refuseUnlessOn(proof, clearingLabelOf(config, proof.kind));
  const hosts = await hostsAfter({ team, config, kind }, runtime, [], 'read');
  if (hosts === undefined) {
    return EXIT.ok;
  }
  const say = (line: string): void => runtime.out.stdout(line);
  const shown = targetText(target);
  const what = comment === undefined ? `the title and body of ${shown}` : `comment ${comment} of ${shown}`;
  const read = await readHeldText(hosts.tracker, target, screenReadingOf(config, runtime.shippedHosts), comment, say);
  if (read.kind === 'ended') {
    return EXIT.failed;
  }
  if (read.kind !== 'held') {
    throw new RefusedError(`${notHeldText(read, what, shown)}; nothing was signed`);
  }
  const thread = shown.toLowerCase();
  const hash = heldTextHash(read.texts);
  if ((await signedClearanceOf(runtime, { paths, config }, proof.kind)?.(thread, hash)) === true) {
    say(`UNCHANGED ${what}: the owner's key cleared this very text before`);
    return EXIT.ok;
  }
  const act = issueClearAct(thread, hash);
  const at = runtime.clock.now();
  const outcome = await proveOwnerAct(runtime, paths, config, proof, { team: paths.team, act, commit: null, cardDigest: null });
  if (outcome.kind === 'refused') {
    throw new RefusedError(`${proveRefusalText(outcome.refusal)}; the text stays held`);
  }
  await recordOwnerAct(runtime, paths, config, { at, act, outcome });
  say(`CLEARED ${what}, signed by the owner's key: every session sees it now, until an edit of it`);
  return EXIT.ok;
}

/** The comment's number `--comment` gives, or undefined without it; refused when it is no number. */
function commentOf(text: string | undefined): number | undefined {
  if (text === undefined) {
    return undefined;
  }
  if (!/^[1-9][0-9]*$/u.test(text)) {
    throw new RefusedError(`--comment ${text} is no comment number: give the one on its COMMENT or HELD line in ${KIT_NAME} issue show --comments, such as --comment 2`);
  }
  return Number(text);
}

/**
 * Refuses a team whose owner key cannot sign: none was ever enrolled, so `clearingLabel` clears instead, or the proof
 * is turned down.
 */
function refuseUnlessOn(proof: ProofState, clearingLabel: string | undefined): void {
  if (clearingLabel !== undefined) {
    throw new RefusedError(
      `no owner key is enrolled, so none can sign the text free: until one is, a person other than its writer clears it by putting the ${JSON.stringify(clearingLabel)} label on the thread`,
    );
  }
  if (proof.kind === 'turned-down') {
    throw new RefusedError(`${proveRefusalText(proof)}; the text stays held`);
  }
}

/** Why there is no held text to sign at the place the person named. */
function notHeldText(read: Exclude<HeldTextRead, { readonly kind: 'held' | 'ended' }>, what: string, shown: string): string {
  switch (read.kind) {
    case 'nothing-held':
      return `${what} holds nothing back, so every session sees it already`;
    case 'issue-text':
      return `${shown} is an issue, whose title and body are never held: name a held comment of it with --comment <n>`;
    case 'no-comment':
      return `${shown} has no such comment: ${read.count} ${read.more ? 'of its comments were read, the oldest, and it has more' : 'in all'}`;
  }
}
