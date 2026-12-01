import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXIT_CLEAN } from '../lib/exit.ts';
import { takeRoot } from '../lib/repo-root.ts';
import { runMain } from '../lib/run-main.ts';
import { AGENTS_FILE, RULES_FILE, renderAgentsFile } from './agents-file.ts';

/** Draws AGENTS.md of this repo (or `--root <repo>`) from its CLAUDE.md; `tools/docs/agents-file.test.ts` holds them equal. */
async function main(args: readonly string[]): Promise<number> {
  const { root, rest } = takeRoot(args);
  if (rest.length > 0) throw new Error(`unknown option ${rest.join(' ')} (usage: agents-file-cli.ts [--root <repo>])`);
  writeFileSync(join(root, AGENTS_FILE), renderAgentsFile(readFileSync(join(root, RULES_FILE), 'utf8')));
  console.log(`agents: wrote ${AGENTS_FILE}`);
  return EXIT_CLEAN;
}

process.exitCode = await runMain('agents', () => main(process.argv.slice(2)), (line) => console.error(line));
