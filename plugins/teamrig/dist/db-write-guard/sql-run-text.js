/**
 * Each client's readings, each tried in turn: a comment is skipped only where every reading agrees the text is one,
 * so a setting that reads a quote or comment its own way can hide no write it runs.
 */
const SQL_READINGS = {
    psql: [false, true].map((backslashEscapes) => ({ client: 'psql', backslashEscapes, returnEndsComment: true })),
    mysql: [false, true].flatMap((backslashEscapes) => [false, true].map((returnEndsComment) => ({ client: 'mysql', backslashEscapes, returnEndsComment }))),
    sqlite: [false, true].map((returnEndsComment) => ({ client: 'sqlite', backslashEscapes: false, returnEndsComment })),
};
/** Text no reading can follow, whatever the client: bytes that are no UTF-8, and a NUL, at which a client may cut a line. */
const UNREADABLE = /[\0\ufffd]/;
/**
 * Text in which a client reads some line or quote by a rule the lexer does not model: a line the client itself takes
 * as its own command or data, and a setting that changes how a string ends (its backslashes, its character set).
 */
const CLIENT_READ = {
    // The lines after `COPY ... FROM stdin` are data.
    psql: /\b(?:stdin|standard_conforming_strings|client_encoding|names)\b/i,
    // A line that starts with a client command, but `use name;` alone on its line, or with dashes and no blank after
    // them, which MariaDB's client takes as a comment and its server does not.
    mysql: /\b(?:sql_mode|charset|character|names\b)|^[ \t\v\f]*--(?![ \t\v\f]|$)|^[ \t\v\f]*(?:\?|(?:clear|connect|delimiter|edit|ego|exit|go|help|nopager|notee|nowarning|pager|print|prompt|query_attributes|quit|rehash|resetconnection|sandbox|source|ssl_session_data_print|status|system|tee|warnings)\b|use\b(?![ \t]+[\w$]+[ \t]*(?:;[ \t]*)?$))/im,
    // A dot-command, or a `#` line the shell skips.
    sqlite: /^[.#]/m,
};
/**
 * A non-ASCII character right before a byte that a multibyte client character set (GBK, BIG5, SJIS, UHC, JOHAB), set
 * outside the line in an option file, the environment or a database or role default, may read as the second half of a
 * character: a `\`, and for MySQL a backtick, may then escape or quote nothing where the lexer reads that it does.
 * SQLite reads only UTF-8 or UTF-16.
 */
const MULTIBYTE_TAIL = {
    psql: /[^\0-\x7f]\\/,
    mysql: /[^\0-\x7f][\\`]/,
    sqlite: undefined,
};
/** A name or keyword, with the `$` that PostgreSQL, MySQL and SQLite all let one hold past its start. */
const WORD = /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*/y;
const DIGITS = /\d+/y;
/** Text that opens no quote, comment, name, number or client command under any reading. */
const PLAIN = /[ \t\n\v\f\r!%&()*+,.;<=>?\]^{|}~]+/y;
/** A dollar quote's opening tag, `$$` or `$tag$`; a tag starts with no digit, so `$1` is a parameter. */
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][\w\u0080-\uffff]*)?\$/y;
/** A psql print command with its arguments, which run to the end of the line. */
const PRINT_COMMAND = /\\(?:echo|qecho|warn)(?=[ \t\v\f\r\n]|$)[^\n]*/y;
/** What psql substitutes a variable for, when a `:` stands before it: `:name`, `:'name'`, `:"name"`, `:{?name}`. */
const VARIABLE = /:[\w'"{\u0080-\uffff]/;
/** What may continue the string before it: PostgreSQL reads `E'a'`, a line break and `'b'` as one escape string. */
const CONTINUED_STRING = /\s*(?:'|--)/y;
/** The start of a block comment MySQL or MariaDB runs (`/*!`, `/*M!`) or takes an optimizer hint from (`/*+`). */
const RUN_COMMENT = /\/\*(?:M?!|\+)/y;
/** What `pattern`, a sticky one, matches at `at`. */
function matchAt(pattern, sql, at) {
    pattern.lastIndex = at;
    return pattern.exec(sql)?.[0];
}
/** The index just past a quoted run that opens at `start` and closes at `close`; a doubled close stays inside it. */
function quotedEnd(sql, start, close, backslash) {
    let at = start + 1;
    while (at < sql.length) {
        const character = sql[at];
        if (backslash && character === '\\') {
            at += 2;
        }
        else if (character === close) {
            if (sql[at + 1] !== close) {
                return at + 1;
            }
            at += 2;
        }
        else {
            at += 1;
        }
    }
    return sql.length;
}
/** The index just past a block comment that opens at `start`, nested ones too when the server nests them. */
function blockCommentEnd(sql, start, nested) {
    let depth = 1;
    let at = start + 2;
    while (at < sql.length) {
        if (sql.startsWith('*/', at)) {
            depth -= 1;
            at += 2;
            if (depth === 0) {
                return at;
            }
        }
        else if (nested && sql.startsWith('/*', at)) {
            depth += 1;
            at += 2;
        }
        else {
            at += 1;
        }
    }
    return sql.length;
}
/** The index of the line break that ends a line comment at `start`. */
function lineCommentEnd(sql, start, reading) {
    let at = start;
    while (at < sql.length && sql[at] !== '\n' && !(reading.returnEndsComment && sql[at] === '\r')) {
        at += 1;
    }
    return at;
}
const kept = (end) => ({ end, comment: false });
const comment = (end) => ({ end, comment: true });
/** A name at `at`, and for psql the string it opens (`E'...'`). */
function wordAt(sql, at, word, reading) {
    const end = at + word.length;
    if (reading.client !== 'psql' || sql[end] !== "'") {
        return kept(end);
    }
    if (/^[bx]$/i.test(word)) {
        // A bit string takes no backslash escapes under a setting that gives every plain string them.
        return undefined;
    }
    if (!/^e$/i.test(word)) {
        return kept(end);
    }
    const close = quotedEnd(sql, end, "'", true);
    return matchAt(CONTINUED_STRING, sql, close) === undefined ? kept(close) : undefined;
}
/** A number at `at`; undefined where old and new PostgreSQL servers part the letters after it their own way (`1a$$`, `1E'`). */
function numberAt(sql, at, digits, reading) {
    const end = at + digits.length;
    if (reading.client === 'psql') {
        const letters = matchAt(WORD, sql, end);
        if (letters !== undefined && (letters.includes('$') || sql[end + letters.length] === "'")) {
            return undefined;
        }
    }
    return kept(end);
}
/** A quoted run at `at`, or the one character when the client's server quotes nothing with it. */
function quoteAt(sql, at, quote, reading) {
    switch (quote) {
        case "'":
            return kept(quotedEnd(sql, at, quote, reading.backslashEscapes));
        case '[': {
            // SQLite's name ends at the first `]`, which nothing doubles.
            const close = reading.client === 'sqlite' ? sql.indexOf(']', at) : at;
            return kept(close === -1 ? sql.length : close + 1);
        }
        default: {
            if (quote === '`' && reading.client === 'psql') {
                return kept(at + 1);
            }
            const end = quotedEnd(sql, at, quote, false);
            // A backslash in one: the MySQL client and its server may each end it elsewhere.
            return reading.client === 'mysql' && sql.slice(at, end).includes('\\') ? undefined : kept(end);
        }
    }
}
/** A `$`, `@`, `#` or `:` at `at`: PostgreSQL's dollar quote, MySQL's `#` comment, a variable. */
function sigilAt(sql, at, sigil, reading) {
    if (reading.client === 'sqlite') {
        // A parameter's name may hold a quote: `$a(')`.
        return undefined;
    }
    if (sigil === '$') {
        const tag = matchAt(DOLLAR_TAG, sql, at);
        if (tag === undefined) {
            return kept(at + 1);
        }
        if (reading.client === 'mysql') {
            // Newer MySQL servers read dollar quotes, older ones do not.
            return undefined;
        }
        const close = sql.indexOf(tag, at + tag.length);
        return kept(close === -1 ? sql.length : close + tag.length);
    }
    if (sigil === '#' && reading.client === 'mysql') {
        return comment(lineCommentEnd(sql, at, reading));
    }
    if (sigil === ':' && reading.client === 'psql') {
        if (sql[at + 1] === ':') {
            return kept(at + 2);
        }
        // The guard cannot know a variable's value, which may open a quote or a comment.
        return VARIABLE.test(sql.slice(at, at + 2)) ? undefined : kept(at + 1);
    }
    return kept(at + 1);
}
/** A client command at `at`, where its text is known not to change how the SQL after it is read. */
function commandAt(sql, at, reading) {
    if (reading.client === 'sqlite') {
        return kept(at + 1);
    }
    if (reading.client === 'mysql') {
        return /[gG]/.test(sql[at + 1] ?? '') ? kept(at + 2) : undefined;
    }
    const line = matchAt(PRINT_COMMAND, sql, at);
    // The line is kept, unlexed: psql can send its output on to something that runs it.
    return line === undefined || line.includes('\\', 1) || VARIABLE.test(line) ? undefined : kept(at + line.length);
}
/** The line comment a `--` at `at` opens. */
function dashesAt(sql, at, reading) {
    const after = sql[at + 2];
    if (reading.client === 'mysql' && after !== undefined && !/[ \t\n\v\f\r]/.test(after)) {
        // MySQL wants a blank after it (`1--1` is arithmetic); its server takes a control character too, its client does not.
        // Past one dash alone: the next may open one (`--- x`).
        return /[\0-\x1f\x7f]/.test(after) ? undefined : kept(at + 1);
    }
    return comment(lineCommentEnd(sql, at + 2, reading));
}
/** The stretch of SQL at `at`, as one reading sees it; undefined for one it does not model. */
function stretchAt(sql, at, reading) {
    const plain = matchAt(PLAIN, sql, at);
    if (plain !== undefined) {
        return kept(at + plain.length);
    }
    const word = matchAt(WORD, sql, at);
    if (word !== undefined) {
        return wordAt(sql, at, word, reading);
    }
    const digits = matchAt(DIGITS, sql, at);
    if (digits !== undefined) {
        return numberAt(sql, at, digits, reading);
    }
    const character = sql[at] ?? '';
    switch (character) {
        case "'":
        case '"':
        case '`':
        case '[':
            return quoteAt(sql, at, character, reading);
        case '$':
        case '@':
        case '#':
        case ':':
            return sigilAt(sql, at, character, reading);
        case '\\':
            return commandAt(sql, at, reading);
        case '-':
            return sql[at + 1] === '-' ? dashesAt(sql, at, reading) : kept(at + 1);
        case '/':
            if (sql[at + 1] !== '*') {
                return kept(at + 1);
            }
            if (reading.client === 'mysql' && matchAt(RUN_COMMENT, sql, at) !== undefined) {
                return undefined;
            }
            return comment(blockCommentEnd(sql, at, reading.client === 'psql'));
        default:
            return kept(at + 1);
    }
}
/** The text that runs, as one reading sees it: each comment becomes a space; undefined when the reading cannot follow it. */
function runTextOf(sql, reading) {
    let text = '';
    let from = 0;
    let at = 0;
    while (at < sql.length) {
        const stretch = stretchAt(sql, at, reading);
        if (stretch === undefined) {
            return undefined;
        }
        if (stretch.comment) {
            text += `${sql.slice(from, at)} `;
            from = stretch.end;
        }
        at = stretch.end;
    }
    return text + sql.slice(from);
}
/** One SQL text as each of its client's readings sees it; undefined when some reading cannot follow it. */
function readingsOf(sql, client) {
    const text = sql.startsWith('\ufeff') ? sql.slice(1) : sql;
    if (UNREADABLE.test(text) || CLIENT_READ[client].test(text) || MULTIBYTE_TAIL[client]?.test(text) === true) {
        return undefined;
    }
    const texts = [];
    for (const reading of SQL_READINGS[client]) {
        const runs = runTextOf(text, reading);
        if (runs === undefined) {
            return undefined;
        }
        texts.push(runs);
    }
    return texts;
}
/**
 * What may run of the SQL texts one run of a client reads, one string for each reading of each. Only a comment that
 * neither the client nor its server ever runs is left out: strings, quoted names and dollar-quoted bodies stay
 * (`\gexec` runs a string as SQL). Once some reading cannot follow one text, they all stay whole, since what one sets
 * holds for the next.
 */
export function sqlRunTexts(sqls, client) {
    const texts = [];
    for (const sql of sqls) {
        const readings = client === 'unknown' ? undefined : readingsOf(sql, client);
        if (readings === undefined) {
            return sqls;
        }
        texts.push(...readings);
    }
    return texts;
}
