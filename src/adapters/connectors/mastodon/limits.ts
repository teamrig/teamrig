import type { SocialMedia, SocialPost } from '../../../plugin-api/index.ts';

/**
 * What a Mastodon server takes, told without asking it. The numbers are those the API docs show for a server its admin
 * left as it came; a server that takes less refuses the post, and nothing of it is public.
 */

/** The pictures a server takes whole at once. A GIF or a clip is worked on after the upload, so neither is sent. */
const PICTURE_TYPES: readonly string[] = ['image/jpeg', 'image/png', 'image/webp'];
export const MAX_PICTURES = 4;
export const MAX_PICTURE_BYTES = 16 * 1024 * 1024;
export const MAX_ALT = 1500;

/** What every link counts as, however long it is. */
const LINK_LENGTH = 23;
const LINK = /https?:\/\/\S*[^\s.,;:!?'")\]}]/g;

const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The characters a reader sees: an emoji of several code points is one. */
function lengthOf(text: string): number {
  return [...GRAPHEMES.segment(text)].length;
}

/** The post's whole text as the server shows it: Mastodon has no field for a link, so it goes last, on its own line. */
export function statusText(post: SocialPost): string {
  return post.link === undefined ? post.text : `${post.text}\n\n${post.link}`;
}

function pictureProblems({ name, type, bytes, alt }: SocialMedia): readonly string[] {
  const altLength = lengthOf(alt);
  return [
    ...(PICTURE_TYPES.includes(type) ? [] : [`${name} is ${type}, and only ${PICTURE_TYPES.join(', ')} are posted`]),
    ...(bytes.length <= MAX_PICTURE_BYTES ? [] : [`${name} is ${String(bytes.length)} bytes, and a picture may be ${String(MAX_PICTURE_BYTES)}`]),
    ...(altLength <= MAX_ALT ? [] : [`the alt text of ${name} is ${String(altLength)} characters, and it may be ${String(MAX_ALT)}`]),
  ];
}

/** What stops `post` from fitting a server that takes `maxCharacters`, each as one line; empty when it fits. */
export function postProblems(post: SocialPost, maxCharacters: number): readonly string[] {
  const text = statusText(post);
  const length = lengthOf(text.replace(LINK, 'x'.repeat(LINK_LENGTH)));
  return [
    ...(text.trim() === '' && post.media.length === 0 ? ['it has no text and no picture'] : []),
    ...(length <= maxCharacters ? [] : [`it is ${String(length)} characters with its link, and the server takes ${String(maxCharacters)}`]),
    ...(post.media.length <= MAX_PICTURES ? [] : [`it has ${String(post.media.length)} pictures, and a post may have ${String(MAX_PICTURES)}`]),
    ...post.media.flatMap(pictureProblems),
  ];
}
