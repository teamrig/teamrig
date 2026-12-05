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
import { overlayKeyOf } from '../../overlay/key-name.ts';
import { DEFAULT_OVERLAY_KEY, type OverlayKey } from '../../overlay/key-scanner.ts';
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

/** The view the overlay key opens, and that key. */
interface OverlayChoice {
  readonly view: OverlayView;
  readonly key: OverlayKey;
}

/** The team's overlay key (open.overlayKey); the default where the team config is not read. */
function keyOf(name: string): OverlayKey {
  const read = overlayKeyOf(name);
  // The config parse already refused a name overlayKeyOf cannot read and kept the default in its place.
  return read.kind === 'key' ? read.key : DEFAULT_OVERLAY_KEY;
}

/** The notice the view shows when no session is named. */
const NO_SESSION = `no session to show: start it with \`${KIT_NAME} run --session <id> -- <program>\`.`;

/**
 * The task view of `session`'s team, read at each open, on the team's overlay key; a notice instead when there is no
 * session or no team, on the default key where the team config is not read.
 */
async function overlayOf(runtime: CliRuntime, session: string | undefined): Promise<OverlayChoice> {
  let kit: Awaited<ReturnType<typeof openTeamKit>>;
  try {
    kit = await openTeamKit(runtime);
  } catch (error) {
    return { view: noticeView(session === undefined ? NO_SESSION : errorMessage(error)), key: DEFAULT_OVERLAY_KEY };
  }
  const config = kit.load.status === 'loaded' ? kit.load.config : undefined;
  const key = config === undefined ? DEFAULT_OVERLAY_KEY : keyOf(config.open.overlayKey);
  if (session === undefined) {
    return { view: noticeView(NO_SESSION), key };
  }
  if (config === undefined) {
    return { view: noticeView(`${KIT_NAME} could not read the team config; run \`${KIT_NAME} doctor\`.`), key };
  }
  try {
    const { renames } = await new JsonlRenameLog(runtime.files, kit.paths.renames).read();
    const id = sessionIdOf(new Roster(config, kit.paths.team, renames), session);
    return { view: registerOverlayView(runtime, kit.paths, config, id, teamZone(config, runtime)), key };
  } catch (error) {
    return { view: noticeView(errorMessage(error)), key };
  }
}

/**
 * `teamrig run [--session <id|name>] -- <program> [args...]`: runs the program found on PATH as a shell would, with
 * the task view on the team's overlay key (open.overlayKey, Ctrl+] by default), and returns the program's own exit code (or `128 + signal`).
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
  const { view, key } = await overlayOf(runtime, session);
  const end = await runWithOverlay(
    load.packages.pty,
    runtime.overlay.host,
    { program, args: programArgs, cwd: runtime.cwd, env: runtime.env },
    { key, view, screens: load.packages.screens },
  );
  return exitCodeOfEnd(end);
}
