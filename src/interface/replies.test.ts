import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { cutText, repliesBody, type Connector, type RepliesBody, type ReplyInput } from './index.ts';

/** A text the shipped shapes take for a secret, built here so no secret-shaped line sits in the repository. */
const SECRET = ['pass', 'word', '=', 'hunter2'].join('');
const SINCE = Date.parse('2030-01-08T08:00:00.000Z');
const HOUR = 3_600_000;

/** A tracker whose refs are `gh:<item>`, its pages under one https address. */
const TRACKER: Connector = {
  id: 'github',
  name: 'GitHub',
  itemOf(ref: string): { id: string; url: string | null } | undefined {
    if (!ref.startsWith('gh:')) {
      return undefined;
    }
    const id = ref.slice('gh:'.length);
    return { id, url: `https://tracker.example/${id}` };
  },
};

function reply(ref: string, changes: Partial<ReplyInput> = {}): ReplyInput {
  return {
    ref,
    kind: 'bug',
    title: `Thread ${ref}`,
    author: 'stranger',
    active: false,
    owner: 'alpha',
    assignedTo: null,
    answerer: 'alpha',
    since: SINCE,
    due: SINCE + 24 * HOUR,
    ...changes,
  };
}

function body(...rows: ReplyInput[]): RepliesBody {
  return repliesBody({ rows, connectors: [TRACKER], shapes: new SecretScanner() });
}

describe('repliesBody (T6504)', () => {
  it('serves each owed reply with its tracker page, outside title and author, answerer and ISO times', () => {
    const answer = body(reply('gh:acme/web#9', { kind: 'pull', active: true, assignedTo: 'bravo', answerer: 'bravo', due: SINCE + 6 * HOUR }));
    assert.deepEqual(answer, {
      replies: [
        {
          ref: {
            text: 'gh:acme/web#9',
            connector: { id: 'github', name: 'GitHub' },
            id: 'acme/web#9',
            label: { text: 'acme/web#9', source: 'outside' },
            url: 'https://tracker.example/acme/web#9',
          },
          kind: 'pull',
          title: { text: 'Thread gh:acme/web#9', source: 'outside' },
          author: { text: 'stranger', source: 'outside' },
          active: true,
          owner: 'alpha',
          assignedTo: 'bravo',
          answerer: 'bravo',
          waitingSince: '2030-01-08T08:00:00.000Z',
          due: '2030-01-08T14:00:00.000Z',
        },
      ],
      cuts: [],
    });
  });

  it('keeps the order it was given, and a ref no tracker knows as its text alone', () => {
    const answer = body(reply('gh:acme/web#2'), reply('jira:OPS-4'));
    assert.deepEqual(
      answer.replies.map((served) => [served.ref.text, served.ref.url]),
      [
        ['gh:acme/web#2', 'https://tracker.example/acme/web#2'],
        ['jira:OPS-4', null],
      ],
    );
  });

  it('cuts a title or author shaped like a secret and names the reply by its ref', () => {
    const shape = new SecretScanner().find(SECRET)?.description;
    assert.ok(shape !== undefined, 'the shipped shapes know the test secret');
    const answer = body(reply('gh:acme/web#9', { title: SECRET, author: SECRET }));
    const [served] = answer.replies;
    assert.deepEqual([served?.title.text, served?.author.text], [cutText(shape), cutText(shape)]);
    assert.deepEqual(answer.cuts, [
      { id: 'gh:acme/web#9', field: 'title', shape },
      { id: 'gh:acme/web#9', field: 'author', shape },
    ]);
    assert.ok(!JSON.stringify(answer).includes(SECRET));
  });

  it('names a reply whose ref is cut by its place, so the cut never repeats the ref', () => {
    const shape = new SecretScanner().find(SECRET)?.description;
    assert.ok(shape !== undefined, 'the shipped shapes know the test secret');
    const answer = body(reply('gh:acme/web#1'), reply(`gh:${SECRET}`, { title: 'A plain title' }));
    assert.deepEqual(answer.cuts, [{ id: 'row 2', field: 'ref', shape }]);
    assert.equal(answer.replies[1]?.ref.url, null);
    assert.ok(!JSON.stringify(answer).includes(SECRET));
  });

  it('serves no reply when none is owed', () => {
    assert.deepEqual(body(), { replies: [], cuts: [] });
  });
});
