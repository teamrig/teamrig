import * as nodePath from 'node:path';
import { sha256Of } from "../setup/backup.js";
import { ABOVE_CONTEXT, ABOVE_RULES, bundleAboveFolder, bundleHostFolder, bundleStamp, isProjectSegment } from "./bundle-format.js";
import { sideOf } from "./inventory.js";
import { absolutePathsIn, tokenizeText, tokensIn } from "./path-tokens.js";
function bundlePath(folder, file, rules) {
    const rel = rules.relative(folder, file);
    if (rel === '' || rel === '..' || rel.startsWith(`..${rules.sep}`) || rules.isAbsolute(rel)) {
        return undefined;
    }
    return rel.split(rules.sep).join('/');
}
/** Whether `file` is `named` or a file under it. */
function atOrUnder(named, file, rules) {
    const rel = rules.relative(named, file);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${rules.sep}`) && !rules.isAbsolute(rel));
}
/**
 * The first line a secret shape matches on its own, so the owner knows where to look in a long file; undefined when
 * the match only spans lines, and then the refusal names the file alone.
 */
function secretLine(text, finders) {
    const index = text.split('\n').findIndex((line) => firstSecret(line, finders) !== undefined);
    return index === -1 ? undefined : index + 1;
}
/** The first secret any of `finders` finds in `text`, finder by finder; undefined when none finds one. */
function firstSecret(text, finders) {
    for (const finder of finders) {
        const [hit] = finder.hitsIn(text);
        if (hit !== undefined)
            return hit;
    }
    return undefined;
}
/**
 * The refusal of a file a secret shape matches, or undefined when the owner reviewed it at exactly these bytes (T6652),
 * which carries it and records it in `ledger`. A refusal names the shape and line, never the text, and the sha256 a
 * review of these bytes would pin; a review of other bytes is refused naming both hashes.
 */
function secretRefusal(place, hit, input, rules, ledger) {
    const sha256 = sha256Of(hit.original);
    const where = hit.line === undefined ? '' : ` on line ${hit.line}`;
    const review = input.reviewed.find((named) => rules.relative(named.path, place.file) === '');
    if (review !== undefined) {
        ledger.usedReviews.add(review.path);
    }
    if (review !== undefined && review.sha256 === sha256) {
        ledger.reviewed.push({ team: place.team, path: place.path, description: hit.description, line: hit.line, sha256 });
        return undefined;
    }
    const reason = review === undefined
        ? `looks like it holds a secret (${hit.description})${where}; move the secret out of it or name it in --skip, then export again; once you read it and it holds none, --reviewed ${place.file}@${sha256} carries it as it is`
        : `changed since it was reviewed: --reviewed pins sha256 ${review.sha256}, its bytes now hash to ${sha256}, and it looks like it holds a secret (${hit.description})${where}; read it again before you pin the new sha256`;
    return { kind: 'refused', reason };
}
/**
 * A binary file goes in byte for byte: no path is tokenized in it (rewriting bytes would break the file), but a
 * secret written in it as plain ASCII still stops the export unless the owner reviewed it. latin1 maps each byte to one
 * character, so the scan sees every byte and no decoding error hides one.
 */
function planBinary(bytes, input, place, rules, ledger) {
    const secret = firstSecret(Buffer.from(bytes).toString('latin1'), input.finders);
    const refused = secret === undefined ? undefined : secretRefusal(place, { original: bytes, description: secret.description, line: undefined }, input, rules, ledger);
    if (refused !== undefined) {
        return refused;
    }
    return { kind: 'in', text: undefined, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: new Map(), loose: [] };
}
/**
 * The steps every text file takes, a team's or an AI CLI's: read, no token already, tokenized, no secret unless
 * reviewed. `pinned` is the text of the file at `place.file` when `read` is only drawn from it, as a team above's
 * context is from its config: a review pins the bytes the owner can hash, which are that file's.
 */
function planText(read, input, unread, place, rules, ledger, pinned) {
    if (read === undefined) {
        const why = unread === undefined ? '' : ` (${unread})`;
        return { kind: 'refused', reason: `could not be read${why}; name it in --skip to leave it out, or fix it and export again` };
    }
    const held = tokensIn(read);
    if (held.length > 0) {
        return { kind: 'refused', reason: `already holds a teamrig path token on line ${held.map((token) => token.line).join(', ')}; an import would rewrite it, so name it in --skip or edit it` };
    }
    const { text, replaced } = tokenizeText(read, input.roots, input.platform, input.namings);
    const secret = firstSecret(text, input.finders);
    // The review pins the file as read, so the owner can hash it with any tool; the scan reads the tokenized text.
    const hit = secret === undefined ? undefined : { original: Uint8Array.from(Buffer.from(pinned ?? read, 'utf8')), description: secret.description, line: secretLine(text, input.finders) };
    const refused = hit === undefined ? undefined : secretRefusal(place, hit, input, rules, ledger);
    if (refused !== undefined) {
        return refused;
    }
    const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
    return { kind: 'in', text, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: replaced, loose: absolutePathsIn(text) };
}
/**
 * Whether the owner named `file`, or a folder above it, in `--skip`; each entry that names it is marked used in the
 * one set every team and AI CLI folder shares, so an entry naming only an AI CLI's file is not reported unused.
 */
function isSkipped(file, input, rules, ledger) {
    const named = input.skip.filter((skip) => atOrUnder(skip, file, rules));
    named.forEach((skip) => ledger.usedSkips.add(skip));
    return named.length > 0;
}
function planTeam(team, input, rules, ledger) {
    const result = { files: [], refusals: [], loosePaths: [], skipped: [], unknown: [], leftOut: { machine: 0, private: 0, unknown: 0, skipped: 0 } };
    for (const file of team.files) {
        const path = bundlePath(team.folder, file.path, rules);
        if (path === undefined) {
            result.refusals.push({ team: team.name, path: file.path, reason: `is outside team ${team.name}'s folder` });
            continue;
        }
        if (isSkipped(file.path, input, rules, ledger)) {
            result.skipped.push({ team: team.name, path });
            result.leftOut.skipped += 1;
            continue;
        }
        const side = sideOf(team.inventory, file.path, rules);
        if (side === 'machine' || side === 'unknown' || (side === 'private' && !input.includePrivate)) {
            result.leftOut[side] += 1;
            if (side === 'unknown') {
                result.unknown.push({ team: team.name, path });
            }
            continue;
        }
        const place = { team: team.name, file: file.path, path };
        const planned = 'bytes' in file ? planBinary(file.bytes, input, place, rules, ledger) : planText(file.text, input, file.unread, place, rules, ledger);
        if (planned.kind === 'refused') {
            result.refusals.push({ team: team.name, path, reason: planned.reason });
            continue;
        }
        result.files.push({ team: team.name, path, text: planned.text, bytes: planned.bytes, size: planned.size, sha256: planned.sha256, tokens: planned.tokens });
        result.loosePaths.push(...planned.loose.map((loose) => ({ team: team.name, file: path, path: loose.path, line: loose.line })));
    }
    return result;
}
function planHostFolder(folder, input, rules, ledger) {
    const place = bundleHostFolder(folder.host, folder.kind, folder.project);
    const result = { files: [], count: { place, files: 0, skipped: 0 }, refusals: [], loosePaths: [], skipped: [] };
    if (folder.project !== undefined && !isProjectSegment(folder.project)) {
        result.refusals.push({ team: place, path: folder.folder, reason: `project name ${folder.project} is no plain folder name; rename the repo in the team's config` });
        return result;
    }
    for (const file of folder.files) {
        const path = bundlePath(folder.folder, file.path, rules);
        if (path === undefined) {
            result.refusals.push({ team: place, path: file.path, reason: `is outside the ${folder.host} folder ${folder.folder}` });
            continue;
        }
        if (isSkipped(file.path, input, rules, ledger)) {
            result.skipped.push({ team: place, path });
            continue;
        }
        // An AI CLI reads its own files as text, and the import writes them back as text, so a binary one stays out.
        if ('bytes' in file) {
            result.refusals.push({ team: place, path, reason: "is no UTF-8 text, and an AI CLI's file goes in only as text; name it in --skip" });
            continue;
        }
        const planned = planText(file.text, input, file.unread, { team: place, file: file.path, path }, rules, ledger);
        if (planned.kind === 'refused') {
            result.refusals.push({ team: place, path, reason: planned.reason });
            continue;
        }
        const { host, kind, project } = folder;
        result.files.push({ host, kind, project, path, text: planned.text, bytes: planned.bytes, size: planned.size, sha256: planned.sha256, tokens: planned.tokens });
        result.loosePaths.push(...planned.loose.map((loose) => ({ team: place, file: path, path: loose.path, line: loose.line })));
    }
    return { ...result, count: { place, files: result.files.length, skipped: result.skipped.length } };
}
/** The JSON a team above's `context.json` holds: two-space JSON and a closing newline. */
function contextText(context) {
    return `${JSON.stringify(context, null, 2)}\n`;
}
/**
 * The context of a team above that stays behind: its rules as they are and its `context.json`, each through the steps
 * a team's text file takes, so a secret or a token in one stops the export and `--skip` leaves that one file out.
 */
function planAbove(team, input, rules, ledger) {
    const place = bundleAboveFolder(team.name);
    const files = [];
    const result = { above: { name: team.name, parent: team.parent, files }, refusals: [], loosePaths: [], skipped: [] };
    const sources = [
        ...(team.rules === undefined ? [] : [{ path: ABOVE_RULES, file: team.rules, textOf: (read) => read }]),
        { path: ABOVE_CONTEXT, file: team.config, textOf: () => contextText(team.context) },
    ];
    for (const { path, file, textOf } of sources) {
        if (isSkipped(file.path, input, rules, ledger)) {
            result.skipped.push({ team: place, path });
            continue;
        }
        if ('bytes' in file) {
            result.refusals.push({ team: place, path, reason: `comes from ${file.path}, which is no UTF-8 text; name that file in --skip` });
            continue;
        }
        const text = file.text === undefined ? undefined : textOf(file.text);
        const planned = planText(text, input, file.unread, { team: place, file: file.path, path }, rules, ledger, file.text);
        if (planned.kind === 'refused') {
            result.refusals.push({ team: place, path, reason: planned.reason });
            continue;
        }
        files.push({ path, text: planned.text, bytes: planned.bytes, size: planned.size, sha256: planned.sha256, tokens: planned.tokens });
        result.loosePaths.push(...planned.loose.map((loose) => ({ team: place, file: path, path: loose.path, line: loose.line })));
    }
    return result;
}
/**
 * Whether a file the caller walked below one of an AI CLI's folders goes in: every file when the folder names no
 * prefixes, else only one whose first name below the folder starts with one of them (`HostMoveFolder.namePrefixes`).
 */
export function isCarried(folder, file, namePrefixes, rules = nodePath) {
    if (namePrefixes === undefined) {
        return true;
    }
    const first = bundlePath(folder, file, rules)?.split('/')[0];
    return first !== undefined && namePrefixes.some((prefix) => first.startsWith(prefix));
}
function byTeamAndPath(a, b) {
    return a.team === b.team ? byText(a.path, b.path) : byText(a.team, b.team);
}
function byText(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}
function hostPlace(file) {
    return `${bundleHostFolder(file.host, file.kind, file.project)}/${file.path}`;
}
/**
 * Each team's files, then the AI CLIs' files, planned in path order, then the context of the teams above that stay
 * behind, with the manifest an import reads first.
 */
export function planExport(input) {
    const rules = input.rules ?? nodePath;
    const ledger = { usedSkips: new Set(), usedReviews: new Set(), reviewed: [] };
    const results = input.teams.map((team) => ({ team, result: planTeam(team, input, rules, ledger) }));
    const hosts = (input.hostFolders ?? []).map((folder) => planHostFolder(folder, input, rules, ledger));
    const aboves = (input.above ?? []).map((team) => planAbove(team, input, rules, ledger));
    const above = aboves.map((result) => result.above);
    const files = results.flatMap(({ result }) => result.files).sort(byTeamAndPath);
    const hostFiles = hosts.flatMap((host) => host.files).sort((a, b) => byText(hostPlace(a), hostPlace(b)));
    const parts = [...results.map(({ result }) => result), ...hosts, ...aboves];
    const refusals = parts.flatMap((part) => part.refusals).sort(byTeamAndPath);
    const loosePaths = parts.flatMap((part) => part.loosePaths);
    const skipped = parts.flatMap((part) => part.skipped).sort(byTeamAndPath);
    const unknown = results.flatMap(({ result }) => result.unknown).sort(byTeamAndPath);
    const unusedSkips = input.skip.filter((skip) => !ledger.usedSkips.has(skip));
    const reviewed = [...ledger.reviewed].sort(byTeamAndPath);
    const unusedReviews = input.reviewed.map(({ path }) => path).filter((path) => !ledger.usedReviews.has(path));
    const leftOut = new Map(results.map(({ team, result }) => [team.name, result.leftOut]));
    const tokens = [...new Set([...files, ...hostFiles, ...above.flatMap((team) => team.files)].flatMap((file) => [...file.tokens.keys()]))].sort();
    const manifest = {
        ...bundleStamp(input.writer),
        teams: input.teams.map((team) => (team.parent === undefined ? { name: team.name } : { name: team.name, parent: team.parent })),
        highestId: input.highestId,
        tokens,
        // `binary` only where true, so a text-only bundle's entries read as format 1's did.
        files: files.map((file) => ({ team: file.team, path: file.path, size: file.size, sha256: file.sha256, ...(file.text === undefined ? { binary: true } : {}) })),
        hostFiles: hostFiles.map((file) => ({
            host: file.host,
            kind: file.kind,
            ...(file.project === undefined ? {} : { project: file.project }),
            path: file.path,
            size: file.size,
            sha256: file.sha256,
        })),
        above: above.map((team) => ({
            name: team.name,
            ...(team.parent === undefined ? {} : { parent: team.parent }),
            files: team.files.map((file) => ({ path: file.path, size: file.size, sha256: file.sha256 })),
        })),
        leftOut: Object.fromEntries([...leftOut].map(([name, counts]) => [name, { ...counts }])),
    };
    return { files, hostFiles, hostFolders: hosts.map((host) => host.count), above, refusals, loosePaths, skipped, unknown, unusedSkips, reviewed, unusedReviews, leftOut, manifest };
}
