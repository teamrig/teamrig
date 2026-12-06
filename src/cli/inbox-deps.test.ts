import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { teamPaths } from '../core/home.ts';
import { MARK_VERSION, type InboxMark } from '../inbox/marks.ts';
import { CliHarness, KIT, TEAM } from '../testing/cli-harness.ts';
import { importClosure } from '../testing/import-closure.ts';
import { inboxDepsOf } from './inbox-deps.ts';

const ENTRY = fileURLToPath(new URL('./inbox-deps.ts', import.meta.url));
const SRC = dirname(dirname(ENTRY));

const mark = (area: string): InboxMark => ({ v: MARK_VERSION, area, line: 1, at: '2030-01-08T10:00:00.000Z', hostSession: null, lastLineHash: null });

describe('inboxDepsOf (T6351)', () => {
  it("keeps a team's inbox lines, read marks and shown marks in the team's own files, each apart", async () => {
    const kit = new CliHarness(TEAM);
    const paths = teamPaths(KIT, 'app', undefined);
    const deps = inboxDepsOf(kit.runtime(), paths);
    await deps.inboxes.append('alpha', '- 2030-01-08 10:00 lead: hello');
    await deps.marks.append(mark('alpha'));
    await deps.shown.append(mark('bravo'));
    assert.deepEqual(await deps.inboxes.lines('alpha'), ['- 2030-01-08 10:00 lead: hello']);
    assert.deepEqual([(await deps.marks.read()).marks.map((read) => read.area), (await deps.shown.read()).marks.map((shown) => shown.area)], [['alpha'], ['bravo']]);
    assert.match(kit.files.get(paths.inboxMarks) ?? '', /"area":"alpha"/);
    assert.match(kit.files.get(paths.inboxShown) ?? '', /"area":"bravo"/);
  });

  it('reaches no command module, so a hook reading a mark never loads the inbox command', () => {
    const closure = importClosure(ENTRY, SRC, (file) => readFileSync(file, 'utf8'));
    assert.deepEqual(closure.files.filter((file) => file.startsWith('cli/commands/')), []);
  });
});
