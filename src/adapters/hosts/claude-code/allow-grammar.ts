import type { HostAllowGrammar } from '../../../plugin-api/index.ts';

/**
 * Claude Code's allow rules (`Tool` or `Tool(body)`) as a trim reads them. A bare tool name approves every call of the
 * tool, and a `*` in the body approves a program with any arguments, so both are wide; so is a rule of no known shape.
 */

/** `Tool` or `Tool(body)`; the body may hold anything, parentheses too. */
const RULE_SHAPE = /^([A-Za-z][\w-]*)(?:\((.*)\))?$/s;

/** The tools a class names; any other tool's rules count as `other`, so a class never carries a rule's own text. */
const NAMED_TOOLS: ReadonlySet<string> = new Set([
  'Agent',
  'Bash',
  'Edit',
  'Glob',
  'Grep',
  'Monitor',
  'MultiEdit',
  'NotebookEdit',
  'PowerShell',
  'Read',
  'Skill',
  'Task',
  'WebFetch',
  'WebSearch',
  'Workflow',
  'Write',
]);

/** The prefix of an MCP tool's name; its rules count as one `mcp` class. */
const MCP_PREFIX = 'mcp__';

/** The tools whose rule body is a command line. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['Bash', 'PowerShell']);

/**
 * A leading assignment that only stops Git for Windows' shell from rewriting path-like arguments, so a shell rule with
 * it approves what the same rule without it does (security's keep-list shape, T1037).
 */
const PATH_CONVERSION_OFF = 'MSYS_NO_PATHCONV=1 ';

interface ParsedRule {
  readonly tool: string;
  /** Undefined for a bare tool name. */
  readonly body: string | undefined;
}

function parseRule(rule: string): ParsedRule | undefined {
  const match = RULE_SHAPE.exec(rule);
  const tool = match?.[1];
  return tool === undefined ? undefined : { tool, body: match?.[2] };
}

function toolClass(rule: string): string {
  const parsed = parseRule(rule);
  if (parsed === undefined) {
    return 'unreadable';
  }
  return parsed.tool.startsWith(MCP_PREFIX) ? 'mcp' : NAMED_TOOLS.has(parsed.tool) ? parsed.tool : 'other';
}

function wide(rule: string): boolean {
  const parsed = parseRule(rule);
  return parsed?.body === undefined || parsed.body.includes('*');
}

/** A trailing `:*` reads as ` *`, the same prefix match, and a shell rule's one leading `MSYS_NO_PATHCONV=1 ` as absent. */
function normal(rule: string): string {
  const parsed = parseRule(rule);
  if (parsed?.body === undefined) {
    return rule;
  }
  const command = SHELL_TOOLS.has(parsed.tool) && parsed.body.startsWith(PATH_CONVERSION_OFF) ? parsed.body.slice(PATH_CONVERSION_OFF.length) : parsed.body;
  return `${parsed.tool}(${command.endsWith(':*') ? `${command.slice(0, -2)} *` : command})`;
}

/** A kept `Tool(x *)` keeps `Tool(x)` too: the prefix rule approves the bare command. */
function covering(rule: string): readonly string[] {
  const parsed = parseRule(rule);
  return parsed?.body === undefined || parsed.body.includes('*') ? [] : [`${parsed.tool}(${parsed.body} *)`];
}

export const claudeAllowGrammar: HostAllowGrammar = { toolClass, wide, normal, covering };
