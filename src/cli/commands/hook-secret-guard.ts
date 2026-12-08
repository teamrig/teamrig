import { secretGuardOf, secretGuardReply, secretPatternsOf } from '../../hooks/secret-guard.ts';
import type { HookEvent, HookReply } from '../../ports/host/index.ts';
import { secretRulesOf } from '../../secret-guard/rules.ts';
import { DISK_LOOKUPS } from '../../secret-guard/lookups.ts';
import { diskScriptTexts } from '../../secret-guard/script-files.ts';
import { secretFilesOf } from '../secret-files.ts';
import type { CliRuntime } from '../runtime.ts';
import { guardHook } from './hook-guard-command.ts';
import type { GuardLoad } from './hook-guard-load.ts';

/** The secret guard's reply: it refuses, or asks about, a call that would print a secret or whose text holds one; none when it lets the call go. */
export function secretGuardReplyOf(runtime: CliRuntime, guard: GuardLoad, event: HookEvent): HookReply | undefined {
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
