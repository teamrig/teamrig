import type { PolicyRule } from '../../config/types.ts';
import { printable } from '../../core/printable.ts';
import type { TimeZone } from '../../core/zone.ts';
import { policyLogPath, readPolicyLog, type PolicyLogEntry, type PolicyLogLine } from '../../model-range/policy-log.ts';
import { placeText, ruleText } from '../../model-range/rule-edit.ts';
import { noPositionals, type ParsedArgs } from '../args.ts';
import { openTeamKit, requireConfig, teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `policy log` (T391, slice P2b): every change `policy set` wrote to a model and effort range on this machine, oldest
 * first: the person's own range and each team's. Read only. A line of the file that is no change it wrote (a hand edit,
 * a newer format) prints as a WARN line in its place, so the log never reads as whole when it is not.
 */

/** What the log prints when no change was ever written. */
export const EMPTY_POLICY_LOG = 'no model and effort range change is logged';

/** `team app's rule for lookup work: none -> effort ..medium`: the place is the same on both sides of a change. */
function changeText({ scope, team, before, after }: PolicyLogLine): string {
  const textOf = (rule: PolicyRule | undefined): string => (rule === undefined ? 'none' : ruleText(rule));
  const whose = scope === 'user' ? 'your own' : `team ${team}'s`;
  return `${whose} rule for ${placeText(after ?? before ?? {})}: ${textOf(before)} -> ${textOf(after)}`;
}

function entryText(entry: PolicyLogEntry, path: string, zone: TimeZone): string {
  if (entry.kind === 'unreadable') return `WARN ${path} line ${entry.number} is no change policy set wrote: ${entry.why}`;
  const { line } = entry;
  const signed = line.signed ? "signed by the owner's key" : 'not signed';
  return `${zone.minute(new Date(line.at))} ${changeText(line)}; ${signed}; reason: ${line.reason}`;
}

export async function policyLog(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  noPositionals(args);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const path = policyLogPath(kit.paths.kitHome);
  const entries = readPolicyLog((await runtime.files.read(path)) ?? '');
  const zone = teamZone(config, runtime);
  // The file can be edited by hand, so each line is printed with no character that could hide or move text.
  const lines = entries.length === 0 ? [EMPTY_POLICY_LOG] : entries.map((entry) => printable(entryText(entry, path, zone)));
  for (const line of lines) {
    runtime.out.stdout(line);
  }
  return EXIT.ok;
}
