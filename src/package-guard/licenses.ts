import type { LicensesConfig } from '../config/types.ts';
import { isRecord, stringField, type JsonRecord } from '../core/guards.ts';

/**
 * Judges the license a package declares against the names a team allows. The declared text is an SPDX expression: an
 * `OR` needs one side allowed, an `AND` every side. What cannot be read as one is refused, never guessed at.
 */

/** A longer declared license is not read: real ones are far shorter, and the bound keeps the nesting shallow. */
const MAX_LENGTH = 300;

/** A license or exception id, with a DocumentRef's colon. */
const ID = /^[a-z0-9][a-z0-9.:-]*$/iu;

const OPERATORS: ReadonlySet<string> = new Set(['AND', 'OR', 'WITH']);

type LicenseExpression =
  | { readonly kind: 'license'; readonly id: string; readonly orLater: boolean; readonly exception: string | undefined }
  | { readonly kind: 'and' | 'or'; readonly parts: readonly LicenseExpression[] };

function isId(word: string | undefined): word is string {
  return word !== undefined && ID.test(word) && !OPERATORS.has(word.toUpperCase());
}

/** The expression `text` spells, `AND` binding tighter than `OR` and either in any letter case; undefined when it is none. */
function expressionOf(text: string): LicenseExpression | undefined {
  if (text.length > MAX_LENGTH) {
    return undefined;
  }
  const words = text.match(/[()]|[^\s()]+/gu) ?? [];
  let at = 0;
  const take = (word: string): boolean => {
    const found = words[at]?.toUpperCase() === word;
    at += found ? 1 : 0;
    return found;
  };
  const license = (): LicenseExpression | undefined => {
    const word = words[at];
    const orLater = word?.endsWith('+') ?? false;
    const id = orLater ? word?.slice(0, -1) : word;
    if (!isId(id)) {
      return undefined;
    }
    at += 1;
    if (!take('WITH')) {
      return { kind: 'license', id, orLater, exception: undefined };
    }
    const exception = words[at];
    if (!isId(exception)) {
      return undefined;
    }
    at += 1;
    return { kind: 'license', id, orLater, exception };
  };
  const joined = (kind: 'and' | 'or', part: () => LicenseExpression | undefined): LicenseExpression | undefined => {
    const parts: LicenseExpression[] = [];
    do {
      const next = part();
      if (next === undefined) {
        return undefined;
      }
      parts.push(next);
    } while (take(kind.toUpperCase()));
    return { kind, parts };
  };
  const group = (): LicenseExpression | undefined => {
    if (!take('(')) {
      return license();
    }
    const inner = either();
    return take(')') ? inner : undefined;
  };
  const either = (): LicenseExpression | undefined => joined('or', () => joined('and', group));
  const whole = either();
  return at === words.length ? whole : undefined;
}

/** One spelling for a license name: SPDX ids are the same in any letter case. */
function nameKey(name: string): string {
  return name.trim().replace(/\s+/gu, ' ').toLowerCase();
}

/**
 * Permissive licenses, which ask for attribution at most. MPL, LGPL, GPL and AGPL also ask for source, so a team that
 * takes one says so itself (`licenses.allow`).
 */
const BUILT_IN_LICENSES: readonly string[] = [
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Apache-2.0',
  'Zlib',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'Unlicense',
  'Python-2.0',
  'CC-BY-4.0',
  'CC-BY-3.0',
];

/** The license names a team allows: the built-in ones changed by its `licenses.allow`, where `!` takes one off and the last entry naming one wins. */
export function allowedLicensesOf(changes: readonly string[]): readonly string[] {
  const names = new Map(BUILT_IN_LICENSES.map((name): [string, string] => [nameKey(name), name]));
  for (const change of changes) {
    if (change.startsWith('!')) {
      names.delete(nameKey(change.slice(1)));
    } else {
      names.set(nameKey(change), change);
    }
  }
  return [...names.values()];
}

/**
 * Whether `allowed` covers the expression. An exception changes its license's terms, so the pair needs its own entry
 * (`Apache-2.0 WITH LLVM-exception`); "or later" (`+`) still offers the version it names. `UNLICENSED` grants nothing, so no entry allows it.
 */
function isCovered(expression: LicenseExpression, allowed: ReadonlySet<string>): boolean {
  if (expression.kind !== 'license') {
    const covers = (part: LicenseExpression): boolean => isCovered(part, allowed);
    return expression.kind === 'or' ? expression.parts.some(covers) : expression.parts.every(covers);
  }
  const { id, orLater, exception } = expression;
  if (nameKey(id) === 'unlicensed') {
    return false;
  }
  const suffix = exception === undefined ? '' : ` WITH ${exception}`;
  return allowed.has(nameKey(`${id}${suffix}`)) || (orLater && allowed.has(nameKey(`${id}+${suffix}`)));
}

/**
 * Why a declared license does not let its package in. `unclear`: it grants nothing that can be read (missing,
 * UNLICENSED, a file's name, no expression), so only a person who looked can take that version (`licenses.packages`).
 * `not-allowed`: it reads well, but the list lacks it (`licenses.allow`).
 */
export interface LicenseProblem {
  readonly kind: 'unclear' | 'not-allowed';
  readonly why: string;
}

/** What answers each kind of problem, as a refusal says it. */
export const LICENSE_ADVICE: Readonly<Record<LicenseProblem['kind'], string>> = {
  'not-allowed': 'Use a package under a license the team allows, or have the owner allow this license for the team. [licenses.allow]',
  unclear: "Read the package's own license text; if its terms are fine, have the owner accept that exact version, with the reason. [licenses.packages]",
};

function unclear(why: string): LicenseProblem {
  return { kind: 'unclear', why };
}

/**
 * Why a package declaring `declared` may not be used under the license names in `allowed`; undefined when it may. The
 * declared text is a stranger's, so it is quoted only once it has read as an expression, whose words are ids alone.
 */
export function licenseProblem(declared: string | undefined, allowed: readonly string[]): LicenseProblem | undefined {
  const text = declared?.trim() ?? '';
  if (text === '') {
    return unclear('it declares no license');
  }
  if (nameKey(text) === 'unlicensed') {
    return unclear('it is marked UNLICENSED, which grants no right to use it');
  }
  if (/^see licen[cs]e in\b/iu.test(text)) {
    return unclear('it names a license file (SEE LICENSE IN), not a license');
  }
  const expression = expressionOf(text);
  if (expression === undefined) {
    return unclear('its license field is not an SPDX expression');
  }
  return isCovered(expression, new Set(allowed.map(nameKey))) ? undefined : { kind: 'not-allowed', why: `its license, ${text.replace(/\s+/gu, ' ')}, is not an allowed one` };
}

/** One version of a package, with the license it declares. */
export interface LicensedPackage {
  readonly name: string;
  readonly version: string;
  readonly license: string | undefined;
}

/** The packages a project already uses, each with its license; made by {@link heldLicensesOf}. */
export type HeldLicenses = ReadonlySet<string>;

export const NONE_HELD: HeldLicenses = new Set();

/**
 * How a held package is found: by name and license, so an upgrade under the same license is held. An unclear license
 * says nothing of a later version's terms, so it is held for its own version alone.
 */
function heldKey(item: LicensedPackage, kind: LicenseProblem['kind']): string {
  return JSON.stringify([kind, item.name, nameKey(item.license ?? ''), ...(kind === 'unclear' ? [item.version] : [])]);
}

export function heldLicensesOf(items: readonly LicensedPackage[]): HeldLicenses {
  return new Set(items.flatMap((item) => [heldKey(item, 'unclear'), heldKey(item, 'not-allowed')]));
}

/**
 * Why the team's `licenses` settings do not let `item` in; undefined when they do, or when the project already holds
 * it under this license. A reason in `licenses.packages` answers an unclear license alone.
 */
export function packageLicenseProblem(item: LicensedPackage, licenses: LicensesConfig, held: HeldLicenses): LicenseProblem | undefined {
  const problem = licenseProblem(item.license, allowedLicensesOf(licenses.allow));
  if (problem === undefined || held.has(heldKey(item, problem.kind))) {
    return undefined;
  }
  return problem.kind === 'unclear' && Object.hasOwn(licenses.packages, `${item.name}@${item.version}`) ? undefined : problem;
}

/** The names in a license field of any age: a text, an object with a `type`, or a list of either. */
function namesOf(field: unknown): string[] {
  const entries: readonly unknown[] = Array.isArray(field) ? field : [field];
  return entries.flatMap((entry) => {
    const name = isRecord(entry) ? stringField(entry, 'type') : entry;
    return typeof name === 'string' && name.trim() !== '' ? [name] : [];
  });
}

/**
 * The license a package's manifest, registry entry or lockfile entry declares, as one expression; undefined when it
 * declares none. npm's old `licenses` list offered a choice, so several names read as an `OR`.
 */
export function declaredLicenseOf(manifest: JsonRecord): string | undefined {
  const current = namesOf(manifest['license']);
  const names = current.length > 0 ? current : namesOf(manifest['licenses']);
  return names.length > 1 ? names.map((name) => `(${name})`).join(' OR ') : names[0];
}
