import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runtimeInstallProblem, runtimeScanOf } from './hand-step-runtime.ts';

const HOME = '/home/someone';
const NOTICE = '# Every session, hook and queued step stops while Node is replaced.';
const PS_ASK = "$go = Read-Host 'Type GO to go on'\nif ($go -ne 'GO') { return }";
const SH_ASK = "printf 'Type STOP to go on: '; read -r go\n[ \"$go\" = STOP ] || exit 1";

/** The install words `text` makes as a file of `kind`. */
function installsOf(text: string, kind: '.ps1' | '.sh' | '.md'): string[] {
  return runtimeScanOf(text, kind, HOME).installs.map((call) => call.words);
}

describe('runtimeScanOf: the in-place Node installs of a hand step file (T7364)', () => {
  it("finds the 12-18 upgrade script's MSI install, its package file held in a variable", () => {
    const script = [
      "$MsiUrl = 'https://nodejs.org/dist/v24.24.0/node-v24.24.0-x64.msi'",
      "$proc = Start-Process -FilePath 'C:\\Windows\\System32\\msiexec.exe' -ArgumentList @('/i', $msi, '/passive', '/norestart') -Wait -PassThru",
    ].join('\n');
    assert.deepEqual(installsOf(script, '.ps1'), ["C:\\Windows\\System32\\msiexec.exe @('/i', $msi, '/passive', '/norestart')"]);
  });

  it('finds a Node install or upgrade on every OS: Windows, macOS and the Linux package managers', () => {
    const lines: [string, '.ps1' | '.sh'][] = [
      ['winget upgrade OpenJS.NodeJS --version 24.24.0', '.ps1'],
      ['choco upgrade nodejs-lts -y', '.ps1'],
      ['scoop install nodejs', '.ps1'],
      ['msiexec /i C:\\dl\\node-v24.24.0-x64.msi /passive', '.ps1'],
      ['sudo installer -pkg /dl/node-v24.24.0.pkg -target /', '.sh'],
      ['brew upgrade node', '.sh'],
      ['sudo port install nodejs24', '.sh'],
      ['sudo apt-get install -y nodejs=24.24.0-1nodesource1', '.sh'],
      ['sudo dnf install nodejs', '.sh'],
      ['sudo zypper in nodejs', '.sh'],
      ['sudo pacman -S nodejs', '.sh'],
      ['apk add nodejs', '.sh'],
      ['sudo snap refresh node', '.sh'],
    ];
    for (const [line, kind] of lines) {
      const expected = line.replace(/^sudo /u, '');
      assert.deepEqual(installsOf(line, kind), [expected], line);
    }
  });

  it('finds an upgrade of every package, which takes Node along, and passes an install of another package or a read', () => {
    assert.deepEqual(installsOf('sudo apt-get upgrade -y', '.sh'), ['apt-get upgrade -y']);
    assert.deepEqual(installsOf('choco upgrade all -y', '.ps1'), ['choco upgrade all -y']);
    assert.deepEqual(installsOf('winget upgrade --all', '.ps1'), ['winget upgrade --all']);
    assert.deepEqual(installsOf('sudo pacman -Syu', '.sh'), ['pacman -Syu']);
    assert.deepEqual(installsOf('brew upgrade', '.sh'), ['brew upgrade']);
    for (const line of ['brew install jq', 'sudo apt-get install -y restic', 'winget install Git.Git', 'winget list OpenJS.NodeJS', 'brew info node', 'node --version', 'npm install -g node-gyp', 'msiexec /i C:\\dl\\restic.msi']) {
      assert.deepEqual(installsOf(line, line.startsWith('winget') || line.startsWith('msiexec') ? '.ps1' : '.sh'), [], line);
    }
  });

  it("reads a .md file's fenced blocks and code spans as the human runs them by hand", () => {
    const text = ['1. Open Terminal.', '2. Type:', '```bash', 'brew upgrade node', '```', '3. Then `sudo apt-get install nodejs` on Linux.'].join('\n');
    assert.deepEqual(installsOf(text, '.md'), ['brew upgrade node', 'apt-get install nodejs']);
  });
});

describe('runtimeInstallProblem: an in-place Node upgrade says every session stops and asks first (T7364)', () => {
  const PATH = '/work/steps/node-upgrade.ps1';

  it('refuses the 12-18 upgrade script, which neither said the sessions stop nor asked: the regression', () => {
    const script = "Write-Output 'STEP 1 MATCH'\nStart-Process -FilePath msiexec.exe -ArgumentList @('/i', 'C:\\dl\\node-v24.24.0-x64.msi', '/passive') -Wait";
    const problem = runtimeInstallProblem(PATH, runtimeScanOf(script, '.ps1', HOME));
    assert.equal(
      problem,
      `${PATH} upgrades Node in place: msiexec.exe @('/i', 'C:\\dl\\node-v24.24.0-x64.msi', '/passive'). The install replaces the node binary every ` +
        'session, hook and queued step runs from, so all of them stop. A runtime upgrade hand step says so first, lists what runs, and asks the ' +
        'human to go on before the change; the session restores and re-queues after (skill hand-step, Runtime upgrade). Missing: a line telling ' +
        "the human that every session stops; a prompt (Read-Host, read, choice) before msiexec.exe @('/i', 'C:\\dl\\node-v24.24.0-x64.msi', '/passive')",
    );
  });

  it('refuses a script that says so but asks only after the install, or asks but never says so', () => {
    const late = runtimeInstallProblem(PATH, runtimeScanOf(`${NOTICE}\nbrew upgrade node\n${SH_ASK}`, '.sh', HOME));
    assert.match(late ?? '', /Missing: a prompt \(Read-Host, read, choice\) before brew upgrade node$/u);
    const silent = runtimeInstallProblem(PATH, runtimeScanOf(`${PS_ASK}\nwinget upgrade OpenJS.NodeJS`, '.ps1', HOME));
    assert.match(silent ?? '', /Missing: a line telling the human that every session stops$/u);
  });

  it('passes a script that says every session stops and asks before the install, on Windows and on POSIX', () => {
    assert.equal(runtimeInstallProblem(PATH, runtimeScanOf(`${NOTICE}\n${PS_ASK}\nmsiexec /i C:\\dl\\node-v24.24.0-x64.msi /passive`, '.ps1', HOME)), undefined);
    assert.equal(runtimeInstallProblem(PATH, runtimeScanOf(`${NOTICE}\n${SH_ASK}\nsudo apt-get install -y nodejs`, '.sh', HOME)), undefined);
  });

  it('passes a .md the human follows by hand once a step says the sessions stop, and refuses it without', () => {
    const steps = '1. Type `brew upgrade node`.';
    assert.match(runtimeInstallProblem(PATH, runtimeScanOf(steps, '.md', HOME)) ?? '', /Missing: a line telling the human that every session stops$/u);
    assert.equal(runtimeInstallProblem(PATH, runtimeScanOf(`1. Every session stops: save your work first.\n${steps}`, '.md', HOME)), undefined);
  });

  it('passes a file that installs no Node, with no notice at all', () => {
    assert.equal(runtimeInstallProblem(PATH, runtimeScanOf('brew install jq', '.sh', HOME)), undefined);
  });
});
