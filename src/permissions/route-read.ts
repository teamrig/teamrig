import type { ParsedArgs } from '../cli/args.ts';

/**
 * The read route (T5070, security verdict T5072 C3, C4): the CLI commands whose table effect is `read` that a session
 * may run with no prompt and no classifier. A closed inventory, not every read row: a spec fails while a `read` row of
 * the CLI table is in neither {@link READ_ROUTE_COMMANDS} nor {@link READ_ROUTE_EXCLUDED}, or a listed command is no
 * longer `read`, so a new read command waits for a choice, and a change to either list goes to the security reviewer.
 */

/** How many words that are no flag a read command takes: none, exactly one, at most one, or any number. */
export type ReadPositionals = 'none' | 'one' | 'optional' | 'any';

/** The read commands that are a route, each with the positionals it takes. Each matches only its table flags. */
export const READ_ROUTE_COMMANDS: ReadonlyMap<string, ReadPositionals> = new Map<string, ReadPositionals>([
  ['list', 'none'],
  ['show', 'any'],
  ['check', 'none'],
  ['plan', 'none'],
  ['trim', 'none'],
  ['verify', 'none'],
  ['stats', 'none'],
  ['report done', 'none'],
  ['goal list', 'none'],
  ['goal show', 'one'],
  ['inbox status', 'none'],
  ['exec status', 'optional'],
  ['team tree', 'none'],
  ['rules', 'none'],
  ['rules scan', 'none'],
  ['skills scorecard', 'none'],
  ['meeting list', 'none'],
  ['decisions', 'none'],
  ['restore', 'none'],
  ['who', 'optional'],
  ['read', 'any'],
  ['sessions', 'none'],
  ['roles list', 'none'],
  ['doctor', 'none'],
  ['issue similar', 'one'],
  ['budget', 'optional'],
  ['schedule', 'none'],
  ['burst', 'none'],
  ['setup scan', 'none'],
  ['config get', 'optional'],
  ['config validate', 'none'],
  ['commits check', 'none'],
  ['changes', 'none'],
  ['secrets staged', 'none'],
  ['secrets pushed', 'one'],
  ['pipeline', 'none'],
  ['stable-periods', 'none'],
  ['deploy-status', 'none'],
  ['steps', 'none'],
  // Security T6251: reads only the team's local replies file. C1: it leaves the route if it ever reads the tracker or a
  // key itself; C2: thread titles and authors stay plainLine and the title JSON-quoted (replyRowText, its spec holds both).
  ['replies', 'none'],
  // Security T6901: reads only the team's local files (config, meeting file, register and its archive) and writes nothing.
  // C1: it leaves the route if it ever calls the tracker, reads a key, or opens a path the caller names.
  ['overview', 'none'],
  // T2879: rule 6 sends every session to it while a class is delegated. It reads only the team's delegations log and
  // prints each text from it through printable (security T6860 F4).
  ['delegation list', 'none'],
]);

/** The read commands that are no route, each with why: a person's prompt or the classifier still judges them. */
export const READ_ROUTE_EXCLUDED: ReadonlyMap<string, string> = new Map([
  ['secrets message', 'it reads a file the caller names and prints from it (C4); its git hook runs it with no tool call'],
  ['secrets file', 'it reads a file the caller names and prints line numbers and kinds from it (C4); a prompt judges each path'],
  ['key list', 'it reads the credential store, which holds the keys; a prompt judges each read of it'],
  ['key check', 'it reads a key from the credential store and sends it over the network to the code host'],
  ['channel', 'an allow rule for its words would also approve `channel stable|preview --yes`, which writes user settings and reinstalls the plugin (T5232 C1)'],
  ['skills step', 'new with T4860: it stays judged by a prompt until the security reviewer reads it as a route'],
  ['issue search', 'new with T4860: it reads the tracker with the key saved for the repository and prints outside text; a prompt judges it until the security reviewer reads it as a route'],
  ['issue show', 'new with T4860: it reads the tracker with the key saved for the repository and prints outside text; a prompt judges it until the security reviewer reads it as a route'],
  ['kit versions', 'new with T5278: it stays judged by a prompt until the security reviewer reads it as a route'],
  ['memory audit', "new with T7279: it reads the host's transcripts and memory files and prints their names; a prompt judges it until the security reviewer reads it as a route"],
  ['policy', 'new with T7158: it reads the user policy file and the team config; a prompt judges it until the security reviewer reads it as a route'],
  ['policy log', "new with T8418: it reads the kit home's log of range changes, every team's; a prompt judges it until the security reviewer reads it as a route"],
  ['public-text check', 'it reads a file the caller names, or stdin, and shows the places of what it finds there (C4); a prompt judges it until the security reviewer reads it as a route'],
  ['recall', 'it shows lines of memory files, skills and task notes, outside text among them, and an allow rule for its words would also approve `recall --rebuild`, which writes; a prompt judges it until the security reviewer reads it as a route'],
  ['view', 'new with T7703: it prints a file the caller names (C4), a secret one refused by its name and its link target; a prompt judges it until the security reviewer reads it as a route'],
]);

/** Flags that make a listed command no route: each opens a folder the caller names and prints from it (C4). */
const REFUSED_OPTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ['sessions', ['project']],
  ['setup scan', ['project']],
]);

/**
 * True when the CLI's reading of a line runs a read route: a listed command, none of its refused flags, the positionals
 * it takes, and no flag value or positional that starts with `-`, which a command may pass on to a program as a flag
 * (`commits check --base` reaches `git log <base>..<tip>`).
 */
export function fitsReadRoute(parsed: ParsedArgs): boolean {
  const positionals = READ_ROUTE_COMMANDS.get(parsed.command);
  if (positionals === undefined) {
    return false;
  }
  const refused = REFUSED_OPTIONS.get(parsed.command) ?? [];
  if (refused.some((name) => parsed.flags.has(name) || parsed.switches.has(name))) {
    return false;
  }
  const values = [...parsed.flags.values(), ...parsed.common.values(), ...parsed.positionals];
  return values.every((value) => !value.startsWith('-')) && positionalsFit(positionals, parsed.positionals.length);
}

function positionalsFit(shape: ReadPositionals, count: number): boolean {
  switch (shape) {
    case 'none':
      return count === 0;
    case 'one':
      return count === 1;
    case 'optional':
      return count <= 1;
    case 'any':
      return true;
  }
}
