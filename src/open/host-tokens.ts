import { writeAtomic, type Files } from '../core/files.ts';
import { isRecord } from '../core/guards.ts';
import type { Mutex, Sleep } from '../core/lock.ts';

/**
 * The wake tokens of every team's sessions in outside terminal hosts, in one file of the kit home (`HOST_TOKENS`). A
 * token lets its holder type a prompt into the session's pane, so it stands apart from the record of panes: the file is
 * the user's alone, the secret guard refuses a session's read of it and the install guard its write. None is kept in a
 * kit home that is not known to be private, as whoever can change the folder can put another file there. A token goes
 * when its pane's record ends.
 */
export interface HostToken {
  readonly team: string;
  readonly session: string;
  /** The host's name in the team's config. */
  readonly host: string;
  /** The host's own id of the pane the token wakes. */
  readonly pane: string;
  readonly token: string;
}

/** The token file: read it, and write it readable by the user alone from its creation. */
export interface HostTokenFile {
  read(): Promise<string | undefined>;
  writePrivate(text: string): Promise<void>;
}

/**
 * `unreadable`: the file is there and is not one teamrig can read. `refused`: the token is not one teamrig mints, or
 * the file's folder is not known to be the user's alone. `why` never holds a word of the file or the token.
 */
export type HostTokensChange = { readonly kind: 'done' } | { readonly kind: 'unreadable'; readonly why: string } | { readonly kind: 'refused'; readonly why: string };

/**
 * What a token must look like to be kept: the base64url text of 32 random bytes or more (`mintWakeToken`), which holds
 * letters of both cases. A short one or one of plain words could be guessed, and the redactor would not know it.
 */
const MINTED = /^(?=.*[a-z])(?=.*[A-Z])[\w-]{43,}$/;

const VERSION = 1;

/** User-only: read and write for the owner, nothing for anyone else. */
const PRIVATE_MODE = 0o600;

/** The token file at `path` on the real filesystem, written through a sibling created with {@link PRIVATE_MODE}. */
export function nodeHostTokenFile(path: string, files: Pick<Files, 'read'>, sleep: Sleep): HostTokenFile {
  return {
    read: () => files.read(path),
    writePrivate: (text) => writeAtomic(path, text, sleep, PRIVATE_MODE),
  };
}

function isText(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

function tokenOf(value: unknown): HostToken | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  const { team, session, host, pane, token } = value;
  return isText(team) && isText(session) && isText(host) && isText(pane) && isText(token) ? { team, session, host, pane, token } : undefined;
}

/** The tokens the text holds, or undefined when any part of it is not the file's. */
export function parseHostTokens(text: string): readonly HostToken[] | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(value) || value['version'] !== VERSION || !Array.isArray(value['tokens'])) {
    return undefined;
  }
  const tokens = value['tokens'].map(tokenOf).filter((token) => token !== undefined);
  return tokens.length === value['tokens'].length ? tokens : undefined;
}

export class HostTokens {
  private readonly file: HostTokenFile;
  private readonly lock: Mutex;
  private readonly folderProblem: () => Promise<string | undefined>;

  /** `folderProblem` says why the file's folder is not known to be the user's alone; undefined when it is. */
  constructor(file: HostTokenFile, lock: Mutex, folderProblem: () => Promise<string | undefined>) {
    this.file = file;
    this.lock = lock;
    this.folderProblem = folderProblem;
  }

  /**
   * Keeps the token of a session's pane, in place of the one an earlier pane of the session had. In a folder that is
   * not known to be private the earlier one goes all the same, as its pane is replaced, and the new one is not written.
   */
  async put(entry: HostToken): Promise<HostTokensChange> {
    if (!MINTED.test(entry.token)) {
      return { kind: 'refused', why: 'it is not a random one of 32 bytes or more' };
    }
    const others = (tokens: readonly HostToken[]): readonly HostToken[] => tokens.filter(({ team, session }) => team !== entry.team || session !== entry.session);
    // Judged before the lock, which every team shares: on Windows it starts PowerShell.
    const problem = await this.folderProblem();
    if (problem !== undefined) {
      await this.change(others);
      return { kind: 'refused', why: problem };
    }
    return this.change((tokens) => [...others(tokens), entry]);
  }

  /** Removes the token of a pane whose record ended; the one of a newer pane of the session stays. */
  drop(ended: Omit<HostToken, 'token'>): Promise<HostTokensChange> {
    return this.change((tokens) =>
      tokens.filter(({ team, session, host, pane }) => team !== ended.team || session !== ended.session || host !== ended.host || pane !== ended.pane),
    );
  }

  /** Writes what `next` makes of the tokens, under the lock, as the file serves every team; a file that does not read stays as it is. */
  private change(next: (tokens: readonly HostToken[]) => readonly HostToken[]): Promise<HostTokensChange> {
    return this.lock.run(async () => {
      const text = await this.file.read();
      const tokens = text === undefined ? [] : parseHostTokens(text);
      if (tokens === undefined) {
        return { kind: 'unreadable', why: "teamrig's file of wake tokens is not one it can read" };
      }
      const kept = next(tokens);
      // A drop that found nothing keeps the length; a put always writes, as its token is new.
      if (kept.length !== tokens.length || kept.some((token, index) => token !== tokens[index])) {
        await this.file.writePrivate(`${JSON.stringify({ version: VERSION, tokens: kept })}\n`);
      }
      return { kind: 'done' };
    });
  }
}
