import { gitKeys } from '../../composition/git-keys.ts';
import { gitContextProblem } from '../../core/git-context.ts';
import { CREDENTIAL_QUIT, credentialOperationOf, parseCredentialRequest, type CredentialRequest } from '../../core/git-credential.ts';
import type { ParsedArgs } from '../args.ts';
import { UsageError } from '../args.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';

/**
 * `teamrig git-credential <get|store|erase>`: git's credential helper for https to github.com. `get` answers with the
 * key saved for the repository owner git names in the path, read from the credential store alone (no environment
 * token stands in), or `quit=1` with a stderr line saying why, so git asks no later helper or prompt. It reads no key
 * unless git runs it in a plain context (core/git-context.ts). `store` and `erase` keep nothing and change
 * nothing: the keys are only teamrig's to save.
 */
export async function gitCredential(args: ParsedArgs, runtime: Pick<CliRuntime, 'readStdin' | 'out' | 'credentials' | 'gitSettings' | 'cwd' | 'env'>): Promise<ExitCode> {
  const operation = credentialOperationOf(args.positionals[0]);
  // git calls it with the operation word alone; a line with any flag, --session and --team too, is not git's call.
  if (operation === undefined || args.positionals.length !== 1 || args.common.size > 0) {
    throw new UsageError('usage: teamrig git-credential <get|store|erase> (git runs it as a credential helper)');
  }
  const request = await runtime.readStdin();
  if (operation !== 'get') {
    return EXIT.ok;
  }
  const parsed = parseCredentialRequest(request);
  const refusal = refusalOf(parsed, runtime);
  const answer =
    parsed.kind === 'refused' || refusal !== undefined
      ? { stdout: CREDENTIAL_QUIT, note: `teamrig git-credential: no key given: ${refusal}` }
      : await gitKeys(runtime.credentials).answer(parsed.ask);
  for (const line of answer.stdout.split('\n')) {
    if (line !== '') {
      runtime.out.stdout(line);
    }
  }
  if (answer.note !== undefined) {
    runtime.out.stderr(answer.note);
  }
  return EXIT.ok;
}

/** Why no key may be read for this request: one git never writes, or a git that runs the helper in no plain context. */
function refusalOf(request: CredentialRequest, runtime: Pick<CliRuntime, 'gitSettings' | 'cwd' | 'env'>): string | undefined {
  return request.kind === 'refused' ? request.why : gitContextProblem(request.ask, { settings: runtime.gitSettings(runtime.cwd, runtime.env), env: runtime.env });
}
