import type { JsonRecord } from '../../core/guards.ts';

/** An answer, or why the settings as they are cannot give it: a problem the core words, never rewrites past. */
export type PermissionsAnswer<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

/** An allow rule a write leaves out because a deny of the person's overlaps it, with why a person reads. */
export interface LeftOutAllowRule {
  /** The rule as the host words it, such as `bash(teamrig list *)`. */
  readonly rule: string;
  /** Why the rule is left out, naming the person's deny. */
  readonly reason: string;
}

/** What one settings file says of the host's permission rules. */
export interface PermissionsReading {
  /** The allow rules, none when the file has no list; a problem when its list is not one a trim may rewrite. */
  readonly allow: PermissionsAnswer<readonly string[]>;
  /** The deny rules that are texts, none when the file has no deny list. */
  readonly deny: readonly string[];
  /** The setting that lets every tool call run without asking, worded for a person; undefined when none does. */
  readonly bypass: string | undefined;
}

/**
 * The file a person's own permission rules live in, and how its text reads as the record the port's other calls take.
 * The core reads, backs up and writes the file; the document only says where it is and how its text turns into that
 * record and back, so a host whose rules are not JSON settings still goes through the same readers.
 */
export interface PermissionsDocument {
  /** The person's own rules file under this home. */
  path(userHome: string): string;
  /** The name its backups are stored under, kept stable: earlier backups are found by it. */
  readonly backupName: string;
  /** The extension its backups carry, with the dot, so a backup opens as the file it copies. */
  readonly backupExtension: string;
  /** The text as the record, or a problem that never quotes the text: it can hold a credential. */
  parse(text: string): PermissionsAnswer<JsonRecord>;
  /** The record as the host writes the file; `parse` reads it back as the same record. */
  format(record: JsonRecord): string;
}

/** A change to the trusted routes, or none when the settings already read this way. */
export interface TrustedRoutesPlan {
  /** The settings to write; undefined when nothing changes. */
  readonly settings: JsonRecord | undefined;
  /** Route lines the change takes out. */
  readonly removed: readonly string[];
  /** Route lines the change puts in. */
  readonly added: readonly string[];
}

/**
 * The trusted routes a host's automatic approval reads as facts of the setup, kept in the same rules file as the
 * allow and deny lists. Only a host with such a setting has them.
 */
export interface HostTrustedRoutes {
  /** The setting's name, as a person would look it up in the host's settings. */
  readonly routesSetting: string;
  /** Puts the lines starting with `tag` in: where its lines were, else after the ones already there. */
  installRoutes(settings: JsonRecord, tag: string, lines: readonly string[]): PermissionsAnswer<TrustedRoutesPlan>;
  /** Takes the lines starting with `tag` out, and leaves every other line as it was. */
  uninstallRoutes(settings: JsonRecord, tag: string): PermissionsAnswer<TrustedRoutesPlan>;
}

/**
 * The setting that pins a program's name to the files it may be, on a host that matches a program run by its full path
 * by the file's name alone: there an allow rule for `teamrig` also approves any file named `teamrig` the model wrote and
 * ran by its path, until the name is pinned to the installed files.
 */
export interface HostProgramPins {
  /** The setting's name, as a person would look it up in the host's settings. */
  readonly pinsSetting: string;
  /** The files these settings pin the program to; none when it is not pinned. */
  read(settings: JsonRecord, program: string): readonly string[];
  /** The settings with the program pinned to exactly these files, every other setting as it was; a problem when the host would refuse one. */
  write(settings: JsonRecord, program: string, files: readonly string[]): PermissionsAnswer<JsonRecord>;
}

/** A folder whose files may turn the host's prompts off, and which of its file names those are. */
export interface HostBypassPlace {
  /** The folder, for the person whose home folder is `userHome`, in the project `project`. */
  folder(userHome: string, project: string): string;
  /** Whether a file of this name in the folder is one the host reads such settings from. */
  holds(name: string): boolean;
}

/**
 * The files apart from the rules file whose settings can turn the host's prompts off, read only to say so: on a host
 * whose rules file never holds that setting, as Codex CLI keeps it in its config.
 */
export interface HostBypassFiles {
  /** Each folder to look in, under the person's home and in the project. */
  readonly places: readonly HostBypassPlace[];
  /** The setting in this file's text that lets every tool call run without asking, worded for a person; undefined when none does. */
  read(text: string): string | undefined;
}

/**
 * How the host's allow rules read for `permissions trim` and its flag: which rules approve a whole tool or a program with
 * any arguments, as the host matches them, and how a rule is counted without its text, which can hold a credential.
 */
export interface HostAllowGrammar {
  /**
   * The class a rule is counted under: a tool the host ships, named, a family of tools such as `mcp`, `other` for any
   * other tool, or `unreadable` for a rule of no shape the host reads; never text taken from the rule beyond that.
   */
  toolClass(rule: string): string;
  /** Approves a whole tool, or a program with any arguments, as the host matches it; a rule of no known shape too. */
  wide(rule: string): boolean;
  /** The rule as a keep-list compares it: two spellings that approve the same calls read the same. */
  normal(rule: string): string;
  /** The normal forms of the wider rules that keep this normal rule when one of them is on a keep-list; none on a host that matches no prefix. */
  covering(normal: string): readonly string[];
}

/**
 * Where a session's deny rules are read from: one file, or a folder whose every file of a kind the host loads beside the
 * others. `pathOf` answers a file's path from its name in the folder, undefined for a name the host does not load.
 * `loads` says when the host loads it: `always`, or `trusted-project` for a project's own place the host loads only once
 * the person trusts that project, which teamrig cannot tell, so a deny rule there never counts as held, while a file
 * there the host cannot read is still named.
 */
export type HostRulesPlace = { readonly loads: 'always' | 'trusted-project' } & (
  | { readonly kind: 'file'; readonly path: string }
  | { readonly kind: 'folder'; readonly folder: string; pathOf(name: string): string | undefined }
);

/**
 * How `teamrig install` adds the missing secret deny lines to the person's own file (`HostDenyRules.addTo`), and how
 * `teamrig uninstall` takes out only the lines it recorded adding. Every other rule, setting and line of the file is
 * kept where it was, and a text the host could not read is never rewritten.
 */
export interface HostDenyEdit {
  /**
   * The file's text with each of `lines` it does not hold added after the person's own rules; `text` is undefined when
   * the file does not exist. The text unchanged when it holds them all; a problem, never quoting the text, when the
   * host could not read it.
   */
  add(text: string | undefined, lines: readonly string[]): PermissionsAnswer<string>;
  /** The file's text with exactly these lines taken out, the text unchanged when it holds none; a problem, never quoting the text, when the host could not read it. */
  remove(text: string, lines: readonly string[]): PermissionsAnswer<string>;
}

/**
 * The deny rules a session obeys, as doctor and `check` read them to find a missing secret deny line: every file they
 * come from, how one reads, and where a missing line goes: `teamrig install` adds it through `edit`, or the person by
 * `howToAdd` on a host without one.
 */
export interface HostDenyRules {
  /** The files and folders a session started in `project` reads deny rules from, in the order the core reads them. */
  places(userHome: string, project: string): readonly HostRulesPlace[];
  /**
   * Whether one file the host cannot read makes it drop the rules of every file, as a host that builds one policy from
   * them all and loads none when a file fails; false for a host that skips only that file.
   */
  readonly unreadableDropsAll: boolean;
  /** The deny rules a file's text holds, as `denyLines` words them; a problem, never quoting the text, when the host could not read it. */
  read(text: string): PermissionsAnswer<readonly string[]>;
  /** The person's own file a missing deny line goes into. */
  addTo(userHome: string): string;
  /** What the person does to add these lines to `file`, with the lines as they paste them, in one line of text. */
  howToAdd(file: string, lines: readonly string[]): string;
  /**
   * For a host where a later rule overrides an earlier deny (the last matching rule wins): the deny lines that still
   * hold, read from every placed file's text in load order. Doctor's missing-line check reads this result instead of
   * joining each file's `read` when the host provides it; hosts where a deny always beats an allow leave it out.
   */
  readonly effective?: (texts: readonly { readonly place: HostRulesPlace; readonly text: string }[]) => PermissionsAnswer<readonly string[]>;
  /**
   * The rules in one file's text that stop or ask before a shell line starting with `program`, in file order, none
   * when no rule reaches it; a problem, never quoting the text, when the host could not read it. Present on a host
   * whose such rules sit in any file `places` names, not only in its rules document, so the core reads every one of
   * them through it in place of `HostPermissions.blockRules` (T6903). Added in plugin API 2.x as optional.
   */
  readonly blockRules?: (text: string, program: string) => PermissionsAnswer<readonly HostBlockRule[]>;
  /**
   * How the lines in `addTo`'s file are added and taken out; absent on a host whose file teamrig cannot edit safely,
   * where install leaves the person `howToAdd`. Added in plugin API 2.x as optional.
   */
  readonly edit?: HostDenyEdit;
}

/**
 * A rule in the host's settings that stops, or asks before, a shell line starting with a program: what makes a
 * session's teamrig commands stall although teamrig's own lines and allow rules are in (T6902).
 */
export interface HostBlockRule {
  /** The setting it sits in, as a person looks it up in the host's settings. */
  readonly setting: string;
  /** The rule as the file holds it, so the person can find and remove it. */
  readonly rule: string;
  /** deny: the host refuses the call; ask: it prompts first; soft-deny: its automatic approval reads the rule as a reason to stop. */
  readonly effect: 'deny' | 'ask' | 'soft-deny';
}

/**
 * The host's permission rules: the allow and deny lists a settings file holds, the deny lines that keep a session off
 * the well-known credential homes, and, where the host has them, its trusted routes.
 * The core reads and writes the settings files; this port only reads their content and says how it changes.
 */
export interface HostPermissions {
  /** The person's own rules file the core reads and writes through this port. */
  readonly document: PermissionsDocument;
  /** The settings names, as a person would look them up in the host's settings. */
  readonly allowSetting: string;
  readonly denySetting: string;
  read(settings: JsonRecord): PermissionsReading;
  /** The deny lines that keep a session's tools off the credential homes of this platform and `userHome`. */
  denyLines(platform: NodeJS.Platform, userHome: string): readonly string[];
  /** Where a session's deny rules are, read for the deny lines it lacks. */
  readonly denyRules: HostDenyRules;
  /** The settings with this allow list in place of the one they hold, every other setting as it was. */
  writeAllow(settings: JsonRecord, allow: readonly string[]): PermissionsAnswer<JsonRecord>;
  /**
   * The rules among `allow` a write into these settings leaves out because a deny of the person's, earlier in load
   * order, overlaps them, with why each is left out; none on a host whose writer keeps every rule. `automode install`
   * and the doctor name each one with its reason. Optional, added in plugin API 2.x, so an adapter written before it
   * still loads.
   */
  readonly leftOutAllowRules?: (settings: JsonRecord, allow: readonly string[]) => readonly LeftOutAllowRule[];
  /**
   * The allow rules, in the host's wording, that approve a shell line starting with these words, whatever arguments
   * follow, in every shell tool the host has: how teamrig words the rules it syncs for its own commands.
   */
  prefixAllowRules(prefix: string): readonly string[];
  /**
   * How a trim reads the allow rules; undefined on a host whose own allow rules sit where teamrig never rewrites them,
   * where `permissions trim` and its flag have nothing to read.
   */
  readonly allowGrammar: HostAllowGrammar | undefined;
  /** The trusted routes; undefined on a host that has no such setting, where `automode install` syncs only the allow rules. */
  readonly routes: HostTrustedRoutes | undefined;
  /**
   * The program pins; undefined on a host whose allow rules match only the program word as typed, where a file of the
   * same name run by its path is never approved by them.
   */
  readonly programPins: HostProgramPins | undefined;
  /** The other files that can turn prompts off; undefined on a host whose rules file holds that setting (`read`'s `bypass`). */
  readonly bypassFiles: HostBypassFiles | undefined;
  /**
   * The rules in these settings that stop or ask before a shell line starting with `program` runs, in file order, none
   * when no rule reaches it: a rule on the program or one of its subcommands, one on every command of a shell tool, and
   * a prose rule the host's automatic approval reads that names the program. Doctor, `check` and the session start
   * name each with its setting (T6902). Added in plugin API 2.x as optional, so an adapter built before it still
   * loads; there the core says the host cannot tell.
   */
  readonly blockRules?: (settings: JsonRecord, program: string) => readonly HostBlockRule[];
}
