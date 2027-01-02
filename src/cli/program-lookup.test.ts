import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { lookUpProgramsOnPathOnly } from './program-lookup.ts';

const NAME = 'NoDefaultCurrentDirectoryInExePath';
const WINDOWS = process.platform === 'win32';

/** This process's environment without the switch, which a host's own shell may have set already. */
function envWithoutSwitch(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== NAME.toLowerCase()));
}

function inTempFolder<T>(work: (folder: string) => T): T {
  const folder = mkdtempSync(join(tmpdir(), 'teamrig-program-lookup-'));
  try {
    return work(folder);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** What `git --version` prints when a process that first runs `setup` starts it in a folder holding another git.exe. */
function gitBesideAnother(setup: string): string {
  return inTempFolder((folder) => {
    copyFileSync(join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'whoami.exe'), join(folder, 'git.exe'));
    const script = join(folder, 'start.mjs');
    const start = `const run = spawnSync('git', ['--version'], { cwd: ${JSON.stringify(folder)}, encoding: 'utf8' });`;
    writeFileSync(script, `import { spawnSync } from 'node:child_process';\n${setup}\n${start}\nconsole.log(run.stdout + run.stderr);\n`);
    return spawnSync(process.execPath, [script], { encoding: 'utf8', env: envWithoutSwitch() }).stdout;
  });
}

/** The switch as the entry script has it when it ends, read by a module loaded before it. */
function switchAfter(entry: string, args: readonly string[]): string | undefined {
  return inTempFolder((folder) => {
    const probe = join(folder, 'probe.mjs');
    writeFileSync(probe, `import { writeSync } from 'node:fs';\nprocess.on('exit', () => writeSync(2, '\\nswitch=' + process.env.${NAME} + '\\n'));\n`);
    const script = fileURLToPath(new URL(entry, import.meta.url));
    const run = spawnSync(process.execPath, ['--import', pathToFileURL(probe).href, script, ...args], {
      cwd: folder,
      encoding: 'utf8',
      env: { ...envWithoutSwitch(), TEAMRIG_HOME: join(folder, 'home'), CLAUDE_CONFIG_DIR: join(folder, 'config') },
      input: '{}',
    });
    return /^switch=(.*)$/m.exec(run.stderr)?.[1];
  });
}

describe('lookUpProgramsOnPathOnly', () => {
  it('sets the switch on Windows and keeps a value already there', () => {
    const env: NodeJS.ProcessEnv = {};
    lookUpProgramsOnPathOnly(env, 'win32');
    assert.deepEqual(env, { [NAME]: '1' });
    const kept: NodeJS.ProcessEnv = { [NAME]: 'yes' };
    lookUpProgramsOnPathOnly(kept, 'win32');
    assert.deepEqual(kept, { [NAME]: 'yes' });
  });

  it('leaves the environment alone on the other systems', () => {
    for (const platform of ['linux', 'darwin'] as const) {
      const env: NodeJS.ProcessEnv = {};
      lookUpProgramsOnPathOnly(env, platform);
      assert.deepEqual(env, {}, platform);
    }
  });

  if (WINDOWS) {
    it('starts git from PATH, not the git.exe in the folder it runs in', () => {
      const helper = JSON.stringify(new URL('./program-lookup.ts', import.meta.url).href);
      const setup = `const { lookUpProgramsOnPathOnly } = await import(${helper});\nlookUpProgramsOnPathOnly(process.env, process.platform);`;
      assert.doesNotMatch(gitBesideAnother(''), /git version/, 'without the switch Windows finds the git.exe in the folder first');
      assert.match(gitBesideAnother(setup), /^git version /);
    });
  }

  for (const [entry, args] of [
    ['./main.ts', ['--version']],
    ['./guard-main.ts', ['hook', 'no-such-guard']],
    ['../statusline/entry-main.ts', ['--pass']],
    ['../install/install-teamrig.ts', ['--no-such-flag']],
  ] as const) {
    it(`${entry} turns the switch on under Windows and leaves it unset elsewhere`, () => {
      assert.equal(switchAfter(entry, args), WINDOWS ? '1' : 'undefined');
    });
  }
});
