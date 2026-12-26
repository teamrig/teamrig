import type { LineRuns, ProgramRun } from '../package-guard/programs.ts';
import { subcommandOf } from '../package-guard/runners.ts';
import { isKnownWord, type ShellDialect, type ShellWord } from '../push-guard/tokenizer.ts';
import { onlyListings } from './credential-reads.ts';
import { GIT_VALUED } from './files.ts';
import type { SecretFinding } from './findings.ts';

/**
 * Hardening (T6681): a session that adds, replaces or deletes an entry of the host's credential store changes a key
 * another tool or session relies on, whatever the entry's name: a name built when the line runs (`cmdkey /delete:$N`)
 * reads as no teamrig credential, so the guard refuses every store write by its command or API, never by the name.
 */

/** A way a line writes the store, and how the refusal names it. */
interface StoreWrite {
  readonly label: string;
  readonly pattern: RegExp;
  /** An API only code calls into: a line that only lists or searches files runs no code, so it writes no store. */
  readonly api?: true;
}

/**
 * The commands that add, replace or delete a credential in the host's store, matched over a run's line (`<program>
 * <args>`, as credential-reads.ts reads them). Each lookahead starts at the line's start, so a match costs time in
 * proportion to the line. Every `cmdkey` but a `/list` writes (`/add`, `/generic`, `/delete`, or a switch only known
 * when it runs). teamrig's own helper keeps nothing on `store` and `erase`, so `teamrig git-credential store` is no write.
 */
const WRITE_COMMANDS: readonly StoreWrite[] = [
  { label: 'git credential approve/reject', pattern: /^git(?=\s)(?=[\s\S]*\scredential\s+(?:approve|reject)(?:\s|$))/i },
  { label: 'git credential-<helper> store/erase', pattern: /^git(?=\s)(?=[\s\S]*\scredential-[\w-]+\s+(?:store|erase)(?:\s|$))/i },
  { label: 'git-credential-<helper> store/erase', pattern: /^git-credential-[\w-]+(?=\s)(?=[\s\S]*\s(?:store|erase)(?:\s|$))/i },
  { label: 'gh auth login/logout', pattern: /^gh(?=\s)(?=[\s\S]*\sauth\s+(?:login|logout)(?:\s|$))/i },
  { label: 'security add-/delete-*-password', pattern: /^security(?=\s)(?=[\s\S]*\s(?:(?:add|delete)-(?:generic|internet)-password|delete-keychain)(?:\s|$))/i },
  { label: 'secret-tool store/clear', pattern: /^secret-tool(?=\s)(?=[\s\S]*\s(?:store|clear)(?:\s|$))/i },
  { label: 'cmdkey /add, /generic or /delete', pattern: /^cmdkey(?=\s)(?![\s\S]*\s[/-]list(?::\S*)?(?:\s|$))/i },
  { label: 'vaultcmd /addcreds or /deletecreds', pattern: /^vaultcmd(?=\s)(?=[\s\S]*\s[/-](?:addcreds|deletecreds)(?::\S*)?(?:\s|$))/i },
  { label: 'keyring set/del', pattern: /^keyring(?=\s)(?=[\s\S]*\s(?:set|del)(?:\s|$))/i },
  { label: 'Set-Secret/Remove-Secret', pattern: /^(?:set|remove)-secret(?:\s|$)/i },
];

/** The store APIs that add, replace or delete a credential, wherever the line names them (inline code, `Add-Type`). */
const WRITE_APIS: readonly StoreWrite[] = [
  { label: 'CredWrite/CredDelete', pattern: /\bCred(?:Write|Delete)[AW]?\b/i, api: true },
  { label: 'New-/Remove-StoredCredential', pattern: /\b(?:New|Remove)-StoredCredential\b/i, api: true },
  { label: 'keyring.set_password/delete_password', pattern: /\bkeyring\.(?:set|delete)_password\b/i, api: true },
];

/** The store commands as a script's text writes them, wherever they stand (`execSync('cmdkey /delete:' + name)`). */
const SCRIPT_WRITE_COMMANDS: readonly StoreWrite[] = [
  { label: 'git credential approve/reject', pattern: /\bgit\s+credential\s+(?:approve|reject)\b/i },
  { label: 'git credential-<helper> store/erase', pattern: /\bgit[\s-]credential-[\w-]+\s+(?:store|erase)\b/i },
  { label: 'gh auth login/logout', pattern: /\bgh\s+auth\s+(?:login|logout)\b/i },
  { label: 'security add-/delete-*-password', pattern: /\b(?:(?:add|delete)-(?:generic|internet)-password|delete-keychain)\b/i },
  { label: 'secret-tool store/clear', pattern: /\bsecret-tool\s+(?:store|clear)\b/i },
  { label: 'cmdkey /add, /generic or /delete', pattern: /\bcmdkey(?:\.exe)?\s+[/-](?:add|generic|delete|pass)\b/i },
  { label: 'vaultcmd /addcreds or /deletecreds', pattern: /\bvaultcmd(?:\.exe)?\s+[/-](?:addcreds|deletecreds)\b/i },
  { label: 'keyring set/del', pattern: /\bkeyring\s+(?:set|del)\b/i },
  { label: 'Set-Secret/Remove-Secret', pattern: /\b(?:Set|Remove)-Secret\b/i },
];

/** The store programs whose every run with a word only known when it runs may write: the word may be `/delete:x`. */
const STORE_PROGRAMS = /^(?:vaultcmd|security|secret-tool|keyring|git-credential-[\w-]+)$/i;

/** How a refusal names the word that decides, after the words before it. */
const UNKNOWN_WORD = '<a word only known when it runs>';

/** True for a word only known when the line runs: one the shell expands, or the `{}` of `find -exec` and `xargs -I{}`. */
function isUnknown(word: ShellWord, dialect: ShellDialect): boolean {
  return !isKnownWord(word, dialect) || word.text.includes('{}');
}

/**
 * The store write `xargs` may make of a git or gh run by the words it adds: they are the subcommand when the line names
 * none, and may be the write's own word after the subcommand `lead` picks. After any other subcommand they are neither.
 */
function addedWrite(run: ProgramRun, name: string, lead: RegExp): string | undefined {
  const [subcommand] = subcommandOf(run.args, GIT_VALUED).options.rest;
  if (subcommand === undefined || isUnknown(subcommand, run.dialect)) {
    return `${name} ${UNKNOWN_WORD}`;
  }
  return lead.test(subcommand.text) ? `${name} ${subcommand.text} ${UNKNOWN_WORD}` : undefined;
}

/**
 * The store write a run may make by a word only known when it runs, one `xargs` adds included: any such word to a store
 * program, or the word after `git credential`, `git credential-<helper>` or `gh auth`, which may be a write's
 * subcommand. A `cmdkey` run with a word is a write by its pattern already, unless it lists.
 */
function dynamicWrite(run: ProgramRun): string | undefined {
  const name = run.name.toLowerCase();
  if (STORE_PROGRAMS.test(name)) {
    return run.stdinArgs || run.args.some((arg) => isUnknown(arg, run.dialect)) ? `${name} ${UNKNOWN_WORD}` : undefined;
  }
  if (name === 'cmdkey') {
    return run.stdinArgs && run.args.length === 0 ? `${name} ${UNKNOWN_WORD}` : undefined;
  }
  const lead = name === 'git' ? /^credential(?:-[\w-]+)?$/i : name === 'gh' ? /^auth$/i : undefined;
  if (lead === undefined) {
    return undefined;
  }
  const added = run.stdinArgs ? addedWrite(run, name, lead) : undefined;
  if (added !== undefined) {
    return added;
  }
  const at = run.args.findIndex((arg) => !isUnknown(arg, run.dialect) && lead.test(arg.text));
  const next = at < 0 ? undefined : run.args[at + 1];
  return next !== undefined && isUnknown(next, run.dialect) ? `${name} ${run.args[at]?.text ?? ''} ${UNKNOWN_WORD}` : undefined;
}

/**
 * The writes a shell line makes to the host's credential store: each run whose command adds, replaces or deletes an
 * entry, or may by a word only known when it runs, then each write API the line's text names. A write API stands aside
 * on a line that only lists or searches files, which loads no code to call it.
 */
export function credentialWriteFindings(command: string, runs: LineRuns): SecretFinding[] {
  const lines = runs.programs.map((run) => [run.name, ...run.args.map((arg) => arg.text)].join(' '));
  const byRun = WRITE_COMMANDS.filter(({ pattern }) => lines.some((line) => pattern.test(line))).map(({ label }) => label);
  const dynamic = runs.programs.flatMap((run) => dynamicWrite(run) ?? []);
  const named = WRITE_APIS.filter(({ pattern }) => pattern.test(command));
  const byText = named.length > 0 && onlyListings(runs) ? [] : named.map(({ label }) => label);
  return [...new Set([...byRun, ...dynamic, ...byText])].map((via): SecretFinding => ({ kind: 'store-write', via }));
}

/** The writes a script's text makes to the host's store: a store command written as one string, or a write API. */
export function scriptCredentialWriteFindings(text: string, script: string): SecretFinding[] {
  return [...SCRIPT_WRITE_COMMANDS, ...WRITE_APIS]
    .filter(({ pattern }) => pattern.test(text))
    .map(({ label }): SecretFinding => ({ kind: 'store-write', via: `${label} in ${script}` }));
}
