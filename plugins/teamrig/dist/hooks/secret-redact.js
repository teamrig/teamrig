import { isAbsolute, join } from 'node:path';
import { isRecord } from "../core/guards.js";
import { KIT_NAME } from "../core/home.js";
import { EnvAssignments } from "../secret-guard/env-assignments.js";
import { fixtureKinds } from "../secret-guard/fixtures.js";
import { BY_NAME } from "../secret-guard/paths.js";
import { answerTexts, ToolOutputRedactor } from "../secret-guard/redactor.js";
/**
 * The finders and redactor shared by `hook secret-redact` and `teamrig redact-exec`, so both paths redact the exact
 * same secret shapes and variable assignments.
 */
export function secretFindersOf(rules) {
    return [rules.shapes, new EnvAssignments(rules.names)];
}
export function redactorOf(rules) {
    return new ToolOutputRedactor(secretFindersOf(rules));
}
/**
 * The result to redact: the answer of the event's call where its host takes a replacement for it (T1369), since the
 * replacement must keep the answer's shape; undefined for any other call's, which stays as it is.
 */
export function redactableResultOf(event) {
    const { call } = event;
    return call?.replaceable === undefined ? undefined : { tool: call.name, response: call.replaceable };
}
/**
 * The result to withhold (T5569): the answer of the event's call where its host takes no replacement for it but takes
 * it from the model whole when the hook blocks after the call; undefined where `redactableResultOf` gives one, and where
 * a block leaves the answer in place. An answer that is no object is scanned as `{ output: <answer> }`.
 */
export function withheldResultOf(event) {
    const { call } = event;
    if (call === undefined || call.replaceable !== undefined || call.withheldOnBlock === undefined) {
        return undefined;
    }
    const answer = call.withheldOnBlock;
    return { tool: call.name, response: isRecord(answer) ? answer : { output: answer } };
}
/**
 * Where the event's call says its result came from, for the fixture judge (T5803 N2): a read's own path, a search of
 * one file's path (its lines name no file), or a folder search's output texts where its host opens each match line
 * with its file and number; none for any other call, a shell's above all, whose text may name a test file while it
 * prints a real value. A file's path is taken with every link resolved, so a link in a test folder is judged by its
 * target too.
 */
export async function fixtureSourceOf(event, response, files) {
    const { call } = event;
    if (call?.kind === 'read') {
        return call.path === undefined ? undefined : fileSourceOf(call.path, event.cwd, files);
    }
    if (call?.kind !== 'search') {
        return undefined;
    }
    if (call.path !== undefined) {
        const searched = await fileSourceOf(call.path, event.cwd, files);
        if (searched.resolved !== undefined && (await files.size(searched.resolved)) !== undefined) {
            return searched;
        }
    }
    return call.linesNamePaths ? { from: 'search', texts: answerTexts(response) } : undefined;
}
/** A file source of `path` as the call wrote it, with its links resolved from the call's folder; unresolved when that fails. */
async function fileSourceOf(path, cwd, files) {
    const absolute = isAbsolute(path) ? path : cwd === undefined ? undefined : join(cwd, path);
    return { from: 'file', path, resolved: absolute === undefined ? undefined : await files.realPath(absolute) };
}
/** The kinds a redaction's result skips the rotation task for, as likely test fixtures (see `fixtureKinds`). */
export async function fixturesOf(event, response, redaction, rules, files) {
    return fixtureKinds(redaction.secrets, await fixtureSourceOf(event, response, files), (path) => rules.paths.listed(path, BY_NAME));
}
/** Who rotates a leaked secret: the team's security reviewer, else its lead; "the lead" when the config did not load. */
export function rotatorOf(load) {
    return load?.status === 'loaded' ? (load.config.roles.securityReviewer ?? load.config.roles.lead) : 'the lead';
}
const distinct = (values) => [...new Set(values)].join(', ');
/**
 * What the model does about the leak: nothing more where every kind has its rotation task, which it is told; else it
 * asks the rotator for one, told why filing it failed. A kind taken for a test fixture is named as one, and the model
 * asks the rotator for a task if the value is real after all.
 */
export function rotationText(rotator, rotations) {
    const tasks = rotations.flatMap((rotation) => ('task' in rotation ? [rotation.task] : []));
    const problems = rotations.flatMap((rotation) => ('problem' in rotation ? [rotation.problem] : []));
    const fixtures = rotations.flatMap((rotation) => ('fixture' in rotation ? [rotation.kind] : []));
    const parts = [
        ...(tasks.length === 0 ? [] : [`${rotator} rotates it in ${distinct(tasks)}`]),
        ...(problems.length === 0
            ? []
            : [`ask ${rotator} to rotate ${tasks.length + fixtures.length === 0 ? 'it' : 'the rest'} with a register task (filing one failed: ${distinct(problems)})`]),
        ...(fixtures.length === 0
            ? []
            : [`the ${distinct(fixtures)} was masked as a likely test fixture read from a test file, so no task was filed; if it is a real secret, ask ${rotator} for a rotation task`]),
    ];
    return `${parts.join('; ')}.`;
}
/** The line for the model: the kinds found, never a value, what becomes of them, and whether part of the result went unscanned. */
export function redactedLine(redaction, rotation) {
    const line = leakLine(redaction.classes, 'redacted', rotation);
    return redaction.cut ? `${line} Part of the result was past the scan's cap and was not checked.` : line;
}
/**
 * The line for the model in place of a withheld result (T5569): the kinds found, never a value, what becomes of them,
 * and how to get the rest. The whole result is withheld, so no part the scan's cap left unchecked reaches the model.
 */
export function withheldLine(redaction, rotation) {
    return `${leakLine(redaction.classes, 'withheld whole', rotation)} To see the rest of the result, run the step again so that its output leaves the secret out.`;
}
function leakLine(classes, done, rotation) {
    return `${KIT_NAME}: this result held a secret (${classes.join(', ')}); it was ${done} before you saw it. Treat it as leaked: ${rotation} Do not print it again.`;
}
