import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { FIVE_HOUR_SUMMARY_FILE } from '../budget/five-hour-summary.ts';
import { summaryFileOf } from '../budget/usage-pool.ts';
import { WEEK_SUMMARY_FILE } from '../budget/week-summary.ts';
import { hostNameIfKnown, hostOf, usageIfMetered } from '../cli/host.ts';
import { EXIT } from '../cli/runtime.ts';
import type { Files } from '../core/files.ts';
import type { JsonRecord } from '../core/guards.ts';
import { portIfSupported } from '../ports/host/unsupported.ts';
import { bareHost } from '../testing/bare-host.ts';
import { APP, CliHarness, CONFIG_PATH, KIT, TEAM, USER_HOME } from '../testing/cli-harness.ts';
import { FaultyFiles, systemError } from '../testing/faulty-files.ts';
import { HARNESS_POOL } from '../testing/login-pool.ts';
import { MemoryTranscripts } from '../testing/memory-transcripts.ts';
import { replyLine, transcript } from '../testing/transcript-lines.ts';
import { MS_PER_MINUTE } from '../core/time.ts';
import { CONTEXT_MAX_AGE_MS } from './context.ts';
import { statusLineFromContext, type EntryDeps } from './entry.ts';

const SESSION = '0000000a-0000-4000-8000-000000000001';
const RESET = Date.parse('2030-01-14T01:00:00Z');
const LIMITED: JsonRecord = { ...TEAM, budget: { weeklyLimitW: 1_000_000_000 } };
const LIVE = join(KIT, 'usage', 'live');
const SNAPSHOT = join(LIVE, `${SESSION}.json`);

/** Claude Code's status input for the session in `cwd`, the week `usedPct` used. */
function status(cwd: string, usedPct: number): string {
  return JSON.stringify({
    session_id: SESSION,
    cwd,
    workspace: { current_dir: cwd },
    model: { display_name: 'Opus 5.5' },
    effort: { level: 'high' },
    rate_limits: { five_hour: { used_percentage: 6, resets_at: RESET / 1000 - 86_400 }, seven_day: { used_percentage: usedPct, resets_at: RESET / 1000 } },
  });
}

/** The entry's deps on `kit`'s files, clock and host, as the command's runtime there has them. */
function depsOf(kit: CliHarness, files: Files = kit.files, transcripts?: MemoryTranscripts): EntryDeps {
  const runtime = kit.runtime({ files, ...(transcripts === undefined ? {} : { transcripts }) });
  return {
    files,
    now: () => kit.clock.now(),
    kitHome: KIT,
    cwd: APP,
    checkout: runtime.checkout,
    transcripts: runtime.transcripts,
    host: {
      name: hostNameIfKnown(runtime),
      pool: HARNESS_POOL,
      statusLine: hostOf(runtime).statusLine,
      usage: usageIfMetered(runtime),
      transcripts: portIfSupported(hostOf(runtime).transcripts),
    },
  };
}

/** A kit whose full status line already ran once, so it kept the session's context. */
async function primed(): Promise<CliHarness> {
  const kit = new CliHarness(LIMITED);
  assert.equal((await kit.run(['statusline'], { stdin: status(APP, 30) })).code, EXIT.ok);
  return kit;
}

describe('statusLineFromContext', () => {
  it("prints the line and saves the snapshot and its login's summaries as the full command does", async () => {
    const [command, entry] = [await primed(), await primed()];
    const input = status(APP, 40);
    const ran = await command.run(['statusline'], { stdin: input });
    const answer = await statusLineFromContext(depsOf(entry), input, false);
    assert.deepEqual(answer, { kind: 'shown', stdout: ran.stdout.join('\n'), stderr: ran.stderr });
    assert.match(ran.stdout[0] ?? '', /^Opus 5\.5 \(high\), app on dev, week 40% \(pace \d+%\), 5h 6%$/);
    assert.equal(entry.files.get(SNAPSHOT), command.files.get(SNAPSHOT));
    for (const summary of [WEEK_SUMMARY_FILE, FIVE_HOUR_SUMMARY_FILE]) {
      const path = join(LIVE, summaryFileOf(summary, HARNESS_POOL));
      assert.notEqual(command.files.get(path), undefined, path);
      assert.equal(entry.files.get(path), command.files.get(path));
    }
  });

  it('with pass prints the input again, less its trailing newline, and still saves the snapshot', async () => {
    const kit = await primed();
    const input = status(APP, 40);
    assert.deepEqual(await statusLineFromContext(depsOf(kit), `${input}\n`, true), { kind: 'shown', stdout: input, stderr: [] });
    assert.match(kit.files.get(SNAPSHOT) ?? '', /"used_percentage":40/);
  });

  it('tells a snapshot it could not save and still prints the line', async () => {
    const kit = await primed();
    const files = new FaultyFiles(kit.files).fail('write', SNAPSHOT, systemError('ENOSPC'));
    const answer = await statusLineFromContext(depsOf(kit, files), status(APP, 40), false);
    assert.equal(answer.kind, 'shown');
    assert.deepEqual(answer.kind === 'shown' ? answer.stderr : [], ['teamrig statusline: the snapshot was not saved: ENOSPC: simulated']);
  });

  it("leads the line with the hooks-off mark as the full command does, for a session that replied long past its hooks' last write (T7631)", async () => {
    const [command, entry] = [await primed(), await primed()];
    const path = join(USER_HOME, '.claude', 'projects', 'app', `${SESSION}.jsonl`);
    const input = JSON.stringify({ ...JSON.parse(status(APP, 40)), transcript_path: path });
    const transcriptsOf = (kit: CliHarness): MemoryTranscripts => {
      const at = kit.clock.now() - MS_PER_MINUTE;
      return new MemoryTranscripts({ [path]: transcript([replyLine({ at: new Date(at).toISOString(), usage: { output: 1 } })]) }, at);
    };
    // No restore entry: its hooks never wrote one, yet the session replied.
    const ran = await command.run(['statusline'], { stdin: input, transcripts: transcriptsOf(command) });
    const answer = await statusLineFromContext(depsOf(entry, entry.files, transcriptsOf(entry)), input, false);
    assert.deepEqual(answer, { kind: 'shown', stdout: ran.stdout.join('\n'), stderr: ran.stderr });
    assert.match(ran.stdout[0] ?? '', /^\x1b\[38;2;229;72;77mteamrig hooks off\x1b\[0m, Opus 5\.5 \(high\), app on dev/);
  });

  describe('answers slow, saving nothing, for the full command to answer', () => {
    async function assertSlow(kit: CliHarness, deps: EntryDeps, input: string): Promise<void> {
      const before = kit.files.get(SNAPSHOT);
      assert.deepEqual(await statusLineFromContext(deps, input, false), { kind: 'slow' });
      assert.equal(kit.files.get(SNAPSHOT), before);
    }

    it('with no context kept', async () => {
      const kit = new CliHarness(LIMITED);
      await assertSlow(kit, depsOf(kit), status(APP, 40));
    });

    it('once a file the context was read from changed', async () => {
      const kit = await primed();
      await kit.files.write(CONFIG_PATH, `${kit.files.get(CONFIG_PATH) ?? ''}\n`);
      await assertSlow(kit, depsOf(kit), status(APP, 40));
    });

    it('in another folder than the context was read for', async () => {
      const kit = await primed();
      await assertSlow(kit, depsOf(kit), status(`${APP}-other`, 40));
    });

    it('once the context is as old as its limit', async () => {
      const kit = await primed();
      kit.clock.advance(CONTEXT_MAX_AGE_MS);
      await assertSlow(kit, depsOf(kit), status(APP, 40));
    });

    it('for an input that is not a status with a session id', async () => {
      const kit = await primed();
      await assertSlow(kit, depsOf(kit), '{"cwd":"x"}');
    });

    it('on a host that draws no status line', async () => {
      const kit = await primed();
      await assertSlow(kit, { ...depsOf(kit), host: { name: undefined, pool: HARNESS_POOL, statusLine: bareHost().statusLine, usage: undefined, transcripts: undefined } }, status(APP, 40));
    });

    it('when the context cannot be read', async () => {
      const kit = await primed();
      const files = new FaultyFiles(kit.files).fail('read', join(KIT, 'statusline', `${SESSION}.json`), systemError('EACCES'));
      await assertSlow(kit, depsOf(kit, files), status(APP, 40));
    });
  });
});
