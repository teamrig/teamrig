import type { FileBytes } from '../core/file-bytes.ts';
import { SECURITY_HEADERS, textAnswer, type Route } from './app.ts';

/** The page a bare `/` is. */
export const INDEX_PAGE = 'index.html';

/**
 * The one map a page's `Content-Type` comes from (docs/design/serve.md, Security, Pages): a file of any other
 * extension is not served, so nothing in the folder is ever sniffed or served as a type the page did not mean.
 */
export const PAGE_TYPES: ReadonlyMap<string, string> = new Map([
  ['html', 'text/html; charset=utf-8'],
  ['js', 'text/javascript; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'],
  ['json', 'application/json; charset=utf-8'],
  ['svg', 'image/svg+xml'],
  ['png', 'image/png'],
  ['ico', 'image/x-icon'],
  ['woff2', 'font/woff2'],
]);

/** What the pages are read from: the app's own folder, and a read of one file's bytes. */
export interface PagesParts {
  /** The app's own folder, the only one a page comes from. */
  readonly folder: string;
  readonly files: Pick<FileBytes, 'read'>;
}

/**
 * A plain name of a page's path: letters, digits, `-` and `_`, with dots only inside it. It leaves out `..` and `.`,
 * a drive (`c:`), either slash, a percent escape and a leading dot, so a path can name only a file in the folder.
 */
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/;

/** The relative path of the page a request path names, or undefined when the path is not a plain one. */
export function pageOf(path: string): string | undefined {
  if (!path.startsWith('/')) {
    return undefined;
  }
  const segments = path.slice(1).split('/');
  if (segments.length === 1 && segments[0] === '') {
    return INDEX_PAGE;
  }
  return segments.every((segment) => PLAIN_SEGMENT.test(segment)) ? segments.join('/') : undefined;
}

/** A page's type by its extension, or undefined when the map holds none for it. */
function typeOf(page: string): string | undefined {
  const dot = page.lastIndexOf('.');
  return dot === -1 ? undefined : PAGE_TYPES.get(page.slice(dot + 1).toLowerCase());
}

/**
 * The pages (docs/design/serve.md, Security, Pages): a GET of a path outside `/api/` reads the file it names from the
 * app's folder alone. A path that is not plain, a type outside the map and a file that is not there are all one 404,
 * so the answer tells nothing of what else is on the disk. A page is checked again on each load (`no-cache`), so a
 * newer release's page is never held back.
 */
export function pagesRoute(parts: PagesParts): Route {
  return async (request) => {
    if (request.method !== 'GET') {
      return textAnswer(405, 'GET only\n');
    }
    if (request.path.startsWith('/api/')) {
      return textAnswer(404, 'no such path\n');
    }
    const page = pageOf(request.path);
    const type = page === undefined ? undefined : typeOf(page);
    if (page === undefined || type === undefined) {
      return textAnswer(404, 'no such path\n');
    }
    const bytes = await parts.files.read(`${parts.folder}/${page}`);
    if (bytes === undefined) {
      return textAnswer(404, 'no such path\n');
    }
    return { kind: 'answer', status: 200, headers: { ...SECURITY_HEADERS, 'cache-control': 'no-cache', 'content-type': type }, body: bytes };
  };
}
