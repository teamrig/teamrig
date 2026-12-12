import type { ShellWord } from './tokenizer.ts';

/** PowerShell's `[Diagnostics.Process]::Start`, with or without the `System.` namespace. */
const PROCESS_START = /^\[(?:system\.)?diagnostics\.process\]::start$/i;

/**
 * The words a PowerShell `[Diagnostics.Process]::Start(...)` call starts, read as `Start-Process` reads its own: the
 * program, then its arguments, a string split on spaces and tabs (the program splits it itself) or an array one word
 * each. A program or argument only known when it runs (`$psi`, `"$cmd"`) is a dynamic word, so the guards ask about
 * it. `[]` for a call with no program, undefined for any other command.
 */
export function processStartWords(words: readonly ShellWord[]): ShellWord[] | undefined {
  const [head, group] = words;
  if (head === undefined || group === undefined || head.dynamic || !PROCESS_START.test(head.text) || !group.text.startsWith('(')) {
    return undefined;
  }
  const items = listItems(groupInside(group.text));
  const [program, args] = items;
  if (program === undefined) {
    return [];
  }
  // Start(fileName, userName, password, domain) takes no arguments; every other overload takes them second.
  const argumentWords = args === undefined || items.length === 4 ? [] : argumentsOf(args);
  return [programWord(program), ...argumentWords];
}

/**
 * The program's word. Windows starts a name it resolves its own way: it drops a `"` around it and trailing dots
 * (`"git"` and `git.exe.` both start git), so a name holding a `"` or ending in a dot or a blank is dynamic; what
 * Windows resolves is not the guard's to guess.
 */
function programWord(item: string): ShellWord {
  const word = valueWord(item);
  return /"|[. \t]$/.test(word.text) ? { text: word.text, dynamic: true } : word;
}

/** The text inside a `( )` or `@( )` group, without its brackets; one that never closes runs to the end. */
function groupInside(text: string): string {
  const open = text.startsWith('@(') ? 2 : 1;
  return text.slice(open, scanUnquoted(text, open, depthStop(')')));
}

/** The items of a PowerShell list, split on its commas outside quotes and groups. */
function listItems(text: string): string[] {
  const items: string[] = [];
  let start = 0;
  while (start <= text.length) {
    const end = scanUnquoted(text, start, depthStop(','));
    const item = text.slice(start, end).trim();
    if (item !== '') {
      items.push(item);
    }
    start = end + 1;
  }
  return items;
}

/**
 * The program's arguments, a string split on spaces and tabs. The program splits its command line itself
 * (CommandLineToArgvW): a `"` groups words and is removed, and backslashes before one escape it, so a string holding
 * one is read as one dynamic word. Backslashes before no `"` are plain text. Windows PowerShell has no array overload:
 * it joins an array into one string with `$OFS`, which the same line can set to any text, so an array of two or more
 * items is one dynamic word; a one-item array is that item's string, dynamic when it holds a blank or a `"`.
 */
function argumentsOf(item: string): ShellWord[] {
  if (item.startsWith('(') || item.startsWith('@(')) {
    const words = listItems(groupInside(item)).map(valueWord);
    const [only] = words;
    if (only === undefined) {
      return [];
    }
    if (words.length > 1) {
      return [{ text: words.map((word) => word.text).join(' '), dynamic: true }];
    }
    return [/[ \t"]/.test(only.text) ? { text: only.text, dynamic: true } : only];
  }
  const value = valueWord(item);
  if (value.dynamic || value.text.includes('"')) {
    return [{ text: value.text, dynamic: true }];
  }
  return value.text.split(/[ \t]+/).filter((part) => part !== '').map((text) => ({ text, dynamic: false }));
}

/**
 * The word a list item stands for: a single-quoted string as written (`''` a quote), a double-quoted one when it
 * expands nothing; anything else, a variable, an expression or a string that expands one, only known when it runs.
 */
function valueWord(item: string): ShellWord {
  const single = /^'([\s\S]*)'$/.exec(item);
  if (single !== null) {
    return { text: (single[1] ?? '').replaceAll("''", "'"), dynamic: false };
  }
  const double = /^"([^"$`]*)"$/.exec(item);
  return double === null ? { text: item, dynamic: true } : { text: double[1] ?? '', dynamic: false };
}

/** A stop for {@link scanUnquoted} at `char` outside any group the scan opens, or at the `)` that closes the scan's own. */
function depthStop(char: string): (next: string) => boolean {
  let depth = 0;
  return (next) => {
    if (depth === 0 && (next === char || next === ')')) {
      return true;
    }
    if ('([{'.includes(next)) {
      depth += 1;
    } else if (')]}'.includes(next)) {
      depth -= 1;
    }
    return false;
  };
}

/**
 * Hands `stop` each character of `text` from `start` that stands outside a PowerShell quote (`'...'`, or `"..."` with
 * its backtick escapes), and returns the index of the first it stops at, or the text's length.
 */
function scanUnquoted(text: string, start: number, stop: (char: string) => boolean): number {
  let quote: string | undefined;
  for (let index = start; index < text.length; index += 1) {
    const char = text.charAt(index);
    if (quote !== undefined) {
      if (quote === '"' && char === '`') {
        index += 1;
      } else if (char === quote) {
        quote = undefined;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
    } else if (stop(char)) {
      return index;
    }
  }
  return text.length;
}
