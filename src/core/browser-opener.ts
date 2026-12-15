import type { ProgramRequest, ProgramRunner } from './program-runner.ts';

/** How long the system's opener may take: it hands the URL to the browser and exits, it does not wait for the page. */
export const BROWSER_OPEN_TIMEOUT_MS = 15_000;

/** Opens a URL in the person's default browser; false when the system's opener could not start or failed. */
export type BrowserOpener = (url: string) => Promise<boolean>;

/**
 * The system's own opener for `url`, run with no shell, so nothing in the URL is read as a command: `open` on macOS,
 * `xdg-open` on Linux and the BSDs, and on Windows the URL protocol handler through `rundll32`, since `start` is a
 * builtin of cmd.exe and `explorer.exe` exits 1 even when it opened the page.
 */
export function browserCommandOf(platform: NodeJS.Platform, url: string): ProgramRequest {
  if (platform === 'win32') {
    return { program: 'rundll32', args: ['url.dll,FileProtocolHandler', url] };
  }
  if (platform === 'darwin') {
    return { program: 'open', args: [url] };
  }
  return { program: 'xdg-open', args: [url] };
}

/** The opener over a program runner for this platform. */
export function browserOpenerOf(run: ProgramRunner, platform: NodeJS.Platform): BrowserOpener {
  return async (url) => {
    try {
      const result = await run(browserCommandOf(platform, url));
      return result.end.kind === 'exited' && result.end.code === 0;
    } catch {
      return false;
    }
  };
}
