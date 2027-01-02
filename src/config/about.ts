// No node: import here: parse.ts reads this block, and the read entry (src/read) parses the config without Node's
// modules.
import type { JsonRecord } from '../core/guards.ts';
import { hasUnprintable, printable } from '../core/printable.ts';
import { describe, type ConfigReader } from './reader.ts';

/**
 * The accents a project may take, by name: a reader draws each in its own shade for a light and a dark background, so
 * the config holds no colour that reads in only one of them. No red: it marks a problem.
 */
export const PROJECT_ACCENTS = ['blue', 'teal', 'green', 'amber', 'orange', 'pink', 'purple', 'gray'] as const;
export type ProjectAccent = (typeof PROJECT_ACCENTS)[number];

export function isProjectAccent(value: unknown): value is ProjectAccent {
  return PROJECT_ACCENTS.some((accent) => accent === value);
}

/** The longest each text may be: a name and a group fit a list's column, a description one or two lines. */
export const ABOUT_TEXT_LIMITS = { name: 60, description: 240, group: 60 } as const;

/** What a project, a root team with the teams under it, is called and how it is told apart from the others. */
export interface AboutConfig {
  /** The project's name for people; unset, the team's id stands for it. */
  readonly name?: string;
  readonly description?: string;
  /** A set of projects shown together, such as a customer's; the same text on each of them. */
  readonly group?: string;
  readonly accent?: ProjectAccent;
}

/**
 * `about`: only a root team is a project, so a team with a `parent` keeps none. Its texts are printed in lists beside
 * other projects, so one that could hide or reorder text there is refused, and no message repeats it.
 */
export function readAbout(read: ConfigReader, raw: JsonRecord, parent: string | undefined): AboutConfig | undefined {
  const section = read.section(raw, 'about', '');
  if (parent !== undefined && raw['about'] !== undefined) {
    read.report('about', `is read only on a root team, and this team is under ${parent}: set it on the root of the tree and delete it here`);
    return undefined;
  }
  const name = readText(read, section, 'name');
  const description = readText(read, section, 'description');
  const group = readText(read, section, 'group');
  const accent = readAccent(read, section);
  const about: AboutConfig = {
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(group === undefined ? {} : { group }),
    ...(accent === undefined ? {} : { accent }),
  };
  return Object.keys(about).length === 0 ? undefined : about;
}

function readText(read: ConfigReader, section: JsonRecord, key: keyof typeof ABOUT_TEXT_LIMITS): string | undefined {
  const text = read.optionalString(section, key, 'about');
  const problem = text === undefined ? undefined : textProblem(text, ABOUT_TEXT_LIMITS[key]);
  if (problem !== undefined) {
    read.report(`about.${key}`, problem);
    return undefined;
  }
  return text;
}

function textProblem(text: string, maxLength: number): string | undefined {
  if (hasUnprintable(text)) {
    return 'holds a line break, a control or an invisible character: write it as plain text on one line';
  }
  if (text.trim() !== text) {
    return 'starts or ends with a space';
  }
  return text.length > maxLength ? `expected at most ${maxLength} characters, got ${text.length}` : undefined;
}

/** An accent this release does not know is a warning: a newer one may, and leaving it out grants nothing. */
function readAccent(read: ConfigReader, section: JsonRecord): ProjectAccent | undefined {
  const accent = read.optionalString(section, 'accent', 'about');
  if (accent === undefined || isProjectAccent(accent)) {
    return accent;
  }
  read.warn('about.accent', `${printable(describe(accent))} is no accent this teamrig knows, so none is used: take one of ${PROJECT_ACCENTS.join(', ')}`);
  return undefined;
}
