import type { ShippedHost } from '../../composition/host-ports.ts';
import { isUnsupported, type HostAccount, type SignedIn } from '../../ports/host/index.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { hostPresence, type FoundProgram } from './setup-hosts.ts';

/**
 * `teamrig install`'s sign-in step (T7678): for each AI CLI found on this machine whose adapter reads its sign-in
 * (`HostAccount`), runs the host's own status step through its program and says whether its person is signed in, with
 * the step that signs them in when not, so a signed-out AI CLI shows its fix before the install's questions. It needs
 * no kit and writes nothing, so a preview runs it too. Its lines are notes: a signed-out or unreadable host never fails
 * the install, which sets teamrig up all the same.
 */
export async function signInStep(runtime: CliRuntime, hosts: readonly ShippedHost[]): Promise<ExitCode> {
  runtime.out.stdout('STEP sign-in');
  const lines: string[] = [];
  for (const shipped of hosts) {
    const ports = shipped.ports({ env: runtime.env, platform: runtime.platform });
    const presence = await hostPresence(runtime, ports);
    if (presence.kind !== 'program') {
      continue;
    }
    const { account } = ports;
    if (isUnsupported(account)) {
      lines.push(`n/a ${shipped.name}: ${account.notice}`);
      continue;
    }
    lines.push(signInLine(shipped.name, account, await signedIn(runtime, presence.program, account)));
  }
  if (lines.length === 0) {
    lines.push('SKIPPED the sign-in check: no AI CLI was found on this machine');
  }
  lines.forEach((line) => runtime.out.stdout(`  ${line}`));
  return EXIT.ok;
}

/**
 * The host's sign-in as its status step tells it. Run through `runtime.run`, which keeps stdout and stderr apart and
 * shows neither, since a host may say it on either; a step that cannot start or is stopped by a signal tells nothing.
 */
async function signedIn(runtime: CliRuntime, program: FoundProgram, account: HostAccount): Promise<SignedIn> {
  const { command, prefix } = program.found;
  try {
    const result = await runtime.run({ program: command, args: [...prefix, ...account.statusStep], env: runtime.env, cwd: runtime.userHome });
    if (result.end.kind !== 'exited') {
      return 'unknown';
    }
    return account.signedIn({ exitCode: result.end.code, stdout: result.stdout, stderr: result.stderr });
  } catch {
    // The program would not start (gone since it was found, or refused): its sign-in is not known.
    return 'unknown';
  }
}

function signInLine(name: string, account: HostAccount, state: SignedIn): string {
  switch (state) {
    case 'yes':
      return `OK ${name} is signed in`;
    case 'no':
      return `NOTE ${name} is not signed in: ${account.signIn}`;
    case 'unknown':
      return `NOTE ${name}: teamrig could not tell whether you are signed in; if it asks you to sign in, ${account.signIn}`;
  }
}
