import assert from 'node:assert/strict';
import type { FolderEntry, SessionTranscripts, TranscriptFiles, TranscriptPlaces } from '../../plugin-api/index.ts';
import { defineContract, type ContractCase, type Subject } from '../contract.ts';

/**
 * What a host's transcript files port sees: the places it finds and reads its transcripts through, the person's home,
 * the one session a case names, and that session's transcript text as the world grows it.
 */
export interface TranscriptFilesWorld {
  readonly places: TranscriptPlaces;
  readonly userHome: string;
  /** The session `fileOf()` names a handle for. */
  readonly session: string;
  /** Writes the session's transcript as the host's own form of these ordered messages; more messages grow it at the end. */
  write(messages: readonly string[]): void;
}

export type TranscriptFilesSubject = Subject<TranscriptFiles, TranscriptFilesWorld>;
export type TranscriptFilesCase = ContractCase<TranscriptFiles, TranscriptFilesWorld, 'host'>;

function sameBytes(actual: Uint8Array, expected: Uint8Array, what: string): void {
  assert.deepEqual([...actual], [...expected], what);
}

/** What every host's transcript files port must do with the handles it names. */
const CASES: readonly TranscriptFilesCase[] = [
  {
    id: 'transcript-files.content-stable',
    title: 'reads a handle its files name in parts the same as whole, and keeps the earlier bytes as the session grows',
    features: ['budget.transcripts', 'sessions.resume', 'sessions.carry'],
    run: async ({ port, world }) => {
      world.write(['first message', 'second message with a caf\u00e9']);
      const sessions = port.of(world.places, world.userHome);
      assert.ok(sessions !== undefined, 'the host finds no session transcripts for the person');
      const reader = port.content?.(world.places, world.userHome);
      if (reader === undefined) {
        // Hosts whose transcripts are files on disk leave content out; the core reads those handles as paths.
        return;
      }
      const handle = await sessions.fileOf(world.session, undefined);
      assert.ok(handle !== undefined && handle !== '', 'the host names no handle for its session');
      const size = await reader.size(handle);
      assert.ok(size !== undefined && size > 0, 'the handle has no bytes');
      const whole = await reader.read(handle, 0, size);
      assert.equal(whole.length, size, 'one read of the handle did not give its size in bytes');
      const cut = Math.max(1, Math.floor(size / 2));
      const head = await reader.read(handle, 0, cut);
      const tail = await reader.read(handle, cut, size - cut);
      sameBytes(head, whole.subarray(0, cut), 'the first part of the handle read differently from one read');
      sameBytes(tail, whole.subarray(cut), 'the second part of the handle read differently from one read');
      sameBytes(new Uint8Array([...head, ...tail]), whole, 'two parts of the handle do not make the whole');
      const before = await reader.changedAt(handle);
      assert.ok(before !== undefined, 'the handle tells no changedAt');
      world.write(['first message', 'second message with a caf\u00e9', 'third message']);
      // A new read starts with the host lookup that lists the sessions again; content reads use that list.
      assert.equal(await sessions.fileOf(world.session, undefined), handle, 'the grown session changed the handle its files name');
      const newSize = await reader.size(handle);
      assert.ok(newSize !== undefined && newSize > size, 'the grown handle did not grow in size');
      const earlier = await reader.read(handle, 0, size);
      sameBytes(earlier, whole, 'growing the session changed the earlier bytes of the handle');
      const more = await reader.read(handle, size, newSize - size);
      assert.equal(more.length, newSize - size, 'the bytes added by growth are not at the end of the handle');
      assert.notEqual(await reader.changedAt(handle), before, 'the handle changedAt did not change when the session grew');
    },
  },
];

const NO_ENTRIES: readonly FolderEntry[] = [];

/** Places that hold nothing: liars read none of it. */
const BLANK_PLACES: TranscriptPlaces = {
  entries: async () => NO_ENTRIES,
  changedAt: async () => undefined,
  read: async () => new Uint8Array(0),
};

const BLANK_WORLD: TranscriptFilesWorld = {
  places: BLANK_PLACES,
  userHome: '',
  session: 'session-one',
  write: () => undefined,
};

const EMPTY_SESSIONS: SessionTranscripts = {
  sessionsSince: async () => [],
  fileOf: async () => undefined,
  resumeFileOf: async () => undefined,
  newestIn: async () => undefined,
  lastWriteOf: async () => undefined,
  resumeFolderOf: () => undefined,
};

/** A liar that claims the port and names no transcript handle. */
export function nothingTranscriptFiles(): TranscriptFilesSubject {
  return { world: BLANK_WORLD, port: { of: () => undefined } };
}

/** A liar that names a handle and returns one byte whatever range or session it is asked for. */
export function yesTranscriptFiles(): TranscriptFilesSubject {
  const sessions: SessionTranscripts = { ...EMPTY_SESSIONS, fileOf: async () => 'handle-one' };
  return {
    world: BLANK_WORLD,
    port: {
      of: () => sessions,
      content: () => ({
        size: async () => 1,
        changedAt: async () => 1,
        read: async (_handle, offset) => (offset === 0 ? new Uint8Array([65]) : new Uint8Array(0)),
      }),
    },
  };
}

/** What every host's transcript files port must do with the handles `of()` names. */
export const TRANSCRIPT_FILES_CONTRACT = defineContract<TranscriptFiles, TranscriptFilesWorld, 'host'>({
  port: 'transcript-files',
  side: 'host',
  cases: CASES,
  liars: [nothingTranscriptFiles, yesTranscriptFiles],
});
