import { join } from 'node:path';
import { formatConfig } from '../config/load.ts';
import type { JsonRecord } from '../core/guards.ts';
import { NO_OWNER_PROOF, type OwnerProofAdapter } from '../owner-proof/port.ts';
import { CliHarness, KIT, OVERSEEN_ROLES, TEAM, type RunOptions } from './cli-harness.ts';

/** A team's folder under the harness's kit home. */
export function teamHomeOf(team: string): string {
  return join(KIT, 'teams', team);
}

export function teamConfigOf(team: string): string {
  return join(teamHomeOf(team), 'config.json');
}

export function teamEventsOf(team: string): string {
  return join(teamHomeOf(team), 'state', 'events.jsonl');
}

export function teamInboxOf(team: string, id: string): string {
  return join(teamHomeOf(team), 'state', 'inbox', `${id}.md`);
}

/**
 * The sub-teams of the harness's team `app`, which is the root: `web` and `ops` under it, `ui` under
 * `web`. Each is led by `lead`; sessions take their default names, `<team>-<id>`.
 */
export const SUB_TEAMS: Readonly<Record<string, JsonRecord>> = {
  web: { configVersion: 1, team: { id: 'web', parent: 'app' }, sessions: ['lead', 'front', 'back'], roles: { lead: 'lead' } },
  ops: { configVersion: 1, team: { id: 'ops', parent: 'app' }, sessions: ['lead', 'run'], roles: { lead: 'lead' } },
  ui: { configVersion: 1, team: { id: 'ui', parent: 'web' }, sessions: ['lead', 'pixel'], roles: { lead: 'lead' } },
};

/** A local rule a team keeps in its config [ruleConflicts] although it overrides core rule 15 (push). */
export const KEPT_PUSH_RULE: JsonRecord = { file: '~/CLAUDE.md', text: 'Push when green.', rule: 'push', wins: 'local' };

/** The line a session of a team below the one that kept KEPT_PUSH_RULE reads it as, in its core rules. */
export function keptPushLineOf(team: string): string {
  return `- (team ${team}) ~/CLAUDE.md "Push when green." wins over rule 15`;
}

/** The harness with `app` as the root of the tree `SUB_TEAMS` hangs under it; `root` adds to app's config. */
export async function treeHarness(root: JsonRecord = {}): Promise<CliHarness> {
  const kit = new CliHarness({ ...TEAM, team: { id: 'app' }, ...root });
  for (const [team, config] of Object.entries(SUB_TEAMS)) {
    await kit.files.write(teamConfigOf(team), formatConfig(config));
  }
  return kit;
}

/** A tree of {@link treeHarness} where some teams enrolled the owner's key, and the run options that reach that key. */
export interface ProvedTree {
  readonly kit: CliHarness;
  readonly options: RunOptions;
}

/**
 * {@link treeHarness} with the owner's key, enrolled with `adapter`, pinned in the config of each team `keyed` names
 * (`app` the root, or a team of {@link SUB_TEAMS}); a person's run by default, the adapter answering for windows-hello.
 * `config` adds to `ops`'s config, as a spec's own setup of the team it acts on.
 */
export async function provedTreeHarness(adapter: OwnerProofAdapter, keyed: readonly string[], config: { readonly ops?: JsonRecord } = {}): Promise<ProvedTree> {
  const enrolled = await adapter.enrol('teamrig-owner');
  if (enrolled.kind !== 'enrolled') throw new Error(`not enrolled: ${enrolled.kind}`);
  const owner = { proof: { adapter: 'windows-hello', ttlSeconds: 300, pins: [{ ...enrolled.key }] } };
  const kit = await treeHarness(keyed.includes('app') ? { owner } : {});
  for (const [team, base] of Object.entries(SUB_TEAMS)) {
    const own = team === 'ops' ? (config.ops ?? base) : base;
    if (keyed.includes(team) || own !== base) {
      await kit.files.write(teamConfigOf(team), formatConfig({ ...own, ...(keyed.includes(team) ? { owner } : {}) }));
    }
  }
  return { kit, options: { env: {}, ownerProof: (id) => (id === 'windows-hello' ? adapter : NO_OWNER_PROOF) } };
}

/**
 * {@link treeHarness} with every team overseen, so `check` raises no ROLE-MISSING (T5477): app holds both roles
 * ({@link OVERSEEN_ROLES}), and each sub-team leaves them to app's holders.
 */
export async function overseenTreeHarness(): Promise<CliHarness> {
  const kit = await treeHarness({ roles: OVERSEEN_ROLES });
  for (const [team, config] of Object.entries(SUB_TEAMS)) {
    await kit.files.write(teamConfigOf(team), formatConfig({ ...config, roles: { lead: 'lead', securityReviewer: 'app/alpha', deliveryOwner: 'app/bravo' } }));
  }
  return kit;
}
