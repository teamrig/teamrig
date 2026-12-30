import { defineTerminal } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { windowsConsolePort } from './port.ts';

/** The Windows console adapter: it opens a pane as a console window of its own, titled by the pane's title, and serves nothing else. */
export default defineTerminal({ declaration, create: (deps) => ({ terminal: windowsConsolePort(deps) }) });
