import { win32 } from 'node:path';
import type { Env } from './home.ts';
import type { PathProbe } from './path-probe.ts';
import { envVariable, findProgram } from './path-search.ts';
import type { ProgramResult, ProgramRunner } from './program-runner.ts';

/** Whether the browser was asked to open the URL; when not, the caller prints it to the person's terminal (D2). */
export type OpenOutcome = { readonly kind: 'opened' } | { readonly kind: 'not-opened'; readonly why: string };

/** Opens an https URL in the person's browser. */
export interface UrlOpener {
  /**
   * Hands `url` to the system's opener as one argument, with no shell (A7). Throws for a URL that is not a plain
   * https one, which only a coding error makes; an opener that is missing or fails is `not-opened`.
   */
  open(url: string): Promise<OpenOutcome>;
}

export interface UrlOpenerDeps {
  readonly platform: NodeJS.Platform;
  readonly env: Env;
  readonly probe: PathProbe;
  /** Starts the opener with no shell (src/core/program-runner.ts). */
  readonly run: ProgramRunner;
}

/** A program and the words before the URL. */
interface Opener {
  readonly program: string;
  readonly args: readonly string[];
}

/** Whether `url` is a plain https URL that passes as one argument as it is: parsed, normalized, no space or control. */
export function isOpenableUrl(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:' && parsed.href === url && parsed.username === '' && parsed.password === '' && !/[\s\u0000-\u001f\u007f"]/.test(url);
}

/**
 * The opener started from its absolute path, never a bare name (A7): on Windows `rundll32.exe url.dll,
 * FileProtocolHandler` under %SystemRoot%\System32, on macOS /usr/bin/open, elsewhere /usr/bin/xdg-open, then
 * xdg-open found on PATH. Undefined when there is none, or (outside Windows and macOS) no display to open it on.
 */
async function openerOf(deps: UrlOpenerDeps): Promise<Opener | undefined> {
  const { platform, env, probe } = deps;
  if (platform === 'win32') {
    // envVariable takes the name in upper case and matches Windows' `SystemRoot` case-blind.
    const root = envVariable(env, 'SYSTEMROOT', platform);
    if (root === undefined || !win32.isAbsolute(root)) {
      return undefined;
    }
    const program = win32.join(root, 'System32', 'rundll32.exe');
    return (await probe.kind(program)) === 'file' ? { program, args: ['url.dll,FileProtocolHandler'] } : undefined;
  }
  if (platform === 'darwin') {
    return (await probe.kind('/usr/bin/open')) === 'file' ? { program: '/usr/bin/open', args: [] } : undefined;
  }
  const display = envVariable(env, 'DISPLAY', platform) ?? envVariable(env, 'WAYLAND_DISPLAY', platform);
  if (display === undefined || display === '') {
    return undefined;
  }
  if ((await probe.kind('/usr/bin/xdg-open')) === 'file') {
    return { program: '/usr/bin/xdg-open', args: [] };
  }
  const found = await findProgram('xdg-open', deps);
  return found === undefined ? undefined : { program: found, args: [] };
}

/** The opener over `deps`. */
export function urlOpenerOf(deps: UrlOpenerDeps): UrlOpener {
  return {
    async open(url) {
      if (!isOpenableUrl(url)) {
        throw new Error('only a plain https URL is handed to the browser');
      }
      const opener = await openerOf(deps);
      if (opener === undefined) {
        return { kind: 'not-opened', why: 'no browser opener on this machine' };
      }
      let ended: ProgramResult;
      try {
        ended = await deps.run({ program: opener.program, args: [...opener.args, url] });
      } catch {
        return { kind: 'not-opened', why: 'the browser opener did not start' };
      }
      // Nothing the opener printed is shown: it could repeat the URL, and with it the sign-in's state.
      return ended.end.kind === 'exited' && ended.end.code === 0 ? { kind: 'opened' } : { kind: 'not-opened', why: 'the browser opener failed' };
    },
  };
}
