import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { hostPaths } from '../../adapters/hosts/claude-code/paths.ts';
import { formatCaseFile } from '../../cases/record.ts';
import { formatConfig } from '../../config/load.ts';
import { slashed } from '../../core/local-path.ts';
import { TEAM_POINTER } from '../../core/team.ts';
import { SECRET_SKIP } from '../../recall/documents.ts';
import { caseHeader } from '../../testing/case-records.ts';
import { CliHarness, TEAM, type CliResult } from '../../testing/cli-harness.ts';
import { diskFiles } from '../../testing/fts-world.ts';
import { knownPlace } from '../../testing/host.ts';
import { unrelatedDocuments } from '../../testing/recall-documents.ts';
import { EXIT } from '../runtime.ts';

const FACT = 'The relay binds the loopback address.';
const TOKEN = ['gh', 'p_', 'a1'.repeat(18)].join('');

const roots: string[] = [];
after(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })));

interface DiskTeam {
  readonly home: string;
  readonly caseFile: string;
  readonly memoryFile: string;
  readonly skillFile: string;
  readonly secretFile: string;
  run(...argv: readonly string[]): Promise<CliResult>;
}

/** Team `app` on the disk, as SQLite opens real files alone, with one document on {@link FACT} in each source. */
async function diskTeam(team: Readonly<Record<string, unknown>> = {}): Promise<DiskTeam> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'teamrig-recall-cli-')));
  roots.push(root);
  const [kitHome, userHome, project] = [join(root, 'kit'), join(root, 'user'), join(root, 'app')];
  const home = join(kitHome, 'teams', 'app');
  const host = hostPaths({}, process.platform);
  const memory = knownPlace(host.memoryFolder(userHome, project));
  const skills = host.projectSkills(project);
  const places = {
    caseFile: join(home, 'cases', 'C1-relay.md'),
    memoryFile: join(memory, 'relay.md'),
    skillFile: join(skills, 'relay', 'SKILL.md'),
    secretFile: join(skills, 'relay-key', 'SKILL.md'),
  };
  const files: readonly (readonly [string, string])[] = [
    [join(home, 'config.json'), formatConfig({ ...TEAM, team: { id: 'app', ...team } })],
    [join(project, TEAM_POINTER), '{"team": "app"}'],
    [places.caseFile, formatCaseFile({ header: caseHeader({ id: 'C1', status: 'confirmed', tasks: ['T1'], supersedes: [] }), body: `## Situation\n${FACT}\n` })],
    [places.memoryFile, `${FACT}\n`],
    [places.skillFile, `---\nname: relay\ndescription: how the relay runs\n---\n${FACT}\n`],
    [places.secretFile, `---\nname: relay-key\ndescription: the relay key\n---\n${FACT} ${TOKEN}\n`],
    ...unrelatedDocuments().map(({ title, body }): readonly [string, string] => [join(memory, `${title}.md`), `${body}\n`]),
  ];
  for (const [path, text] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text);
  }
  const kit = new CliHarness();
  const options = { files: diskFiles(), userHome, cwd: project, env: { TEAMRIG_HOME: kitHome } };
  return { ...places, home, run: (...argv) => kit.run([...argv, '--session', 'alpha'], options) };
}

/** The recall lines the team's log of writes keeps. */
function recallActs(home: string): readonly string[] {
  return readFileSync(join(home, 'state', 'acts.jsonl'), 'utf8').split('\n').filter((line) => line.includes('recall'));
}

describe('teamrig recall on a real disk', () => {
  it('builds the index from every source, then answers from it, and leaves the register as it was', async () => {
    const team = await diskTeam();
    const events = join(team.home, 'state', 'events.jsonl');
    assert.equal((await team.run('add', '--title', 'Bind it', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha')).code, EXIT.ok);
    const noted = await team.run('set', 'T1', '--status', 'in-progress', '--note', FACT);
    assert.equal(noted.code, EXIT.ok, [...noted.stdout, ...noted.stderr].join('\n'));
    const before = readFileSync(events);

    const built = await team.run('recall', '--rebuild');
    assert.deepEqual(built, {
      code: EXIT.ok,
      stdout: [
        'BUILT the recall index',
        'case: 1 read, 1 indexed, 0 skipped',
        'memory: 7 read, 7 indexed, 0 skipped',
        'skill: 2 read, 1 indexed, 1 skipped',
        `  skipped ${slashed(team.secretFile)}: ${SECRET_SKIP}`,
        'task: 1 read, 1 indexed, 0 skipped',
      ],
      stderr: [],
    });
    assert.equal(readdirSync(join(team.home, 'state', 'recall')).filter((name) => name.endsWith('.sqlite')).length, 1);

    const asked = await team.run('recall', 'which address does the relay bind, loopback?', '--json');
    assert.equal(asked.code, EXIT.ok, [...asked.stdout, ...asked.stderr].join('\n'));
    for (const place of [slashed(team.caseFile), slashed(team.memoryFile), slashed(team.skillFile), 'T1']) {
      assert.ok(asked.stdout[0]?.includes(`"path": ${JSON.stringify(place)}`), `${place} is not among ${asked.stdout[0]}`);
    }
    assert.ok(!asked.stdout[0]?.includes('relay-key'));
    assert.deepEqual(readFileSync(events), before);
    assert.equal(recallActs(team.home).length, 1, 'the build is a write the log keeps, the question is none');
  });

  it('shows a file or task that changed since the build only once the index is built anew', async () => {
    const team = await diskTeam();
    assert.equal((await team.run('add', '--title', 'Bind it', '--description', 'what and why', '--priority', 'p2', '--owner', 'alpha')).code, EXIT.ok);
    const places = [slashed(team.caseFile), slashed(team.memoryFile), slashed(team.skillFile), 'T1'];
    const shown = async (): Promise<readonly boolean[]> => {
      const { stdout } = await team.run('recall', 'which address does the relay bind, loopback?', '--json');
      return places.map((place) => stdout[0]?.includes(`"path": ${JSON.stringify(place)}`) === true);
    };
    assert.equal((await team.run('set', 'T1', '--status', 'in-progress', '--note', FACT)).code, EXIT.ok);
    assert.equal((await team.run('recall', '--rebuild')).code, EXIT.ok);
    assert.deepEqual(await shown(), [true, true, true, true]);
    writeFileSync(team.memoryFile, `${FACT} So does its twin.\n`);
    assert.equal((await team.run('update', 'T1', '--note', `${FACT} So does its twin.`)).code, EXIT.ok);
    assert.deepEqual(await shown(), [true, false, true, false]);
    // Each run of the harness counts its ids from the first again, so a second build would meet the first one's file.
    rmSync(join(team.home, 'state', 'recall'), { recursive: true });
    assert.equal((await team.run('recall', '--rebuild')).code, EXIT.ok);
    assert.deepEqual(await shown(), [true, true, true, true]);
  });

  it('builds nothing for a team that moved to another machine, whose index a question may still read', async () => {
    const team = await diskTeam({ moved: { to: 'office-pc', at: '2030-01-08T09:00:00.000Z' } });
    const { code, stdout } = await team.run('recall', '--rebuild');
    assert.equal(code, EXIT.refused);
    assert.match(stdout.join('\n'), /^REFUSED team app moved to office-pc/);
    assert.deepEqual((await team.run('recall', 'relay')).stdout, ['REFUSED the recall index is not built yet; build it: teamrig recall --rebuild']);
  });
});
