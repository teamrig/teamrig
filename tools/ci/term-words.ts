/**
 * The term check (docs/glossary.md): each of teamrig's part words keeps one meaning. An adapter fits teamrig onto an
 * AI CLI, a connector links it to an outside service, and a plugin is how an AI CLI installs teamrig, so an outside
 * service named as an adapter or a plugin, an AI CLI named as a connector, or "connector" put before "adapter" is refused. The
 * names come from the declarations teamrig ships, so a new AI CLI or connector is held to the words with no change here.
 */

import type { Declarations } from '../../src/composition/loader.ts';

/** One text file: its path from the repo root with `/`, and its text. */
export interface TextFile {
  readonly path: string;
  readonly text: string;
}

/** A wrong pairing the check refuses: the phrase's pattern, and the word to use in its place. */
export interface TermRule {
  readonly pattern: RegExp;
  readonly use: string;
}

export interface TermHit {
  readonly path: string;
  /** From 1. */
  readonly line: number;
  /** The phrase as the file spells it, its spaces and line breaks made one space. */
  readonly phrase: string;
  readonly use: string;
}

export const GLOSSARY = 'docs/glossary.md';

/**
 * The files the check reads: the repo's Markdown and its TypeScript outside the specs, which plant the wrong words on
 * purpose, and outside the glossary, which names each wrong word to say what to use in its place. CHANGELOG.md is the
 * release history, written from past commit subjects, so it stays as it was released.
 */
export function isTermFile(path: string): boolean {
  if (path === GLOSSARY || path === 'CHANGELOG.md' || path.endsWith('/CHANGELOG.md')) return false;
  if (path.endsWith('.md')) return true;
  return path.endsWith('.ts') && !path.endsWith('.test.ts') && !path.startsWith('src/testing/');
}

const escaped = (word: string): string => word.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/ /g, '\\s+');

/** A name as the declaration spells it, and its first word alone when the rest is only "CLI" (`Codex CLI` gives `Codex`). */
function spellings(name: string): readonly string[] {
  const trimmed = name.trim();
  if (trimmed === '') throw new Error('a declaration names an empty name');
  const short = /^(.+?)\s+CLI$/u.exec(trimmed)?.[1];
  return short === undefined ? [trimmed] : [trimmed, short];
}

/** The names of the loaded declarations of one kind; a refused declaration stops the check, as a missing name would pass. */
function namesOf(kind: string, loads: Declarations['hosts'] | Declarations['connectors']): readonly string[] {
  const refused = loads.flatMap((load) => (load.kind === 'refused' ? [`${load.id} (${load.notices.join('; ')})`] : []));
  if (refused.length > 0) throw new Error(`cannot read the ${kind} name of ${refused.join(', ')}`);
  return [...new Set(loads.flatMap((load) => (load.kind === 'loaded' ? spellings(load.value.name) : [])))];
}

/** The names the rules pair: each outside service a connector links, and each AI CLI an adapter fits. */
export interface TermNames {
  readonly services: readonly string[];
  readonly clis: readonly string[];
}

/** The names of the declarations teamrig ships. */
export function termNames({ hosts, connectors }: Pick<Declarations, 'hosts' | 'connectors'>): TermNames {
  return { services: namesOf('connector', connectors), clis: namesOf('AI CLI', hosts) };
}

/**
 * The rules: each connector's name before `adapter` or `plugin`, each AI CLI's name before `connector`, and
 * `connector` itself before `adapter`. Names match as declared, case and all, so a common word that happens to be a
 * connector's name, such as `local`, matches only where it is written as that name.
 */
export function termRules({ services, clis }: TermNames): readonly TermRule[] {
  const either = (names: readonly string[]): string => names.map(escaped).join('|');
  return [
    ...(services.length === 0 ? [] : [{ pattern: new RegExp(`\\b(?:${either(services)})\\s+(?:[Aa]dapters?|[Pp]lugins?)\\b`, 'gu'), use: 'connector' }]),
    ...(clis.length === 0 ? [] : [{ pattern: new RegExp(`\\b(?:${either(clis)})\\s+[Cc]onnectors?\\b`, 'gu'), use: 'adapter' }]),
    { pattern: /\b[Cc]onnector\s+[Aa]dapters?\b/gu, use: 'connector' },
  ];
}

/** Every wrong pairing in the files the check reads, by file, then line. */
export function termHits(files: readonly TextFile[], rules: readonly TermRule[]): readonly TermHit[] {
  return files
    .filter((file) => isTermFile(file.path))
    .flatMap((file) =>
      rules.flatMap(({ pattern, use }) =>
        [...file.text.matchAll(pattern)].map((match) => ({
          path: file.path,
          line: file.text.slice(0, match.index).split('\n').length,
          phrase: match[0].replace(/\s+/g, ' '),
          use,
        })),
      ),
    )
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
}

export function hitLine(hit: TermHit): string {
  return `${hit.path}:${hit.line}: "${hit.phrase}": the word for it is ${hit.use} (${GLOSSARY})`;
}
