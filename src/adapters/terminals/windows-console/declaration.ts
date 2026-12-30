import type { Support, TerminalDeclaration } from '../../../plugin-api/index.ts';

/** No row carries a proof yet: a proof is the record of a live run on the operating system it names. */
const SUPPORTED: Support = { kind: 'supported', proofs: [] };

/** `start` opens a console window and is done with it: nothing reaches the window once open. */
const NO_CALL: Support = { kind: 'unsupported', notice: 'Windows has no call for it on a console window already open' };

const NO_STATE: Support = { kind: 'unsupported', notice: 'a console window cannot tell whether a pane is idle' };

/**
 * What teamrig does in a plain Windows console: a pane is a console window of its own, opened by cmd's `start` and
 * titled by the pane's title, which is all teamrig knows it by. It is the terminal of a Windows host with no Windows
 * Terminal, so its row comes after that one's (T3272).
 */
export const declaration: TerminalDeclaration = {
  apiVersion: '4.0.0',
  id: 'windows-console',
  name: 'Windows console',
  place: { label: 'console window', platforms: ['win32'], defaultOn: ['win32'], beside: 'none' },
  manifest: {
    'pane.open': SUPPORTED,
    'pane.split': NO_CALL,
    'pane.window': { kind: 'unsupported', notice: 'every pane is a window of its own' },
    'pane.focus': NO_CALL,
    'pane.close': NO_CALL,
    'pane.restart': NO_CALL,
    'pane.rename': NO_CALL,
    'pane.deliver': NO_STATE,
    'pane.is-idle': NO_STATE,
    'pane.list': NO_CALL,
    'pane.sees-draft': { kind: 'unsupported', notice: "a console window cannot read a pane's input" },
  },
};
