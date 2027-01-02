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
 * Phrases that name a role of the team's. In a conversation they tell a reader how the team runs inside; in the body of
 * an issue or a pull request they are often the product's own words, as teamrig's roles have these names: 35 of 204 of
 * its issue bodies hold one (T7902). Each phrase here and below matches whole words, any case, and the lists are kept
 * narrow, as a wrong refusal costs a rewrite and a missed one only a phrase.
 */
const ROLE_PHRASES: readonly string[] = ['the lead', 'lead session', 'security reviewer', 'security session', 'delivery owner', 'performance owner'];

/** Phrases that split the team from its reader, which no public text has a use for. */
const SIDE_PHRASES: readonly string[] = ['our side'];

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
  return sessionWordIn(text, words) ?? phraseIn(text, ROLE_PHRASES) ?? phraseIn(text, SIDE_PHRASES);
}

/** The first of the session `words` that `text` names, as the text writes it. */
function sessionWordIn(text: string, words: ReadonlySet<string>): string | undefined {
  for (const match of text.matchAll(TOKEN)) {
    if (words.has(match[0].toLowerCase())) {
      return match[0];
    }
  }
  return undefined;
}

/** The first of `phrases` that `text` holds, as the text writes it, a line break between its words included. */
function phraseIn(text: string, phrases: readonly string[]): string | undefined {
  for (const phrase of phrases) {
    const found = new RegExp(`\\b${phrase.replaceAll(' ', '\\s+')}\\b`, 'iu').exec(text);
    if (found !== null) {
      return found[0];
    }
  }
  return undefined;
}

/** Why `text` may not be posted as `subject`, a part of a conversation, for its voice, or undefined when it may. */
export function voiceRefusal(subject: string, text: string, words: ReadonlySet<string>): string | undefined {
  return refusalNaming(subject, insideWordIn(text, words));
}

/**
 * Why `text` may not be posted as `subject`, the body of an issue or a pull request, for its voice, or undefined when it
 * may: as `voiceRefusal`, less the role phrases, which `roleNote` tells of instead.
 */
export function bodyVoiceRefusal(subject: string, text: string, words: ReadonlySet<string>): string | undefined {
  return refusalNaming(subject, sessionWordIn(text, words) ?? phraseIn(text, SIDE_PHRASES));
}

/** What to tell the writer of `text`, a body posted as `subject`, that names a role of the team's, or undefined when it names none. */
export function roleNote(subject: string, text: string): string | undefined {
  const named = phraseIn(text, ROLE_PHRASES);
  return named === undefined
    ? undefined
    : `${subject} names ${JSON.stringify(named)}: keep it only where it describes the product, as a reader outside the team does not know who does what inside it`;
}

/** The refusal of `subject` for the word it names, or undefined when it names none. */
function refusalNaming(subject: string, named: string | undefined): string | undefined {
  return named === undefined
    ? undefined
    : `${subject} names ${JSON.stringify(named)}, which only means something inside the team: speak as the maintainers ("we"), say what the reader does next and when, and link follow-ups as issues`;
}
