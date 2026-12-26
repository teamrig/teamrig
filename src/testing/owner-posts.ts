import type { OwnerPost, OwnerPosts } from '../register/owner-posts.ts';

const ROW: OwnerPost = {
  tracker: 'forge',
  repository: 'acme/shop',
  kind: 'issue',
  thread: '12',
  account: { id: '1001', name: 'Olive Owner' },
  action: 'comment',
  file: '/w/tasks/T5/reply.md',
  sha256: 'a'.repeat(64),
};

/** The posts of a card that asks for one comment on one issue, with the parts of its row a spec names changed. */
export function testPosts(row: Partial<OwnerPost> = {}): OwnerPosts {
  return { rows: [{ ...ROW, ...row }], hours: 24 };
}

/** testPosts with nothing changed. */
export const TEST_POSTS: OwnerPosts = testPosts();
