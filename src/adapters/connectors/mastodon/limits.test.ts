import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { SocialMedia, SocialPost } from '../../../plugin-api/index.ts';
import { MAX_ALT, MAX_PICTURE_BYTES, MAX_PICTURES, postProblems, statusText } from './limits.ts';

const LIMIT = 30;

function post(text: string, over: Partial<SocialPost> = {}): SocialPost {
  return { id: 'one', text, media: [], ...over };
}

function picture(over: Partial<SocialMedia> = {}): SocialMedia {
  return { name: 'a.png', type: 'image/png', bytes: Uint8Array.of(1), alt: 'A board', ...over };
}

describe('what fits a Mastodon post (#3933)', () => {
  it('puts the link last, on its own line, and leaves the text as it is', () => {
    assert.equal(statusText(post(' a ', { link: 'https://a.example' })), ' a \n\nhttps://a.example');
    assert.equal(statusText(post(' a ')), ' a ');
  });

  it('takes a text up to the limit, an emoji of several code points counted as one', () => {
    assert.deepEqual(postProblems(post('x'.repeat(LIMIT)), LIMIT), []);
    assert.deepEqual(postProblems(post('👩\u200d💻'.repeat(LIMIT)), LIMIT), []);
    assert.deepEqual(postProblems(post('x'.repeat(LIMIT + 1)), LIMIT), ['it is 31 characters with its link, and the server takes 30']);
  });

  it('counts every link as 23 characters, the one after the text too', () => {
    const link = `https://a.example/${'long'.repeat(50)}`;
    assert.deepEqual(postProblems(post('x'.repeat(5), { link }), LIMIT), []);
    assert.deepEqual(postProblems(post('x'.repeat(6), { link }), LIMIT), ['it is 31 characters with its link, and the server takes 30']);
    assert.deepEqual(postProblems(post(`${link}. ${'x'.repeat(5)}`), LIMIT), []);
  });

  it('refuses an empty post, and takes a picture alone', () => {
    assert.deepEqual(postProblems(post(' \n'), LIMIT), ['it has no text and no picture']);
    assert.deepEqual(postProblems(post('', { media: [picture()] }), LIMIT), []);
  });

  it('names each picture that is too many, of another type, too big or too long to describe', () => {
    assert.deepEqual(postProblems(post('a', { media: Array.from({ length: MAX_PICTURES }, () => picture()) }), LIMIT), []);
    assert.deepEqual(postProblems(post('a', { media: Array.from({ length: MAX_PICTURES + 1 }, () => picture()) }), LIMIT), ['it has 5 pictures, and a post may have 4']);
    const wrong = picture({ name: 'b.gif', type: 'image/gif', bytes: new Uint8Array(MAX_PICTURE_BYTES + 1), alt: 'x'.repeat(MAX_ALT + 1) });
    assert.deepEqual(postProblems(post('a', { media: [picture(), wrong] }), LIMIT), [
      'b.gif is image/gif, and only image/jpeg, image/png, image/webp are posted',
      'b.gif is 16777217 bytes, and a picture may be 16777216',
      'the alt text of b.gif is 1501 characters, and it may be 1500',
    ]);
  });
});
