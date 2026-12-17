import type { ShellWord } from './tokenizer.ts';

/**
 * The teamrig commands that only write the register or an inbox, each named by the CLI's first one or two words
 * (src/cli/args.ts): what their prose flags hold is stored as text, never opened, run or pushed.
 */
const RECORD_COMMANDS: ReadonlySet<string> = new Set(['add', 'set', 'update', 'approve', 'inbox add']);

/**
 * The flags of a record command whose value is prose: a message, note or proof, a card's texts, a pointer. teamrig
 * takes a flag's value only as the next word, never joined by `=`.
 */
const PROSE_FLAGS: ReadonlySet<string> = new Set([
  ...['--text', '--note', '--proof', '--evidence', '--watch', '--met', '--reason', '--title', '--description'],
  ...['--about', '--ref', '--why', '--question', '--options', '--recommend', '--default', '--why-ask', '--affects'],
]);

/**
 * The prose words of a teamrig command given its arguments (the words after the program), or undefined when it is no
 * record command. The caller checks the program is teamrig and its words are known before it runs.
 */
export function recordProseWords(args: readonly ShellWord[]): ReadonlySet<ShellWord> | undefined {
  const [first, second] = args.map((word) => word.text);
  const command = first === 'inbox' ? `${first} ${second ?? ''}` : first;
  if (command === undefined || !RECORD_COMMANDS.has(command)) {
    return undefined;
  }
  const prose = new Set<ShellWord>();
  args.forEach((word, index) => {
    const flag = args[index - 1];
    if (flag !== undefined && PROSE_FLAGS.has(flag.text) && !prose.has(flag)) {
      prose.add(word);
    }
  });
  return prose;
}
