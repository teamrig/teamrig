import { isChatCredentialDigest, type ChatPort, type ChatStart } from '../plugin-api/chat.ts';

/**
 * Starts the configured chat connectors (#2473 slice 1) and says which may send. The three credential results are told
 * apart: a missing or a locked credential waits and is read again at the next start; only a refused one ends the
 * connector, until the owner changes it; a conflict (another reader holds the credential) is an alarm and the
 * connector waits. An app that cannot be reached waits too: it says nothing of the credential. Each outcome but ready
 * is one line for the lead.
 */

export type StartOutcome = 'ready' | 'waits' | 'ended';

export interface StartedChats {
  /** The connectors that may send now, by id. */
  readonly ready: Readonly<Record<string, ChatPort>>;
  readonly outcomes: Readonly<Record<string, StartOutcome>>;
  /** The digest of the credential each ready connector started with, by id; one that gave none, or no digest, is left out. */
  readonly credentials: Readonly<Record<string, string>>;
  /** One line for the lead for each connector not ready. */
  readonly lines: readonly string[];
}

function outcomeOf(start: ChatStart): StartOutcome {
  switch (start.kind) {
    case 'ready':
      return 'ready';
    case 'credential-refused':
      return 'ended';
    case 'conflict':
    case 'credential-missing':
    case 'credential-locked':
    case 'unreachable':
      return 'waits';
  }
}

function lineOf(id: string, start: ChatStart): string | undefined {
  switch (start.kind) {
    case 'ready':
      return undefined;
    case 'conflict':
      return `chat connector ${id}: another reader holds its credential (${start.reason}); it may have leaked, so it waits until that is settled`;
    case 'credential-missing':
      return `chat connector ${id}: its credential ${start.name} is not saved yet; it waits and reads it again at the next start`;
    case 'credential-locked':
      return `chat connector ${id}: its credential store is locked (${start.reason}); it waits and reads it again at the next start`;
    case 'unreachable':
      return `chat connector ${id}: its app could not be reached (${start.reason}); it waits and tries again at the next start`;
    case 'credential-refused':
      return `chat connector ${id}: the app refused its credential (${start.reason}); it sends nothing until the owner replaces it`;
  }
}

/** Starts each of `connectors`; one that throws waits as unreachable, since a throw says nothing of its credential. */
export async function startChats(connectors: Readonly<Record<string, ChatPort>>): Promise<StartedChats> {
  const ready: Record<string, ChatPort> = {};
  const outcomes: Record<string, StartOutcome> = {};
  const credentials: Record<string, string> = {};
  const lines: string[] = [];
  for (const [id, port] of Object.entries(connectors)) {
    let start: ChatStart;
    try {
      start = await port.start();
    } catch (error) {
      start = { kind: 'unreachable', reason: error instanceof Error ? error.message : String(error) };
    }
    outcomes[id] = outcomeOf(start);
    if (start.kind === 'ready') {
      ready[id] = port;
      if (start.credential !== undefined && isChatCredentialDigest(start.credential)) {
        credentials[id] = start.credential;
      }
    }
    const line = lineOf(id, start);
    if (line !== undefined) {
      lines.push(line);
    }
  }
  return { ready, outcomes, credentials, lines };
}
