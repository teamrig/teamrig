import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isWritePlace } from '../core/write-places.ts';
import { deliveryWritePlacesOf } from '../delivery/write-places.ts';
import { deliveryWriteGuardReply } from '../hooks/delivery-write-guard.ts';
import { hookEventOf } from '../testing/host.ts';
import { chatDirOf, chatWritePlacesOf } from './places.ts';

/** #2806: the outbox speaks as the lead, so a session's file tool writes nothing in a team's chat folder. */
const PATHS = { home: 'C:/kit/teams/app', state: 'C:/kit/teams/app/state', kitHome: 'C:/kit' } as const;
const PLACES = chatWritePlacesOf(PATHS);
/** Every file the chat keeps: the outbox and the notice table (service.ts, table.ts), the lock and its takeover (core/lock.ts). */
const FILES = ['outbox.json', 'notices.jsonl', 'outbox.lock', 'outbox.lock.takeover'];

const write = (file_path: string, cwd?: string) => hookEventOf({ hook_event_name: 'PreToolUse', tool_name: 'Write', tool_input: { file_path, content: '{}' }, ...(cwd === undefined ? {} : { cwd }) });

describe('chatWritePlacesOf (#2806)', () => {
  it('holds each chat file, by any slash, case or `..`, and one named from the folder the call runs in', () => {
    for (const file of FILES) {
      const spellings: readonly (readonly [string, string?])[] = [
        [join(chatDirOf(PATHS), file)],
        [`C:\\kit\\teams\\app\\state\\chat\\${file}`],
        [`c:/KIT/Teams/App/State/Chat/${file.toUpperCase()}`],
        [`C:/kit/teams/app/notes/../state/chat/${file}`],
        [`state/chat/${file}`, 'C:/kit/teams/app'],
        [`..\\state\\chat\\${file}`, 'C:/kit/teams/app/notes'],
        [file, 'C:/kit/teams/app/state/chat'],
      ];
      for (const [path, cwd] of spellings) {
        assert.equal(deliveryWriteGuardReply(write(path, cwd), PLACES)?.verdict?.kind, 'deny', `${path} from ${cwd ?? 'nowhere'}`);
      }
    }
  });

  it('holds a file added to the folder later, and the name of the folder itself', () => {
    assert.equal(isWritePlace('C:/kit/teams/app/state/chat/new/a.json', PLACES), true);
    assert.equal(isWritePlace('C:/kit/teams/app/state/chat', PLACES), true);
  });

  it("leaves the team's other files, a longer name and a project's own chat folder open", () => {
    for (const path of ['C:/kit/teams/app/state/chats/a.json', 'C:/kit/teams/app/state/chat.md', 'C:/kit/teams/app/notes/chat/outbox.json', 'C:/work/app/src/chat/outbox.ts']) {
      assert.equal(isWritePlace(path, PLACES), false, path);
    }
  });

  it("refuses in the words of the set the file is of, beside the delivery queue's", () => {
    const sets = [deliveryWritePlacesOf({ queue: {} }, PATHS), PLACES];
    const reasonOf = (path: string): string => deliveryWriteGuardReply(write(path), ...sets)?.verdict?.reason ?? '';
    assert.match(reasonOf('C:/kit/teams/app/state/chat/outbox.json'), /^teamrig chat guard: this Write writes .+, a file of a team's chat notices\. Only the teamrig CLI writes a team's chat folder/);
    assert.match(reasonOf('C:/kit/teams/app/state/deploys/ledger.jsonl'), /^teamrig delivery guard: this Write writes .+, a file of the delivery queue\. /);
  });
});
