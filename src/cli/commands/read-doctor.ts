import { once } from '../../core/once.ts';
import { SecretScanner } from '../../core/secrets.ts';
import type { Finding } from '../../doctor/doctor.ts';
import type { StepResult } from '../../install/steps.ts';
import { doctorBody, type SecretShapes } from '../../interface/index.ts';
import { UsageError } from '../args.ts';
import { doctorStatus, lookForKit, type KitLook } from '../doctor-status.ts';
import type { CliRuntime } from '../runtime.ts';
import { doctorFindingsOf } from './doctor.ts';
import type { DocumentSource, ReadScope } from './read-source.ts';

/** What one `doctor` answer is made of: the probes' results, read once per run. */
interface Checks {
  readonly install: readonly StepResult[];
  readonly setup: readonly StepResult[];
  readonly findings: readonly Finding[];
}

/**
 * `doctor`: what `teamrig doctor` prints, as data, for a health screen: the install checks, the team setup checks and
 * the team's health findings, each with its fix. It reads the caller's own team only, since its checks probe this
 * machine, and a team above is checked on its own lead's. Its checks are live probes no file stamp follows, so its
 * revision is a hash of what they found: `--unless` saves a reader the bytes of an unchanged answer, not the probes.
 */
export function doctorSource(scope: ReadScope): DocumentSource {
  const { runtime, kit, config, own } = scope;
  if (kit.paths.team !== own) {
    throw new UsageError(`doctor checks this machine for your own team (${own}): ask for it without --team`);
  }
  const look: KitLook = { kind: 'found', team: own, kit };
  const checks = once(async (): Promise<Checks> => {
    const status = await doctorStatus(runtime, look);
    return { install: status.install, setup: status.setup, findings: await doctorFindingsOf(runtime, kit, config) };
  });
  return checksSource(runtime, own, checks, new SecretScanner(config.register.secretPatterns));
}

/**
 * `doctor` for a run with no team: the install checks alone, with `team` null, so a setup screen shows what is left
 * to install before there is a team to check.
 */
export function teamlessDoctorSource(runtime: CliRuntime): DocumentSource {
  const checks = once(async (): Promise<Checks> => {
    const status = await doctorStatus(runtime, await lookForKit(runtime));
    return { install: status.install, setup: [], findings: [] };
  });
  return checksSource(runtime, null, checks, new SecretScanner());
}

function checksSource(runtime: CliRuntime, team: string | null, checks: () => Promise<Checks>, shapes: SecretShapes): DocumentSource {
  return {
    async parts() {
      // The probes' own results stand in for file stamps; when they ran is left out, so an unchanged machine hashes the same.
      return { document: 'doctor', args: [['team', team]], stamps: [JSON.stringify(await checks())] };
    },
    async build() {
      const body = doctorBody({ team, now: runtime.clock.now(), ...(await checks()), userHome: runtime.userHome, shapes });
      return { body, problems: [] };
    },
  };
}
