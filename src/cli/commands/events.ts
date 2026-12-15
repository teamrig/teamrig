import { changedFrame, DOCUMENTS, helloFrame, isDocumentName, movedDocuments, type DocumentName, type DocumentRevision } from '../../interface/index.ts';
import { UsageError, type ParsedArgs } from '../args.ts';
import { EXIT, RefusedError, type CliRuntime, type ExitCode } from '../runtime.ts';
import { Publisher, type InboxRevision } from './events-publish.ts';
import {
  documentFlagsOf,
  PUBLISHED_DOCUMENTS,
  publishedSourcesOf,
  revisionOf,
  scopeFlagsOf,
  sourcesOf,
  type PublishedSources,
  type ReadRequest,
} from './read.ts';
import type { DocumentSource } from './read-source.ts';
import type { FolderWatch } from '../../core/folder-signals.ts';
import { ReachedFolders } from '../../core/reached-folders.ts';
import { resolveKitHome, type Env } from '../../core/home.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { CurrentVersionReader, newerVersion } from '../../kit/newer-current.ts';

/** How long the follower waits between two looks at its documents' files; every change inside one wait is one frame. */
export const EVENTS_PASS_MS = 1_000;

/** The longest the follower goes without a look while its folders tell of no change, for a change they missed. */
export const EVENTS_FALLBACK_MS = 30_000;

const DOCUMENTS_FORM = `--documents takes <document>[,<document>...]; the documents are ${DOCUMENTS.join(', ')}`;

/**
 * `teamrig events --json`: the events side of the public interface (docs/design/public-interface.md), as a follower
 * a program starts and reads. Each frame is one JSON line on stdout and nothing else is ever written there: `hello`
 * first, naming every followed document with its revision, then a `changed` frame naming the documents whose
 * revision moved, at most one each {@link EVENTS_PASS_MS}. A frame names documents and revisions only, so the reader
 * runs `read --unless` for what it wants of them. A refusal goes to stderr before the first frame, as `read`'s does.
 *
 * It looks only at the stamps `read` hashes a revision from: it folds no register, builds no document, and writes no
 * file, no mark and no lock. With `--publish` it also builds the team-wide documents and writes them for every tab
 * to read, under the publisher's lock (events-publish.ts, T5655); a second publisher of the team ends at once. It ends with exit 0 once the process that started it is gone or its stdout's reader is;
 * the reader's end is seen only at a frame's write, so with nothing changing it is the starter's end that stops it.
 * It also ends with exit 0, an `ENDED` line on stderr, once `<kit home>/current` moves to a version newer than its own
 * (T5813): a follower left on an old version after an update ran on for days. A version current already named at its
 * start ends nothing, so a reader whose CLI lags the kit (a plugin cache not yet updated) is never ended in a loop;
 * the reader starts it again, from wherever it finds the CLI then.
 *
 * The scope is opened once: a config edit moves every revision, but the sessions and paths the follower holds are
 * the ones it started with until it is started again. A revision it then names may differ from the one `read`
 * answers, which costs the reader one full answer and nothing else.
 */
export async function events(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const publish = args.switches.has('publish');
  const request = publish ? publishRequestOf(args, runtime) : followRequestOf(args, runtime.env);
  const reached = new ReachedFolders(runtime.files);
  let followed: Followed;
  try {
    followed = await followedOf(request, publish, { ...runtime, files: reached });
  } catch (error) {
    if (error instanceof RefusedError) {
      runtime.out.stderr(`REFUSED ${error.message}`);
      return EXIT.refused;
    }
    throw error;
  }
  const publisher = followed.published === undefined ? undefined : await Publisher.start(runtime, followed.published);
  if (followed.published !== undefined && publisher === undefined) {
    runtime.out.stderr(`ENDED another events --publish serves team ${followed.published.paths.team}; read what it publishes`);
    return EXIT.ok;
  }
  const watching = await runtime.starters.watch();
  const ended = (): boolean => watching.stop.aborted || runtime.out.closed?.aborted === true;
  const looks = new Looks(runtime, reached, followed.sources, followed.published?.inboxes ?? new Map(), resolveKitHome(runtime.env, runtime.userHome));
  const published = async (look: Look): Promise<boolean> => {
    if (publisher === undefined) {
      return true;
    }
    publisher.looked({ documents: look.revisions, inbox: look.inbox });
    return publisher.pass();
  };
  const overtaken = (): ExitCode => {
    runtime.out.stderr(`ENDED another events --publish took team ${followed.published?.paths.team ?? ''} over; read what it publishes`);
    return EXIT.ok;
  };
  try {
    const first = await looks.look();
    if (!(await published(first))) {
      return overtaken();
    }
    let held = first.revisions;
    let last = first;
    runtime.out.stdout(JSON.stringify(helloFrame(held)));
    while (!ended()) {
      await runtime.sleep(EVENTS_PASS_MS);
      if (ended()) {
        break;
      }
      if (looks.due()) {
        last = await looks.look();
        const superseding = last.current === first.current ? undefined : newerVersion(last.current, KIT_VERSION);
        if (superseding !== undefined) {
          runtime.out.stderr(`ENDED teamrig ${superseding} is installed, and this follower ran ${KIT_VERSION}; start it again`);
          return EXIT.ok;
        }
        const frame = changedFrame(movedDocuments(held, last.revisions));
        if (frame !== undefined) {
          runtime.out.stdout(JSON.stringify(frame));
        }
        held = last.revisions;
      }
      // A publisher passes every wait, a look or not: a build its gap held back is due with no new change.
      if (!(await published(last))) {
        return overtaken();
      }
    }
    return EXIT.ok;
  } finally {
    looks.close();
    watching.close();
    await publisher?.close();
  }
}

/** What a run follows: the documents its frames name, and with `--publish` what it publishes. */
interface Followed {
  readonly sources: ReadonlyMap<DocumentName, DocumentSource>;
  readonly published: PublishedSources | undefined;
}

/**
 * The sources a run follows. A publisher's frames name the published documents, and the asking session's inbox when
 * `--session` names one, from the same sources it builds from, so one look serves both.
 */
async function followedOf(request: ReadRequest, publish: boolean, runtime: CliRuntime): Promise<Followed> {
  if (!publish) {
    return { sources: (await sourcesOf(request, runtime)).sources, published: undefined };
  }
  const published = await publishedSourcesOf(request, runtime);
  const sources = new Map(published.documents);
  if (request.session !== undefined) {
    const { sources: inbox } = await sourcesOf({ ...request, documents: ['inbox'] }, runtime);
    inbox.forEach((source, name) => sources.set(name, source));
  }
  return { sources, published };
}

/** What one look found. */
export interface Look {
  readonly revisions: DocumentRevision[];
  /** Each session's inbox revision, for a publisher's index; empty when the run publishes nothing. */
  readonly inbox: InboxRevision[];
  /** The version `<kit home>/current` names, undefined when none is. */
  readonly current: string | undefined;
}

/**
 * When the follower looks at its files again (T5758). A look stamps each file every document reads, which over a
 * tree of teams is hundreds of files, so an idle follower looks only once a watched folder tells of a change, or
 * every second while any folder it reads cannot be watched, and in any case every {@link EVENTS_FALLBACK_MS}, for a
 * change the system did not tell of. The folders are those the last look reached, watched again whenever they differ.
 * `teamrig serve` runs the same looks for each followed team (docs/design/serve.md, Events).
 */
export class Looks {
  private readonly runtime: Pick<CliRuntime, 'folderSignals' | 'clock'>;
  private readonly reached: ReachedFolders;
  private readonly sources: ReadonlyMap<DocumentName, DocumentSource>;
  private readonly inboxes: ReadonlyMap<string, DocumentSource>;
  private readonly current: CurrentVersionReader;
  private watch: FolderWatch | undefined;
  private folders: readonly string[] = [];
  private signalled = false;
  private lastLookAt = 0;

  constructor(
    runtime: Pick<CliRuntime, 'folderSignals' | 'clock'>,
    reached: ReachedFolders,
    sources: ReadonlyMap<DocumentName, DocumentSource>,
    inboxes: ReadonlyMap<string, DocumentSource>,
    kitHome: string,
  ) {
    this.runtime = runtime;
    this.reached = reached;
    this.sources = sources;
    this.inboxes = inboxes;
    this.current = new CurrentVersionReader(reached, kitHome);
  }

  /** Whether a look is due now. */
  due(): boolean {
    const unwatched = this.watch === undefined || this.watch.unwatched().length > 0;
    return this.signalled || unwatched || this.runtime.clock.now() - this.lastLookAt >= EVENTS_FALLBACK_MS;
  }

  /**
   * Every document's revision now and the version `<kit home>/current` names, watching the folders this look reached
   * when they differ from the last look's: the kit home's among them, so an install wakes the follower as a change does.
   */
  async look(): Promise<Look> {
    this.signalled = false;
    const { value, folders } = await this.reached.record(async () => ({
      revisions: await revisionsOf(this.sources),
      inbox: await inboxRevisionsOf(this.inboxes),
      current: await this.current.version(),
    }));
    this.lastLookAt = this.runtime.clock.now();
    if (this.watch === undefined || !sameFolders(folders, this.folders)) {
      this.watch?.close();
      this.folders = folders;
      this.watch = this.runtime.folderSignals.watch(folders, () => {
        this.signalled = true;
      });
      // A change after this look stamped its file but before its folder was watched would go untold: look once more.
      this.signalled = true;
    }
    return value;
  }

  close(): void {
    this.watch?.close();
    this.watch = undefined;
  }
}

function sameFolders(one: readonly string[], other: readonly string[]): boolean {
  return one.length === other.length && one.every((folder, index) => folder === other[index]);
}

/**
 * A follower's request from its arguments: `events`' own command line, or a query `teamrig serve` maps onto the same
 * flags, so both are held to the same checks.
 */
export function followRequestOf(args: ParsedArgs, env: Env): ReadRequest {
  const [extra] = args.positionals;
  if (extra !== undefined) {
    throw new UsageError(`unexpected "${extra}": events names its documents with --documents`);
  }
  if (!args.switches.has('json')) {
    throw new UsageError('events answers only as JSON in interface 1: add --json');
  }
  const documents = documentsOf(args.flags.get('documents'), args.flags.has('task'));
  return { documents, ...scopeFlagsOf(args, env), ...documentFlagsOf(args, documents), unless: new Map(), speaks: undefined };
}

/** The flags `--publish` refuses: it publishes one team-wide view of its own team, never one reader's. */
const PUBLISH_REFUSES = ['documents', 'team', 'owner', 'conversation', 'task', 'range'] as const;

/** A publisher's request: the published documents, the inbox too when `--session` names whose to follow. */
function publishRequestOf(args: ParsedArgs, runtime: CliRuntime): ReadRequest {
  const refused = PUBLISH_REFUSES.find((flag) => args.flags.has(flag));
  if (refused !== undefined) {
    throw new UsageError(`--publish publishes its own team's team-wide documents (${PUBLISHED_DOCUMENTS.join(', ')}): drop --${refused}`);
  }
  const request = followRequestOf(args, runtime.env);
  return { ...request, documents: request.session === undefined ? PUBLISHED_DOCUMENTS : [...PUBLISHED_DOCUMENTS, 'inbox'] };
}

/**
 * `--documents`: the documents to follow, each once. With the flag left out, every document of the interface, but
 * `history` only when `--task` names its task: `history` is one task's, so with no task it would refuse the whole run.
 */
function documentsOf(typed: string | undefined, taskNamed: boolean): readonly DocumentName[] {
  if (typed === undefined) {
    return taskNamed ? DOCUMENTS : DOCUMENTS.filter((name) => name !== 'history');
  }
  const documents: DocumentName[] = [];
  for (const name of typed.split(',')) {
    if (!isDocumentName(name)) {
      throw new UsageError(`${DOCUMENTS_FORM}; got "${name}"`);
    }
    if (documents.includes(name)) {
      throw new UsageError(`--documents names ${name} twice`);
    }
    documents.push(name);
  }
  return documents;
}

/**
 * Each followed document with its revision now. A document whose files could not be stamped (a permission refused,
 * a disk gone) is named with no revision, which differs from any it held: the reader then reads it and is told why.
 */
async function revisionsOf(sources: ReadonlyMap<DocumentName, DocumentSource>): Promise<DocumentRevision[]> {
  const revisions: DocumentRevision[] = [];
  for (const [document, source] of sources) {
    revisions.push({ document, revision: await revisionOrNull(source) });
  }
  return revisions;
}

/** Each session's inbox revision, by the same rule: a stamp refused names the inbox with no revision. */
async function inboxRevisionsOf(inboxes: ReadonlyMap<string, DocumentSource>): Promise<InboxRevision[]> {
  const revisions: InboxRevision[] = [];
  for (const [session, source] of inboxes) {
    revisions.push({ session, revision: await revisionOrNull(source) });
  }
  return revisions;
}

async function revisionOrNull(source: DocumentSource): Promise<string | null> {
  try {
    return revisionOf(await source.parts());
  } catch {
    return null;
  }
}
