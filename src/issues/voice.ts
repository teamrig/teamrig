/**
 * The voice of what a team posts in public: the maintainers speak as one ("we"), so an outside reader never sees how
 * the team runs inside (T6877, after a reply on an outside change request said "it goes to the lead for approval" and
 * "follow-ups we track on our side"). A post naming a session of the team, or a phrase that only means something
 * inside it (a role, "our side"), is refused before it is written.
 */

/** A session of the team as a post could name it: its id and the name it is messaged by. */
export interface SessionWords {
  readonly id: string;
  readonly name: string | undefined;
}

/**
 * Phrases that speak of the team's inside: its roles as sessions and the split between "our side" and the thread.
 * Each matches whole words, any case. Kept narrow, as a wrong refusal costs a rewrite and a missed one only a phrase.
 */
const INSIDE_PHRASES: readonly string[] = ['the lead', 'lead session', 'security reviewer', 'security session', 'delivery owner', 'our side'];

/** A word made of letters, digits, `-` and `_`, the characters a session id or name holds. */
const TOKEN = /[A-Za-z0-9_-]+/gu;

/** A session word plain prose also uses: letters alone, such as `lead`, `dev` or `api`. */
const PLAIN_WORD = /^[A-Za-z]+$/u;

/**
 * The words of `sessions` a post may not name: each id and name, less those the host shows anyway (a repository's
 * owner or name in `repos`, such as a lead whose id is the project's own name), so a post may still name its project.
 * A word of letters alone is left out too: a session called `api` or `dev` would else refuse every post about the API,
 * and its role is caught by the phrases ("the lead") instead.
 */
export function insideWordsOf(sessions: readonly SessionWords[], repos: readonly string[]): ReadonlySet<string> {
  const shown = new Set(repos.flatMap((repo) => repo.toLowerCase().split('/')));
  const words = new Set<string>();
  for (const session of sessions) {
    for (const word of [session.id, session.name]) {
      if (word !== undefined && !PLAIN_WORD.test(word) && word !== '' && !shown.has(word.toLowerCase())) {
        words.add(word.toLowerCase());
      }
    }
  }
  return words;
}

/** The first session word or inside phrase `text` names, as the text writes it, or undefined when it names none. */
export function insideWordIn(text: string, words: ReadonlySet<string>): string | undefined {
  for (const match of text.matchAll(TOKEN)) {
    if (words.has(match[0].toLowerCase())) {
      return match[0];
    }
  }
  for (const phrase of INSIDE_PHRASES) {
    const found = new RegExp(`\\b${phrase.replaceAll(' ', '\\s+')}\\b`, 'iu').exec(text);
    if (found !== null) {
      return found[0];
    }
  }
  return undefined;
}

/** Why `text` may not be posted as `subject` for its voice, or undefined when it may. */
export function voiceRefusal(subject: string, text: string, words: ReadonlySet<string>): string | undefined {
  const named = insideWordIn(text, words);
  return named === undefined
    ? undefined
    : `${subject} names ${JSON.stringify(named)}, which only means something inside the team: speak as the maintainers ("we"), say what the reader does next and when, and link follow-ups as issues`;
}
