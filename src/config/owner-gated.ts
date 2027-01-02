/**
 * The team config keys only the owner changes, by path: each is a permission or an owner gate (core rule 6). Who
 * holds a role or a service role; what is owner- or security-gated; who the owner is in the register; the asks, route
 * and read-only allow rules; the exec review; the alerts; whose GitHub logins count as ours; each connector's settings,
 * which say what outside tool it reaches and how; the guards; and each repository's merge, deploy and check commands,
 * which teamrig runs with the full environment; the outside terminal hosts teamrig runs, by their pins; and the keys
 * that prove the owner's own acts. A key's entries and
 * fields are under it. One list for both readers (#1470): the config guard refuses a session's write of any of them
 * (service-role-guard.ts), and `teamrig config get` shows each as owner-gated (settings.ts), so it never shows a key
 * the guard refuses as editable.
 */
export const OWNER_GATED_KEYS: readonly (readonly string[])[] = [
  ['serviceRoles'],
  ['roles'],
  ['ownerGates'],
  ['securityGates'],
  ['register', 'ownerSource'],
  ['prompts'],
  ['readonlyShell'],
  ['exec'],
  ['alerts'],
  ['github', 'owners'],
  ['connectors'],
  // Which chat connector gets each notice kind, its caps and the teams' names there: a session that could map a kind could send the team's data out (#2473 C1).
  ['chat'],
  ['delivery', 'repos'],
  ['delivery', 'passEnv'],
  ['permissions'],
  ['pushGuard'],
  ['secretGuard'],
  // The words a public post may not hold: a session that could drop one could post it (#3599 condition 6).
  ['publicText'],
  ['packageGuard'],
  // Which licenses a package may come under: the team's legal choice, not a session's (T7894).
  ['licenses'],
  ['dbWriteGuard'],
  ['commitGuard'],
  // How long a guard may take before its call is blocked: a session that could change it could make every call fail (T7817).
  ['guards'],
  // Whether a high or critical fix stays private until its release: a session that could turn it off could show the hole early (#3650).
  ['security'],
  // The sandbox and approval a session's next start runs under: a session that could change them could loosen its own (T6012).
  ['open', 'restriction'],
  // Which outside programs teamrig runs as terminal hosts.
  ['terminalHosts'],
  // Which keys prove the owner's own acts, and how: a session that could change them could sign as the owner (T4758).
  ['owner', 'proof'],
  // Whether a class past its share of the week may borrow the share the others leave: it decides which class starts.
  ['priorities', 'allocationPolicy'],
  // The mark that freezes a team moved to another machine: a session that could drop it could thaw a copy beside the
  // live one, the choice `team unmove` leaves to the owner (T6037).
  ['team', 'moved'],
  ['pluginDirs'],
];

/**
 * Keys this teamrig no longer reads that an older teamrig still acts on, so the config guard alone keeps refusing a
 * session's write of them: after a rollback, the older teamrig would act on the value a session wrote. `teamrig config
 * get` does not list them, as they are no setting of this teamrig. `ui.path` named the UI entry script an older
 * `teamrig ui` runs in the person's own terminal, outside every guard (T5129). `focus.allocationPolicy` is the name
 * `priorities.allocationPolicy` had before v11 (T2851).
 */
export const RETIRED_GUARDED_KEYS: readonly (readonly string[])[] = [['ui', 'path'], ['focus', 'allocationPolicy']];

/** Every key the config guard refuses a session's write of: the owner-gated keys and the retired ones. */
export const CONFIG_GUARD_KEYS: readonly (readonly string[])[] = [...OWNER_GATED_KEYS, ...RETIRED_GUARDED_KEYS];
