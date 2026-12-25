import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { loadShippedHosts, type HostSource } from '../../composition/host-ports.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import type { ProgramRequest, ProgramResult, ProgramRunner } from '../../core/program-runner.ts';
import { readKitCurrent } from '../../kit/kit-versions.ts';
import { isUnsupported } from '../../ports/host/index.ts';
import { restoreLogPath } from '../../restore/registry.ts';
import { hostDeps } from '../../testing/adapter-deps.ts';
import { CliHarness, type RunOptions } from '../../testing/cli-harness.ts';
import { writeKeptKitVersion } from '../../testing/kit-release.ts';
import { MemoryKitTree } from '../../testing/memory-kit-tree.ts';
import { EXIT } from '../runtime.ts';

const OLDER_HOOKS = readFileSync(new URL('../../../plugins/teamrig/hooks/hooks.json', import.meta.url), 'utf8');
/** A guard only the newer version knows: the older one refuses a line naming it, with every call of the host. */
const NEW_GUARD = 'later-guard';
const NEWER_HOOKS = OLDER_HOOKS.replaceAll('"push-guard"', `"${NEW_GUARD}", "push-guard"`);
const OLDER = '0.507.0';
const NEWER = '0.509.0';
/** An absolute kit home on every OS, as the launcher path a hook line names must be. */
const KIT_HOME = resolve('/', 'kit-home');
const PERSONS_HANDLER = { type: 'command', command: 'echo mine', timeout: 5 };

/** A host whose hook lines run the kit launcher, where it keeps its hooks file, and a file holding only the person's own. */
interface HostCase {
  readonly id: string;
  readonly name: string;
  readonly file: string;
  readonly persons: JsonRecord;
  readonly at: Pick<RunOptions, 'env' | 'userHome'>;
}

const HOSTS: readonly HostCase[] = [
  { id: 'codex-cli', name: 'codex', file: '/srv/codex/hooks.json', persons: { hooks: { Stop: [{ hooks: [PERSONS_HANDLER] }] } }, at: { env: { CODEX_HOME: '/srv/codex' } } },
  { id: 'antigravity-cli', name: 'antigravity-cli', file: '/srv/ada/.gemini/config/hooks.json', persons: { custom: { Stop: [PERSONS_HANDLER] } }, at: { userHome: '/srv/ada' } },
];

const shipped = Object.values(await loadShippedHosts(hostDeps().run)).map((entry) => entry.ports);

function sourceOf(name: string): HostSource {
  const found = shipped.find((source) => {
    const { userHooks } = source(hostDeps());
    return !isUnsupported(userHooks) && userHooks.host === name;
  });
  assert.ok(found, `no shipped host ${name} keeps a hooks file of the person`);
  return found;
}

for (const { id, name, file, persons, at } of HOSTS) {
  describe(`the hooks file of ${id} after teamrig kit use (T7890)`, () => {
    let kit: CliHarness;
    let runs: ProgramRequest[];

    function options(over: RunOptions = {}): RunOptions {
      return {
        ...at,
        shippedHosts: { [id]: { name: 'Some CLI', ports: sourceOf(name), sessionVariables: { marks: [], identity: [] }, repoGlobs: [] } },
        kitTree: new MemoryKitTree(kit.files),
        program: keptVersion,
        ...over,
        env: { TEAMRIG_HOME: KIT_HOME, ...at.env, ...over.env },
      };
    }

    /**
     * Runs a kept version's CLI in the same harness, as if that version's main.js had been started, so its own hooks
     * file is the one merged. The harness's CLI reads its script with Linux paths, so a Windows path is given with
     * forward slashes.
     */
    const keptVersion: ProgramRunner = async (request): Promise<ProgramResult> => {
      runs.push(request);
      const [script = '', ...argv] = request.args;
      const self = { node: request.program, script: script.replaceAll('\\', '/'), execArgv: [] };
      const { code, stdout, stderr } = await kit.run(argv, options({ self }));
      assert.equal(typeof code, 'number', `the run of ${argv.join(' ')} ended with no code`);
      return { end: { kind: 'exited', code: Number(code) }, stdout: stdout.join('\n'), stderr: stderr.join('\n') };
    };

    async function use(words: readonly string[], over: RunOptions = {}) {
      return kit.run(['kit', 'use', ...words], options(over));
    }

    function hooksText(): string {
      return kit.files.get(file) ?? '';
    }

    function restoreLog(): string {
      return kit.files.get(restoreLogPath(KIT_HOME)) ?? '';
    }

    async function currentVersion(): Promise<string | undefined> {
      return (await readKitCurrent(kit.files, KIT_HOME))?.version;
    }

    /** Both versions kept, the newer current, and its lines beside the person's own in the hooks file. */
    beforeEach(async () => {
      kit = new CliHarness();
      runs = [];
      await writeKeptKitVersion(kit.files, KIT_HOME, OLDER, { hooks: OLDER_HOOKS });
      await writeKeptKitVersion(kit.files, KIT_HOME, NEWER, { hooks: NEWER_HOOKS });
      const moved = await use([NEWER, '--yes']);
      assert.equal(moved.code, EXIT.ok, moved.stdout.join('\n'));
      assert.deepEqual(runs, [], 'a host with no hooks file is given none');
      await kit.files.write(file, JSON.stringify(persons));
      const script = `${KIT_HOME.replaceAll('\\', '/')}/versions/${NEWER}/dist/cli/main.js`;
      const setup = await kit.run(['setup', 'hooks', '--host', name, '--yes'], options({ self: { node: 'node', script, execArgv: [] } }));
      assert.equal(setup.code, EXIT.ok, setup.stdout.join('\n'));
      assert.ok(hooksText().includes(NEW_GUARD), 'the newer version writes its new guard');
    });

    it('names no guard the older version lacks after a move down, the old file kept', async () => {
      const before = hooksText();
      const result = await use([OLDER, '--yes']);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(!hooksText().includes(NEW_GUARD), hooksText());
      assert.ok(hooksText().includes('push-guard'), hooksText());
      assert.ok(result.stdout.some((line) => line.startsWith(`WROTE ${file}: `) && line.includes('; the old file is at ')), result.stdout.join('\n'));
      assert.ok(kit.files.paths().some((path) => path.includes('/backups/') && kit.files.get(path) === before), 'the old file is in the backups');
      assert.ok(restoreLog().includes(`kit use: ${file}: hook lines of teamrig ${OLDER}`), restoreLog());
    });

    it("keeps the person's own handlers", async () => {
      await use([OLDER, '--yes']);
      const written: unknown = JSON.parse(hooksText());
      assert.ok(isRecord(written));
      assert.ok(hooksText().includes(PERSONS_HANDLER.command), hooksText());
    });

    it('takes the newer lines again on --latest', async () => {
      await use([OLDER, '--yes']);
      assert.ok(!hooksText().includes(NEW_GUARD), 'the older lines are in place first');
      const result = await use(['--latest', '--yes']);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(hooksText().includes(NEW_GUARD), hooksText());
    });

    it('previews the file it would rewrite and writes nothing without --yes', async () => {
      const before = hooksText();
      const result = await use([OLDER]);
      assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
      assert.ok(result.stdout.some((line) => line.startsWith(`PREVIEW nothing written (add --yes to write) ${file}: `)), result.stdout.join('\n'));
      assert.deepEqual([hooksText(), await currentVersion()], [before, NEWER]);
      assert.ok(runs.every(({ args }) => !args.includes('--yes')));
    });

    it("leaves a file that holds none of teamrig's lines, and another kit home's lines, as they are", async () => {
      const othersLines = hooksText().replaceAll('kit-home', 'other-home');
      for (const text of [JSON.stringify(persons), othersLines]) {
        await kit.files.write(file, text);
        const result = await use([OLDER, '--yes']);
        assert.equal(result.code, EXIT.ok, result.stdout.join('\n'));
        assert.equal(hooksText(), text);
      }
      assert.deepEqual(runs, []);
    });

    it('moves and fails with the heal command where the file cannot be read', async () => {
      await kit.files.write(file, '{ not json');
      const result = await use([OLDER, '--yes']);
      assert.equal(result.code, EXIT.failed);
      assert.equal(await currentVersion(), OLDER);
      assert.equal(hooksText(), '{ not json');
      const note = result.stdout.at(-1) ?? '';
      assert.ok(note.startsWith(`NOTE ${file} is not rewritten for teamrig ${OLDER}: `), note);
      assert.ok(note.endsWith(`run teamrig setup hooks --host ${name} --yes`), note);
      assert.ok(restoreLog().includes(`kit use: ${file} is not rewritten: `), restoreLog());
    });

    it("moves and fails saying why where the version's setup hooks refuses, is stopped or cannot start", async () => {
      const ends: ReadonlyArray<readonly [string, ProgramRunner]> = [
        ['REFUSED no such host', () => Promise.resolve({ end: { kind: 'exited', code: EXIT.refused }, stdout: 'REFUSED no such host\n', stderr: '' })],
        ['it was ended by SIGTERM', () => Promise.resolve({ end: { kind: 'signal', signal: 'SIGTERM' }, stdout: '', stderr: '' })],
        ['spawn node ENOENT', () => Promise.reject(new Error('spawn node ENOENT'))],
      ];
      for (const [why, program] of ends) {
        const before = hooksText();
        const result = await use([OLDER, '--yes'], { program });
        assert.equal(result.code, EXIT.failed, why);
        assert.equal(await currentVersion(), OLDER);
        assert.equal(hooksText(), before);
        assert.ok((result.stdout.at(-1) ?? '').includes(`is not rewritten for teamrig ${OLDER}: ${why}. `), result.stdout.join('\n'));
      }
    });

    it('hands --team on, in the run and in the heal command', async () => {
      const refusing: ProgramRunner = (request) => {
        runs.push(request);
        return Promise.resolve({ end: { kind: 'exited', code: EXIT.refused }, stdout: 'REFUSED unlisted', stderr: '' });
      };
      const result = await use([OLDER, '--yes', '--team', 'app'], { program: refusing });
      assert.deepEqual(runs.map(({ args }) => args.slice(1)), [['setup', 'hooks', '--host', name, '--team', 'app', '--yes']]);
      assert.ok((result.stdout.at(-1) ?? '').endsWith(`run teamrig setup hooks --host ${name} --team app --yes`), result.stdout.join('\n'));
    });
  });
}
