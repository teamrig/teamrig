import { posix, win32 } from 'node:path';
const FOLDER_PREFIX = 'folder:';
function isFolderForm(form) {
    return form.startsWith(FOLDER_PREFIX);
}
function folderForm(host) {
    return `${FOLDER_PREFIX}${host}`;
}
const NAME_PATTERN = /^(?:kitHome|userHome|(?:project|team):[A-Za-z0-9._-]+)$/;
/** Whether `name` is a token name a bundle may carry. */
export function isTokenName(name) {
    return NAME_PATTERN.test(name);
}
/** The token text for a root in a form, as export writes it. */
export function tokenText(name, form) {
    return form === 'native' ? `{{tr:${name}}}` : `{{tr:${name}|${form}}}`;
}
/** Every token a text holds, written by an export or already there before it. */
const TOKEN_PATTERN = /\{\{tr:([A-Za-z]+(?::[A-Za-z0-9._-]+)?)(?:\|(slash|json|url|folder:[A-Za-z0-9._-]+))?\}\}/g;
/**
 * A character a path can hold inside a name or before a root, so a root matches only on a path boundary: a home
 * `/u/a` never matches inside `/u/ab` or `/x/u/a`. A `file://` URL's slashes are the one prefix a root may follow,
 * which is where the `url` form stands.
 */
const BEFORE = String.raw `(?:(?<![A-Za-z0-9._~%\\/-])|(?<=file:\/\/\/?))`;
const AFTER = String.raw `(?=[\\/\s"'\x60<>|,;:()\[\]{}*?&#=]|$)`;
/**
 * A folder form's own boundaries: its name sits right after a path separator (`projects\<name>`), which the other
 * forms refuse before a root, and a host may join a path under the root onto the name with any character but a letter
 * or digit, so only a letter or digit after it means another name.
 */
const FOLDER_BEFORE = String.raw `(?<=^|[\\/\s"'\x60=(\[,>])`;
const FOLDER_AFTER = String.raw `(?![A-Za-z0-9])`;
/** A root of one name (`/u`, `D:\u`) gets no folder variant: so short a name would match a flag or a word. */
const FOLDER_MIN_NAMES = 2;
/** How many names a path holds past its drive or POSIX root. */
function nameCount(native) {
    return native.split(/[\\/]+/).filter((name) => name !== '' && !/^[A-Za-z]:$/.test(name)).length;
}
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, String.raw `\$&`);
}
/** The path as a plain form writes it, on the platform whose path it is. */
export function pathInForm(path, form, platform) {
    const native = (platform === 'win32' ? win32 : posix).normalize(path).replace(/[\\/]+$/, '');
    const slash = native.replaceAll('\\', '/');
    switch (form) {
        case 'native':
            return native;
        case 'slash':
            return slash;
        case 'json':
            return native.replaceAll('\\', '\\\\');
        case 'url':
            return encodeURI(slash);
    }
}
/** The path as a form writes it; undefined for a folder form of a host with no naming in `namings`. */
function spelled(path, form, platform, namings) {
    if (!isFolderForm(form)) {
        return pathInForm(path, form, platform);
    }
    const name = namings.get(form.slice(FOLDER_PREFIX.length));
    return name === undefined ? undefined : name(pathInForm(path, 'native', platform));
}
const PLAIN_FORMS = ['native', 'slash', 'json', 'url'];
/** The variant matched on its form's boundaries. */
function variantPattern(variant) {
    const text = `(${escapeRegExp(variant.text)})`;
    return isFolderForm(variant.form) ? `${FOLDER_BEFORE}${text}${FOLDER_AFTER}` : `${BEFORE}${text}${AFTER}`;
}
/** The forms a root is looked for in: every plain one, and each host's folder name of a root of two names or more. */
function formsOf(native, namings) {
    const folders = nameCount(native) < FOLDER_MIN_NAMES ? [] : [...namings.keys()].map(folderForm);
    return [...PLAIN_FORMS, ...folders];
}
/** Each distinct spelling of each root, the longest first so a project inside the kit home wins over the home. */
function variantsOf(roots, platform, namings) {
    const seen = new Set();
    const variants = [];
    for (const root of roots) {
        for (const form of formsOf(pathInForm(root.path, 'native', platform), namings)) {
            const text = spelled(root.path, form, platform, namings) ?? '';
            const key = platform === 'win32' || platform === 'darwin' ? text.toLowerCase() : text;
            if (text !== '' && !seen.has(key)) {
                seen.add(key);
                variants.push({ name: root.name, form, text });
            }
        }
    }
    return variants.sort((a, b) => b.text.length - a.text.length);
}
/**
 * The text with each root's path replaced by its token, matched on whole-path boundaries with the platform's case
 * rule (Windows and macOS ignore case) in every form the file may hold it, a host's folder name by each naming in
 * `namings`. A folder name may go on past the root (a project under the home), so its token keeps the rest as written
 * and resolves to the new root's folder name followed by it, as the AI CLI would name the same folder there.
 */
export function tokenizeText(text, roots, platform, namings) {
    const variants = variantsOf(roots, platform, namings);
    const replaced = new Map();
    if (variants.length === 0) {
        return { text, replaced };
    }
    const flags = platform === 'win32' || platform === 'darwin' ? 'gi' : 'g';
    const pattern = new RegExp(variants.map((variant) => `(?:${variantPattern(variant)})`).join('|'), flags);
    const out = text.replace(pattern, (match, ...groups) => {
        const index = groups.findIndex((group, at) => at < variants.length && typeof group === 'string');
        const variant = variants[index];
        if (variant === undefined) {
            return match;
        }
        replaced.set(variant.name, (replaced.get(variant.name) ?? 0) + 1);
        return tokenText(variant.name, variant.form);
    });
    return { text: out, replaced };
}
function lineAt(text, index) {
    let line = 1;
    for (let at = text.indexOf('\n'); at !== -1 && at < index; at = text.indexOf('\n', at + 1)) {
        line += 1;
    }
    return line;
}
function formOf(suffix) {
    if (suffix?.startsWith(FOLDER_PREFIX) === true) {
        return folderForm(suffix.slice(FOLDER_PREFIX.length));
    }
    return suffix === 'slash' || suffix === 'json' || suffix === 'url' ? suffix : 'native';
}
/** Every token a text holds; an export refuses a file that held one before its own rewrite. */
export function tokensIn(text) {
    return [...text.matchAll(TOKEN_PATTERN)].map((match) => ({ name: match[1] ?? '', form: formOf(match[2]), line: lineAt(text, match.index) }));
}
/**
 * The text with each token replaced by the new machine's path for its name, written in the token's form: a folder
 * form by its host's naming in `namings`.
 */
export function resolveTokens(text, paths, platform, namings) {
    const unmapped = new Set();
    const unnamed = new Set();
    const out = text.replace(TOKEN_PATTERN, (match, name, suffix) => {
        const path = paths.get(name);
        if (path === undefined) {
            unmapped.add(name);
            return match;
        }
        const form = formOf(suffix);
        const written = spelled(path, form, platform, namings);
        if (written === undefined) {
            unnamed.add(form.slice(FOLDER_PREFIX.length));
            return match;
        }
        return written;
    });
    return { text: out, unmapped: [...unmapped].sort(), unnamed: [...unnamed].sort() };
}
/**
 * What may stand before a UNC or POSIX path: the line's start, a space, a quote or an opening bracket, an `=`, a `,`
 * or a `>`. A path's tail after a token (`{{tr:userHome}}\\.claude`) or after another name is no path of its own.
 */
const PATH_START = String.raw `(?<=^|[\s"'\x60=(\[,>])`;
const ABSOLUTE_PATTERNS = [
    // A drive path, as Windows or a JSON-escaped Windows path writes it, with a name after the drive: a bare `x:\` and a
    // JSON escape after a letter and a colon (`x:\u0027`) are no paths.
    /(?<![A-Za-z0-9])[A-Za-z]:(?:\\\\|\\|\/)(?!u[0-9A-Fa-f]{4})[A-Za-z0-9._$~%{(-][^\s"'\x60<>|,;*?]*/g,
    // A UNC path with its server and share, as Windows (`\\server\share`) or JSON (`\\\\server\\share`) writes it.
    new RegExp(String.raw `${PATH_START}(?:\\{4}[A-Za-z0-9._$-]+\\{2}|\\{2}[A-Za-z0-9._$-]+\\(?!\\))[A-Za-z0-9._$-][^\s"'\x60<>|,;*?]*`, 'gm'),
    // A POSIX path of two names or more, never inside a URL or a relative path, nor a device or kernel path every
    // machine has (`/dev/null`, `/proc/...`, `/sys/...`).
    new RegExp(String.raw `${PATH_START}\/(?!\/|(?:dev|proc|sys)\/)[A-Za-z0-9._~-]+\/[A-Za-z0-9._~/-]*`, 'gm'),
];
/**
 * The absolute paths a text holds after its roots were tokenized: each is under no root, so an export lists it with
 * its line and carries it as written.
 */
export function absolutePathsIn(text) {
    const found = ABSOLUTE_PATTERNS.flatMap((pattern) => [...text.matchAll(pattern)].map((match) => ({ path: match[0], line: lineAt(text, match.index), at: match.index })));
    return found.sort((a, b) => a.at - b.at).map(({ path, line }) => ({ path, line }));
}
