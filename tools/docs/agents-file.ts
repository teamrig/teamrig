/**
 * AGENTS.md, drawn from CLAUDE.md. Some AI CLIs read only AGENTS.md as a repo's standing instructions, and only one
 * loads `.claude/skills` by name, so a contributor on any of them gets the same rules from one source: the copy adds a
 * note saying where it comes from, and links each project skill to its SKILL.md so a CLI with no skills can open it.
 */

export const RULES_FILE = 'CLAUDE.md';
export const AGENTS_FILE = 'AGENTS.md';

export const AGENTS_NOTE =
  '<!-- Drawn from CLAUDE.md by `npm run docs:agents`: edit CLAUDE.md, never this file. -->\n\n' +
  '> For an AI CLI that reads AGENTS.md: these are the same rules every contributor works by. A project skill named\n' +
  '> below is a file: open its SKILL.md and follow its steps before that job.\n';

/** A skills table row that names its skill in backticks only: `| \`dev-x\` | ... |`. */
const BARE_SKILL_ROW = /^\| `([a-z0-9-]+)` \|/gm;

/** The AGENTS.md text for this CLAUDE.md text: the note under its title, and each bare skill row linked to its file. */
export function renderAgentsFile(rules: string): string {
  const text = rules.replaceAll('\r\n', '\n');
  const linked = text.replace(BARE_SKILL_ROW, (_row, name: string) => `| [\`${name}\`](.claude/skills/${name}/SKILL.md) |`);
  const titleEnd = linked.indexOf('\n');
  if (!linked.startsWith('# ') || titleEnd < 0) throw new Error(`${RULES_FILE} must start with a "# " title line`);
  return `${linked.slice(0, titleEnd + 1)}\n${AGENTS_NOTE}${linked.slice(titleEnd + 1)}`;
}
