import { posix, win32 } from 'node:path';
import { isStringArray, type HostDeps, type HostPermissions, type JsonRecord, type PermissionsAnswer, type PermissionsDocument, type PermissionsReading } from '../../../plugin-api/index.ts';
import { codexHomeOf } from './codex-home.ts';

/**
 * Codex CLI's command approvals: Starlark `prefix_rule` lines in `*.rules` files under `<CODEX_HOME>/rules/`, every
 * file loaded beside the others (rust-v0.171.0 `core/src/exec_policy.rs` `policy_files`). teamrig keeps its own
 * `teamrig.rules` there and never edits the person's `default.rules`, which Codex's "always allow" answers write into.
 *
 * One parse error in any rules file makes Codex drop every user rule (`load_exec_policy_with_warning`), so teamrig
 * writes only lines `format` prints from one fixed grammar, and a `teamrig.rules` holding any other line is a problem
 * the core words, never a file it rewrites.
 */

const ALLOW_KEY = 'allow';
const DENY_KEY = 'deny';
/** Codex's decision words: `allow` runs with no prompt, `forbidden` refuses the call. */
const ALLOW_DECISION = 'allow';
const FORBIDDEN_DECISION = 'forbidden';
const RULES_FOLDER = 'rules';
const RULES_FILE = 'teamrig.rules';
const WORD_SEPARATOR = ' ';

const HEADER = '# Written by teamrig automode install; a line in any other form makes Codex drop every rules file.';

/** One rule line, as `format` prints it: the pattern's words as JSON strings, then the decision. */
const RULE_LINE = /^prefix_rule\(pattern = \[(.*)\], decision = "(allow|forbidden)"\)$/;

/** A rule's text in the record is its command words joined by one space, so `teamrig list` is the rule of that prefix. */
function wordsOf(rule: string): readonly string[] {
  return rule.split(WORD_SEPARATOR);
}

function ruleLine(rule: string, decision: string): string {
  const pattern = wordsOf(rule).map((word) => JSON.stringify(word)).join(', ');
  return `prefix_rule(pattern = [${pattern}], decision = "${decision}")`;
}

/** The pattern's words, when the text between the brackets is a list of JSON strings. */
function patternWords(inner: string): readonly string[] | undefined {
  try {
    const words: unknown = JSON.parse(`[${inner}]`);
    return isStringArray(words) && words.length > 0 ? words : undefined;
  } catch {
    return undefined;
  }
}

type ParsedLine = { readonly decision: string; readonly rule: string };

/** The rule a line holds, only when `format` would print that rule as this very line. */
function parseLine(line: string): ParsedLine | undefined {
  const match = RULE_LINE.exec(line);
  const inner = match?.[1];
  const decision = match?.[2];
  if (inner === undefined || decision === undefined) {
    return undefined;
  }
  const words = patternWords(inner);
  if (words === undefined) {
    return undefined;
  }
  const rule = words.join(WORD_SEPARATOR);
  return ruleLine(rule, decision) === line ? { decision, rule } : undefined;
}

function parse(text: string): PermissionsAnswer<JsonRecord> {
  const allow: string[] = [];
  const deny: string[] = [];
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    const parsed = parseLine(line);
    if (parsed === undefined) {
      // The line is never quoted: a hand edit can hold a credential.
      return { ok: false, problem: `line ${index + 1} is not a prefix_rule line teamrig writes` };
    }
    (parsed.decision === ALLOW_DECISION ? allow : deny).push(parsed.rule);
  }
  return { ok: true, value: { [ALLOW_KEY]: allow, [DENY_KEY]: deny } };
}

function listIn(record: JsonRecord, key: string): readonly string[] {
  const list = record[key];
  return Array.isArray(list) ? list.filter((rule): rule is string => typeof rule === 'string') : [];
}

function format(record: JsonRecord): string {
  const lines = [
    HEADER,
    ...listIn(record, ALLOW_KEY).map((rule) => ruleLine(rule, ALLOW_DECISION)),
    ...listIn(record, DENY_KEY).map((rule) => ruleLine(rule, FORBIDDEN_DECISION)),
  ];
  return `${lines.join('\n')}\n`;
}

function read(settings: JsonRecord): PermissionsReading {
  const allow = settings[ALLOW_KEY] ?? [];
  return {
    allow: isStringArray(allow) ? { ok: true, value: allow } : { ok: false, problem: `${ALLOW_KEY} is not a list of texts` },
    deny: listIn(settings, DENY_KEY),
    // Codex's bypass is `approval_policy` and `sandbox_mode` in config.toml, which this file never holds (T6163).
    bypass: undefined,
  };
}

function writeAllow(settings: JsonRecord, allow: readonly string[]): PermissionsAnswer<JsonRecord> {
  return { ok: true, value: { ...settings, [ALLOW_KEY]: [...allow] } };
}

/**
 * Command prefixes whose output is a credential. A prefix rule refuses the words with any arguments after them, so a
 * bare `env` has no line here: its rule would refuse `env NAME=value command` too. A read of a credential file by the
 * model's own file tool has no Codex rule at all.
 */
const SHARED_DENY_LINES: readonly string[] = ['printenv', 'kubectl get secret', 'kubectl get secrets', 'cat .env', 'cat secrets.yaml'];
/** Codex parses a PowerShell script into its commands before the rules match (`exec_policy.rs`), so these hold there. */
const WINDOWS_DENY_LINES: readonly string[] = ['Get-ChildItem env:', 'Get-Content .env', 'Get-Content secrets.yaml', 'type .env', 'type secrets.yaml'];

function denyLines(platform: NodeJS.Platform): readonly string[] {
  return platform === 'win32' ? [...SHARED_DENY_LINES, ...WINDOWS_DENY_LINES] : SHARED_DENY_LINES;
}

/** Where teamrig's rules file sits: `teamrig.rules` in the `rules` folder of Codex's own home. */
function rulesDocument(env: HostDeps['env'], platform: HostDeps['platform']): PermissionsDocument {
  const path = platform === 'win32' ? win32 : posix;
  const home = codexHomeOf(env, platform);
  return {
    path: (userHome) => path.join(home(userHome), RULES_FOLDER, RULES_FILE),
    backupName: 'codex-rules',
    backupExtension: '.rules',
    parse,
    format,
  };
}

/** The permissions port of the Codex CLI adapter, over teamrig's own `rules/teamrig.rules` in Codex's home. */
export const codexPermissions = (env: HostDeps['env'], platform: HostDeps['platform']): HostPermissions => ({
  document: rulesDocument(env, platform),
  allowSetting: `prefix_rule decision "${ALLOW_DECISION}"`,
  denySetting: `prefix_rule decision "${FORBIDDEN_DECISION}"`,
  read,
  denyLines,
  writeAllow,
  /** A prefix rule matches the command's words with any arguments after them, so one rule covers the prefix. */
  prefixAllowRules: (prefix) => [prefix],
  /** Codex CLI has no setting of routes its automatic approval reads. */
  routes: undefined,
});
