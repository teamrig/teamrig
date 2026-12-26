/**
 * The team rules files a session is shown in full, its own and those of the teams above it, share this size; one that
 * does not fit gets a pointer. Down from 2,750 as rules moved into the core pack (CORE_PACK_MAX_CHARS), 2,254 the last
 * (rule 4's found-defect and risk clause, T7073).
 */
export const TEAM_RULES_MAX_CHARS = 2_041;
/** Claude Code caps a SessionStart hook's `additionalContext` at this size. */
export const CONTEXT_MAX_CHARS = 10_000;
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
