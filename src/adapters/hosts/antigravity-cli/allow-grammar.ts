import type { HostAllowGrammar } from '../../../plugin-api/index.ts';

/**
 * Antigravity CLI's allow rules (`tool(target)`, such as `command(git status)` or `read_file(<pattern>)`) as a trim
 * reads them. `agy 1.5.14` matched no trailing `*` but `command(*)`, which approves every command, so that rule and a
 * rule of no known shape are wide; every other rule approves its one target.
 */

/** `tool(target)`; the target may hold anything, parentheses too. */
const RULE_SHAPE = /^([a-z][\w-]*)\((.*)\)$/s;

/** The tools a class names; any other tool's rules count as `other`, so a class never carries a rule's own text. */
const NAMED_TOOLS: ReadonlySet<string> = new Set(['command', 'read_file']);

/** The one rule `agy 1.5.14` read as a wildcard: every command. */
const EVERY_COMMAND = 'command(*)';

interface ParsedRule {
  readonly tool: string;
  readonly target: string;
}

function parseRule(rule: string): ParsedRule | undefined {
  const match = RULE_SHAPE.exec(rule);
  const tool = match?.[1];
  const target = match?.[2];
  return tool === undefined || target === undefined ? undefined : { tool, target };
}

function toolClass(rule: string): string {
  const parsed = parseRule(rule);
  if (parsed === undefined) {
    return 'unreadable';
  }
  return NAMED_TOOLS.has(parsed.tool) ? parsed.tool : 'other';
}

function wide(rule: string): boolean {
  return parseRule(rule) === undefined || rule === EVERY_COMMAND;
}

/** A rule's target is matched as written, so each rule reads as itself. */
function normal(rule: string): string {
  return rule;
}

/** No prefix rule exists to cover an exact one. */
function covering(): readonly string[] {
  return [];
}

export const antigravityAllowGrammar: HostAllowGrammar = { toolClass, wide, normal, covering };
