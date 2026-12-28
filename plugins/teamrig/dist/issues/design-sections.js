/**
 * The sections a design issue's body must hold before it is agreed (T7254): how the change is tested and proven live,
 * and which teams, sessions and contracts it touches, so each side signs before the work starts and the approver
 * checks the change against what was agreed. The design issue form asks for both under these headings.
 */
export const DESIGN_SECTIONS = ['Tests and proof', 'Interfaces'];
/** What an issue form writes under a heading left empty: no answer, so the section counts as missing. */
const NO_RESPONSE = '_No response_';
/** A Markdown ATX heading: up to three spaces, one to six #, then its text, any closing #s dropped. */
const HEADING = /^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+)?[ \t]*$/u;
/** A code fence's opening or closing line, inside which a # line is code and no heading. */
const FENCE = /^ {0,3}(`{3,}|~{3,})/u;
/** A heading's text as it is compared: trimmed, inner runs of space made one, case aside. */
export function headingKey(text) {
    return text.trim().replace(/\s+/gu, ' ').toLowerCase();
}
/** Each heading of `body` with the text under it up to the next heading, fenced code skipped as heading-free. */
function sectionsOf(body) {
    const sections = new Map();
    let current;
    let lines = [];
    let fence;
    const close = () => {
        if (current !== undefined) {
            // A heading named twice counts once it holds text under either.
            const before = sections.get(current) ?? '';
            sections.set(current, `${before}\n${lines.join('\n')}`.trim());
        }
    };
    for (const line of body.split(/\r?\n/u)) {
        const fenceMark = FENCE.exec(line)?.[1];
        if (fenceMark !== undefined) {
            if (fence === undefined) {
                fence = fenceMark[0];
            }
            else if (fenceMark[0] === fence) {
                fence = undefined;
            }
            lines.push(line);
            continue;
        }
        const heading = fence === undefined ? HEADING.exec(line) : null;
        if (heading === null) {
            lines.push(line);
            continue;
        }
        close();
        current = headingKey(heading[1] ?? '');
        lines = [];
    }
    close();
    return sections;
}
/**
 * The required design sections (DESIGN_SECTIONS) that `body` lacks, in that order: a section counts only under a
 * Markdown heading of its name, case aside, with text before the next heading that is not an issue form's
 * `_No response_`.
 */
export function designSectionsMissing(body) {
    const sections = sectionsOf(body);
    return DESIGN_SECTIONS.filter((name) => {
        const text = sections.get(headingKey(name));
        return text === undefined || text === '' || text === NO_RESPONSE;
    });
}
