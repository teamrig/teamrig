import { join } from 'node:path';
import { isRecord } from '../core/guards.ts';
import { isChatCredentialDigest, type ChatBody, type ChatPort, type ChatSend } from '../plugin-api/chat.ts';
import { testBody } from './notice.ts';
import { unsafeShape } from './redact.ts';
import { reasonLine, type ChatNoticeDeps } from './service.ts';

/**
 * One test notice when a chat connector starts with a credential it did not have before (#2473 slice 2), so the owner
 * who saved or changed it sees on the phone that it works. A connector keeps no state, so core keeps the digest of each
 * one's last credential in the team's chat state folder. The digest is written before the notice goes: two tabs that
 * start at once, or a send with no answer, never make it two. One that does not arrive is one line to the lead.
 */

export type CredentialTestDeps = Pick<ChatNoticeDeps, 'files' | 'lock' | 'clock' | 'dir' | 'team' | 'connectors' | 'tellLead' | 'scanner' | 'hostNames' | 'zone' | 'aliases' | 'leadName'>;

export function credentialSeenPath(dir: string): string {
  return join(dir, 'credentials.json');
}

/** The last digest of each connector, by id. A missing or unreadable file reads as none: the cost is one more test notice. */
async function readSeen(deps: CredentialTestDeps): Promise<Readonly<Record<string, string>>> {
  const text = await deps.files.read(credentialSeenPath(deps.dir));
  let parsed: unknown;
  try {
    parsed = text === undefined ? undefined : JSON.parse(text);
  } catch {
    return {};
  }
  const entries = isRecord(parsed) ? Object.entries(parsed) : [];
  return Object.fromEntries(entries.flatMap(([id, digest]) => (typeof digest === 'string' && isChatCredentialDigest(digest) ? [[id, digest]] : [])));
}

/** The ids of `credentials` whose digest is not the last one kept, each now kept. */
async function takeNew(credentials: Readonly<Record<string, string>>, deps: CredentialTestDeps): Promise<readonly string[]> {
  return deps.lock.run(async () => {
    const seen = await readSeen(deps);
    const fresh = Object.keys(credentials).filter((id) => seen[id] !== credentials[id]);
    if (fresh.length > 0) {
      await deps.files.write(credentialSeenPath(deps.dir), `${JSON.stringify({ ...seen, ...credentials })}\n`);
    }
    return fresh;
  });
}

async function sendTest(port: ChatPort, body: ChatBody, deps: CredentialTestDeps): Promise<ChatSend> {
  const unsafe = unsafeShape(body.text, deps);
  if (unsafe !== undefined) {
    return { kind: 'failed', reason: `held before sending: the message holds ${unsafe}` };
  }
  try {
    return await port.send(body);
  } catch (error) {
    return { kind: 'failed', reason: error instanceof Error ? error.message : String(error) };
  }
}

/** Sends the test notice of each connector whose digest in `credentials` is new; returns the ids it tried. */
export async function testNewCredentials(credentials: Readonly<Record<string, string>>, deps: CredentialTestDeps): Promise<readonly string[]> {
  if (Object.keys(credentials).length === 0) {
    return [];
  }
  const fresh = await takeNew(credentials, deps);
  for (const id of fresh) {
    const port = deps.connectors[id];
    if (port === undefined) {
      continue;
    }
    const result = await sendTest(port, testBody(deps.team, deps.clock.now(), deps), deps);
    if (result.kind !== 'sent') {
      const why = result.kind === 'retry-after' ? 'the app asked to wait' : `${result.kind}: ${reasonLine(result.reason, deps)}`;
      await deps.tellLead(`chat connector ${id} has a new credential, but its test notice is not known to have arrived (${why}); it is not sent again`);
    }
  }
  return fresh;
}
