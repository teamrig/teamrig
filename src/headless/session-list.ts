import type { Files } from '../core/files.ts';
import { isRecord, isStringArray, stringField, type JsonRecord } from '../core/guards.ts';
import { InOrder } from '../core/in-order.ts';
import { toJsonlLine, writableObject } from '../core/jsonl.ts';
import type { DriverStart } from '../ports/host/driver.ts';
import type { StartSandbox } from '../ports/host/session-launcher.ts';
import { HEADLESS_FORMAT } from './records.ts';

/** A session the runner owns, with all a restarted runner needs to go on in it. */
export interface OwnedSession {
  readonly id: string;
  /** The id of the AI CLI it runs on. */
  readonly host: string;
  /** How it was started; its `resume` is `conversation`. */
  readonly start: Omit<DriverStart, 'resume'>;
  /** The host's id of its conversation; undefined until the host told it. */
  readonly conversation: string | undefined;
}

export interface OwnedSessions {
  readonly sessions: readonly OwnedSession[];
  /** Whether the file, or an entry of it, could not be read, so a session may be missing here: say so, never pass over it. */
  readonly damaged: boolean;
}

const SANDBOXES: readonly StartSandbox[] = ['read-only', 'workspace-write', 'none'];

/** The words a start may leave to the host. */
const OPTIONAL_WORDS = ['name', 'model', 'effort', 'settingsFile', 'approval'] as const;

/**
 * The start an entry holds; undefined when any part of it is damaged. A part read as "the host's own" for want of a
 * readable value could start the session looser than its team asked, so none is.
 */
function startOf(value: unknown): OwnedSession['start'] | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const folder = stringField(value, 'folder');
  const sandbox = SANDBOXES.find((known) => known === value['sandbox']);
  const { network, pinsInConfig, writeFolders } = value;
  const wordsRead = OPTIONAL_WORDS.every((key) => value[key] === undefined || typeof value[key] === 'string');
  const sandboxRead = value['sandbox'] === undefined || sandbox !== undefined;
  if (folder === undefined || !wordsRead || !sandboxRead || (network !== undefined && typeof network !== 'boolean') || typeof pinsInConfig !== 'boolean' || !isStringArray(writeFolders)) {
    return undefined;
  }
  return {
    folder,
    name: stringField(value, 'name'),
    model: stringField(value, 'model'),
    effort: stringField(value, 'effort'),
    settingsFile: stringField(value, 'settingsFile'),
    sandbox,
    approval: stringField(value, 'approval'),
    network,
    pinsInConfig,
    writeFolders,
  };
}

/** The session `value` holds; undefined when any part of it is damaged. */
export function ownedOf(value: unknown): OwnedSession | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const id = stringField(value, 'id');
  const host = stringField(value, 'host');
  const start = startOf(value['start']);
  const conversation = stringField(value, 'conversation');
  const conversationRead = value['conversation'] === undefined || conversation !== undefined;
  return id === undefined || host === undefined || start === undefined || !conversationRead ? undefined : { id, host, start, conversation };
}

function ownedIn(record: JsonRecord | undefined): OwnedSessions {
  const entries: unknown = record?.['sessions'];
  if (!Array.isArray(entries)) {
    return { sessions: [], damaged: true };
  }
  const sessions = entries.map(ownedOf).filter((session) => session !== undefined);
  return { sessions, damaged: sessions.length < entries.length };
}

/** The sessions the team's runner owns, one small file (T7985). Its one writer is that runner. */
export class SessionList {
  private readonly files: Files;
  private readonly path: string;
  private readonly order = new InOrder();

  /** `path` is TeamPaths.headlessSessions. */
  constructor(files: Files, path: string) {
    this.files = files;
    this.path = path;
  }

  /** The sessions listed once every write asked for so far is done; rejects for a list a newer teamrig wrote. */
  read(): Promise<OwnedSessions> {
    return this.order.run(() => this.readNow());
  }

  /** Lists `session`, in place of an entry of the same id. */
  put(session: OwnedSession): Promise<void> {
    return this.change((sessions) => {
      const at = sessions.findIndex(({ id }) => id === session.id);
      return at === -1 ? [...sessions, session] : sessions.with(at, session);
    });
  }

  /** Takes the session `id` off the list; nothing when it is not on it. */
  remove(id: string): Promise<void> {
    return this.change((sessions) => sessions.filter((session) => session.id !== id));
  }

  private change(next: (sessions: readonly OwnedSession[]) => readonly OwnedSession[]): Promise<void> {
    return this.order.run(async () => {
      const { sessions } = await this.readNow();
      await this.files.write(this.path, toJsonlLine({ v: HEADLESS_FORMAT, sessions: next(sessions) }));
    });
  }

  private async readNow(): Promise<OwnedSessions> {
    const text = await this.files.read(this.path);
    return text === undefined ? { sessions: [], damaged: false } : ownedIn(writableObject(this.path, text, HEADLESS_FORMAT));
  }
}
