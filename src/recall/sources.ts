import { join } from 'node:path';
import { caseFileId, type CaseListing, type CaseStore } from '../cases/store.ts';
import type { Files } from '../core/files.ts';
import { errorCode, errorMessage } from '../core/guards.ts';
import type { TeamPaths } from '../core/home.ts';
import { slashed } from '../core/local-path.ts';
import { skillFolders } from '../doctor/context-files.ts';
import { memoryFilePaths } from '../memory/files.ts';
import type { HostPaths } from '../ports/host/index.ts';
import type { Task } from '../register/fold.ts';
import { isImportSource } from '../register/model.ts';
import { REVIEW_ORDER } from '../register/review.ts';
import type { RegisterSnapshot } from '../register/snapshot.ts';
import { descriptionOf, splitFrontmatter } from '../skills/lint.ts';
import { SKILL_NAME, SkillDir } from '../skills/store.ts';
import type { RecallDocument, SourceRead } from './documents.ts';
import type { RecallSourceName, SkippedDocument, SourceState } from './recall-index.ts';

export interface SourceDeps {
  readonly files: Files;
  readonly cases: CaseStore;
  readonly paths: Pick<TeamPaths, 'cases' | 'skills'>;
  readonly userHome: string;
  /** The project folder the team's sessions start in. */
  readonly project: string;
  /** The folders of each AI CLI the team uses. */
  readonly hosts: readonly Pick<HostPaths, 'memoryFolder' | 'memoryIndex' | 'projectSkills'>[];
  /** Every task ever written (`Register.history`): old finished tasks are what recall is for. */
  history(): Promise<{ readonly state: Pick<RegisterSnapshot['state'], 'tasks'> }>;
}

/**
 * A quoted line, which is how a text marks words it did not write: `>` first on the line, or after a list mark or a
 * label (`Evidence: > ...`). Marking too much is the safe side. `^` matches after U+2028 and U+2029 too, so neither is
 * a space here: a long run of them would else be read again from each one on.
 */
export const QUOTED_LINE = /^[^\S\r\n\u2028\u2029]*(?:(?:[-*+]|\d+[.)]|[A-Z][\w ]{0,30}:)[^\S\r\n\u2028\u2029]+)*>/m;

const CHANGED = 'it changed while it was read';
const NOT_PLAIN = 'it is a link, or no plain file';
const NO_RECORD = 'it does not read as a case record';

/** Why a file the system would not give is skipped. */
function unreadWhy(error: unknown): string {
  return `it could not be read (${errorCode(error) ?? errorMessage(error)})`;
}

/** The state a build gives a file that went away while it was read, so a later look finds it gone or changed. */
const GONE: SourceState = { size: 0, changedAt: 0 };

/**
 * A file's state now, or undefined when none is there. A build takes it before it reads the text, so a write in
 * between makes the document look changed, never up to date.
 */
export async function fileState(files: Pick<Files, 'size' | 'modifiedAt'>, path: string): Promise<SourceState | undefined> {
  const size = await files.size(path);
  const changedAt = await files.modifiedAt(path);
  return size === undefined || changedAt === undefined ? undefined : { size, changedAt };
}

/** What recall reads of a task. */
export type RecalledTask = Pick<Task, 'note' | 'evidence' | 'review' | 'updatedAt'>;

/** What a session wrote on the task: its note, its evidence and a bug's review, never its title or description. */
function taskBody(task: RecalledTask): string {
  return [task.note, task.evidence, ...REVIEW_ORDER.map((part) => task.review[part])]
    .filter((text): text is string => typeof text === 'string' && text.trim() !== '')
    .join('\n');
}

/** A task's state: the size of its recalled text, and the time of its last event of any kind. */
export function taskState(task: RecalledTask): SourceState {
  const updatedAt = Date.parse(task.updatedAt);
  // One event with a time that does not read must not keep the whole index from being built.
  return { size: Buffer.byteLength(taskBody(task), 'utf8'), changedAt: Number.isFinite(updatedAt) ? updatedAt : 0 };
}

/** Every source of the team, read. The register's history is read once, for the tasks and for which an import wrote. */
export async function readSources(deps: SourceDeps): Promise<readonly SourceRead[]> {
  const tasks = [...(await deps.history()).state.tasks.values()];
  const imported = new Set(tasks.filter((task) => isImportSource(task.source)).map((task) => task.id));
  const files = [await readCases(deps, imported), await readMemory(deps), await readSkills(deps)];
  return [...files.map(withSlashes), readTasks(tasks)];
}

/**
 * The one form of a path recall gives, whatever source it comes from: forward slashes on every OS, as a skill's path
 * has them already. It is turned here, after the files were read by the paths their readers made.
 */
function withSlashes(read: SourceRead): SourceRead {
  return {
    ...read,
    documents: read.documents.map((document) => ({ ...document, path: slashed(document.path) })),
    skipped: read.skipped.map(({ path, why }) => ({ path: slashed(path), why })),
  };
}

/**
 * The confirmed records as the store lists them, or undefined when it cannot: one file that may not be read fails the
 * whole listing, which its other callers rely on (a check says so; a handover's lines are not drafted twice).
 */
async function listedCases(cases: CaseStore): Promise<CaseListing | undefined> {
  try {
    return await cases.list({ status: 'confirmed' });
  } catch {
    return undefined;
  }
}

/**
 * The confirmed case records. One about an imported task may hold that task's title, so it is marked outside. Without
 * a listing each record file is read by its id, so only the one that cannot be read is skipped, with why.
 */
async function readCases({ files, cases, paths }: SourceDeps, imported: ReadonlySet<string>): Promise<SourceRead> {
  const listing = await listedCases(cases);
  const names = await files.list(paths.cases);
  const ids = listing?.headers.map(({ id }) => id) ?? [...new Set(names.flatMap((name) => caseFileId(name) ?? []))];
  const documents: RecallDocument[] = [];
  const skipped = (listing?.skipped ?? []).map(({ file, why }) => ({ path: join(paths.cases, file), why }));
  for (const id of ids) {
    const path = join(paths.cases, names.find((name) => caseFileId(name) === id) ?? id);
    try {
      const state = (await fileState(files, path)) ?? GONE;
      const record = await cases.read(id);
      if (record?.header.status !== 'confirmed') {
        if (listing !== undefined) {
          skipped.push({ path, why: CHANGED });
        } else if (record === undefined) {
          skipped.push({ path, why: NO_RECORD });
        }
        continue;
      }
      const { header, body } = record;
      documents.push({
        source: 'case',
        path,
        title: `${id} ${header.title}`,
        body: header.areas.length === 0 ? body : `${body}\nAreas: ${header.areas.join(', ')}\n`,
        outside: QUOTED_LINE.test(body) || header.tasks.some((task) => imported.has(task)),
        at: header.at,
        ...state,
        record: { id, kind: header.kind, model: header.context.model, supersedes: header.supersedes },
      });
    } catch (error) {
      skipped.push({ path, why: unreadWhy(error) });
    }
  }
  return { source: 'case', read: documents.length + skipped.length, documents, skipped };
}

/** The memory files each AI CLI keeps for the project; one that keeps none teamrig can read adds nothing. */
async function readMemory({ files, hosts, userHome, project }: SourceDeps): Promise<SourceRead> {
  const folders = new Map(hosts.map((host) => [host.memoryFolder(userHome, project), host.memoryIndex(userHome, project)]));
  const found: NamedFile[] = [];
  for (const [folder, index] of folders) {
    if (folder !== undefined) {
      found.push(...(await memoryFilePaths(files, folder, index)).map(({ name, path }) => ({ name: name.replace(/\.md$/, ''), path })));
    }
  }
  return readNamed(files, 'memory', found, (path) => [{ path, why: CHANGED }]);
}

/**
 * The skills of the team's folder and of the project's folder of each AI CLI; a folder without a skill file is none. A
 * skill's folder may be a link, as an installed skill's often is; a skill file that is one is skipped, with why.
 */
async function readSkills({ files, hosts, paths, project }: SourceDeps): Promise<SourceRead> {
  const folders = new Set([undefined, ...hosts].flatMap((host) => skillFolders(host, paths.skills, project)));
  const found: NamedFile[] = [];
  for (const folder of folders) {
    const dir = new SkillDir(files, folder);
    found.push(...(await files.list(folder)).filter((name) => SKILL_NAME.test(name)).map((name) => ({ name, path: dir.pathOf(name) })));
  }
  return readNamed(files, 'skill', found, () => []);
}

interface NamedFile {
  readonly name: string;
  readonly path: string;
}

/**
 * Each file as a document. One that is a link, which may lead anywhere, or cannot be read is skipped with why, so it
 * never stops a build; `missing` says what a file that is not there leaves: a skip, or nothing at all, and then it is
 * not counted as read either.
 */
async function readNamed(files: Files, source: RecallSourceName, named: readonly NamedFile[], missing: (path: string) => readonly SkippedDocument[]): Promise<SourceRead> {
  const documents: RecallDocument[] = [];
  const skipped: SkippedDocument[] = [];
  for (const { name, path } of named) {
    try {
      if (!(await files.isPlainFile(path)) && (await files.realPath(path)) !== undefined) {
        skipped.push({ path, why: NOT_PLAIN });
        continue;
      }
      const state = (await fileState(files, path)) ?? GONE;
      const text = await files.read(path);
      if (text === undefined) {
        skipped.push(...missing(path));
        continue;
      }
      const about = descriptionOf(splitFrontmatter(text).front);
      documents.push({ source, path, title: about === null ? name : `${name}: ${about}`, body: text, outside: QUOTED_LINE.test(text), at: state.changedAt, ...state });
    } catch (error) {
      skipped.push({ path, why: unreadWhy(error) });
    }
  }
  return { source, read: documents.length + skipped.length, documents, skipped };
}

/** The tasks a session wrote something on. */
function readTasks(tasks: readonly Task[]): SourceRead {
  const documents = tasks.flatMap((task): RecallDocument[] => {
    const body = taskBody(task);
    if (body === '') {
      return [];
    }
    const state = taskState(task);
    const outside = isImportSource(task.source) || QUOTED_LINE.test(body);
    return [{ source: 'task', path: task.id, title: '', body, outside, at: state.changedAt, ...state }];
  });
  return { source: 'task', read: documents.length, documents, skipped: [] };
}
