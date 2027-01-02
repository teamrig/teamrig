import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TOOLS_REPO } from '../lib/repo-root.ts';
import { type CliRun, TempRepo } from '../lib/temp-repo.ts';
import { projectConfig, TYPECHECK_PROJECTS } from './typecheck.ts';

const CLI = fileURLToPath(new URL('./typecheck-cli.ts', import.meta.url));

/** The flags of this repo's tsconfig.json that the split rests on, with no package to load. */
const BASE = {
  compilerOptions: {
    target: 'ES2023',
    lib: ['ES2023'],
    module: 'NodeNext',
    moduleResolution: 'NodeNext',
    types: [],
    strict: true,
    isolatedModules: true,
    allowImportingTsExtensions: true,
    rewriteRelativeImportExtensions: true,
    noEmit: true,
  },
  include: ['tools', 'src'],
};

describe('typecheck-cli', () => {
  let repo: TempRepo;
  const check = (args: readonly string[] = []): CliRun => repo.runOutside(CLI, [...args, '--root', repo.dir]);
  const projectLines = (run: CliRun): string[] => run.stdout.split(/\r?\n/).filter((line) => line.startsWith('typecheck '));
  beforeEach(() => {
    repo = new TempRepo('typecheck').init();
    repo.write('package.json', '{ "type": "module" }\n');
    repo.write('tsconfig.json', JSON.stringify(BASE));
    for (const project of TYPECHECK_PROJECTS) {
      repo.write(projectConfig(project), readFileSync(join(TOOLS_REPO, projectConfig(project)), 'utf8'));
    }
    repo.write('src/a.ts', 'export const a = (): number => 1;\n');
    repo.write('src/a.test.ts', "import { a } from './a.ts';\nimport { t } from '../tools/t.ts';\nexport const sum: number = a() + t;\n");
    repo.write('src/cli/b.test.ts', "import { a } from '../a.ts';\nexport const b: number = a();\n");
    repo.write('tools/t.ts', "import { a } from '../src/a.ts';\nexport const t: number = a();\n");
    repo.write('tools/t.test.ts', "import { t } from './t.ts';\nexport const u: number = t;\n");
  });
  afterEach(() => repo.remove());

  it('passes sound code, each project against the declarations of the ones before it, and names the memory of each', () => {
    const run = check();
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const lines = projectLines(run);
    assert.equal(lines.length, TYPECHECK_PROJECTS.length);
    for (const [at, project] of TYPECHECK_PROJECTS.entries()) assert.match(lines[at] ?? '', new RegExp(`^typecheck ${project}: passed, used \\d+ MB of \\d+$`));
  });

  it('fails on a spec that misuses the source, names the error, and still checks the later projects', () => {
    repo.write('src/cli/b.test.ts', "import { a } from '../a.ts';\nexport const b: string = a();\n");
    const run = check();
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /b\.test\.ts\(2,14\): error TS2322/);
    assert.deepEqual(projectLines(run).map((line) => /^typecheck (\S+): (\w+)/.exec(line)?.slice(1)), [['src', 'passed'], ['tools', 'passed'], ['specs-cli', 'FAILED'], ['specs-src', 'passed'], ['specs-tools', 'passed']]);
  });

  it('refuses an option it does not know', () => {
    const run = check(['--fast']);
    assert.equal(run.status, 2);
    assert.match(run.stderr, /unknown option --fast/);
  });
});
