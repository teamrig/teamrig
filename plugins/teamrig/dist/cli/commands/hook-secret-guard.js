import { secretGuardOf, secretGuardReply, secretPatternsOf } from "../../hooks/secret-guard.js";
import { secretRulesOf } from "../../secret-guard/rules.js";
import { DISK_LOOKUPS } from "../../secret-guard/lookups.js";
import { diskScriptTexts } from "../../secret-guard/script-files.js";
import { secretFilesOf } from "../secret-files.js";
import { guardHook } from "./hook-guard-command.js";
/** The secret guard's reply: it refuses, or asks about, a call that would print a secret or whose text holds one; none when it lets the call go. */
export function secretGuardReplyOf(runtime, guard, event) {
    const config = secretGuardOf(guard.load);
    return secretGuardReply(event, {
        cwd: runtime.cwd,
        rules: secretRulesOf(config, runtime.userHome, runtime.platform, secretFilesOf(runtime), secretPatternsOf(guard.load)),
        secretReads: config.secretReads,
        writes: config.writes,
        scripts: diskScriptTexts(),
        lookups: DISK_LOOKUPS,
    });
}
/**
 * PreToolUse on Bash, PowerShell, Read, Grep and the file-writing tools: refuses, or asks about, a call that would print
 * a secret into the conversation, or whose line or written text holds one.
 */
export const secretGuard = guardHook(secretGuardReplyOf);
