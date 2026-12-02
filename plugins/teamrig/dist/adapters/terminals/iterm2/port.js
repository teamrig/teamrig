import { INTERFACE_VERSION, shellCommand } from "../../../plugin-api/index.js";
const UNSERVED = { kind: 'unserved' };
/** iTerm2's own words for a pane it cannot open: osascript is not on PATH, which a Mac always has. */
const NOT_INSTALLED = 'osascript is not installed';
/**
 * The script iTerm2 runs: its run arguments are the pane's command as shell text and its title, so nothing of either
 * is ever read as AppleScript. The tab opens in iTerm2's current window, or in a new window when none is open.
 * `write text` types the command into the tab's login shell, as Terminal's `do script` does, so it runs with the
 * person's own PATH. Without `activate` iTerm2 stays behind the app the person is in; a kept focus also selects
 * again the tab the person was in, since a new tab is selected in its window.
 */
function script(focus) {
    const take = focus === 'take';
    const lines = [
        'on run argv',
        'tell application "iTerm2"',
        ...(take ? ['activate'] : []),
        'set theWindow to current window',
        'if theWindow is missing value then',
        'set theWindow to (create window with default profile)',
        'set theSession to current session of theWindow',
        'else',
        'set previousTab to current tab of theWindow',
        'tell theWindow',
        'set newTab to (create tab with default profile)',
        'end tell',
        'set theSession to current session of newTab',
        ...(take ? [] : ['tell previousTab to select']),
        'end if',
        'tell theSession',
        'set name to (item 2 of argv)',
        'write text (item 1 of argv)',
        'end tell',
        'end tell',
        'end run',
    ];
    return lines.flatMap((line) => ['-e', line]);
}
/**
 * The iTerm2 port: a pane is a tab of iTerm2's current window, its session named by the pane's title, which is the id
 * it answers; it opens panes and serves nothing else yet.
 */
export function iterm2Port(deps) {
    return {
        capabilities: async () => ({ requests: ['open'], interfaces: [INTERFACE_VERSION], seesDraft: false }),
        open: async (request) => {
            const outcome = await deps.processes.start({
                command: 'osascript',
                // `write text` takes shell text, so every argument is quoted.
                args: [...script(request.focus), shellCommand('darwin', request.folder, request.argv), request.title],
                cwd: request.folder,
                mode: 'exit',
            });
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
