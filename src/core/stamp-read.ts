import { NAME_PATTERN } from './ids.ts';

/**
 * The footer of the "made with teamrig" stamp as a reader finds it: its marker line, and whose session it says wrote a
 * text. It stands apart from what writes the stamp (stamp.ts), which takes teamrig's name from home.ts and so node:path:
 * the outside-text gateway reads stamps, and a reader without Node built-ins runs the gateway.
 */

/**
 * The hidden line that ends every footer, as a text names no team (a footer written before #3673, or by a writer
 * outside a team). It is how a later write finds an earlier footer, whatever its version or wording, so a rerun, a
 * retry or an edit of a stamped text keeps one footer.
 */
export const STAMP_MARKER = '<!-- teamrig-stamp -->';

/**
 * The hidden line of a team's footer, `<!-- teamrig-stamp team=<name> -->` (#3673): when one account posts for
 * several teams, it tells a reader which team's session wrote the text, where the account alone names the person who
 * owns it. A name that is no team name (ids.ts NAME_PATTERN) gives STAMP_MARKER, so no outside text lands in the
 * comment.
 */
export function stampMarker(team?: string): string {
  return team === undefined || !NAME_PATTERN.test(team) ? STAMP_MARKER : `<!-- teamrig-stamp team=${team} -->`;
}

/** Either marker, the team's name caught when it has one: NAME_PATTERN without its anchors, so what is read is what is written. */
const MARKER = `<!-- teamrig-stamp(?: team=(${NAME_PATTERN.source.replace(/^\^|\$$/gu, '')}))? -->`;

/**
 * A footer the marker ends: the blank lines before it, the `<sub>` line above the marker when there is one (an older
 * footer may say another version or wording), and the marker line. Line ends may be `\r\n`, as in a body file saved
 * on Windows.
 */
const FOOTER = new RegExp(`(?:\\r?\\n)*(?:^<sub>[^\\r\\n]*</sub>[ \\t]*\\r?\\n)?^[ \\t]*${MARKER}[ \\t]*(?:(?:\\r?\\n)+|$)`, 'gmu');

/** `body` with every footer the marker finds taken out; text after a footer stays, a paragraph apart from what was before it. */
export function withoutStampFooter(body: string): string {
  return body.replace(FOOTER, (match: string, _team: string | undefined, at: number, whole: string) => (at === 0 || at + match.length === whole.length ? '' : '\n\n')).trimEnd();
}

/**
 * Who a text's stamp says wrote it (#3673): no stamp, a stamp naming no team (one written before teams were named, or
 * outside a team), or a team's session.
 */
export type StampRead = { readonly kind: 'none' } | { readonly kind: 'stamped'; readonly team: string | undefined };

/**
 * The stamp of `body`, read from the footer it ends with, where withStampFooter puts it. A footer with text below it
 * is no stamp of the whole: a person who pasted a stamped text and wrote under it wrote that text.
 */
export function stampOf(body: string): StampRead {
  const text = body.trimEnd();
  const last = [...text.matchAll(FOOTER)].at(-1);
  return last === undefined || last.index + last[0].length !== text.length ? { kind: 'none' } : { kind: 'stamped', team: last[1] };
}
