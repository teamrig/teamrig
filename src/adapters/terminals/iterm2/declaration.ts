import type { Support, TerminalDeclaration } from '../../../plugin-api/index.ts';

/** No row carries a proof yet: a proof is the record of a live run on the operating system it names. */
const SUPPORTED: Support = { kind: 'supported', proofs: [] };

/** iTerm2's AppleScript can reach a session by its name; teamrig asks it nothing after the open yet. */
const NOT_ASKED: Support = { kind: 'unsupported', notice: 'teamrig does not ask iTerm2 for it yet' };

const NO_STATE: Support = { kind: 'unsupported', notice: 'iTerm2 cannot tell whether a pane is idle' };

/**
 * What teamrig does in iTerm2 today: a pane is a tab of iTerm2's current window (a new window when none is open),
 * its session named by the pane's title, which is the id teamrig answers for it.
 */
export const declaration: TerminalDeclaration = {
  apiVersion: '2.0.0',
  id: 'iterm2',
  name: 'iTerm2',
  place: { label: 'iTerm2 tab', platforms: ['darwin'], defaultOn: [], beside: 'none' },
  manifest: {
    'pane.open': SUPPORTED,
    'pane.split': NOT_ASKED,
    'pane.window': { kind: 'unsupported', notice: 'a pane opens as a tab of the current iTerm2 window: teamrig names no other' },
    'pane.profile': { kind: 'unsupported', notice: 'a pane opens in the default iTerm2 profile: teamrig names no other yet' },
    'pane.focus': NOT_ASKED,
    'pane.close': NOT_ASKED,
    'pane.restart': NOT_ASKED,
    'pane.rename': NOT_ASKED,
    'pane.deliver': NO_STATE,
    'pane.is-idle': NO_STATE,
    'pane.list': NOT_ASKED,
    'pane.sees-draft': { kind: 'unsupported', notice: "iTerm2 does not tell a pane's unsent input from what it printed" },
  },
};
