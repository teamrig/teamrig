import { posix, win32 } from 'node:path';
import {
  isRecord,
  isStringArray,
  type HostBlockRule,
  type HostBypassFiles,
  type HostDenyEdit,
  type HostDenyRules,
  type HostDeps,
  type HostPermissions,
  type HostProgramPins,
  type HostRulesPlace,
  type JsonRecord,
  type PermissionsAnswer,
  type PermissionsDocument,
  type PermissionsReading,
} from '../../../plugin-api/index.ts';
import { CODEX_CONFIG_FILE, CODEX_PROJECT_FOLDER, codexHomeOf, isCodexProfileFile } from './codex-home.ts';
import { rootString } from './config-toml.ts';
import { forbiddenPrefixRules, prefixRules, type PrefixRule } from './rules-deny.ts';

/**
 * Codex CLI's command approvals: Starlark `prefix_rule` lines in `*.rules` files under `<CODEX_HOME>/rules/`, every
 * file loaded beside the others (rust-v0.171.0 `core/src/exec_policy.rs` `policy_files`). teamrig keeps its own
 * `teamrig.rules` there and never edits the person's `default.rules`, which Codex's "always allow" answers write into.
 *
 * One parse error in any rules file makes Codex drop every user rule (`load_exec_policy_with_warning`), so teamrig
 * writes only lines `format` prints from one fixed grammar, and a `teamrig.rules` holding any other line is a problem
 * the core words, never a file it rewrites.
 *
 * A command run by its full path matches a rule by its file name alone (`execpolicy/src/policy.rs`
 * `match_host_executable_rules`), and an `allow` rule also runs the command outside Codex's sandbox
 * (`exec_policy.rs`), so `prefix_rule(["teamrig", "list"])` would approve a `teamrig.cmd` the model wrote in its
 * workspace. A `host_executable` line pins the name to the installed files: once a name has one, a path not on it
 * matches no rule and Codex prompts (security verdict T6174 C1).
 */

const ALLOW_KEY = 'allow';
const DENY_KEY = 'deny';
/** Codex's decision words: `allow` runs with no prompt, `forbidden` refuses the call, `prompt` asks the person first. */
const ALLOW_DECISION = 'allow';
const FORBIDDEN_DECISION = 'forbidden';
const PROMPT_DECISION = 'prompt';
const RULES_FOLDER = 'rules';
const RULES_FILE = 'teamrig.rules';
/** The person's own file for the secret deny lines: `teamrig install` adds the missing ones after the person's own. */
const DENY_RULES_FILE = 'deny.rules';
/** Codex loads every file of this extension in the rules folder. */
const RULES_EXTENSION = '.rules';
/** Starlark runs statements joined by this on one line, so a paste of several rules stays one line. */
const STATEMENT_SEPARATOR = '; ';
const WORD_SEPARATOR = ' ';
/** The record's pins: each program's name to the files it may be. */
const PINS_KEY = 'programs';
/** What Codex strips from a file name on Windows before it compares it with a rule's program (`executable_name.rs`). */
const WINDOWS_PROGRAM_SUFFIXES: readonly string[] = ['.exe', '.cmd', '.bat', '.com'];
/** A path Rust reads as absolute on Windows: a drive and its root, or a UNC or verbatim prefix. */
const WINDOWS_ABSOLUTE = /^(?:[A-Za-z]:[\\/]|\\\\)/;

const HEADER = '# Written by teamrig automode install; a line in any other form makes Codex drop every rules file.';

/** One pin line, as `format` prints it: the program's name, then its files, as JSON strings. */
const PIN_LINE = /^host_executable\(name = (".*"), paths = \[(.*)\]\)$/;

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

function pinLine(program: string, files: readonly string[]): string {
  return `host_executable(name = ${JSON.stringify(program)}, paths = [${files.map((file) => JSON.stringify(file)).join(', ')}])`;
}

/** The name Codex compares with a rule's program (`executable_lookup_key`): on Windows lowercased, less its suffix. */
function lookupKey(name: string, platform: NodeJS.Platform): string {
  if (platform !== 'win32') {
    return name;
  }
  const lower = name.toLowerCase();
  const suffix = WINDOWS_PROGRAM_SUFFIXES.find((ending) => lower.endsWith(ending));
  return suffix === undefined ? lower : lower.slice(0, -suffix.length);
}

/**
 * Why Codex would refuse to load this pin, which would drop every rules file: the name must be a bare program name,
 * and every file absolute and named as the program (`parser.rs` `host_executable`). Undefined when it loads.
 */
function pinProblem(program: string, files: readonly string[], platform: NodeJS.Platform): string | undefined {
  const path = platform === 'win32' ? win32 : posix;
  const separators = platform === 'win32' ? /[\\/:]/ : /\//;
  if (program === '' || program === '.' || program === '..' || separators.test(program)) {
    return `the pin's name ${JSON.stringify(program)} is not a bare program name`;
  }
  if (files.length === 0) {
    return `a pin of ${program} to no file would refuse every run of it by path`;
  }
  const absolute = (file: string): boolean => (platform === 'win32' ? WINDOWS_ABSOLUTE.test(file) : file.startsWith('/'));
  const wrong = files.filter((file) => !absolute(file) || lookupKey(path.basename(file), platform) !== lookupKey(program, platform));
  return wrong.length === 0 ? undefined : `${String(wrong.length)} of the files pinned to ${program} are not absolute paths named ${program}`;
}

type ParsedPin = { readonly program: string; readonly files: readonly string[] };

/** The pin a line holds, only when `format` would print it as this very line and Codex would load it. */
function parsePin(line: string, platform: NodeJS.Platform): ParsedPin | undefined {
  const match = PIN_LINE.exec(line);
  const name = match?.[1];
  const inner = match?.[2];
  if (name === undefined || inner === undefined) {
    return undefined;
  }
  const files = patternWords(inner);
  const program = patternWords(name)?.[0];
  if (files === undefined || program === undefined || pinLine(program, files) !== line) {
    return undefined;
  }
  return pinProblem(program, files, platform) === undefined ? { program, files } : undefined;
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

function parse(text: string, platform: NodeJS.Platform): PermissionsAnswer<JsonRecord> {
  const allow: string[] = [];
  const deny: string[] = [];
  const pins: Record<string, string[]> = {};
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) {
      continue;
    }
    // A line is never quoted in a problem: a hand edit can hold a credential.
    const pin = parsePin(line, platform);
    if (pin !== undefined) {
      if (Object.hasOwn(pins, pin.program)) {
        // Codex keeps the last pin of a name, so a second one would quietly widen or narrow the first.
        return { ok: false, problem: `line ${index + 1} pins a program an earlier line pins` };
      }
      pins[pin.program] = [...pin.files];
      continue;
    }
    const parsed = parseLine(line);
    if (parsed === undefined) {
      return { ok: false, problem: `line ${index + 1} is not a prefix_rule or host_executable line teamrig writes` };
    }
    (parsed.decision === ALLOW_DECISION ? allow : deny).push(parsed.rule);
  }
  return { ok: true, value: { ...(Object.keys(pins).length === 0 ? {} : { [PINS_KEY]: pins }), [ALLOW_KEY]: allow, [DENY_KEY]: deny } };
}

function listIn(record: JsonRecord, key: string): readonly string[] {
  const list = record[key];
  return Array.isArray(list) ? list.filter((rule): rule is string => typeof rule === 'string') : [];
}

function pinsIn(record: JsonRecord): JsonRecord {
  const pins = record[PINS_KEY];
  return isRecord(pins) ? pins : {};
}

function pinnedFiles(record: JsonRecord, program: string): readonly string[] {
  const files = pinsIn(record)[program];
  return isStringArray(files) ? files : [];
}

/** The pins first, so a reader sees which files the rules below may run before the rules. */
function format(record: JsonRecord): string {
  const pins = pinsIn(record);
  const lines = [
    HEADER,
    ...Object.keys(pins).map((program) => pinLine(program, pinnedFiles(record, program))),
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
    // Codex's bypass is `approval_policy` in config.toml, which this file never holds: `bypassFiles` reads it.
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
    parse: (text) => parse(text, platform),
    format,
  };
}

/** How a decision stops a command: `forbidden` refuses it, `prompt` asks first; undefined for one that lets it run. */
function blockEffect(decision: string): HostBlockRule['effect'] | undefined {
  if (decision === FORBIDDEN_DECISION) return 'deny';
  return decision === PROMPT_DECISION ? 'ask' : undefined;
}

/** Whether a rule's program word matches a command run as `program`, compared as Codex compares them (`lookupKey`). */
function namesProgram(word: string, program: string, platform: NodeJS.Platform): boolean {
  return lookupKey(word, platform) === lookupKey(program, platform);
}

/** The forbidden rules of teamrig's own rules file whose program is `program`, in its order. */
function recordBlockRules(platform: NodeJS.Platform): (settings: JsonRecord, program: string) => readonly HostBlockRule[] {
  return (settings, program) =>
    listIn(settings, DENY_KEY)
      .filter((rule) => namesProgram(wordsOf(rule)[0] ?? '', program, platform))
      .map((rule) => ({ setting: `prefix_rule decision "${FORBIDDEN_DECISION}"`, rule: ruleLine(rule, FORBIDDEN_DECISION), effect: 'deny' }));
}

/** A rule as a person finds it in a file: its pattern, a word's alternatives as a list, and its decision. */
function shownRule({ pattern, decision }: PrefixRule): string {
  const words = pattern.map((alternatives) => JSON.stringify(alternatives.length === 1 ? alternatives[0] : alternatives));
  return `prefix_rule(pattern = [${words.join(', ')}], decision = "${decision}")`;
}

/**
 * The rules of any `.rules` file's text, in any spelling Starlark allows, that refuse or prompt before a command run
 * as `program`: a `forbidden` or `prompt` rule whose first word, or one of its alternatives, is the program. Codex
 * loads such rules from every rules folder (`denyRules.places`), the person's `default.rules` among them, so
 * teamrig's own file alone would miss them (T6903).
 */
function placedBlockRules(platform: NodeJS.Platform): (text: string, program: string) => PermissionsAnswer<readonly HostBlockRule[]> {
  return (text, program) => {
    const rules = prefixRules(text);
    if (!rules.ok) {
      return rules;
    }
    return {
      ok: true,
      value: rules.value.flatMap((rule): HostBlockRule[] => {
        const effect = blockEffect(rule.decision);
        const first = rule.pattern[0] ?? [];
        return effect !== undefined && first.some((word) => namesProgram(word, program, platform))
          ? [{ setting: `prefix_rule decision "${rule.decision}"`, rule: shownRule(rule), effect }]
          : [];
      }),
    };
  };
}

/** Where Windows keeps machine-wide program data when `ProgramData` is unset, as Codex falls back to it. */
const WINDOWS_PROGRAM_DATA = 'C:\\ProgramData';
const PROGRAM_DATA_VAR = 'ProgramData';
/** Codex's system config folder: the folder of its system `config.toml` (rust-v0.171.0 codex-rs/config/src/loader). */
const UNIX_SYSTEM_FOLDER = '/etc/codex';
const WINDOWS_SYSTEM_SUBFOLDER = ['OpenAI', 'Codex'] as const;

/** The folder of Codex's system config layer on this platform, whose `rules` folder every session loads. */
function systemFolder(env: HostDeps['env'], platform: HostDeps['platform']): string {
  if (platform !== 'win32') return UNIX_SYSTEM_FOLDER;
  const programData = env[PROGRAM_DATA_VAR]?.trim();
  return win32.join(programData ? programData : WINDOWS_PROGRAM_DATA, ...WINDOWS_SYSTEM_SUBFOLDER);
}

/** The project folder and each folder above it, from the root down, as Codex walks a project's config layers. */
function foldersDown(project: string, path: typeof posix): readonly string[] {
  const folders: string[] = [];
  for (let folder = path.normalize(project); ; folder = path.dirname(folder)) {
    folders.unshift(folder);
    if (path.dirname(folder) === folder) return folders;
  }
}

/** The first line of a `deny.rules` teamrig creates, so the person knows whose lines are in it. */
const DENY_HEADER = '# Secret deny lines added by teamrig install; teamrig uninstall takes out only the lines it added.';

/**
 * The edit of the person's `deny.rules`: an added rule goes on its own line after the person's, in the one grammar
 * `format` prints; one taken out is a line of exactly that form, so a rule the person wrote another way stays. A file
 * Codex could not read is never rewritten, and an added text is read back before it is given, as one rule Codex cannot
 * parse would make it drop every rules file.
 */
const denyEdit: HostDenyEdit = {
  add: (text, lines) => {
    const held: PermissionsAnswer<readonly string[]> = text === undefined ? { ok: true, value: [] } : forbiddenPrefixRules(text);
    if (!held.ok) return held;
    const missing = lines.filter((line, at) => !held.value.includes(line) && lines.indexOf(line) === at);
    if (missing.length === 0 && text !== undefined) return { ok: true, value: text };
    const head = text === undefined ? `${DENY_HEADER}\n` : text === '' || text.endsWith('\n') ? text : `${text}\n`;
    const added = head + missing.map((rule) => `${ruleLine(rule, FORBIDDEN_DECISION)}\n`).join('');
    const readBack = forbiddenPrefixRules(added);
    if (!readBack.ok || missing.some((rule) => !readBack.value.includes(rule))) return { ok: false, problem: 'a deny line Codex CLI would not read back' };
    return { ok: true, value: added };
  },
  remove: (text, lines) => {
    const held = forbiddenPrefixRules(text);
    if (!held.ok) return held;
    const out = new Set(lines.map((rule) => ruleLine(rule, FORBIDDEN_DECISION)));
    // Each line keeps its own break, `\r\n` or `\n`, so the text left is the person's byte for byte.
    const all = text.split(/(?<=\n)/);
    const kept = all.filter((line) => !out.has(line.trim()));
    return { ok: true, value: kept.length === all.length ? text : kept.join('') };
  },
};

/**
 * Where Codex reads a session's deny rules: every `.rules` file in the `rules` folder of each config layer (rust-v0.171.0
 * core/src/exec_policy.rs `policy_files`), each read for its `forbidden` prefix rules in any spelling (rules-deny.ts):
 * the system layer's and Codex home's, always loaded, then each `.codex` folder from the project's root down to it,
 * loaded only in a project the person trusts (one equal to Codex home is that layer, so it is skipped). teamrig takes
 * every folder above the project, as it cannot tell where Codex's root marker puts the root. A missing line goes into
 * `deny.rules` in Codex home: `teamrig install` adds it there (`denyEdit`), else the person as rule lines joined into one line.
 */
function denyRules(env: HostDeps['env'], platform: HostDeps['platform']): HostDenyRules {
  const path = platform === 'win32' ? win32 : posix;
  const home = codexHomeOf(env, platform);
  const folder = (userHome: string): string => path.join(home(userHome), RULES_FOLDER);
  const sameFolder = (one: string, other: string): boolean =>
    platform === 'win32' ? path.normalize(one).toLowerCase() === path.normalize(other).toLowerCase() : path.normalize(one) === path.normalize(other);
  const rulesIn = (config: string, loads: HostRulesPlace['loads']): HostRulesPlace => {
    const rules = path.join(config, RULES_FOLDER);
    return { kind: 'folder', loads, folder: rules, pathOf: (name) => (name.endsWith(RULES_EXTENSION) ? path.join(rules, name) : undefined) };
  };
  return {
    places: (userHome, project) => {
      const codexHome = home(userHome);
      const projectLayers = foldersDown(project, path)
        .map((dir) => path.join(dir, CODEX_PROJECT_FOLDER))
        .filter((config) => !sameFolder(config, codexHome))
        .map((config) => rulesIn(config, 'trusted-project'));
      return [rulesIn(systemFolder(env, platform), 'always'), rulesIn(codexHome, 'always'), ...projectLayers];
    },
    // A parse error ends the load before the policy is built, and Codex then runs on an empty one (rust-v0.171.0
    // core/src/exec_policy.rs `load_exec_policy_with_warning`); a read error fails the load outright.
    unreadableDropsAll: true,
    read: forbiddenPrefixRules,
    blockRules: placedBlockRules(platform),
    addTo: (userHome) => path.join(folder(userHome), DENY_RULES_FILE),
    howToAdd: (file, lines) =>
      `add this line to ${file} yourself (Codex CLI loads every ${RULES_EXTENSION} file beside it, and one it cannot read makes it drop them all): ` +
      lines.map((rule) => ruleLine(rule, FORBIDDEN_DECISION)).join(STATEMENT_SEPARATOR),
    edit: denyEdit,
  };
}

/** The `host_executable` pins, refusing one Codex would not load on this platform. */
function programPins(platform: NodeJS.Platform): HostProgramPins {
  return {
    pinsSetting: 'host_executable paths',
    read: pinnedFiles,
    write: (settings, program, files) => {
      const problem = pinProblem(program, files, platform);
      return problem === undefined ? { ok: true, value: { ...settings, [PINS_KEY]: { ...pinsIn(settings), [program]: [...files] } } } : { ok: false, problem };
    },
  };
}

/**
 * The root keys of Codex's config that turn its prompts off: `approval_policy = "never"` runs every tool call without
 * asking (the hooks call it permission mode `bypassPermissions`, docs/design/codex-host-study.md); `sandbox_mode =
 * "danger-full-access"` beside it also runs them outside the sandbox. Full access alone still asks, so it is no bypass.
 * Codex 0.171 never reads a legacy `[profiles.<name>]` table's keys, so only root keys count.
 */
const APPROVAL_KEY = 'approval_policy';
const NEVER_ASK = 'never';
const SANDBOX_KEY = 'sandbox_mode';
const FULL_ACCESS = 'danger-full-access';

function configBypass(text: string): string | undefined {
  if (rootString(text, APPROVAL_KEY) !== NEVER_ASK) return undefined;
  const never = `${APPROVAL_KEY} is ${NEVER_ASK}`;
  return rootString(text, SANDBOX_KEY) === FULL_ACCESS ? `${never} and ${SANDBOX_KEY} is ${FULL_ACCESS}` : never;
}

/**
 * Codex's config files: `config.toml` and each `<name>.config.toml` profile in its own folder, and the project's
 * `.codex/config.toml`, which Codex loads in a project the person trusts.
 */
function bypassFiles(env: HostDeps['env'], platform: HostDeps['platform']): HostBypassFiles {
  const path = platform === 'win32' ? win32 : posix;
  const home = codexHomeOf(env, platform);
  return {
    places: [
      { folder: (userHome) => home(userHome), holds: (name) => name === CODEX_CONFIG_FILE || isCodexProfileFile(name) },
      { folder: (_userHome, project) => path.join(project, CODEX_PROJECT_FOLDER), holds: (name) => name === CODEX_CONFIG_FILE },
    ],
    read: configBypass,
  };
}

/** The permissions port of the Codex CLI adapter, over teamrig's own `rules/teamrig.rules` in Codex's home. */
export const codexPermissions = (env: HostDeps['env'], platform: HostDeps['platform']): HostPermissions => ({
  document: rulesDocument(env, platform),
  allowSetting: `prefix_rule decision "${ALLOW_DECISION}"`,
  denySetting: `prefix_rule decision "${FORBIDDEN_DECISION}"`,
  read,
  denyLines,
  denyRules: denyRules(env, platform),
  writeAllow,
  /** A prefix rule matches the command's words with any arguments after them, so one rule covers the prefix. */
  prefixAllowRules: (prefix) => [prefix],
  /**
   * The person's own approvals sit in `default.rules`, which teamrig never rewrites, and `teamrig.rules` holds only the
   * rules it synced itself, so a trim has nothing of theirs to read.
   */
  allowGrammar: undefined,
  /** Codex CLI has no setting of routes its automatic approval reads. */
  routes: undefined,
  programPins: programPins(platform),
  bypassFiles: bypassFiles(env, platform),
  /** The core reads every rules file through `denyRules.blockRules`; this reads teamrig's own file, as the port asks. */
  blockRules: recordBlockRules(platform),
});
