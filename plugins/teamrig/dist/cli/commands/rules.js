import { Roster } from "../../config/roster.js";
import { ENV, KIT_NAME } from "../../core/home.js";
import { hasUnprintable } from "../../core/printable.js";
import { SecretScanner } from "../../core/secrets.js";
import { sessionStartContext } from "../../hooks/session-start.js";
import { JsonlRenameLog } from "../../names/log.js";
import { RulesChangeLog, rulesDiff } from "../../rules/changes.js";
import { TEAM_RULES_MAX_CHARS } from "../../rules/pack.js";
import { noPositionals, requiredFlag } from "../args.js";
import { fileLockOf } from "../file-locks.js";
import { callerOf, sessionRef } from "../inputs.js";
import { findTeam, leadOnly, openKit, openTeamKit, requireConfig, rosterOf, rulesClockOf, sessionIdOf } from "../kit.js";
import { EXIT, RefusedError } from "../runtime.js";
import { keptRulesAboveOf, readTeamRules } from "../team-rules.js";
import { loadTree } from "../tree.js";
import { ownerDelegatesNow } from "./delegation.js";
/**
 * `rules [--session <id|name>]`: the rules of the team and of each team above it, and who the session is, the same text the
 * SessionStart hook gives. A tab that set the team up started with no team, so it loads them with
 * this instead of a restart.
 */
export async function rules(args, runtime) {
    noPositionals(args);
    const { team } = await findTeam(runtime);
    const kit = await openKit(runtime, team);
    const config = requireConfig(kit, runtime, 'read');
    const { renames } = await new JsonlRenameLog(runtime.files, kit.paths.renames).read();
    const flag = args.flags.get('session');
    const roster = new Roster(config, kit.paths.team, renames);
    if (flag !== undefined) {
        sessionIdOf(roster, sessionRef('--session', flag));
    }
    const fromEnv = runtime.env[ENV.session]?.trim();
    const inEnv = flag === undefined && fromEnv !== undefined && fromEnv !== '';
    const kitTree = await loadTree(runtime);
    const context = sessionStartContext({
        team,
        platform: runtime.platform,
        clock: rulesClockOf(runtime),
        load: kit.load,
        teamRules: await readTeamRules(runtime, kit, kitTree),
        keptRulesAbove: keptRulesAboveOf(kit, kitTree),
        delegated: await ownerDelegatesNow(runtime, kit.paths, config, roster),
        renames,
        titleNote: undefined,
        refreshNote: undefined,
        liveTasksNote: undefined,
        modelNote: undefined,
        verifyNote: undefined,
        duplicateNote: undefined,
        worktreeNote: undefined,
        treeNote: undefined,
        autoModeNote: undefined,
        session: flag ?? (inEnv ? fromEnv : undefined),
        sessionInEnv: inEnv,
        tree: kitTree.tree.placeOf(team),
        command: KIT_NAME,
    });
    runtime.out.stdout(context);
    return EXIT.ok;
}
/**
 * `rules write --text "<the whole new rules.md>" [--yes]`: the lead replaces its own team's rules.md (T6077), the one
 * route a lead in a sandboxed AI CLI has to it, through the sandbox writer. Only the team's own lead writes it, never a
 * team above's or a sibling's; the text must fit what a session start shows in full (TEAM_RULES_MAX_CHARS) and hold no
 * secret, as every session of the team reads it. Under the change log's lock it appends the whole text before and
 * after to the log, which the next daily meeting lists, then writes the file; without --yes it shows the change and
 * writes nothing.
 */
export async function write(args, runtime) {
    noPositionals(args);
    const text = requiredFlag(args.flags, 'text');
    const caller = callerOf(args.flags, runtime.env);
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'write');
    const by = leadOnly(await rosterOf(runtime, kit, config), caller, "writes the team's rules.md");
    if (text.trim() === '') {
        throw new RefusedError(`--text is blank: rules write replaces the whole of ${kit.paths.teamRules}, so give its new text`);
    }
    // The cap measures the text as written, padding too: a session start shows the file's whole text (security T6132 N1).
    if (text.length > TEAM_RULES_MAX_CHARS) {
        throw new RefusedError(`the text is ${text.length} characters, over the ${TEAM_RULES_MAX_CHARS} a session start shows in full; shorten it`);
    }
    // Every session reads rules.md and the owner reviews it at the meeting: an escape, a bidi mark or a character that
    // draws as nothing could make the text a model reads differ from the lines the owner sees (security T6132 C1). Line
    // breaks and tabs are the text's own.
    if (text.split(/[\r\n\t]/).some(hasUnprintable)) {
        throw new RefusedError('the text holds a control character or invisible format character (a bidi mark, a zero-width character) besides line breaks and tabs; write it as plain text');
    }
    const secret = new SecretScanner(config.register.secretPatterns).find(text);
    if (secret !== undefined) {
        throw new RefusedError(`the text looks like it holds a secret (${secret.description}); every session of the team reads rules.md`);
    }
    const log = new RulesChangeLog(runtime.files, kit.paths.rulesChanges);
    return fileLockOf(runtime, kit.paths.rulesChangesLock, config.lock).run(async () => {
        const before = (await runtime.files.read(kit.paths.teamRules)) ?? '';
        if (before === text) {
            runtime.out.stdout(`UNCHANGED ${kit.paths.teamRules} already holds this text; nothing written`);
            return EXIT.ok;
        }
        const { removed, added } = rulesDiff(before, text);
        const change = `${kit.paths.teamRules}: ${before.length} -> ${text.length} characters, ${removed.length} line(s) removed, ${added.length} added`;
        if (!args.switches.has('yes')) {
            runtime.out.stdout(`PREVIEW ${change}; nothing written (add --yes to write)`);
            return EXIT.ok;
        }
        // The log first: a change on file but missing from the log would never reach the meeting.
        await log.append({ at: new Date(runtime.clock.now()).toISOString(), session: by, before, after: text });
        await runtime.files.write(kit.paths.teamRules, text);
        runtime.out.stdout(`WROTE ${change}; the old text is in ${log.path}, and the next daily meeting lists the change`);
        return EXIT.ok;
    });
}
