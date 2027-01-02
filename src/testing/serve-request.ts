import type { BodyRead, ServeRequest } from '../serve/listener.ts';

/** What a spec's request reads as its body: the text, or a read that ends as too large or failed. */
export type FakeBody = string | Exclude<BodyRead, { readonly kind: 'read' }>;

/** The `left` of a spec's request whose caller waits for its answer to the end. */
export function stayingCaller(): AbortSignal {
  return new AbortController().signal;
}

/** The body reader of a spec's request: `body` within any cap that holds it, else too large; no body reads empty. */
export function fakeBodyReader(body: FakeBody = ''): ServeRequest['readBody'] {
  return (limit) => {
    if (typeof body !== 'string') {
      return Promise.resolve(body);
    }
    const bytes = new TextEncoder().encode(body);
    return Promise.resolve(bytes.byteLength > limit ? { kind: 'too-large' } : { kind: 'read', bytes });
  };
}
