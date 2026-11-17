import { SecretScanner } from '../../core/secrets.ts';
import type { FreezePorts } from '../../delivery/freeze-store.ts';
import { deliveryPlaces, type DeliveryPlaces } from '../../delivery/places.ts';
import {
  addPipelineFreeze,
  endPipelineFreeze,
  MAX_PIPELINE_FREEZE_MS,
  pipelineFreezeText,
  type PipelineFreeze,
  type PipelineFreezeRequest,
} from '../../delivery/pipeline-freezes.ts';
import { isStepKind, STEP_KINDS, type StepKind } from '../../delivery/process-request.ts';
import { exitCodeOf, type StepEnd } from '../../delivery/steps.ts';
import { commandLine } from '../../test-run/shell.ts';
import { requiredFlag, UsageError, type ParsedArgs } from '../args.ts';
import { pipelineFreezesLockOf } from '../delivery-ports.ts';
import { callerOf, instantOf, listOf } from '../inputs.ts';
import { leadOrDeliveryOwnerOnly, openTeamKit, requireConfig, rosterOf, teamZone } from '../kit.ts';
import { EXIT, type CliRuntime, type ExitCode } from '../runtime.ts';
import { writtenOrExit } from './freeze.ts';

/** What a pipeline freeze command works on: the session, the places, the team's secret patterns and the freezes' ports. */
interface PipelineFreezeContext {
  readonly session: string;
  readonly places: DeliveryPlaces;
  readonly secretPatterns: readonly string[];
  readonly ports: FreezePorts;
}

/** The context, the caller refused unless it is the lead or the delivery owner, since a freeze holds every team's steps. */
async function contextOf(args: ParsedArgs, runtime: CliRuntime, what: string): Promise<PipelineFreezeContext> {
  const caller = callerOf(args.flags, runtime.env);
  const kit = await openTeamKit(runtime);
  const config = requireConfig(kit, runtime, 'read');
  const session = leadOrDeliveryOwnerOnly(await rosterOf(runtime, kit, config), caller, what);
  const places = deliveryPlaces(config.delivery, kit.paths);
  const zone = teamZone(config, runtime);
  return {
    session,
    places,
    secretPatterns: config.register.secretPatterns,
    ports: { files: runtime.files, clock: runtime.clock, zone, lock: pipelineFreezesLockOf(runtime, places.pipelineFreezesLock, zone) },
  };
}

/** `--kinds test,build`: step kinds, each one of `STEP_KINDS`. */
function kindsOf(text: string): StepKind[] {
  const words = listOf('--kinds', text);
  const kinds = words.filter(isStepKind);
  const unknown = words.filter((word) => !isStepKind(word));
  if (unknown.length > 0) {
    throw new UsageError(`--kinds "${text}": ${unknown.join(', ')} ${unknown.length === 1 ? 'is not a step kind' : 'are not step kinds'} (${STEP_KINDS.join(', ')})`);
  }
  return kinds;
}

/** The request's session, reason and kinds, from `from` to `to`. */
function requestOf(args: ParsedArgs, context: PipelineFreezeContext, from: number, to: number): PipelineFreezeRequest {
  const kindsText = args.flags.get('kinds');
  return {
    session: context.session,
    from: new Date(from),
    to: new Date(to),
    reason: requiredFlag(args.flags, 'reason'),
    ...(kindsText === undefined ? {} : { kinds: kindsOf(kindsText) }),
  };
}

/**
 * `teamrig pipeline freeze --to <time> --reason "<why>" [--from <time>] [--kinds <a,b>]`: no new step of the kinds
 * (every kind without --kinds) starts on this host from --from (default now) to --to. With `--while -- <command ...>`,
 * the freeze starts now and holds while the command runs (see `freezeWhile`). Exit 0 frozen, 1 when the freezes stayed
 * busy, 2 refused.
 */
export async function pipelineFreeze(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  if (args.switches.has('while')) {
    return freezeWhile(args, runtime);
  }
  if (args.rest.length > 0) {
    throw new UsageError('a command after -- runs only with --while, which holds the freeze while it runs');
  }
  const context = await contextOf(args, runtime, 'freezes the pipeline');
  const times = { nowMs: runtime.clock.now(), zone: context.ports.zone };
  const fromText = args.flags.get('from');
  const from = fromText === undefined ? times.nowMs : instantOf('--from', fromText, times);
  const request = requestOf(args, context, from, instantOf('--to', requiredFlag(args.flags, 'to'), times));
  const written = writtenOrExit(runtime, await addPipelineFreeze(context.ports, context.places, new SecretScanner(context.secretPatterns), request));
  if (written.kind === 'exit') {
    return written.code;
  }
  runtime.out.stdout(`FROZEN ${pipelineFreezeText(written.value, context.ports.zone)}`);
  return EXIT.ok;
}

/**
 * `--while -- <command ...>`: the freeze starts now, held by this process, and the command runs here (not through the
 * queue). The freeze ends as the command exits, or as this process dies (readers take a freeze whose holder no longer
 * runs as ended), and at --to at the latest (default the longest a freeze may last), where the command is killed.
 * Exit 0 when the command passed, 1 otherwise or when the freezes stayed busy, 2 refused.
 */
async function freezeWhile(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  if (args.flags.get('from') !== undefined) {
    throw new UsageError('--while starts the freeze now, as its command starts: give no --from');
  }
  if (args.rest.length === 0) {
    throw new UsageError('--while needs the command it holds the pipeline for, after --: teamrig pipeline freeze --while --reason "<why>" -- <command ...>');
  }
  const context = await contextOf(args, runtime, 'freezes the pipeline');
  const nowMs = runtime.clock.now();
  const toText = args.flags.get('to');
  const to = toText === undefined ? nowMs + MAX_PIPELINE_FREEZE_MS : instantOf('--to', toText, { nowMs, zone: context.ports.zone });
  const request = { ...requestOf(args, context, nowMs, to), pid: runtime.pid };
  const written = writtenOrExit(runtime, await addPipelineFreeze(context.ports, context.places, new SecretScanner(context.secretPatterns), request));
  if (written.kind === 'exit') {
    return written.code;
  }
  runtime.out.stdout(`FROZEN ${pipelineFreezeText(written.value, context.ports.zone)}`);
  let end: StepEnd;
  try {
    const command = commandLine(args.rest, runtime.platform);
    end = await runtime.steps.run({ command, cwd: runtime.cwd, env: runtime.env, timeoutMs: Math.max(0, to - runtime.clock.now()) });
  } finally {
    await unfreezeHeld(runtime, context, written.value);
  }
  const code = exitCodeOf(end);
  if (code === 0) {
    return EXIT.ok;
  }
  runtime.out.stdout(end.kind === 'timedOut' ? 'FAILED the command ran until the freeze ended and was killed' : `FAILED the command exited ${code}`);
  return EXIT.failed;
}

/**
 * Ends the freeze this process held, as its command ended. One its bound ended (the command was killed there) prints as
 * it stands; one the lead or the delivery owner ended meanwhile is said so.
 */
async function unfreezeHeld(runtime: CliRuntime, context: PipelineFreezeContext, freeze: PipelineFreeze): Promise<void> {
  const holder = (pid: number): boolean => pid === runtime.pid || runtime.sessionProcesses.alive(pid);
  const outcome = await endPipelineFreeze(context.ports, context.places, context.session, freeze.id, holder);
  switch (outcome.kind) {
    case 'done':
      runtime.out.stdout(`UNFROZEN ${pipelineFreezeText(outcome.value, context.ports.zone)}`);
      return;
    case 'refused':
      runtime.out.stdout(
        runtime.clock.now() >= Date.parse(freeze.to) ? `UNFROZEN ${pipelineFreezeText(freeze, context.ports.zone)}` : `UNFROZEN ${freeze.id} had already ended (${outcome.reason})`,
      );
      return;
    case 'busy':
      runtime.out.stdout(`UNFROZEN ${freeze.id} as this process ends (${outcome.reason})`);
      return;
  }
}

/** `teamrig pipeline unfreeze <id>`: ends a holding pipeline freeze now, or drops one still to come. Exit 0 ended, 1 busy, 2 refused. */
export async function pipelineUnfreeze(args: ParsedArgs, runtime: CliRuntime): Promise<ExitCode> {
  const [id, ...extra] = args.positionals;
  if (id === undefined || extra.length > 0) {
    throw new UsageError('give one pipeline freeze id, such as F3 (teamrig pipeline lists them)');
  }
  const context = await contextOf(args, runtime, 'ends a pipeline freeze');
  const written = writtenOrExit(runtime, await endPipelineFreeze(context.ports, context.places, context.session, id, (pid) => runtime.sessionProcesses.alive(pid)));
  if (written.kind === 'exit') {
    return written.code;
  }
  runtime.out.stdout(`UNFROZEN ${pipelineFreezeText(written.value, context.ports.zone)}`);
  return EXIT.ok;
}
