import { defineTerminal } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { iterm2Port } from './port.ts';

/** The iTerm2 adapter: it opens a pane as a tab of iTerm2's current window running the pane's command, and serves nothing else. */
export default defineTerminal({ declaration, create: (deps) => ({ terminal: iterm2Port(deps) }) });
