// `teamrig run` (docs/design/overlay.md, T6118): starts an AI CLI in the person's terminal with the task view one key
// away. The AI CLI runs in a pseudo-terminal joined to the terminal, and the overlay key draws the session's tasks over
// it. Where the overlay cannot run (its packages missing, or no terminal a person types in), the AI CLI runs plainly
// with a one-line note why, so `teamrig run` is never the reason an AI CLI does not start.
import { Roster } from '../../config/roster.ts';
import { errorMessage } from '../../core/guards.ts';
import { KIT_NAME } from '../../core/home.ts';
import { exitCodeOfEnd } from '../../core/shell-end.ts';
import { JsonlRenameLog } from '../../names/log.ts';
import { findProgram } from '../../open/host-program.ts';
import { DEFAULT_OVERLAY_KEY } from '../../overlay/key-scanner.ts';
import { runWithOverlay, type OverlayView } from '../../overlay/overlay-terminal.ts';
import type { PackagesLoad } from '../../overlay/packages.ts';
import { noPositionals, UsageError, type ParsedArgs } from '../args.ts';
import { namedCallerOf } from '../inputs.ts';
import { openTeamKit, sessionIdOf, teamZone } from '../kit.ts';
import { registerOverlayView } from '../overlay-view.ts';
import type { CliRuntime, ProcessExit } from '../runtime.ts';

/** Why the overlay is off when the run has no terminal a person types in. */
const NOT_INTERACTIVE: PackagesLoad = { kind: 'missing', why: 'this is no terminal a person types in' };

/** A view that shows only `notice`: the overlay still opens and closes, and says why it has no tasks. */
function noticeView(notice: string): OverlayView {
  return { read: async () => ({ title: KIT_NAME, sections: [], notice }) };
}

/** The task view of `session`'s team, read at each open; a notice instead when there is no session or no team. */
async function viewOf(runtime: CliRuntime, session: string | undefined): Promise<OverlayView> {
  if (session === undefined) {
    return noticeView(`no session to show: start it with \`${KIT_NAME} run --session <id> -- <program>\`.`);
  }
  try {
    const kit = await openTeamKit(runtime);
    if (kit.load.status !== 'loaded') {
      return noticeView(`${KIT_NAME} could not read the team config; run \`${KIT_NAME} doctor\`.`);
    }
    const { renames } = await new JsonlRenameLog(runtime.files, kit.paths.renames).read();
    const id = sessionIdOf(new Roster(kit.load.config, kit.paths.team, renames), session);
    return registerOverlayView(runtime, kit.paths, kit.load.config, id, teamZone(kit.load.config, runtime));
  } catch (error) {
    return noticeView(errorMessage(error));
  }
}

/**
 * `teamrig run [--session <id|name>] -- <program> [args...]`: runs the program found on PATH as a shell would, with
 * the task view on Ctrl+], and returns the program's own exit code (or `128 + signal`).
 */
export async function runOverlay(args: ParsedArgs, runtime: CliRuntime): Promise<ProcessExit> {
  noPositionals(args);
  const [name, ...rest] = args.rest;
  if (name === undefined) {
    throw new UsageError(`name the program after --: ${KIT_NAME} run -- <program> [args...]`);
  }
  const session = namedCallerOf(args.flags, runtime.env);
  const found = await findProgram({ env: runtime.env, platform: runtime.platform, probe: runtime.probe, files: runtime.files, node: runtime.self.node }, name);
  if (found.kind === 'missing') {
    const skipped = found.skipped.length === 0 ? '' : ` (${found.skipped.join('; ')})`;
    runtime.out.stderr(`${KIT_NAME} run: ${name} was not found on PATH${skipped}.`);
    return 1;
  }
  const program = found.program.command;
  const programArgs = [...found.program.prefix, ...rest];
  const load = runtime.interactive ? await runtime.overlay.packages() : NOT_INTERACTIVE;
  if (load.kind === 'missing') {
    runtime.out.stderr(`${KIT_NAME} run: the task view is off (${load.why}); ${name} runs as usual.`);
    return exitCodeOfEnd(await runtime.overlay.plain.run({ program, args: programArgs, env: runtime.env }));
  }
  const view = await viewOf(runtime, session);
  const end = await runWithOverlay(
    load.packages.pty,
    runtime.overlay.host,
    { program, args: programArgs, cwd: runtime.cwd, env: runtime.env },
    { key: DEFAULT_OVERLAY_KEY, view, screens: load.packages.screens },
  );
  return exitCodeOfEnd(end);
}
