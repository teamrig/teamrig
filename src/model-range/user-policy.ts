// The person's own model and effort range (T391, slice P2a): `<kit home>/policy.json`, outside every team folder, so
// it holds for every team that person runs and is never synced or committed. Its rules name no area, as an area is a
// session of one team; the project's rules in each team config sit above them.
import { join } from 'node:path';
import { errorMessage, isRecord } from '../core/guards.ts';
import type { Files } from '../core/files.ts';
import { ConfigReader, type ConfigIssue } from '../config/reader.ts';
import { readPolicyRules } from '../config/parse.ts';
import type { PolicyRule } from '../config/types.ts';

export const USER_POLICY_FILE_NAME = 'policy.json';

export interface UserPolicy {
  /** The person's rules; empty for a missing file or one that is not a JSON object. */
  readonly rules: readonly PolicyRule[];
  /** What was refused, each with its path in the file; empty for a missing file. */
  readonly issues: readonly ConfigIssue[];
}

export function userPolicyPath(kitHome: string): string {
  return join(kitHome, USER_POLICY_FILE_NAME);
}

/** The rules a range file's text holds, and what was refused in it. */
function parseUserPolicy(text: string): UserPolicy {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    return { rules: [], issues: [{ path: USER_POLICY_FILE_NAME, message: `is not valid JSON (${errorMessage(error)})` }] };
  }
  if (!isRecord(raw)) return { rules: [], issues: [{ path: USER_POLICY_FILE_NAME, message: 'is not a JSON object' }] };
  const read = new ConfigReader();
  for (const key of Object.keys(raw)) {
    if (key !== 'rules') read.report(key, 'is no policy file key; it holds only rules');
  }
  const rules = readPolicyRules(read, raw, '', { allowed: false });
  return { rules, issues: read.issues };
}

/** The user's range file under `kitHome`; a missing one sets nothing, a broken one sets what it can and says why. */
export async function readUserPolicy(files: Files, kitHome: string): Promise<UserPolicy> {
  const text = await files.read(userPolicyPath(kitHome));
  return text === undefined ? { rules: [], issues: [] } : parseUserPolicy(text);
}

function userPolicyText(rules: readonly PolicyRule[]): string {
  return `${JSON.stringify({ rules }, null, 2)}\n`;
}

/** What the file's own reader would refuse of these rules; none when they can be written. */
export function userRulesIssues(rules: readonly PolicyRule[]): readonly ConfigIssue[] {
  return parseUserPolicy(userPolicyText(rules)).issues;
}

/**
 * Replaces the user's range file with these rules, unless its own reader would refuse any of them: then nothing is
 * written and the issues come back. The caller holds the policy lock, and has refused a file with issues of its own,
 * as this write would drop what the reader left out of it.
 */
export async function writeUserRules(files: Files, kitHome: string, rules: readonly PolicyRule[]): Promise<readonly ConfigIssue[]> {
  const issues = userRulesIssues(rules);
  if (issues.length === 0) await files.write(userPolicyPath(kitHome), userPolicyText(rules));
  return issues;
}
