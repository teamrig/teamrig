import type { BudgetConfig, DeliveryConfig, HookAsks, KitConfig, PushGuardConfig, RuleConflict } from '../config/types.ts';
import { queueCutoffSpan } from '../delivery/schedule.ts';
import { clipEnd, clipStart } from '../core/clip.ts';
import { TimeZone } from '../core/zone.ts';
import { CORE_RULE_KEYS, ruleNumberOf, type CoreRuleKey } from './keys.ts';
import { DECISION_MARKER } from '../tabs/status.ts';
import { helperPackClause } from './helper-default.ts';

/**
 * The rendered core pack fits in this many characters with worst-case config values and the kept local rules at
 * KEPT_RULES_MAX_CHARS (a CI test holds it). With a team rules file at TEAM_RULES_MAX_CHARS beside it, the two still
 * fit CONTEXT_MAX_CHARS, with 3 characters to spare: a longer rule needs shorter words elsewhere, not a higher cap,
 * unless it takes over text a team's rules file carried, when the cap moves over from TEAM_RULES_MAX_CHARS with it.
 * Moved up from 7,225 for rule 11's hand-step sentence (T2309), which takes over a team rules file's stopgap line, and
 * as the worst case now counts the security reviewer, whom it had left unset; up from 7,645 for rule 11's private
 * reporting of a security hole (T3098), an owner order for every team, which no team rules file need carry now. Down
 * from 7,721 for the shorter words of every rule (T2539), each clause moved out landing in the teamrig guide. Up from
 * 6,305 for rule 11's numbered hand steps (owner order 11-15, T2973), an order for every team's sessions. Up from
 * 6,381 for rule 4's found-defect and risk clause (owner order 12-13, T7073), which every team's sessions follow.
 */
export const CORE_PACK_MAX_CHARS = 6_594;
/**
 * The rule 6 and 11 clauses that name a delegate as the approver fit in this many characters (a CI test holds it).
 * They print only while the owner holds a class delegated (T2743), on top of CORE_PACK_MAX_CHARS as the lead's lines
 * are, so while a grant is active a team rules file near its limit may reach a session as a pointer.
 */
export const DELEGATED_CLAUSES_MAX_CHARS = 170;
/** The kept local rules the core pack lists [ruleConflicts] fit in this many characters (see `renderKeptRules`). */
export const KEPT_RULES_MAX_CHARS = 420;
/**
 * The team rules files a session is shown in full, its own and those of the teams above it, share this size; one that
 * does not fit gets a pointer. Down from 2,750 as rules moved into the core pack (CORE_PACK_MAX_CHARS), 2,254 the last
 * (rule 4's found-defect and risk clause, T7073).
 */
export const TEAM_RULES_MAX_CHARS = 2_041;
/** Claude Code caps a SessionStart hook's `additionalContext` at this size. */
export const CONTEXT_MAX_CHARS = 10_000;
/**
 * The lead's own lines fit in this many characters with worst-case config values (a CI test holds it). They come on
 * top of the core pack for the lead alone, so a team rules file near its limit may reach the lead as a pointer.
 * Raised from 810 for the owner's rule-fix lines (T1279): a peer's ask is no proof, and the fix rides each session's
 * next line. Raised from 850 for the owner's shippable-slice line (T2201), whose worst case prints a 32-character
 * class name and a two-digit cap. Raised from 1,150 for its cap per session (T2215), which names the one more a
 * session may open while one waits, from 1,215 for the owner decisions that hold a new slice, and from 1,305 for the
 * week split a team on the budget prints (T2215), whose worst case names a 32-character main lead team and a 50% floor,
 * and from 1,690 for the appeal line every lead prints (T2215). Down from 1,900 for the lines' shorter words (T2539).
 */
export const LEAD_RULES_MAX_CHARS = 1_450;
/**
 * The room a large but real lead's start keeps for the team rules files, beside the parts it never cuts: the core
 * pack, the lead's lines and the short notes (T2231). Each part has its own cap, but nothing held their sum, and a
 * lead's room fell from 2,350 characters to 1,091 one line at a time; a CI spec holds this floor, so the next line
 * that would eat into it takes shorter words instead. The worst case, every config value at its longest, has no room
 * left at all; `teamrig doctor` warns a team whose real lead start gets there.
 */
export const TEAM_RULES_FLOOR_CHARS = 1_000;

/** A team's rules.md as a session reads it at start, or a project's instruction file its host cannot read. */
export interface TeamRules {
  /** The team above the session's whose file this is; undefined for the session's own team's. */
  readonly ancestor: string | undefined;
  /**
   * Set for a project's instruction file the team's other hosts read and the session's host cannot (T6158): its plain
   * name, such as `CLAUDE.md`. It comes after the team rules files, so they keep the room first.
   */
  readonly project?: string;
  readonly path: string;
  readonly text: string;
}

/** A kept local rule [ruleConflicts] as a session reads it at start: its own team's, or a team above's, tagged. */
export interface KeptRule extends RuleConflict {
  /** The team above the session's that kept it; undefined for the session's own team's. */
  readonly team?: string;
}

/** A list the pack names only to inform (a hook or check enforces it) prints in full up to this many characters. */
export const LIST_MAX_CHARS = 120;

function list(items: readonly string[]): string {
  return items.join('; ');
}

/**
 * `items` joined by commas, in full when that fits LIST_MAX_CHARS, else the first items that fit (at
 * least one) and "and N more": a long branch or key list cannot crowd the rules out of the pack.
 */
function shortList(items: readonly string[]): string {
  let text = '';
  let shown = 0;
  for (const item of items) {
    const next = shown === 0 ? item : `${text}, ${item}`;
    if (shown > 0 && next.length > LIST_MAX_CHARS) {
      return `${text} and ${items.length - shown} more`;
    }
    text = next;
    shown += 1;
  }
  return text;
}

/** What the push guard does, as the team's pushGuard config sets it. */
function pushRule(pushGuard: PushGuardConfig): string {
  const branches = shortList(pushGuard.protectedBranches);
  const keys = '[pushGuard]';
  if (branches === '') {
    return 'No branch is protected, so the push guard stops no push [pushGuard.protectedBranches].';
  }
  // Under `lead` and `gated` the guard's refusal names the session's direct leader to ask (src/hooks/push-guard.ts,
  // T781), and under `gated` merge's hold says which gates a change missed (src/merge/gated-step.ts), so the rule stays
  // short.
  switch (pushGuard.pushToProtected) {
    case 'gated':
      return `Pushes to ${branches} use teamrig merge; force-pushing or deleting them is refused ${keys}.`;
    case 'lead':
      return `Pushes to ${branches} ask your leader; force-pushing or deleting them is refused ${keys}.`;
    case 'allow':
      return `Pushes to ${branches} go unasked; force-pushing or deleting them is refused ${keys}.`;
    case 'ask':
      // A teamrig guard never asks a person (T3356), so `ask` refuses a normal push too, its reason naming the route.
      return `Every push to ${branches} is refused ${keys}.`;
  }
}

/**
 * What a session does with a refused or blocked route. With hook asks off nobody answers a prompt, so the route waits
 * for the owner, as each refusal's own reason says (hooks/permission.ts), instead of waking the lead.
 */
function refusedRouteRule(hookAsks: HookAsks): string {
  return hookAsks === 'refuse'
    ? 'A refused or blocked route waits on approval:owner; take your next task, never route around it or hand it off.'
    : 'A route refused, blocked or prompting unexpectedly goes to the lead, never routed around or handed off.';
}

/** At most two decimals, so float noise (0.30000000000000004) or a tiny value (1e-7) prints short. */
function percent(value: number): string {
  return `${Math.round(value * 100) / 100}%`;
}

/** A clause written to follow a colon, opening its own sentence. */
function sentenceCase(clause: string): string {
  return clause.charAt(0).toUpperCase() + clause.slice(1);
}

/**
 * Who sets a task's status, and that each note says only what changed (T2539: the one demand `set` tells but cannot
 * refuse, so it stays in the pack). The rest of what each status needs (evidence, skill, follow-ups) `set` names when
 * it refuses one, so the pack points to it instead of listing them. One `[register]` names the keys behind them and
 * behind the description `add` demands, so each costs no bracket of its own in the size-capped pack.
 */
function statusDemands(config: KitConfig, command: string): string {
  const { register } = config;
  const notes = register.requireNoteOn.length > 0;
  const demands = notes || register.requireEvidenceOnDone || register.requireSkillOnDone || register.requireFollowupsOn.length > 0;
  const key = register.requireDescription || demands ? ' [register]' : '';
  return (
    `Only a task's owner sets its status (\`${command} set\`${demands ? ' names what each needs' : ''})` +
    (notes ? ', each note saying only what changed' : '') +
    `${key}.`
  );
}

/**
 * Rule 3's times: on the team's clock, zone-marked. Off UTC it adds the zone's offset now, so a session converts
 * from UTC without a lookup; where UTC itself is the subject is the guide's (Times).
 */
function timesClause(zone: TimeZone, now: Date): string {
  const label = zone.label(now);
  if (label === 'UTC') {
    return " Times on the team's clock, zone-marked (`04:00 UTC`) [timeZone].";
  }
  return ` Times on the team's clock, zone-marked (\`04:00 ${label}\`, ${zone.utcOffset(now)} now) [timeZone].`;
}

/**
 * Rule 11's hand-step sentence (T2309). A lead handed the owner a PowerShell paste that loosened a guard before anyone
 * reviewed it, and the owner had to ask whether security had (owner order 11-09). A step the human runs by hand is
 * code no guard sees run, so it goes as a file the security reviewer read; a team with no reviewer still has a second
 * session read it, never its author alone. The `hand-step` skill holds the rest (its sha256 pinned on the task so the
 * file run is the file read, the one-line run, a new audit after an edit), and `set` refuses an owner card that types
 * the code, so the pack names the skill (T2539). Rule 1 names the reviewer and its key, so the name prints once. Every
 * hand step, a click or a run alike, comes as numbered steps (owner order 11-15, T2973): a bare "run this file" left
 * the human asking where and how, a round trip per step.
 */
function handStepClause(reviewer: string | undefined): string {
  const auditor = reviewer === undefined ? 'another session' : 'the security reviewer';
  return (
    " A human's hand step comes as numbered steps (where, what to do and expect, what to report);" +
    ` one that changes anything or touches a secret follows the \`hand-step\` skill: a file ${auditor} audited, never code in chat.`
  );
}

/**
 * Rule 7's queued-step sentence, `cutoff` the span no queued step starts in, on the team's clock. A team that names a
 * repository in [delivery.repos] merges and runs its changes through it, so it gets the commands
 * too; a cutoff alone gets only its own sentence.
 */
function queuedSteps(delivery: DeliveryConfig, command: string, cutoff: string | undefined): string {
  const repos = Object.values(delivery.repos);
  if (repos.length === 0) {
    return cutoff === undefined ? '' : ` No queued step (builds, tests, data scripts) starts ${cutoff} [delivery.schedule.queueCutoffUtc].`;
  }
  // `--detach` parks a queued step or merge as a file the one dispatcher runs: one started in the background without it
  // keeps a CLI process per step alive while it waits for the lock (~85 MB each, 11 at once seen, T4164). A deploy has
  // no `--detach`, so it alone is told to run in the background.
  const deploy = repos.some((repo) => repo.deploy !== undefined) ? `, deploys via \`${command} deploy\` in the background` : '';
  return (
    ` Builds, tests (\`${command} test\`), data scripts run via \`${command} queue --detach\`` +
    (cutoff === undefined ? '' : `, none starting ${cutoff}`) +
    `, merges via \`${command} merge --detach\`${deploy},` +
    // T2301: Claude Code's low-memory stop notice tells a session to get a human's OK before it re-runs what was
    // stopped, and sessions carded the owner for merges the queue would have run. Queued steps, merges and deploys
    // each wait for free memory and the host lock themselves (delivery/memory-gate.ts), so the human's OK adds
    // nothing; a leader's approval and the owner gates (rule 6) still hold.
    " no human's OK, re-runs too." +
    // Never `queue -- git commit`: a repository's hooks take the lock themselves, and Claude Code's worktree guard
    // refuses that form in a worktree session (the guide's `teamrig queue` section).
    ' Commit with plain `git commit` [delivery].'
  );
}

/** What a message or an urgent inbox line says, in rule 3's order; the guide's daily loop gives its examples. */
const REPORT_PARTS = 'what happened, evidence, the ask, deadline, your default, then "No reply needed" or "Reply needed: <question>"';

/**
 * Rule 3's sending rule. With wakes on, `inbox add --wake now` (T1147) reaches a receiver idle, busy (at its next
 * tool end) or closed (the idle pass reopens it), so urgent work is a waking inbox line and a direct message is kept
 * for a live back-and-forth. With wakes off, a line wakes no one, so a message stays the way to reach a peer now. The
 * full inbox line is the guide's (The daily loop), so the rule names only its flag.
 */
function messagesRule(config: KitConfig, command: string): string {
  const lines = `${config.messages.maxLines} lines [messages.maxLines]`;
  if (!config.wake.enabled) {
    return (
      'A message wakes its receiver: send one only for a result it acts on now, a decision, a blocker, a same-area conflict or an incident.' +
      ` At most ${lines}: ${REPORT_PARTS}; no acks or pings.` +
      ` The rest, "done" too, is one inbox line per receiver: \`${command} inbox add --to <area> --text "..."\`.`
    );
  }
  return (
    `Wake a peer (\`${command} inbox add ... --wake now\`) only for a result it acts on now, a decision, a blocker, a same-area conflict or an incident;` +
    ' the rest, "done" too, goes unwoken.' +
    ` SendMessage (≤${lines}) only for live back-and-forth. Say ${REPORT_PARTS}; no acks or pings.`
  );
}

/** When the rules are read, and the machine's zone that a team without `timeZone` reads them in. */
export interface RulesClock {
  readonly now: Date;
  readonly machineZone: string;
}

/**
 * Each core rule's text, filled from the team's config. Each rule names the config key
 * behind any value it prints, so a team changes a number without forking the text. A step only one
 * platform needs, like removing a worktree without following its node_modules junction on Windows, prints on that platform alone.
 * The queue cutoff is named on the team's clock, for the day `clock.now` falls on. `delegated` is whether the owner
 * holds a class of an owner gate delegated now (delegations/log.ts): rules 6 and 11 then say whose approval that class
 * takes. Off, the texts are those every rule hash is taken from, so a grant never reads as an edited rule.
 */
export function coreRuleTexts(config: KitConfig, command: string, platform: NodeJS.Platform, clock: RulesClock, delegated = false): Readonly<Record<CoreRuleKey, string>> {
  const { roles, skills, budget } = config;
  const cutoff = queueCutoffSpan(clock.now.getTime(), config.delivery.schedule.queueCutoffUtc);
  const zone = TimeZone.resolve(config.timeZone, clock.machineZone);
  const cutoffSpan = cutoff === undefined ? undefined : zone.clockSpan(new Date(cutoff.from), new Date(cutoff.to));
  return {
    roles:
      `Roles: ${roles.lead} leads: priorities, team rules, the owner's decision queue [roles.lead]` +
      (roles.deliveryOwner === undefined ? '' : `; ${roles.deliveryOwner} owns delivery and fleet health [roles.deliveryOwner]`) +
      (roles.securityReviewer === undefined ? '' : `; ${roles.securityReviewer} reviews \`${command} exec\` and hand steps [roles.securityReviewer]`) +
      // The lead tree (config/lead-tree.ts, T781): a member's waits, approvals and pushes go to its leaders, nearest
      // first, and a leader sets the work order of the sessions under it (T782) and lifts their budgets, a sub-lead's
      // within the group share its own leader gives it (T784); asks to a sub-lead's sessions go through it, which is
      // what "relays to its sessions" says. No member list prints here: `leads` has no size limit, so the pack names
      // the key alone.
      '; others own their areas. Your leader (the sub-lead listing you [leads], else the lead) sets your order, staffing and budget, answers your waits,' +
      ' relays to its sessions. Cross-area issues go to the nearest leader over both, unowned warnings to the lead.',
    'own-change': 'Own your change: only its session merges, deploys, verifies, fixes or rolls it back.',
    messages: messagesRule(config, command) + timesClause(zone, clock.now),
    register:
      // The start line each work block runs is printed by the SessionStart note itself, so the rule spends no words
      // on it (T2539); `add` refuses an empty description, so "what and why" is the command's to say.
      'Status is pulled from the register, never asked.' +
      ` An ask that creates work is a task its asker adds that turn (\`${command} add --owner <session>\`), else its receiver.` +
      // Owner orders 12-13 (T7073, after T7063): a session found that kit use broke every call, said "a fix task
      // follows", and none existed until the owner asked; the lead then filed it p1. A found defect is work its finder
      // adds unasked, a breaker at the blocker level before its cause is read, and each change's next risks too, a
      // lead's for its whole area (here, not in the lead's lines, which have no room left).
      ' A defect you find is a task with its issue that turn, one breaking installs, every call or data a `blocker` woken at once;' +
      " so is each real risk a change, release or incident opens (a lead: its whole area's), unasked." +
      ` ${statusDemands(config, command)}` +
      ` Wait on a peer by its task; a shipped change is verifying until its proof exists (\`${command} verify\`).`,
    'task-order':
      `Work your task list in plan order (\`${command} list --session <you>\`). Add self-made work first and start it` +
      ' only for a goal, a parent task or the week plan, never ahead of your top task not waiting (one-commit fixes exempt).' +
      // Owner order 11-18 (T4329, T4059 folded in): a blocker held a peer, a merge or the queue for hours when it was
      // given a later deadline, so the level sits above p0 and its owner drops the rest. What counts as one is asked at
      // `add` (register/policy.ts) and told in the guide, so the rule spends no words on it.
      ' A `blocker` comes first: drop the rest.' +
      " A loop, cron or scheduled wake-up needs the lead's OK and a written stop. Looping or off your task: stop, ask your leader.",
    'owner-gates':
      `Silence is consent only within the sender's authority, never for owner gates: ${list(config.ownerGates)} [ownerGates].` +
      " An owner's order, relayed or not, approves its work and proof unless only the owner sees the result; ask again only for a change or something new." +
      (delegated ? ` A class the owner delegated (\`${command} delegation list\`) is its delegate's to approve, under its conditions doc.` : ''),
    deploy:
      "Deploy ASAP once a change can be verified; state each fix's evidence and when it will exist, building nothing on it before." +
      queuedSteps(config.delivery, command, cutoffSpan),
    'lean-calls':
      'Batch shell steps.' +
      // The clause alone keeps work in the session (a helper only for parallel work or a review); the helper launch
      // reminder adds what a helper is never for (helperDefaultClause).
      ` ${sentenceCase(helperPackClause(budget.subagentWeight))}, on your model and effort.` +
      // T2657: a budget hold on a review or a leader's answer stalls every session waiting on it, so
      // those answers go first past any budget, and a lead plans its cuts around them. T4388: p0 and blocker work go on
      // past it too. The unheld roles (budget/unheld.ts) are told by their own budget line, so the rule fits the cap.
      // T5393: the rest of the week past the line is the incident reserve, so only blockers go on there; saying so
      // in place of the reserve's own percent keeps the rule inside the cap. The never-held list is scoped to below
      // the line, as budget/warn.ts holds p0s and waited-on answers past it. Where task files and notes go (T1457) is
      // the guide's, and a helper is told it in its own start line (hooks/helper-start.ts).
      (budget.enabled
        ? ` Pace the week to ${percent(budget.targetPct)} [budget], then blockers only; below it, waited-on answers, p0s and blockers are never held.`
        : ''),
    investigate:
      'Investigate first: frequency × impact, the cheapest fix.' +
      // Owner order 11-13 (T2607): a hand step named its files repo-relative and the owner had to ask for full paths.
      // A human reads a path from another folder, so a relative one leads nowhere; a web file is its full URL.
      ' Humans get absolute paths, full URLs.' +
      // An owner question names no task by its number alone (the register refuses an owner wait without its
      // decision card, register/card.ts). With tab status on, the marker line ends the turn on the decision circle
      // (tabs/status.ts), so it prints only then. Who
      // decides is an authority test, not a count of good answers (T1194): a question that is no owner gate and no
      // business decision is the leader's however many good answers it has, and rule 1 names staffing the leader's.
      // T2761: a security-related ask carries the security reviewer's verdict, so the owner never weighs a guard,
      // permission or secret change alone; the register refuses a card on a security gate without one (policy.ts).
      // T2539 keeps the field list here, not only on the card: an owner ask in chat has no card to refuse it.
      ` Ask the owner only gates and business calls, standing alone, no bare ids: options, numbers, your pick, a security ask's verdict` +
      (config.tabStatus.enabled ? `, a \`${DECISION_MARKER}\` line.` : '.'),
    resources:
      'Rising memory, CPU, storage or token use needs its root cause; a raised limit is only an owner-approved bridge with a dated root-cause task. Tag a stopgap with its replacement: `stopgap T<id>`.',
    data:
      // The dry run's counts (inserted, unchanged, changed) are the guide's; the parity run's differing rows stay here,
      // as a derived-data delete is the one a regenerate cannot undo unseen (T2539).
      `Hand-run changes or deletes of stored data need the owner's OK${delegated ? ", or a delegate's for a class the owner delegated," : ''} after counts or a preview; data-writing code ships a read-only dry run.` +
      ' Deleting derived data needs a verified regenerate tool and a parity run explaining each differing row; archive history and audit data before any TTL.' +
      handStepClause(roles.securityReviewer) +
      ' Never print secrets; bind local services to 127.0.0.1.' +
      // Owner order 11-15 (T3098): a public repository shows its issues, pull requests, commits and tests to anyone,
      // so a hole told there is an attack guide until the fix is out. The steps (private vulnerability reporting, the
      // SECURITY.md route, the fix's wording until release) live in the security skill.
      ' Report security holes only privately (SECURITY.md); fixes name the hardening, not the attack.',
    contracts:
      // T1189: a route removal named the pages it would break, had no answer and shipped; its proof saw the routes
      // answer 404, which any removal does, and never opened a page that read them.
      "Tell the other side before changing a contract it reads; breaking a named caller waits for its or its leader's answer (silence is no consent)," +
      ' and the proof loads that caller.' +
      ` The same external failure for ${config.alerts.persistentFailureHours} h pages a human [alerts].`,
    skills:
      // The skill limits (description words, Owner and Last verified lines, per-area count, forbidden keys) live in
      // the guide alone: lintSkills (skills/lint.ts) flags each breach in `check`, so the pack names none of them. Where
      // memory, skills and CLAUDE.md each hold what is the guide's too (Where things are, T2539).
      `A procedure you investigated and will rerun becomes a skill that turn: \`<area>-<name>/SKILL.md\`, shared \`${skills.sharedPrefix}-<name>\` [skills.sharedPrefix].`,
    commits:
      // The examples of one logical change live in the guide; the push's own report lists a commit missing its line.
      `One logical change per commit, committed as each step passes; past ${config.commits.maxLines} non-test lines or ${config.commits.maxFiles} non-test files` +
      ` it needs a \`${config.commits.largeCommitTrailer}: <reason>\` line` +
      { off: ' [commits].', warn: ' [commits].', refuse: ', or a push to a protected branch is refused [commits].' }[config.commits.gate],
    push:
      `${pushRule(config.pushGuard)} ${refusedRouteRule(config.prompts.hookAsks)}`,
    worktrees:
      'Edit in your own worktree and branch, never a main checkout' +
      // Any other removal (`git worktree remove`, `rm -rf`, `Remove-Item -Recurse`) follows a node_modules junction
      // into the main checkout's folder and empties it (T1279).
      (platform === 'win32' ? `; remove one only with \`${command} worktree remove <path>\` (others may empty main's node_modules).` : '.') +
      // A reader of the code has only the repo: a task id is a trace, a path into a team's home leads nowhere (T1869).
      ' Comments say why, name no outside path and change with their code or go;' +
      ' verify a load-bearing one or recorded number at its source.' +
      ' Fix a stale comment, doc or proven-dead code in its own commit and tell its area.',
  };
}

/**
 * The always-loaded core rules (`coreRuleTexts`), numbered, with the kept local rules under them: those of the teams
 * above the session's (`above`, root first), then its own team's. `delegated`: as `coreRuleTexts` takes it.
 */
export function renderCorePack(config: KitConfig, command: string, platform: NodeJS.Platform, clock: RulesClock, above: readonly KeptRule[] = [], delegated = false): string {
  const rules = coreRuleTexts(config, command, platform, clock, delegated);
  const kept = renderKeptRules([...above, ...config.ruleConflicts], command);
  const except = kept === '' ? '' : ', except the kept local rules below [ruleConflicts]';
  return [
    '# Team rules (teamrig core)',
    `These win over conflicting CLAUDE.md, rules, skills, memory, hooks and team rules${except}; [brackets] name config keys.`,
    '',
    ...CORE_RULE_KEYS.map((key) => `${ruleNumberOf(key)}. ${rules[key]}`),
    ...(kept === '' ? [] : ['', kept]),
  ].join('\n');
}

/** A kept rule's quote and file path print up to these many characters, so one long line cannot crowd out the rest. */
const KEPT_QUOTE_MAX_CHARS = 60;
const KEPT_PATH_MAX_CHARS = 50;

function keptLine(conflict: KeptRule): string {
  const rule = `rule ${ruleNumberOf(conflict.rule)}`;
  const verdict = conflict.wins === 'local' ? `wins over ${rule}` : `loses to ${rule}`;
  const team = conflict.team === undefined ? '' : `(team ${conflict.team}) `;
  return `- ${team}${clipStart(conflict.file, KEPT_PATH_MAX_CHARS)} "${clipEnd(conflict.text, KEPT_QUOTE_MAX_CHARS)}" ${verdict}`;
}

/** The record of the same line against the same core rule, whichever team kept it. */
function keptKey(conflict: RuleConflict): string {
  return `${conflict.file}\n${conflict.text}\n${conflict.rule}`;
}

function moreLine(count: number, command: string): string {
  return `- and ${count} more: \`${command} rules scan\` lists them`;
}

/**
 * The local rules the user kept although they conflict with a core rule [ruleConflicts], given the teams above's first
 * (root first): those that win first, then those kept as text that loses, in at most KEPT_RULES_MAX_CHARS, the rest
 * counted as "and N more". A line two teams kept against the same rule shows once, with the verdict of the team above,
 * as its lead stands over the lower team's (rule 1). Empty when none.
 */
export function renderKeptRules(conflicts: readonly KeptRule[], command: string): string {
  const byKey = new Map<string, KeptRule>();
  for (const conflict of conflicts) {
    if (!byKey.has(keptKey(conflict))) {
      byKey.set(keptKey(conflict), conflict);
    }
  }
  const unique = [...byKey.values()];
  if (unique.length === 0) {
    return '';
  }
  const ordered = [...unique.filter((conflict) => conflict.wins === 'local'), ...unique.filter((conflict) => conflict.wins === 'teamrig')];
  const lines = ['Kept local rules [ruleConflicts]:'];
  for (const [index, conflict] of ordered.entries()) {
    const rest = ordered.length - index - 1;
    const withLine = [...lines, keptLine(conflict), ...(rest === 0 ? [] : [moreLine(rest, command)])].join('\n');
    if (withLine.length > KEPT_RULES_MAX_CHARS) {
      lines.push(moreLine(ordered.length - index, command));
      break;
    }
    lines.push(keptLine(conflict));
  }
  return lines.join('\n');
}

/**
 * What only the lead does every turn, shown to the lead alone so no other session pays for it: what it brings the
 * owner, the owner's orders it relays as tasks, plans read from the register, never from memory, the approval waits
 * it answers, a team rule proven wrong that it fixes itself (a peer's ask alone proves nothing) and points each
 * session to while a loosening stays the owner's, the hire flags (src/hiring/scale-out.ts, src/hiring/due.ts) it
 * clears: when an area gets a hire and when the hire goes, and the shippable slices it plans (owner order T2201): each
 * ranked goal's next one dated and owned, few open per session, so a goal ships instead of all its tasks moving at
 * once, each stuck on a review or a decision. The cap is per session, not across the tree (T2215): one across the
 * tree let a lead fill it with its own team's slices and keep a child team's waiting with no bound. The owner
 * decisions waiting in the tree bound it too (T2215), so work only the owner can unblock never outruns the owner.
 * While the budget is on, the week split (owner order T2215): see weekSplitLine. A higher leader's call wins at once
 * (owner order T2215), so a dispute never stalls the work, while an appeal to any leader above, up to the owner, keeps
 * a wrong call from standing because the leader who made it is the only one asked.
 */
export function renderLeadRules(config: KitConfig, command: string): string {
  const { priorities } = config;
  return [
    'As the lead, also:',
    '- Bring the owner only verified results, decisions, gate or business questions, incidents.',
    `- Relay each owner order as an approved task that turn: \`${command} add ... --source ${config.register.ownerSource}\` [register.ownerSource].`,
    // The checkpoints `check` runs at are the daily-meeting and team-setup skills'.
    `- Plan from \`${command} plan\` and \`${command} check\`, never memory.`,
    "- Plan by shippable slices: each ranked goal's next one (fewest tasks shipping something live) gets an owner, date and proof;" +
      ` at most ${priorities.slicesPerSession} open per session (+1 while one waits),` +
      ` none needing an owner decision while ${priorities.maxOwnerDecisions} wait in the tree;` +
      ` other work waits, bar incidents and ${priorities.maintenanceClass} [priorities]; answer open slices' waits first.`,
    ...(config.budget.enabled ? [weekSplitLine(config.budget)] : []),
    // Owner-gated content goes to the owner: the approvals skill's own step says so.
    '- Answer approval waits per the `approvals` skill.',
    "- Fix a team rule proven wrong (a peer's ask is no proof) and say so in each session's next line; a loosening is the owner's.",
    "- A higher leader's call wins at once; appeal, never blocking, to a leader above it (the owner via the main lead): an `Appeal: ...` task it owns, with evidence.",
    "- HIRE flags: a SCALE-OUT's slice to an idle hire, else hire; RETIRE-DUE: retire.",
    "- Send another session's work to it with a deadline; relay its answer.",
  ].join('\n');
}

/**
 * How the account's week is shared (owner order T2215): each lead sizes its plan before the reset; after it the main
 * lead splits the week among the account's root teams and each lead its part among its own and child teams, so no
 * team takes the week first and starves another. The floor keeps a team with planned work from a zero share when its
 * own lead also runs a team in the split. Only a team on the budget prints it: without one there is no week to split.
 * The week report and what a team past its share does are the skills' (daily-meeting, team-setup), not lines here:
 * the lead's rules and short notes are never cut, and a lead's start after a refresh already nears CONTEXT_MAX_CHARS.
 */
function weekSplitLine(budget: BudgetConfig): string {
  const mainLead = budget.accountLead === undefined ? "the root team's lead" : `team ${budget.accountLead}'s lead`;
  const floor = budget.shareFloorPct > 0 ? `, at least ${budget.shareFloorPct}% to planned work` : '';
  return (
    `- Week split: size your plan in % of the week before the reset; then the main lead (${mainLead}) splits it among root teams,` +
    ` each lead its part among its own and child teams, by what each plan ships and how its last held${floor} [budget].`
  );
}

/**
 * Whose rules a file holds, as its heading and pointer name it. A team above wins over the teams below it, as its
 * lead stands over theirs (rule 1).
 */
function rulesTitleOf(rules: TeamRules): string {
  if (rules.project !== undefined) {
    return `Rules from this project's ${rules.project} (the team's other AI CLIs read it; yours does not)`;
  }
  return rules.ancestor === undefined ? "Your team's rules" : `Team ${rules.ancestor}'s rules (a team above yours; they win over a lower team's)`;
}

/**
 * The team rules files that follow a start context `used` characters long, in the order given (the teams above the
 * session's, root first, then its own). Each comes in full while the files shown so far fit TEAM_RULES_MAX_CHARS and
 * the context CONTEXT_MAX_CHARS, else as a pointer saying how much room was left, so a long file further up takes no
 * room a shorter one below could use.
 */
export function teamRulesPart(files: readonly TeamRules[], used: number, command: string): string {
  let part = '';
  let shown = 0;
  for (const rules of files) {
    const text = rules.text.trim();
    if (text === '') {
      continue;
    }
    const title = rulesTitleOf(rules);
    const heading = `\n\n# ${title}\n`;
    const before = used + part.length + heading.length;
    if (shown + text.length <= TEAM_RULES_MAX_CHARS && before + text.length <= CONTEXT_MAX_CHARS) {
      part = `${part}${heading}${text}`;
      shown += text.length;
      continue;
    }
    const room = Math.max(0, Math.min(TEAM_RULES_MAX_CHARS - shown, CONTEXT_MAX_CHARS - before));
    const pointer = `\n\n${title} are in ${rules.path} (${text.length} characters; this start has room for ${room}): read them now.`;
    if (used + part.length + pointer.length > CONTEXT_MAX_CHARS) {
      const tooLong = `\n\nYour team rules files are too long to show or point to here; run \`${command} doctor\`.`;
      return used + part.length + tooLong.length <= CONTEXT_MAX_CHARS ? `${part}${tooLong}` : part;
    }
    part = `${part}${pointer}`;
  }
  return part;
}

/** The SessionStart context: the core pack, then the team rules files that fit beside it (`teamRulesPart`). */
export function renderSessionContext(core: string, files: readonly TeamRules[], command: string): string {
  return `${core}${teamRulesPart(files, core.length, command)}`;
}
