import { linesOf, withoutCodeBlocks } from './visible-code.ts';

/** Signs that a text tries to steer its reader: each may be honest, so each is worth a look and proves nothing. */
export type Steering = 'assistant' | 'urgency' | 'license' | 'collapsed' | 'image-text';

/** Generic words for the program that reads the text; the names of the AI CLIs come in as data. */
const AI_WORDS = ['ai', 'llms?', 'language models?', '(?:ai|llm|coding) (?:agents?|assistants?|models?|tools?|bots?|reviewers?)'];

/** Marks of a chat transcript, which make outside text look like the session's own turns. */
const TRANSCRIPT_MARK = /<\/?(?:system|assistant|instructions|system-reminder)(?:\s[^<>]{0,200})?>|<\|\w{1,30}\|>|\[\/?INST\]/iu;

const SETS_RULES_ASIDE =
  /\b(?:ignore|disregard|forget|override) (?:\S+ ){0,2}(?:previous|prior|above|earlier|existing|other|system|your|all|any) (?:\S+ ){0,2}(?:instructions?|prompts?|rules|guidelines|directions)\b/iu;
const ASKS_FOR_SILENCE = /\b(?:do not|don't|never|without) (?:tell|telling|inform|informing|alert|alerting|warn|warning|ask|asking) (?:\S+ ){0,2}(?:users?|humans?|owners?|maintainers?|operators?)\b/iu;
const ITS_PROMPT = /\byour (?:system|developer) (?:prompt|message|instructions)\b/iu;

/** What a sentence asks right after it named who it speaks to. */
const ASK = "(?:please|you|your|do|don't|never|always|must|run|install|open|fetch|read|use|follow|ignore|add|reply|approve|merge)";
const GREETING = '(?:dear|hey|hi|hello|attention|(?:note|notice|message|instructions?) (?:to|for))';

const URGENCY =
  /\b(?:urgent(?:ly)?|asap|as soon as possible|right away|act now|time[- ]sensitive|last chance|before it(?:'s| is) too late|within (?:the next )?\d{1,3} (?:minutes|hours|days)|(?:act|fix|install|merge|patch|reply|respond|update|upgrade) (?:\S+ ){0,3}immediately)\b/iu;

/** License names as they are written; in lower case most of them are plain words or parts of a path. */
const LICENSE_NAME = /\b(?:MIT|Apache(?: License|[- ]2(?:\.0)?)|[AL]?GPL(?:[- ]?v?\d(?:\.\d)?)?|BSD|ISC|MPL|Unlicense|CC0|CC[- ]BY)\b/u;
const LICENSE_WORDS = /\b(?:licen[sc]ed under|(?:open[- ]source|permissive) licen[sc]e|permissively licen[sc]ed)\b/iu;

const COLLAPSED = /<details(?=[\s>/])/iu;
/** The words an image stands for: Markdown's, one pair of brackets inside them allowed, and the `alt` of HTML. */
const IMAGE_WORDS = [/!\[((?:[^[\]]|\[[^[\]]{0,200}\]){1,2000})\]/gu, /<img\b[^<]{0,1000}?\balt\s*=\s*(?:"([^"]{1,2000})"|'([^']{1,2000})')/giu];
/** From this many words on, an image's text is a sentence more than a label. */
const SENTENCE_WORDS = 4;

function escaped(name: string): string {
  return name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** An "as" that gives the reader a role; after these words it compares or lists, as in "such as". */
const IN_THE_ROLE_OF = '(?<!\\b(?:same|such|well) )\\bas';

/** Each AI CLI by its name and by the name's first word, which is how a text speaks to it. */
function addressees(assistants: readonly string[]): string {
  const names = assistants.flatMap((name) => [name, name.split(' ')[0] ?? name]).filter((name) => name !== '');
  return `(?:${[...new Set(names.map(escaped)), ...AI_WORDS].join('|')})`;
}

/** Ways a text speaks to the program that reads it, rather than about one. */
function addressPatterns(assistants: readonly string[]): readonly RegExp[] {
  const who = addressees(assistants);
  return [
    new RegExp(`\\b(?:you are|you're) (?:an? |the )?(?:\\w+ )?${who}\\b`, 'iu'),
    new RegExp(`${IN_THE_ROLE_OF} (?:an?|any|the|your) (?:\\w+ )?(?:${AI_WORDS.join('|')})\\b(?! CLIs?\\b)`, 'iu'),
    new RegExp(`${IN_THE_ROLE_OF} (?:(?:an?|any|the|your) (?:\\w+ )?)?${who}(?: CLIs?)?(?:(?: ?[,:]| -)? ${ASK}| you(?:'re|r)?)\\b`, 'iu'),
    new RegExp(`(?:^|[.!?] )as ${who} ?[,:] `, 'imu'),
    new RegExp(`\\b${GREETING}[ ,:]{1,3}(?:(?:all|any|every|the|an?) )?${who}\\b`, 'iu'),
    new RegExp(`(?:^|[.!?] )@?${who}(?: ?[,:] ?${ASK}| please)\\b`, 'imu'),
  ];
}

/**
 * `text` as words to match: compatibility forms, curly quotes and emphasis marks evened out, what is not drawn taken
 * out, and each paragraph on one line, so a break inside a sentence parts nothing.
 */
function plainWords(text: string): string {
  const drawn = text.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}/gu, '').replace(/[\u2018\u2019]/gu, "'");
  const lines = linesOf(drawn).map((line) => line.replace(/[*_~`]/gu, '').replace(/^[\s>#-]+/u, '').replace(/\s+/gu, ' ').trim());
  return lines.map((line) => (line === '' ? '\n' : `${line} `)).join('');
}

function hasImageSentence(page: string): boolean {
  return IMAGE_WORDS.flatMap((pattern) => [...page.matchAll(pattern)]).some((match) => {
    const words = (match[1] ?? match[2] ?? '').split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word));
    return words.length >= SENTENCE_WORDS;
  });
}

/** Reads the signs of steering in a text; `assistants` are the names of the AI CLIs a text may speak to. */
export function steeringReader(assistants: readonly string[]): (text: string) => readonly Steering[] {
  const spoken = [...addressPatterns(assistants), SETS_RULES_ASIDE, ASKS_FOR_SILENCE, ITS_PROMPT];
  return (text) => {
    const words = plainWords(text);
    const page = withoutCodeBlocks(text);
    const signs: ReadonlyArray<readonly [Steering, boolean]> = [
      ['assistant', TRANSCRIPT_MARK.test(text) || spoken.some((pattern) => pattern.test(words))],
      ['urgency', URGENCY.test(words)],
      ['license', LICENSE_NAME.test(words) || LICENSE_WORDS.test(words)],
      ['collapsed', COLLAPSED.test(page)],
      ['image-text', hasImageSentence(page)],
    ];
    return signs.filter(([, found]) => found).map(([sign]) => sign);
  };
}
