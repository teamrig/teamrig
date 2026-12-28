/**
 * What an owner act signed for the team's config (T7521): the settings and service roles its words set, and the
 * connector section they removed (T7386), read back from the words alone (configSetAct, budgetSetupAct, rolesGrantAct,
 * rolesRevokeAct, `connector remove <id>`). Values stay the text the owner typed: a reader types each against the
 * key's own schema row when it checks, so a schema change never rewrites a claim.
 */

/** One owner-settable key an act set: its dotted path and the text it was set to, or undefined where the act unset it. */
export interface SettingClaim {
  readonly path: string;
  readonly text: string | undefined;
}

/** The change one owner act made, in config terms. */
export type OwnerActChange =
  | { readonly kind: 'settings'; readonly sets: readonly SettingClaim[] }
  | { readonly kind: 'grant'; readonly role: string; readonly holder: string; readonly commands: readonly string[] }
  | { readonly kind: 'revoke'; readonly role: string; readonly holder: string | undefined }
  | { readonly kind: 'connector-remove'; readonly id: string };

/** The word `config set` signs in place of a value when the key is unset. */
const UNSET_WORD = '--unset';

function configSet(words: readonly string[]): OwnerActChange | undefined {
  const [path, text] = words;
  if (words.length !== 2 || path === undefined || text === undefined) return undefined;
  return { kind: 'settings', sets: [{ path, text: text === UNSET_WORD ? undefined : text }] };
}

/** `--quiet` words: `off`, or a window `HH:MM-HH:MM` (UTC). */
function quietSets(value: string): readonly SettingClaim[] | undefined {
  if (value === 'off') {
    return ['startUtc', 'endUtc', 'action'].map((key) => ({ path: `budget.quietHours.${key}`, text: undefined }));
  }
  const parts = value.split('-');
  const [startUtc, endUtc] = parts;
  if (parts.length !== 2 || startUtc === undefined || endUtc === undefined || startUtc === '' || endUtc === '') return undefined;
  return [
    { path: 'budget.quietHours.startUtc', text: startUtc },
    { path: 'budget.quietHours.endUtc', text: endUtc },
  ];
}

/** The keys a `budget setup` flag with a value sets; `--quiet` reads apart, as it sets two keys or clears three. */
const BUDGET_FLAGS: ReadonlyMap<string, string> = new Map([
  ['--over', 'budget.overAction'],
  ['--escalate', 'budget.escalate'],
  ['--quiet-action', 'budget.quietHours.action'],
]);

/**
 * `budget setup` words: the policy is on unless `--off`, and each flag given sets its key. A key the act names no flag
 * for is kept as it was, so it claims nothing.
 */
function budgetSetup(words: readonly string[]): OwnerActChange | undefined {
  const seen = new Set<string>();
  let enabled = true;
  const sets: SettingClaim[] = [];
  for (let index = 0; index < words.length; index += 1) {
    const flag = words[index];
    if (flag === undefined || seen.has(flag)) return undefined;
    seen.add(flag);
    if (flag === '--off') {
      enabled = false;
      continue;
    }
    const value = words[index + 1];
    if (value === undefined) return undefined;
    index += 1;
    if (flag === '--quiet') {
      const quiet = quietSets(value);
      if (quiet === undefined) return undefined;
      sets.push(...quiet);
      continue;
    }
    const path = BUDGET_FLAGS.get(flag);
    if (path === undefined) return undefined;
    sets.push({ path, text: value });
  }
  return { kind: 'settings', sets: [{ path: 'budget.enabled', text: enabled ? 'true' : 'false' }, ...sets] };
}

function rolesGrant(words: readonly string[]): OwnerActChange | undefined {
  const [role, holderFlag, holder, commandsFlag, commands] = words;
  if (role === undefined || holderFlag !== '--holder' || holder === undefined) return undefined;
  if (words.length === 3) return { kind: 'grant', role, holder, commands: [] };
  if (words.length !== 5 || commandsFlag !== '--commands' || commands === undefined) return undefined;
  return { kind: 'grant', role, holder, commands: commands.split(',') };
}

function rolesRevoke(words: readonly string[]): OwnerActChange | undefined {
  const [role, holderFlag, holder] = words;
  if (role === undefined) return undefined;
  if (words.length === 1) return { kind: 'revoke', role, holder: undefined };
  if (words.length !== 3 || holderFlag !== '--holder' || holder === undefined) return undefined;
  return { kind: 'revoke', role, holder };
}

/** `connector remove` words: the id alone, as the section is absent afterwards whatever it held. */
function connectorRemove(words: readonly string[]): OwnerActChange | undefined {
  const [id] = words;
  return words.length === 1 && id !== undefined ? { kind: 'connector-remove', id } : undefined;
}

/**
 * The config change an owner act's words make, or undefined for words this teamrig writes no act as: a newer
 * teamrig's act, or one out of form, which a reader then takes as claiming nothing.
 */
export function ownerActChange(act: readonly string[]): OwnerActChange | undefined {
  const [command, verb, ...rest] = act;
  if (command === 'config' && verb === 'set') return configSet(rest);
  if (command === 'budget' && verb === 'setup') return budgetSetup(rest);
  if (command === 'roles' && verb === 'grant') return rolesGrant(rest);
  if (command === 'roles' && verb === 'revoke') return rolesRevoke(rest);
  if (command === 'connector' && verb === 'remove') return connectorRemove(rest);
  return undefined;
}
