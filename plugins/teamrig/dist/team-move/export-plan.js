import * as nodePath from 'node:path';
import { sha256Of } from "../setup/backup.js";
import { bundleStamp } from "./bundle-format.js";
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
function secretLine(text, scanner) {
    const index = text.split('\n').findIndex((line) => scanner.find(line) !== undefined);
    return index === -1 ? undefined : index + 1;
}
/**
 * A binary file goes in byte for byte: no path is tokenized in it (rewriting bytes would break the file), but a
 * secret written in it as plain ASCII still stops the export. latin1 maps each byte to one character, so the scan
 * sees every byte and no decoding error hides one.
 */
function planBinary(team, path, bytes, scanner, result) {
    const secret = scanner.find(Buffer.from(bytes).toString('latin1'));
    if (secret !== undefined) {
        result.refusals.push({ team, path, reason: `looks like it holds a secret (${secret.description}); move the secret out of it or name it in --skip, then export again` });
        return;
    }
    result.files.push({ team, path, text: undefined, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: new Map() });
}
function planTeam(team, input, rules) {
    const result = { files: [], refusals: [], loosePaths: [], skipped: [], usedSkips: new Set(), leftOut: { machine: 0, private: 0, unknown: 0, skipped: 0 } };
    const refuse = (path, reason) => {
        result.refusals.push({ team: team.name, path, reason });
    };
    for (const file of team.files) {
        const path = bundlePath(team.folder, file.path, rules);
        if (path === undefined) {
            refuse(file.path, `is outside team ${team.name}'s folder`);
            continue;
        }
        const named = input.skip.filter((skip) => atOrUnder(skip, file.path, rules));
        if (named.length > 0) {
            named.forEach((skip) => result.usedSkips.add(skip));
            result.skipped.push({ team: team.name, path });
            result.leftOut.skipped += 1;
            continue;
        }
        const side = sideOf(team.inventory, file.path, rules);
        if (side === 'machine' || side === 'unknown' || (side === 'private' && !input.includePrivate)) {
            result.leftOut[side] += 1;
            continue;
        }
        if ('bytes' in file) {
            planBinary(team.name, path, file.bytes, input.scanner, result);
            continue;
        }
        if (file.text === undefined) {
            refuse(path, 'could not be read; name it in --skip to leave it out, or fix it and export again');
            continue;
        }
        const held = tokensIn(file.text);
        if (held.length > 0) {
            refuse(path, `already holds a teamrig path token on line ${held.map((token) => token.line).join(', ')}; an import would rewrite it, so name it in --skip or edit it`);
            continue;
        }
        const { text, replaced } = tokenizeText(file.text, input.roots, input.platform);
        const secret = input.scanner.find(text);
        if (secret !== undefined) {
            const line = secretLine(text, input.scanner);
            const where = line === undefined ? '' : ` on line ${line}`;
            refuse(path, `looks like it holds a secret (${secret.description})${where}; move the secret out of it or name it in --skip, then export again`);
            continue;
        }
        const bytes = Uint8Array.from(Buffer.from(text, 'utf8'));
        result.files.push({ team: team.name, path, text, bytes, size: bytes.length, sha256: sha256Of(bytes), tokens: replaced });
        for (const loose of absolutePathsIn(text)) {
            result.loosePaths.push({ team: team.name, file: path, path: loose.path, line: loose.line });
        }
    }
    return result;
}
function byTeamAndPath(a, b) {
    return a.team === b.team ? (a.path < b.path ? -1 : a.path > b.path ? 1 : 0) : a.team < b.team ? -1 : 1;
}
/** Each team's files planned in path order, with the manifest an import reads first. */
export function planExport(input) {
    const rules = input.rules ?? nodePath;
    const results = input.teams.map((team) => ({ team, result: planTeam(team, input, rules) }));
    const files = results.flatMap(({ result }) => result.files).sort(byTeamAndPath);
    const refusals = results.flatMap(({ result }) => result.refusals).sort(byTeamAndPath);
    const loosePaths = results.flatMap(({ result }) => result.loosePaths);
    const skipped = results.flatMap(({ result }) => result.skipped).sort(byTeamAndPath);
    const unusedSkips = input.skip.filter((skip) => !results.some(({ result }) => result.usedSkips.has(skip)));
    const leftOut = new Map(results.map(({ team, result }) => [team.name, result.leftOut]));
    const tokens = [...new Set(files.flatMap((file) => [...file.tokens.keys()]))].sort();
    const manifest = {
        ...bundleStamp(input.writer),
        teams: input.teams.map((team) => (team.parent === undefined ? { name: team.name } : { name: team.name, parent: team.parent })),
        highestId: input.highestId,
        tokens,
        // `binary` only where true, so a text-only bundle's entries read as format 1's did.
        files: files.map((file) => ({ team: file.team, path: file.path, size: file.size, sha256: file.sha256, ...(file.text === undefined ? { binary: true } : {}) })),
        leftOut: Object.fromEntries([...leftOut].map(([name, counts]) => [name, { ...counts }])),
    };
    return { files, refusals, loosePaths, skipped, unusedSkips, leftOut, manifest };
}
