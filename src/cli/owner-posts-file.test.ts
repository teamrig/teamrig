import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type { FileBytes } from '../core/file-bytes.ts';
import type { JsonRecord } from '../core/guards.ts';
import { cardDigest } from '../register/card-digest.ts';
import type { DecisionCard } from '../register/card.ts';
import type { OwnerPosts } from '../register/owner-posts.ts';
import { readEvents } from '../register/snapshot.ts';
import { TEST_CARD, TEST_CARD_FLAGS } from '../testing/card.ts';
import { APP, CliHarness, EVENTS_PATH, type CliResult, type RunOptions } from '../testing/cli-harness.ts';
import { ok } from '../testing/hired-team.ts';
import { memoryFileBytes } from '../testing/memory-files.ts';
import { EXIT } from './runtime.ts';

const LIST = join(APP, 'private-list.json');
const REPLY = join(APP, 'replies', 'private-reply.md');
const TEXT = 'Thanks for the report.\nThe fix ships this week.\n';

/** One backslash, and characters nobody sees, built at runtime so this file holds none of them. */
const BACKSLASH = String.fromCodePoint(0x5c);
const RLO = String.fromCodePoint(0x202e);
const ZERO_WIDTH = String.fromCodePoint(0x200b);
const BYTE_ORDER_MARK = String.fromCodePoint(0xfeff);

/** A text on another host's share, in both slashes, and by its device path. */
const SHARES: readonly string[] = [
  `${BACKSLASH}${BACKSLASH}host${BACKSLASH}share${BACKSLASH}private-reply.md`,
  '//host/share/private-reply.md',
  `${BACKSLASH}${BACKSLASH}?${BACKSLASH}UNC${BACKSLASH}host${BACKSLASH}share${BACKSLASH}private-reply.md`,
];
const OFF_HOST = "is not on one of this host's drives: copy the file to one and name it there";

const ROW: JsonRecord = {
  tracker: 'forge',
  repository: 'acme/shop',
  kind: 'issue',
  thread: '12',
  account: { id: '1001', name: 'Olive Owner' },
  action: 'comment',
  file: join('replies', 'private-reply.md'),
};

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/** A team whose lead holds T1, in progress, with REPLY on disk holding `text`. */
async function team(text = TEXT): Promise<CliHarness> {
  const kit = new CliHarness();
  ok(await kit.run(['add', '--title', 'Answer the report', '--description', 'what and why', '--priority', 'p2', '--session', 'lead']));
  ok(await kit.run(['set', 'T1', '--status', 'in-progress', '--session', 'lead']));
  await kit.files.write(REPLY, text);
  return kit;
}

/** `set T1` on the owner's approval, with `--posts <typed>`. */
function ask(kit: CliHarness, typed = 'private-list.json', options: RunOptions = {}): Promise<CliResult> {
  return kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:owner', '--note', 'the reply', ...TEST_CARD_FLAGS, '--posts', typed, '--session', 'lead'], options);
}

/** The bytes of `kit`'s files, with the path of each read kept in `reads`. */
function countedBytes(kit: CliHarness): { readonly fileBytes: FileBytes; readonly reads: string[] } {
  const bytes = memoryFileBytes(kit.files);
  const reads: string[] = [];
  const read: FileBytes['read'] = (path) => {
    reads.push(path);
    return bytes.read(path);
  };
  return { fileBytes: { ...bytes, read }, reads };
}

/** `ask` with LIST holding `list` as JSON. */
async function askWith(kit: CliHarness, list: unknown): Promise<CliResult> {
  await kit.files.write(LIST, JSON.stringify(list));
  return ask(kit);
}

/** The posts the register's last event put on the card. */
function postsOf(kit: CliHarness): OwnerPosts {
  const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
  assert.ok(event?.type === 'status' && event.card?.posts !== undefined);
  return event.card.posts;
}

/** Refused in exactly `reason`, so with no path and no text of a file in it, and with nothing written. */
async function assertRefusal(kit: CliHarness, asked: () => Promise<CliResult>, reason: string): Promise<void> {
  const before = kit.files.get(EVENTS_PATH);
  const result = await asked();
  assert.equal(result.code, EXIT.refused, [...result.stdout, ...result.stderr].join('\n'));
  assert.deepEqual(result.stdout, [`REFUSED ${reason}`]);
  assert.doesNotMatch([...result.stdout, ...result.stderr].join('\n'), /private-|Thanks/);
  assert.equal(kit.files.get(EVENTS_PATH), before);
}

describe('set --posts: the texts are pinned as they are now (T8018)', () => {
  it("keeps each row with its file absolute and its text's sha256, for 24 hours when hours is left out", async () => {
    const kit = await team();
    ok(await askWith(kit, { posts: [ROW] }));
    assert.deepEqual(postsOf(kit), { rows: [{ ...ROW, file: REPLY, sha256: sha256(TEXT) }], hours: 24 });
  });

  it('keeps the hours given, and refuses more than a day', async () => {
    const kit = await team();
    await assertRefusal(kit, () => askWith(kit, { hours: 25, posts: [ROW] }), 'the --posts list: posts hours is not a whole number from 1 to 24');
    ok(await askWith(kit, { hours: 2, posts: [ROW] }));
    assert.equal(postsOf(kit).hours, 2);
  });
});

describe('set --posts: a list that names no exact posts is refused', () => {
  it('refuses a list that is missing, not JSON, or holds no list of posts', async () => {
    const kit = await team();
    await assertRefusal(kit, () => ask(kit), 'the --posts list: no file is there');
    await kit.files.write(LIST, 'Thanks, not JSON');
    await assertRefusal(kit, () => ask(kit), 'the --posts list is not JSON');
    await assertRefusal(kit, () => askWith(kit, [ROW]), 'the --posts list needs posts as a list');
    await assertRefusal(kit, () => askWith(kit, { posts: ROW }), 'the --posts list needs posts as a list');
  });

  it('refuses no posts, and more than ten before any of their texts is read', async () => {
    const kit = await team();
    await assertRefusal(kit, () => askWith(kit, { posts: [] }), 'the --posts list has 0 posts: a card asks for 1 to 10');
    const many = Array.from({ length: 11 }, () => ({ ...ROW, file: 'private-none.md' }));
    await assertRefusal(kit, () => askWith(kit, { posts: many }), 'the --posts list has 11 posts: a card asks for 1 to 10');
  });

  it('refuses a part it does not take, a typed sha256 too, never repeating it', async () => {
    const kit = await team();
    const row = 'has a part it does not take: it takes tracker, repository, kind, thread, account, action, file';
    await assertRefusal(kit, () => askWith(kit, { posts: [ROW], 'private-part': 1 }), 'the --posts list has a part it does not take: it takes hours, posts');
    await assertRefusal(kit, () => askWith(kit, { posts: [ROW, { ...ROW, thread: '13', sha256: sha256(TEXT) }] }), `post 2 ${row}`);
    const account = { id: '1001', name: 'Olive Owner', 'private-part': 1 };
    await assertRefusal(kit, () => askWith(kit, { posts: [{ ...ROW, account }] }), "post 1's account has a part it does not take: it takes id, name");
  });

  it('names a bad row by its number: no object, no file, a kind outside the closed list, the same post twice', async () => {
    const kit = await team();
    await assertRefusal(kit, () => askWith(kit, { posts: [ROW, 'private-row'] }), 'post 2 is not an object');
    await assertRefusal(kit, () => askWith(kit, { posts: [{ ...ROW, file: ' ' }] }), 'post 1 needs file: the path of the file that holds its text');
    await assertRefusal(kit, () => askWith(kit, { posts: [{ ...ROW, kind: 'private-kind' }] }), 'the --posts list: post 1: kind is none of issue, change-request, advisory');
    await assertRefusal(kit, () => askWith(kit, { posts: [ROW, ROW] }), 'the --posts list: post 2: the same text at the same place as post 1');
  });

  it('takes a blank path as a usage error', async () => {
    const kit = await team();
    assert.equal((await ask(kit, ' ')).code, EXIT.usage);
  });
});

describe('set --posts: a text nobody could check is refused', () => {
  it('refuses a missing file, a blank one, one with a byte-order mark and one that is not UTF-8', async () => {
    const kit = await team();
    const list = { posts: [ROW] };
    await assertRefusal(kit, () => askWith(kit, { posts: [{ ...ROW, file: 'private-none.md' }] }), "post 1's text: no file is there");
    await kit.files.write(REPLY, ' \n');
    await assertRefusal(kit, () => askWith(kit, list), "post 1's text is blank");
    await kit.files.write(REPLY, `${BYTE_ORDER_MARK}${TEXT}`);
    await assertRefusal(kit, () => askWith(kit, list), "post 1's text starts with a byte-order mark: save it as UTF-8 without one");
    await kit.files.writeBytes(REPLY, Uint8Array.from([0xff, 0xfe, 0x41]), false);
    await assertRefusal(kit, () => askWith(kit, list), "post 1's text is not UTF-8 text");
  });

  it("says a failed read in its own words, as the system's error quotes the path", async () => {
    const kit = await team();
    kit.files.denyRead(REPLY);
    await assertRefusal(kit, () => askWith(kit, { posts: [ROW] }), "post 1's text cannot be read");
  });

  it('refuses a file the secret guard keeps, as a text and as the list, before it is read', async () => {
    const kit = await team();
    const kept = 'is a file the secret guard keeps (secretGuard.paths): it is never read or posted';
    await assertRefusal(kit, () => askWith(kit, { posts: [{ ...ROW, file: '.env' }] }), `post 1's text ${kept}`);
    await assertRefusal(kit, () => ask(kit, '.env'), `the --posts list ${kept}`);
  });
});

describe("--posts: a path off this host's drives is refused before any read (T8018)", () => {
  it('refuses the list with nothing read, and a text with only the list read, on set and on update', async () => {
    const kit = await team();
    ok(await askWith(kit, { posts: [ROW] }));
    const { fileBytes, reads } = countedBytes(kit);
    const update = (typed: string): Promise<CliResult> => kit.run(['update', 'T1', '--posts', typed, '--session', 'lead'], { fileBytes });
    for (const share of SHARES) {
      await assertRefusal(kit, () => ask(kit, share, { fileBytes }), `the --posts list ${OFF_HOST}`);
      await assertRefusal(kit, () => update(share), `the --posts list ${OFF_HOST}`);
      assert.deepEqual(reads, []);
      await kit.files.write(LIST, JSON.stringify({ posts: [{ ...ROW, file: share }] }));
      await assertRefusal(kit, () => ask(kit, 'private-list.json', { fileBytes }), `post 1's text ${OFF_HOST}`);
      await assertRefusal(kit, () => update('private-list.json'), `post 1's text ${OFF_HOST}`);
      assert.deepEqual(reads.splice(0), [LIST, LIST]);
    }
  });
});

describe('update --posts: a card edit pins the texts again', () => {
  it('replaces the posts of a waiting card alone, so the digest read before no longer answers it', async () => {
    const kit = await team();
    ok(await askWith(kit, { posts: [ROW] }));
    const old = digestOf(postsOf(kit));
    await kit.files.write(REPLY, 'Another reply');
    ok(await kit.run(['update', 'T1', '--posts', 'private-list.json', '--note', 'a shorter reply', '--session', 'lead']));
    const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.ok(event?.type === 'update' && event.card?.posts !== undefined);
    assert.equal(event.card.posts.rows[0]?.sha256, sha256('Another reply'));
    assert.equal(event.card.question, TEST_CARD.question);
    assert.notEqual(digestOf(event.card.posts), old);
  });
});

/** The digest of the card `ask` writes, with `posts` on it. */
function digestOf(posts: OwnerPosts): string {
  const card: DecisionCard = { ...TEST_CARD, posts };
  return cardDigest(card);
}

/** A team whose T1 waits on the owner's approval of ROW with `text`, and the digest of its card. */
async function asked(text = TEXT): Promise<{ readonly kit: CliHarness; readonly digest: string }> {
  const kit = await team(text);
  ok(await askWith(kit, { posts: [ROW] }));
  return { kit, digest: digestOf(postsOf(kit)) };
}

/** What `owner decide` prints before the answer: the place, `lines`, the end and the digest. */
function shown(text: string, lines: readonly string[], digest: string): string[] {
  return [
    `post 1: comment on issue 12 of acme/shop (forge) as Olive Owner (account 1001): ${REPLY}, sha256 ${sha256(text)}`,
    ...lines,
    'posts hold: 24 h from the answer',
    `card digest: ${digest} (the answer gives it as --read)`,
  ];
}

const TEXT_SHOWN: readonly string[] = ['  | Thanks for the report.', '  | The fix ships this week.', '  | '];

describe('owner decide on a card with posts: the whole text is shown before the answer (T8018)', () => {
  it('prints each text whole with the digest, and refuses a yes or a no given without it, writing nothing', async () => {
    const { kit, digest } = await asked();
    const before = kit.files.get(EVENTS_PATH);
    for (const answer of ['--approve', '--decline']) {
      const result = await kit.run(['owner', 'decide', 'T1', answer]);
      assert.equal(result.code, EXIT.refused, answer);
      assert.deepEqual(result.stdout.slice(0, -1), shown(TEXT, TEXT_SHOWN, digest));
      assert.match(result.stdout.at(-1) ?? '', /^REFUSED T1's card lists posts, so its answer needs --read <cardDigest>/);
    }
    assert.equal(kit.files.get(EVENTS_PATH), before);
  });

  it('takes the answer with the digest shown and keeps it on the decision', async () => {
    const { kit, digest } = await asked();
    const result = ok(await kit.run(['owner', 'decide', 'T1', '--approve', '--read', digest]));
    assert.deepEqual(result.stdout.slice(0, -1), shown(TEXT, TEXT_SHOWN, digest));
    assert.match(result.stdout.at(-1) ?? '', /^DECIDED T1 /);
    const event = readEvents(kit.files.get(EVENTS_PATH) ?? '').events.at(-1);
    assert.ok(event?.type === 'update');
    assert.deepEqual([event.by, event.note, event.cardRead], ['owner', 'approved', digest]);
  });

  it('refuses the digest of another card after showing the posts of this one, writing nothing', async () => {
    const { kit, digest } = await asked();
    const before = kit.files.get(EVENTS_PATH);
    const result = await kit.run(['owner', 'decide', 'T1', '--approve', '--read', cardDigest(TEST_CARD)]);
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, [
      ...shown(TEXT, TEXT_SHOWN, digest),
      "REFUSED --read is not the digest of T1's card as it stands: read the posts above and answer with the digest under them",
    ]);
    assert.equal(kit.files.get(EVENTS_PATH), before);
  });

  it('refuses any answer once a text changed or is gone, the right digest too, showing none of it', async () => {
    const { kit, digest } = await asked();
    await kit.files.write(REPLY, 'Another reply');
    const changed =
      "post 1's text changed since the card was written: its file no longer has the sha256 on the card, so the card must be set again with --posts";
    await assertRefusal(kit, () => kit.run(['owner', 'decide', 'T1', '--approve', '--read', digest]), changed);
    await assertRefusal(kit, () => kit.run(['owner', 'decide', 'T1', '--decline', '--read', digest]), changed);
    await kit.files.remove(REPLY);
    await assertRefusal(kit, () => kit.run(['owner', 'decide', 'T1', '--approve', '--read', digest]), "post 1's text: no file is there");
  });
});

describe("owner decide on a card with posts: a text off this host's drives (T8018)", () => {
  it('refuses any answer to a card already written with one, with nothing read', async () => {
    for (const share of SHARES) {
      const { kit } = await asked();
      const written = kit.files.get(EVENTS_PATH) ?? '';
      const moved = written.replaceAll(JSON.stringify(REPLY), JSON.stringify(share));
      assert.notEqual(moved, written);
      await kit.files.write(EVENTS_PATH, moved);
      const digest = digestOf(postsOf(kit));
      const { fileBytes, reads } = countedBytes(kit);
      for (const answer of ['--approve', '--decline']) {
        await assertRefusal(kit, () => kit.run(['owner', 'decide', 'T1', answer, '--read', digest], { fileBytes }), `post 1's text ${OFF_HOST}`);
      }
      assert.deepEqual(reads, []);
    }
  });
});

describe('owner decide on a card with posts: nothing in a text goes unseen', () => {
  it('writes each unseen character as an escape, names and counts them, and keeps a written escape apart', async () => {
    const text = `REFUSED${RLO} a${ZERO_WIDTH}b${ZERO_WIDTH} ${BACKSLASH}u200b`;
    const { kit, digest } = await asked(text);
    const result = await kit.run(['owner', 'decide', 'T1', '--approve']);
    const line = `  | REFUSED${BACKSLASH}u202e a${BACKSLASH}u200bb${BACKSLASH}u200b ${BACKSLASH}u200b`;
    const count = `holds 3 characters that are invisible, control or change direction: ${BACKSLASH}u202e x1, ${BACKSLASH}u200b x2`;
    assert.deepEqual(result.stdout.slice(0, -1), shown(text, [line, count], digest));
  });

  it('prints nothing more for a card with no posts', async () => {
    const kit = await team();
    ok(await kit.run(['set', 'T1', '--status', 'waiting', '--waits', 'approval:owner', '--note', 'the plan', ...TEST_CARD_FLAGS, '--session', 'lead']));
    const result = ok(await kit.run(['owner', 'decide', 'T1', '--approve']));
    assert.equal(result.stdout.length, 1);
    assert.match(result.stdout[0] ?? '', /^DECIDED T1 /);
  });
});
