import { commandInterpreter, INTERFACE_VERSION, type OpenAnswer, type PaneOpen, type StartRequest, type TerminalDeps, type TerminalPort, type Unserved } from '../../../plugin-api/index.ts';

const UNSERVED: Unserved = { kind: 'unserved' };

const NOT_INSTALLED = 'cmd.exe is not installed';

/**
 * cmd reads a quoted argument as written, `&`, `|`, `^` and `;` included, but expands `%VAR%` inside quotes too, and
 * no quote in one can be escaped; `/v:off` keeps `!` plain.
 */
const UNSAFE = /["%\p{Cc}]/u;

/**
 * An argument as a program's own command-line parser reads it back (the C runtime's rules): quoted, with a trailing
 * run of backslashes doubled so the closing quote stays a quote. UNSAFE keeps quotes out of the argument itself.
 */
function programArgument(arg: string): string {
  return `"${arg.replace(/(\\+)$/u, '$1$1')}"`;
}

/**
 * The launcher that opens the pane's window: cmd's `start`, titled, in the folder. `/s` strips only the quotes around
 * the whole line, so the line reaches `start` as written, which is why its arguments are handed over verbatim.
 */
function launcherOf(env: TerminalDeps['env'], { title, folder, argv }: PaneOpen): StartRequest {
  const line = ['start', `"${title}"`, '/d', `"${folder}"`, ...argv.map(programArgument)].join(' ');
  return { command: commandInterpreter(env), args: ['/d', '/v:off', '/s', '/c', `"${line}"`], cwd: folder, mode: 'exit', verbatim: true };
}

/**
 * The Windows console port: a pane is a console window of its own, opened through cmd's `start` because a program
 * started detached would get no console to show. Its title is the pane it answers; it opens panes and serves nothing
 * else, as its declaration says.
 */
export function windowsConsolePort(deps: TerminalDeps): TerminalPort {
  return {
    capabilities: async () => ({ requests: ['open'], interfaces: [INTERFACE_VERSION], seesDraft: false }),
    open: async (request: PaneOpen): Promise<OpenAnswer> => {
      const unsafe = [request.title, request.folder, ...request.argv].find((text) => UNSAFE.test(text));
      if (unsafe !== undefined) {
        return { kind: 'failed', why: `cmd would misread ${JSON.stringify(unsafe)} (it holds " % or a control character)` };
      }
      const outcome = await deps.processes.start(launcherOf(deps.env, request));
      switch (outcome.kind) {
        case 'started':
          return { kind: 'opened', pane: request.title };
        case 'missing':
          return { kind: 'failed', why: NOT_INSTALLED };
        case 'failed':
          return { kind: 'failed', why: outcome.error };
      }
    },
    split: async () => UNSERVED,
    focus: async () => UNSERVED,
    close: async () => UNSERVED,
    restart: async () => UNSERVED,
    rename: async () => UNSERVED,
    deliver: async () => UNSERVED,
    isIdle: async () => UNSERVED,
    list: async () => UNSERVED,
  };
}
