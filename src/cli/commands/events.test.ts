import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { basename, dirname, join, resolve } from 'node:path';
import { CONFIG_MIGRATIONS, type ConfigFormat } from '../../config/migrate.ts';
import { CONFIG_VERSION } from '../../config/types.ts';
import type { Files } from '../../core/files.ts';
import { isRecord, type JsonRecord } from '../../core/guards.ts';
import { inboxLineOf } from '../../inbox/inbox.ts';
import { DOCUMENTS, INTERFACE_VERSION } from '../../interface/index.ts';
import { GITHUB_ACTOR } from '../../register/policy.ts';
import { parseVersion } from '../../core/release-version.ts';
import { KIT_VERSION } from '../../core/version.ts';
import { kitCurrentPath } from '../../kit/kit-versions.ts';
import { CLI_PID, CliHarness, CONFIG_PATH, KIT, TEAM, TEAM_HOME, type CliResult } from '../../testing/cli-harness.ts';
import { seedKitHome } from '../../testing/kit-home.ts';
import { FakeFolderSignals } from '../../testing/fake-folder-signals.ts';
import { FakeStarterWatch } from '../../testing/fake-starter-watch.ts';
import { FaultyFiles, systemError } from '../../testing/faulty-files.ts';
import { normalisePath } from '../../testing/memory-files.ts';
import { publishedReadOf, rowsOf, served } from '../../testing/read-answers.ts';
import { TabNeedStore } from '../../tabs/need.ts';
import { teamInboxOf } from '../../testing/team-tree.ts';
import { WatchedFiles } from '../../testing/watched-files.ts';
import type { Sleep } from '../../core/lock.ts';
import { runCli } from '../run.ts';
import { EXIT } from '../runtime.ts';
import { EVENTS_FALLBACK_MS, EVENTS_PASS_MS, RELOAD_RETRY_PROBLEM } from './events.ts';
import { BUILD_REST_FACTOR, PLAN_GAP_MS, PUBLISH_GAP_MS, PUBLISH_HEARTBEAT_MS, PUBLISHED_INDEX } from './events-publish.ts';
import { PUBLISHED_DOCUMENTS } from './read.ts';

const EVENTS = ['events', '--json', '--session', 'alpha'] as const;
const ALPHA_INBOX = teamInboxOf('app', 'alpha');
const REVISION = /^[0-9a-f]{16}$/;
/** What a run with no --documents follows: history is one task's, so it is followed only when --task names one. */
const UNNAMED = DOCUMENTS.filter((document) => document !== 'history');

/** What one wait of the follower does to the world, by the wait's number from 0; a wait with no step changes nothing. */
type Step = () => Promise<void> | void;

/** A `sleep` that runs `steps` in turn, one a wait, and ends the run's starter after the last: the follower's whole life in a spec. */
function waits(starters: FakeStarterWatch, steps: readonly Step[]): { readonly sleep: Sleep; readonly asked: number[] } {
  const asked: number[] = [];
  const sleep: Sleep = async (ms) => {
    const step = steps[asked.length];
    asked.push(ms);
    if (step === undefined) {
      starters.end();
      return;
    }
    await step();
  };
  return { sleep, asked };
}

/** `Files` that tells `onWrite` of each whole-file write before it is made. */
class ToldFiles extends WatchedFiles {
  private readonly onWrite: (path: string, text: string) => Promise<void> | void;

  constructor(inner: Files, onWrite: (path: string, text: string) => Promise<void> | void) {
    super(inner);
    this.onWrite = onWrite;
  }

  override async write(path: string, text: string): Promise<void> {
    await this.onWrite(path, text);
    await super.write(path, text);
  }
}

async function post(kit: CliHarness, text: string): Promise<void> {
  await kit.files.append(ALPHA_INBOX, `${inboxLineOf(new Date(kit.clock.now()), GITHUB_ACTOR, text)}\n`);
}

function framesOf(result: CliResult): JsonRecord[] {
  assert.equal(result.code, EXIT.ok, result.stderr.join('\n'));
  assert.deepEqual(result.stderr, []);
  return result.stdout.map((line) => {
    const frame: unknown = JSON.parse(line);
    assert.ok(isRecord(frame), line);
    return frame;
  });
}

function namedIn(frame: JsonRecord | undefined): unknown[] {
  const documents = frame?.['documents'];
  assert.ok(Array.isArray(documents));
  return documents.map((entry: unknown) => (isRecord(entry) ? entry['document'] : entry));
}

function revisionIn(frame: JsonRecord | undefined, document: string): unknown {
  const documents = frame?.['documents'];
  assert.ok(Array.isArray(documents));
  const found = documents.find((entry: unknown) => isRecord(entry) && entry['document'] === document);
  assert.ok(isRecord(found), `no ${document} in the frame`);
  return found['revision'];
}

describe('teamrig events', () => {
  it('says hello with every document but history and the revision read answers, then ends with its starter', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const { sleep, asked } = waits(starters, []);
    const frames = framesOf(await kit.run(EVENTS, { starters, sleep }));
    assert.equal(frames.length, 1);
    const [hello] = frames;
    assert.equal(hello?.['interface'], INTERFACE_VERSION);
    assert.equal(hello?.['event'], 'hello');
    assert.deepEqual(namedIn(hello), UNNAMED);
    for (const document of UNNAMED) {
      const read = served(await kit.run(['read', document, '--json', '--session', 'alpha']))['revision'];
      assert.match(String(read), REVISION);
      assert.equal(revisionIn(hello, document), read, document);
    }
    assert.deepEqual(asked, [EVENTS_PASS_MS]);
    assert.equal(starters.openWatches, 0);
  });

  it('names in a changed frame only the documents that moved, with the revision read now answers', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const { sleep } = waits(starters, [() => post(kit, 'one')]);
    const frames = framesOf(await kit.run([...EVENTS, '--documents', 'tasks,inbox'], { starters, sleep }));
    assert.deepEqual(frames.map((frame) => frame['event']), ['hello', 'changed']);
    const [hello, changed] = frames;
    assert.deepEqual(namedIn(hello), ['tasks', 'inbox']);
    assert.deepEqual(namedIn(changed), ['inbox']);
    assert.equal(changed?.['interface'], INTERFACE_VERSION);
    assert.notEqual(revisionIn(changed, 'inbox'), revisionIn(hello, 'inbox'));
    assert.equal(revisionIn(changed, 'inbox'), served(await kit.run(['read', 'inbox', '--json', '--session', 'alpha']))['revision']);
  });

  it('sends one frame for every change inside one wait and none for a wait that changed nothing', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const twice: Step = async () => {
      await post(kit, 'one');
      await post(kit, 'two');
    };
    const { sleep, asked } = waits(starters, [twice, () => undefined, () => undefined, () => post(kit, 'three')]);
    const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep }));
    assert.deepEqual(frames.map((frame) => frame['event']), ['hello', 'changed', 'changed']);
    assert.equal(asked.length, 5);
  });

  it('names a document whose files cannot be stamped with no revision, and again with one once they can', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const files = new FaultyFiles(kit.files);
    const refused = systemError('EACCES');
    const { sleep } = waits(starters, [() => void files.fail('stamp', ALPHA_INBOX, refused), () => void files.mend('stamp', ALPHA_INBOX)]);
    const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox,config'], { starters, sleep, files }));
    assert.deepEqual(frames.map((frame) => namedIn(frame)), [['inbox', 'config'], ['inbox'], ['inbox']]);
    const [hello, lost, back] = frames;
    assert.equal(revisionIn(lost, 'inbox'), null);
    assert.equal(revisionIn(back, 'inbox'), revisionIn(hello, 'inbox'));
  });

  it('ends once the reader of its stdout is gone, its starter still running', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const reader = new AbortController();
    const asked: number[] = [];
    const sleep: Sleep = async (ms) => {
      asked.push(ms);
      await post(kit, 'unread by anyone');
      reader.abort();
    };
    const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep, outputClosed: reader.signal }));
    assert.deepEqual(frames.map((frame) => frame['event']), ['hello']);
    assert.deepEqual(asked, [EVENTS_PASS_MS]);
    assert.equal(starters.openWatches, 0);
  });

  it('writes no file and opens none after its scope is read: a pass only stamps', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const files = new WatchedFiles(kit.files);
    let openedAtHello: string[] = [];
    const { sleep } = waits(starters, [() => void (openedAtHello = files.opened()), () => post(kit, 'one')]);
    const frames = framesOf(await kit.run(EVENTS, { starters, sleep, files }));
    assert.equal(frames.length, 2);
    assert.deepEqual(files.written(), []);
    assert.deepEqual(files.opened(), openedAtHello);
  });

  it('refuses on stderr before any frame, as read does, and watches no starter', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const result = await kit.run(['events', '--json', '--session', 'gone', '--documents', 'inbox'], { starters });
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, []);
    assert.match(result.stderr.join('\n'), /^REFUSED gone is not a session on this team/);
    assert.equal(starters.openWatches, 0);
  });

  it('refuses a team that is neither its own nor above it', async () => {
    const kit = new CliHarness();
    const result = await kit.run(['events', '--json', '--documents', 'tasks', '--team', 'other']);
    assert.equal(result.code, EXIT.refused);
    assert.deepEqual(result.stdout, []);
    assert.match(result.stderr.join('\n'), /^REFUSED read serves your own team \(app\)/);
  });

  for (const [what, argv, words] of [
    ['a run without --json', ['events'], /add --json/],
    ['a document as an argument', ['events', 'tasks', '--json'], /unexpected "tasks": events names its documents with --documents/],
    ['an unknown document', ['events', '--json', '--documents', 'tasks,notes'], /--documents takes <document>\[,<document>\.\.\.\].*got "notes"/],
    ['a document named twice', ['events', '--json', '--documents', 'tasks,tasks'], /--documents names tasks twice/],
    ['an inbox with no session to serve', ['events', '--json'], /inbox is one session's/],
    ['history named with no task', ['events', '--json', '--documents', 'history'], /history is one task's: name it with --task T<id>/],
    ['a --task with no history followed', ['events', '--json', '--documents', 'tasks', '--task', 'T1'], /--task names the task history is asked of, and this run does not ask for history/],
    ['a --range with no stats followed', ['events', '--json', '--documents', 'tasks', '--range', '30d'], /--range names the days stats and usage are counted over, and this run asks for neither/],
  ] as const) {
    it(`takes ${what} as a usage error, with no frame`, async () => {
      const kit = new CliHarness();
      const result = await kit.run(argv);
      assert.equal(result.code, EXIT.usage);
      assert.deepEqual(result.stdout, []);
      assert.match(result.stderr.join('\n'), words);
    });
  }

  it('follows history too once --task names the task, with the revision read answers of it', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const { sleep } = waits(starters, []);
    const [hello] = framesOf(await kit.run([...EVENTS, '--task', 'T1'], { starters, sleep }));
    assert.deepEqual(namedIn(hello), [...DOCUMENTS]);
    const read = served(await kit.run(['read', 'history', '--json', '--task', 'T1', '--session', 'alpha']))['revision'];
    assert.match(String(read), REVISION);
    assert.equal(revisionIn(hello, 'history'), read);
  });

  it('follows stats over the range --range names, with the revision read answers of that range', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const { sleep } = waits(starters, []);
    const [hello] = framesOf(await kit.run([...EVENTS, '--documents', 'stats', '--range', '30d'], { starters, sleep }));
    const read = served(await kit.run(['read', 'stats', '--json', '--range', '30d', '--session', 'alpha']))['revision'];
    assert.equal(revisionIn(hello, 'stats'), read);
  });

  describe('with folders it can watch (T5758)', () => {
    // The platform's dirname, as the recorder's: the path is joined with the platform's separator.
    const INBOX_FOLDER = dirname(ALPHA_INBOX);
    const quiet: Step = () => undefined;

    /** `waits`, each wait moving the kit's clock by what it asked first, as a real wait does. */
    function timedWaits(kit: CliHarness, starters: FakeStarterWatch, steps: readonly Step[]): { readonly sleep: Sleep; readonly asked: number[] } {
      const inner = waits(starters, steps);
      const sleep: Sleep = async (ms) => {
        kit.clock.advance(ms);
        await inner.sleep(ms);
      };
      return { sleep, asked: inner.asked };
    }

    it('takes no look while nothing changes, after the one look that follows the watch it opened', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const signals = new FakeFolderSignals();
      const files = new WatchedFiles(kit.files);
      const seen: number[] = [];
      // Read while the follower runs: its watch is closed once it ends.
      let watched: string[] = [];
      const steps = Array.from({ length: 10 }, (): Step => () => {
        seen.push(files.touched().length);
        watched = signals.watched();
      });
      const { sleep, asked } = timedWaits(kit, starters, steps);
      const frames = framesOf(await kit.run([...EVENTS, '--documents', 'tasks,inbox'], { starters, sleep, files, folderSignals: signals }));
      assert.deepEqual(frames.map((frame) => frame['event']), ['hello']);
      const [first = 0, second = 0, ...rest] = seen;
      assert.ok(second > first, 'the wait after the watch opened looks once');
      assert.deepEqual(rest, rest.map(() => second), 'no look while nothing changed');
      assert.ok(asked.every((ms) => ms === EVENTS_PASS_MS));
      assert.equal(signals.watchCount, 1);
      assert.ok(watched.includes(normalisePath(INBOX_FOLDER)), watched.join(', '));
    });

    it('looks at the wait after a watched folder tells of a change, and names what moved', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const signals = new FakeFolderSignals();
      const changed: Step = async () => {
        await post(kit, 'one');
        signals.change(INBOX_FOLDER);
      };
      const { sleep } = timedWaits(kit, starters, [quiet, quiet, changed, quiet]);
      const frames = framesOf(await kit.run([...EVENTS, '--documents', 'tasks,inbox'], { starters, sleep, folderSignals: signals }));
      assert.deepEqual(frames.map((frame) => namedIn(frame)), [['tasks', 'inbox'], ['inbox']]);
    });

    // The look after the watch opened is at 1 s; the change at 2 s goes untold, so the next look is the fallback's.
    const fallbackWait = EVENTS_FALLBACK_MS / EVENTS_PASS_MS;
    for (const [what, waitsRun, events] of [
      ['not before the fallback is due', fallbackWait, ['hello']],
      ['at the look the fallback is due', fallbackWait + 1, ['hello', 'changed']],
    ] as const) {
      it(`names a change no folder told of ${what}`, async () => {
        const kit = new CliHarness();
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        const steps = Array.from({ length: waitsRun }, (_, index): Step => (index === 1 ? () => post(kit, 'untold') : quiet));
        const { sleep } = timedWaits(kit, starters, steps);
        const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep, folderSignals: signals }));
        assert.deepEqual(frames.map((frame) => frame['event']), events);
      });
    }

    it('looks every second while a folder it reads cannot be watched', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const signals = new FakeFolderSignals((folder) => folder !== INBOX_FOLDER);
      const { sleep } = timedWaits(kit, starters, [quiet, quiet, () => post(kit, 'one'), () => post(kit, 'two')]);
      const frames = framesOf(await kit.run([...EVENTS, '--documents', 'tasks,inbox'], { starters, sleep, folderSignals: signals }));
      assert.deepEqual(frames.map((frame) => namedIn(frame)), [['tasks', 'inbox'], ['inbox'], ['inbox']]);
    });

    it('goes back to a look every second once a watch ends with an error', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const signals = new FakeFolderSignals();
      const { sleep } = timedWaits(kit, starters, [quiet, () => signals.fail(INBOX_FOLDER), quiet, () => post(kit, 'one')]);
      const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep, folderSignals: signals }));
      assert.deepEqual(frames.map((frame) => frame['event']), ['hello', 'changed']);
    });

    it('closes its watch once its starter ends', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const signals = new FakeFolderSignals();
      const { sleep } = timedWaits(kit, starters, [quiet]);
      framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep, folderSignals: signals }));
      assert.equal(signals.watchCount, 1);
      assert.equal(signals.openWatches, 0);
    });
  });

  it('reloads its scope on a config edit so revisions match read and the run stays alive (#3647)', async () => {
    const kit = new CliHarness();
    const starters = new FakeStarterWatch();
    const { sleep } = waits(starters, [
      () => kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, timeZone: 'America/New_York' })}\n`),
    ]);
    const frames = framesOf(await kit.run([...EVENTS, '--documents', 'tasks,inbox,config'], { starters, sleep }));
    assert.deepEqual(frames.map((frame) => namedIn(frame)), [['tasks', 'inbox', 'config'], ['tasks', 'inbox', 'config']]);
    const [, changed] = frames;
    assert.equal(revisionIn(changed, 'config'), served(await kit.run(['read', 'config', '--json', '--session', 'alpha']))['revision']);
  });

  describe('once a newer teamrig is current (T5813)', () => {
    const own = parseVersion(KIT_VERSION);
    assert.ok(own !== undefined, KIT_VERSION);
    const NEWER = `${own.major}.${own.minor + 1}.0`;
    const NEWEST = `${own.major}.${own.minor + 2}.0`;
    const OLDER = own.minor > 0 ? `${own.major}.${own.minor - 1}.0` : `${own.major}.0.0`;
    const ENDED_LINE = new RegExp(`^ENDED teamrig ${NEWEST.replaceAll('.', '\\.')} is installed, and this follower ran ${KIT_VERSION.replaceAll('.', '\\.')}; start it again$`, 'u');

    function eventsOf(result: CliResult): unknown[] {
      return result.stdout.map((line) => {
        const frame: unknown = JSON.parse(line);
        return isRecord(frame) ? frame['event'] : frame;
      });
    }

    it('ends with exit 0 and an ENDED line at the look after current moves to a newer version, the waits left unrun', async () => {
      const kit = new CliHarness();
      await seedKitHome(kit.files, KIT, KIT_VERSION);
      const starters = new FakeStarterWatch();
      const { sleep, asked } = waits(starters, [() => seedKitHome(kit.files, KIT, NEWEST), () => post(kit, 'after')]);
      const result = await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep });
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(eventsOf(result), ['hello']);
      assert.equal(result.stderr.length, 1);
      assert.match(result.stderr[0] ?? '', ENDED_LINE);
      assert.equal(asked.length, 1, 'no wait after the look that saw the newer version');
    });

    it('ends too when no version was current at its start and a newer one comes', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const { sleep } = waits(starters, [() => seedKitHome(kit.files, KIT, NEWEST)]);
      const result = await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep });
      assert.equal(result.code, EXIT.ok);
      assert.match(result.stderr.join('\n'), ENDED_LINE);
    });

    it('ends nothing for a newer version already current at its start, as a reader whose CLI lags the kit starts it', async () => {
      const kit = new CliHarness();
      await seedKitHome(kit.files, KIT, NEWER);
      const starters = new FakeStarterWatch();
      const { sleep, asked } = waits(starters, [() => undefined, () => post(kit, 'one'), () => undefined]);
      const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep }));
      assert.deepEqual(frames.map((frame) => frame['event']), ['hello', 'changed']);
      assert.equal(asked.length, 4, 'it ran until its starter ended');
    });

    it('ends once current moves past the newer version it started with', async () => {
      const kit = new CliHarness();
      await seedKitHome(kit.files, KIT, NEWER);
      const starters = new FakeStarterWatch();
      const { sleep } = waits(starters, [() => seedKitHome(kit.files, KIT, NEWEST)]);
      const result = await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep });
      assert.match(result.stderr.join('\n'), ENDED_LINE);
    });

    for (const [what, version] of [
      ['its own version', KIT_VERSION],
      ['an older version', OLDER],
    ] as const) {
      it(`ends nothing when current moves to ${what}`, async () => {
        const kit = new CliHarness();
        await seedKitHome(kit.files, KIT, NEWER);
        const starters = new FakeStarterWatch();
        const { sleep, asked } = waits(starters, [() => seedKitHome(kit.files, KIT, version), () => undefined]);
        const frames = framesOf(await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep }));
        assert.deepEqual(frames.map((frame) => frame['event']), ['hello']);
        assert.equal(asked.length, 3, 'it ran until its starter ended');
      });
    }

    it('watches the kit home, so an install wakes an idle follower at once, not at the fallback', async () => {
      const kit = new CliHarness();
      await seedKitHome(kit.files, KIT, KIT_VERSION);
      const starters = new FakeStarterWatch();
      const signals = new FakeFolderSignals();
      let watched: string[] = [];
      const quiet: Step = () => {
        watched = signals.watched();
      };
      const installed: Step = async () => {
        await seedKitHome(kit.files, KIT, NEWEST);
        signals.change(dirname(kitCurrentPath(KIT)));
      };
      // The wait after the watch opened looks once; then two quiet waits, the install, and the look it wakes.
      const steps = [quiet, quiet, quiet, installed, ...Array.from({ length: 5 }, (): Step => quiet)];
      const { sleep, asked } = waits(starters, steps);
      const result = await kit.run([...EVENTS, '--documents', 'inbox'], { starters, sleep, folderSignals: signals });
      assert.ok(watched.includes(normalisePath(dirname(kitCurrentPath(KIT)))), watched.join(', '));
      assert.match(result.stderr.join('\n'), ENDED_LINE);
      assert.equal(asked.length, 4, 'it ended at the look the install woke');
    });
  });

  describe('--publish (T5655)', () => {
    const PUBLISH = ['events', '--json', '--publish'] as const;
    const PUBLISHED = join(TEAM_HOME, 'state', 'documents');
    const INDEX = join(PUBLISHED, PUBLISHED_INDEX);
    const LOCK = join(TEAM_HOME, 'state', 'publisher.lock');
    const SESSIONS = ['lead', 'alpha', 'bravo'] as const;
    /** A live process other than the run's own, and a pid no process has. */
    const OTHER_PID = 7;
    const GONE_PID = 9;

    function lockText(pid: number, at: number, id: string): string {
      return JSON.stringify({ pid, at, id });
    }

    function withOther(kit: CliHarness): void {
      kit.sessionProcesses.add({ pid: OTHER_PID, parentPid: 1, name: 'node.exe', commandLine: 'teamrig events --json --publish' });
    }

    async function jsonAt(kit: CliHarness, path: string): Promise<JsonRecord> {
      const text = await kit.files.read(path);
      assert.ok(text !== undefined, `no ${path}`);
      const parsed: unknown = JSON.parse(text);
      assert.ok(isRecord(parsed), path);
      return parsed;
    }

    /** What `read` answers of a published document now, over the days the publisher serves. */
    async function readOf(kit: CliHarness, document: string): Promise<JsonRecord> {
      return served(await kit.run(publishedReadOf(document)));
    }

    function timedWaits(kit: CliHarness, starters: FakeStarterWatch, steps: readonly Step[]): { readonly sleep: Sleep; readonly asked: number[] } {
      const inner = waits(starters, steps);
      const sleep: Sleep = async (ms) => {
        kit.clock.advance(ms);
        await inner.sleep(ms);
      };
      return { sleep, asked: inner.asked };
    }

    it('writes each team-wide document as read answers it, then an index naming each revision and every inbox', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const documents = new Map<string, JsonRecord>();
      let index: JsonRecord = {};
      const { sleep } = waits(starters, [
        async () => {
          for (const document of PUBLISHED_DOCUMENTS) {
            documents.set(document, await jsonAt(kit, join(PUBLISHED, `${document}.json`)));
          }
          index = await jsonAt(kit, INDEX);
        },
      ]);
      const [hello] = framesOf(await kit.run(PUBLISH, { starters, sleep }));
      assert.deepEqual(namedIn(hello), [...PUBLISHED_DOCUMENTS]);
      const revisions = [];
      for (const document of PUBLISHED_DOCUMENTS) {
        const read = await readOf(kit, document);
        assert.deepEqual(documents.get(document), read, document);
        revisions.push({ document, revision: read['revision'], at: new Date(kit.clock.now()).toISOString() });
      }
      const inbox = [];
      for (const session of SESSIONS) {
        inbox.push({ session, revision: served(await kit.run(['read', 'inbox', '--json', '--session', session]))['revision'], at: null });
      }
      assert.deepEqual(index, {
        interface: INTERFACE_VERSION,
        at: new Date(kit.clock.now()).toISOString(),
        publisher: { pid: CLI_PID, version: KIT_VERSION },
        documents: revisions,
        inbox,
      });
    });

    it('publishes a meeting dropped and a reply owed at its next pass (T7898)', async () => {
      const kit = new CliHarness();
      const lead = async (...argv: readonly string[]): Promise<void> => {
        const result = await kit.run([...argv, '--session', 'lead']);
        assert.equal(result.code, EXIT.ok, [...result.stdout, ...result.stderr].join('\n'));
      };
      await lead('meeting', 'schedule', '--meets', 'alpha', '--at', '2030-01-08 14:00', '--about', 'the release plan');
      const starters = new FakeStarterWatch();
      const statuses: unknown[][] = [];
      const owed: number[] = [];
      const record = async (): Promise<void> => {
        statuses.push(rowsOf(await jsonAt(kit, join(PUBLISHED, 'meetings.json')), 'meetings').map((meeting) => meeting['status']));
        owed.push(rowsOf(await jsonAt(kit, join(PUBLISHED, 'replies.json')), 'replies').length);
      };
      const { sleep } = waits(starters, [
        async () => {
          await record();
          await lead('meeting', 'drop', 'M1', '--note', 'settled by mail');
          const clock = { tracker: 'github', repo: 'acme/web', ref: 'gh:acme/web#4', kind: 'bug', owner: 'alpha', title: 'It stops', author: 'stranger', assignedTo: '', since: kit.clock.now() };
          await kit.files.write(join(TEAM_HOME, 'state', 'replies.json'), JSON.stringify({ v: 2, clocks: [clock] }));
          kit.clock.advance(PUBLISH_GAP_MS);
        },
        record,
      ]);
      const [, ...changed] = framesOf(await kit.run(PUBLISH, { starters, sleep }));
      assert.deepEqual([statuses, owed], [[['scheduled'], ['dropped']], [0, 1]]);
      // The drop posts to alpha's inbox, whose unread count sessions serves.
      assert.deepEqual(changed.map((frame) => namedIn(frame)), [['sessions'], ['meetings'], ['replies']]);
    });

    it('removes its index and its lock once its starter ends', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const { sleep } = waits(starters, []);
      framesOf(await kit.run(PUBLISH, { starters, sleep }));
      assert.equal(await kit.files.read(INDEX), undefined);
      assert.equal(await kit.files.read(LOCK), undefined);
      assert.ok((await kit.files.read(join(PUBLISHED, 'tasks.json'))) !== undefined, 'the documents stay for the next publisher');
    });

    it('follows the asking session inbox too with --session, and serves tasks over the days --finished-within names', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      let tasks: JsonRecord = {};
      const { sleep } = waits(starters, [
        async () => {
          tasks = await jsonAt(kit, join(PUBLISHED, 'tasks.json'));
        },
      ]);
      const [hello] = framesOf(await kit.run([...PUBLISH, '--session', 'alpha', '--finished-within', '3'], { starters, sleep }));
      assert.deepEqual(namedIn(hello), [...PUBLISHED_DOCUMENTS, 'inbox']);
      assert.deepEqual(tasks, served(await kit.run(['read', 'tasks', '--json', '--finished-within', '3'])));
    });

    it('ends with exit 0 and an ENDED line while a live publisher holds the lock, which it leaves', async () => {
      const kit = new CliHarness();
      withOther(kit);
      const held = lockText(OTHER_PID, kit.clock.now(), 'other');
      await kit.files.write(LOCK, held);
      const starters = new FakeStarterWatch();
      const result = await kit.run(PUBLISH, { starters });
      assert.equal(result.code, EXIT.ok);
      assert.deepEqual(result.stdout, []);
      assert.match(result.stderr.join('\n'), /^ENDED another events --publish serves team app; read what it publishes$/u);
      assert.equal(await kit.files.read(LOCK), held);
      assert.equal(await kit.files.read(INDEX), undefined);
      assert.equal(starters.openWatches, 0);
    });

    it('takes over the lock of a publisher whose process is gone', async () => {
      const kit = new CliHarness();
      await kit.files.write(LOCK, lockText(GONE_PID, kit.clock.now(), 'gone'));
      const starters = new FakeStarterWatch();
      let publisher: unknown;
      const { sleep } = waits(starters, [
        async () => {
          publisher = (await jsonAt(kit, INDEX))['publisher'];
        },
      ]);
      framesOf(await kit.run(PUBLISH, { starters, sleep }));
      assert.deepEqual(publisher, { pid: CLI_PID, version: KIT_VERSION });
    });

    it('builds a moved document again only once its gap has passed, plan only once its longer gap has', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const tasks: (string | undefined)[] = [];
      const plan: (string | undefined)[] = [];
      const record = async (): Promise<void> => {
        tasks.push(await kit.files.read(join(PUBLISHED, 'tasks.json')));
        plan.push(await kit.files.read(join(PUBLISHED, 'plan.json')));
      };
      // Step k runs in the wait after the pass at k s; the config edit at 1 s moves every revision.
      const steps = Array.from({ length: PLAN_GAP_MS / EVENTS_PASS_MS + 1 }, (_, k): Step => async () => {
        await record();
        if (k === 0) {
          await kit.files.append(CONFIG_PATH, '\n');
        }
      });
      const { sleep } = timedWaits(kit, starters, steps);
      framesOf(await kit.run(PUBLISH, { starters, sleep }));
      const tasksGap = PUBLISH_GAP_MS / EVENTS_PASS_MS;
      const planGap = PLAN_GAP_MS / EVENTS_PASS_MS;
      assert.deepEqual(new Set(tasks.slice(0, tasksGap)).size, 1, 'tasks stays as built until its gap passed');
      assert.notEqual(tasks[tasksGap], tasks[0], 'tasks is built again once its gap passed');
      assert.deepEqual(new Set(tasks.slice(tasksGap)).size, 1, 'one build for the one change');
      assert.deepEqual(new Set(plan.slice(0, planGap)).size, 1, 'plan stays as built until its gap passed');
      assert.notEqual(plan[planGap], plan[0], 'plan is built again once its gap passed');
    });

    it('builds plan again once the clock passes its validUntil with no file moved, and marks it in the index (T5976)', async () => {
      const kit = new CliHarness();
      const added = await kit.run(['add', '--session', 'lead', '--title', 'Ship the gate', '--description', 'what and why', '--owner', 'alpha', '--priority', 'p2', '--due', '2030-01-30']);
      assert.equal(added.code, EXIT.ok, added.stderr.join('\n'));
      const starters = new FakeStarterWatch();
      const files = new WatchedFiles(kit.files);
      const plans: JsonRecord[] = [];
      const entries: JsonRecord[] = [];
      const record = async (): Promise<void> => {
        plans.push(await jsonAt(kit, join(PUBLISHED, 'plan.json')));
        const listed = (await jsonAt(kit, INDEX))['documents'];
        assert.ok(Array.isArray(listed));
        const entry: unknown = listed.find((candidate: unknown) => isRecord(candidate) && candidate['document'] === 'plan');
        assert.ok(isRecord(entry), 'no plan in the index');
        entries.push(entry);
      };
      const { sleep } = waits(starters, [
        async () => {
          await record();
          const until = Date.parse(String(plans[0]?.['validUntil']));
          assert.ok(until > kit.clock.now(), String(plans[0]?.['validUntil']));
          kit.clock.advance(Math.max(until - kit.clock.now() + 1, PLAN_GAP_MS));
        },
        record,
      ]);
      framesOf(await kit.run(PUBLISH, { starters, sleep, files }));
      const [before, after] = plans;
      assert.equal(after?.['revision'], before?.['revision'], 'no file moved');
      assert.notEqual(after?.['validUntil'], before?.['validUntil'], 'the plan was built again past its validUntil');
      assert.equal(after?.['at'], new Date(kit.clock.now()).toISOString());
      assert.deepEqual(entries[1], { document: 'plan', revision: before?.['revision'], at: after?.['at'] }, 'the index marks the build');
      assert.notEqual(entries[1]?.['at'], entries[0]?.['at']);
      const written = files.written().filter((path) => path.endsWith('.json') && !path.endsWith(PUBLISHED_INDEX));
      const rebuilt = written.slice(PUBLISHED_DOCUMENTS.length).map((path) => basename(path, '.json'));
      assert.deepEqual(rebuilt, ['tasks', 'meetings', 'plan'], 'plan by its validUntil, and tasks and meetings, whose window moved with the UTC day');
    });

    it('builds nothing while nothing changes, and writes its index again at each heartbeat', async () => {
      const kit = new CliHarness();
      const starters = new FakeStarterWatch();
      const files = new WatchedFiles(kit.files);
      const at: unknown[] = [];
      const steps = Array.from({ length: PUBLISH_HEARTBEAT_MS / EVENTS_PASS_MS + 1 }, (): Step => async () => {
        at.push((await jsonAt(kit, INDEX))['at']);
      });
      const { sleep } = timedWaits(kit, starters, steps);
      framesOf(await kit.run(PUBLISH, { starters, sleep, files }));
      const beat = PUBLISH_HEARTBEAT_MS / EVENTS_PASS_MS;
      assert.deepEqual(new Set(at.slice(0, beat)).size, 1, 'no index write between two heartbeats');
      assert.notEqual(at[beat], at[0], 'the heartbeat writes the index again');
      const documentWrites = files.written().filter((path) => path.endsWith('.json') && !path.endsWith(PUBLISHED_INDEX));
      assert.equal(documentWrites.length, PUBLISHED_DOCUMENTS.length, documentWrites.join(', '));
    });

    it('ends with exit 0 and an ENDED line once another publisher took its lock over, and leaves that lock', async () => {
      const kit = new CliHarness();
      withOther(kit);
      const starters = new FakeStarterWatch();
      const taken = lockText(OTHER_PID, kit.clock.now(), 'other');
      const { sleep, asked } = waits(starters, [
        async () => {
          await kit.files.write(LOCK, taken);
          await post(kit, 'moves the index');
        },
        () => undefined,
      ]);
      const result = await kit.run(PUBLISH, { starters, sleep });
      assert.equal(result.code, EXIT.ok);
      assert.match(result.stderr.join('\n'), /^ENDED another events --publish took team app over; read what it publishes$/u);
      assert.equal(asked.length, 1, 'no wait after the pass that found the lock taken');
      assert.equal(await kit.files.read(LOCK), taken);
    });

    describe('each document as soon as it is ready (T7844)', () => {
      /** One thing a publisher did, in order: a document or the index written, or a line printed. */
      type Act = { readonly kind: 'document' | 'index' | 'frame'; readonly document: string; readonly body: JsonRecord; readonly at: number };

      /** A publisher's run over `steps`, and all it wrote to the published folder and printed, in order. */
      async function actsOf(
        kit: CliHarness,
        steps: readonly Step[],
        { argv = PUBLISH, onDocument }: { readonly argv?: readonly string[]; readonly onDocument?: (document: string) => Promise<void> | void } = {},
      ): Promise<{ readonly acts: Act[]; readonly stderr: string[] }> {
        const starters = new FakeStarterWatch();
        const acts: Act[] = [];
        const stderr: string[] = [];
        const act = (kind: Act['kind'], document: string, text: string): void => {
          const body: unknown = JSON.parse(text);
          assert.ok(isRecord(body), text);
          acts.push({ kind, document, body, at: kit.clock.now() });
        };
        const files = new ToldFiles(kit.files, async (path, text) => {
          if (normalisePath(dirname(path)) !== normalisePath(PUBLISHED)) {
            return;
          }
          const name = basename(path, '.json');
          act(path.endsWith(PUBLISHED_INDEX) ? 'index' : 'document', name, text);
          if (!path.endsWith(PUBLISHED_INDEX)) {
            await onDocument?.(name);
          }
        });
        const { sleep } = waits(starters, steps);
        const out = { stdout: (line: string) => act('frame', '', line), stderr: (line: string) => void stderr.push(line) };
        assert.equal(await runCli(argv, kit.runtime({ starters, sleep, files }, out)), EXIT.ok, stderr.join('\n'));
        return { acts, stderr };
      }

      function changedOf(acts: readonly Act[]): Act[] {
        return acts.filter(({ kind, body }) => kind === 'frame' && body['event'] === 'changed');
      }

      /** Moves every published document, once `ms` passed since the last pass. */
      function moveAll(kit: CliHarness, ms: number): Step {
        return async () => {
          await kit.files.append(CONFIG_PATH, '\n');
          kit.clock.advance(ms);
        };
      }

      it('sends one frame a document, once its file and the index hold the revision it names', async () => {
        const kit = new CliHarness();
        const { acts } = await actsOf(kit, [moveAll(kit, PLAN_GAP_MS)]);
        const frames = changedOf(acts);
        assert.deepEqual(frames.map(({ body }) => namedIn(body)), [['tasks'], ['sessions'], ['config'], ['steps'], ['meetings'], ['replies'], ['plan']]);
        for (const frame of frames) {
          const [document] = namedIn(frame.body);
          const revision = revisionIn(frame.body, String(document));
          const before = acts.slice(0, acts.indexOf(frame));
          assert.equal(before.findLast((act) => act.kind === 'document' && act.document === document)?.body['revision'], revision, String(document));
          assert.equal(revisionIn(before.findLast(({ kind }) => kind === 'index')?.body, String(document)), revision, String(document));
        }
      });

      it('names a quick document in the index before plan is built', async () => {
        const kit = new CliHarness();
        const { acts } = await actsOf(kit, [moveAll(kit, PLAN_GAP_MS)]);
        const plan = acts.findLastIndex(({ kind, document }) => kind === 'document' && document === 'plan');
        const index = acts.slice(0, plan).findLast(({ kind }) => kind === 'index');
        const sessions = acts.findLast(({ kind, document }) => kind === 'document' && document === 'sessions');
        assert.equal(revisionIn(index?.body, 'sessions'), sessions?.body['revision']);
        assert.notEqual(revisionIn(index?.body, 'plan'), acts[plan]?.body['revision'], 'the index does not name the new plan yet');
      });

      it('sends one frame for a change its gap held back, after its build', async () => {
        const kit = new CliHarness();
        let whileHeld = -1;
        const soFar: Act[] = [];
        const { acts } = await actsOf(kit, [
          moveAll(kit, PUBLISH_GAP_MS - 1),
          () => {
            whileHeld = soFar.length;
            kit.clock.advance(1);
          },
          () => kit.clock.advance(PUBLISH_GAP_MS),
        ], { onDocument: () => void soFar.push({ kind: 'document', document: '', body: {}, at: 0 }) });
        assert.equal(whileHeld, PUBLISHED_DOCUMENTS.length, 'nothing is built again inside the gap');
        const frames = changedOf(acts).filter(({ body }) => namedIn(body).includes('tasks'));
        assert.equal(frames.length, 1);
        const built = acts.findLastIndex(({ kind, document }) => kind === 'document' && document === 'tasks');
        assert.ok(acts.findIndex((act) => act === frames[0]) > built, 'the frame follows the build');
      });

      it('writes no further index once its lock is lost between two documents of a pass', async () => {
        const kit = new CliHarness();
        withOther(kit);
        let builds = 0;
        const { acts, stderr } = await actsOf(kit, [moveAll(kit, PUBLISH_GAP_MS)], {
          onDocument: async (document) => {
            builds += document === 'sessions' ? 1 : 0;
            if (document === 'sessions' && builds === 2) {
              await kit.files.write(LOCK, lockText(OTHER_PID, kit.clock.now(), 'other'));
            }
          },
        });
        assert.match(stderr.join('\n'), /^ENDED another events --publish took team app over; read what it publishes$/u);
        assert.deepEqual(changedOf(acts).map(({ body }) => namedIn(body)), [['tasks']], 'the document before the loss is told');
        const last = acts.at(-1);
        assert.deepEqual([last?.kind, last?.document], ['document', 'sessions'], 'no index and no build after the loss');
      });

      it('rests a document its build time over before it is built again', async () => {
        const kit = new CliHarness();
        const tookMs = 2_000;
        const steps = Array.from({ length: 10 }, () => moveAll(kit, EVENTS_PASS_MS));
        const { acts } = await actsOf(kit, steps, { onDocument: (document) => (document === 'tasks' ? kit.clock.advance(tookMs) : undefined) });
        const builds = acts.filter(({ kind, document }) => kind === 'document' && document === 'tasks').map(({ at }) => at + tookMs);
        assert.ok(builds.length >= 2, 'a document that keeps moving is built again');
        builds.slice(1).forEach((end, at) => {
          const rest = end - tookMs - (builds[at] ?? 0);
          assert.ok(rest >= tookMs * BUILD_REST_FACTOR, `rested ${rest} ms`);
        });
      });

      it("tells of the asking session's inbox at the look, as it is followed and not built", async () => {
        const kit = new CliHarness();
        const { acts } = await actsOf(kit, [() => post(kit, 'hello')], { argv: [...PUBLISH, '--session', 'alpha'] });
        assert.deepEqual(changedOf(acts).map(({ body }) => namedIn(body)), [['inbox']]);
      });
    });

    describe('the inbox of each session with an open tab (T7898)', () => {
      const INBOXES = join(PUBLISHED, 'inbox');
      const ALPHA_FILE = join(INBOXES, 'alpha.json');

      function tabsOf(kit: CliHarness): TabNeedStore {
        return new TabNeedStore(kit.files, { tabs: join(TEAM_HOME, 'state', 'tabs'), tabAsks: join(TEAM_HOME, 'state', 'tab-asks.stamp') });
      }

      async function openTab(kit: CliHarness, session: string, pid: number | null = null): Promise<void> {
        await tabsOf(kit).record({ session, state: 'working', kind: null, text: null, task: null, pid, since: new Date(kit.clock.now()).toISOString() }, () => true);
      }

      async function inboxOf(kit: CliHarness, session: string): Promise<JsonRecord> {
        return served(await kit.run(['read', 'inbox', '--json', '--session', session]));
      }

      async function rowOf(kit: CliHarness, session: string): Promise<JsonRecord | undefined> {
        return rowsOf(await jsonAt(kit, INDEX), 'inbox').find((row) => row['session'] === session);
      }

      async function publishedNames(kit: CliHarness): Promise<string[]> {
        return kit.files.list(INBOXES);
      }

      /** A publisher's run over `steps` whose clock moves with its waits, and the inbox files it wrote, by name and in order. */
      async function inboxesWritten(kit: CliHarness, steps: readonly Step[], { argv = PUBLISH, files = kit.files }: { readonly argv?: readonly string[]; readonly files?: Files } = {}) {
        const starters = new FakeStarterWatch();
        const written: string[] = [];
        const told = new ToldFiles(files, (path) => {
          if (normalisePath(dirname(path)) === normalisePath(INBOXES)) {
            written.push(basename(path, '.json'));
          }
        });
        const { sleep } = timedWaits(kit, starters, steps);
        const frames = framesOf(await kit.run(argv, { starters, sleep, files: told }));
        return { written, frames };
      }

      it('writes it as read answers it, and names its revision and its time in the index', async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        await post(kit, 'First');
        const { written } = await inboxesWritten(kit, [
          async () => {
            assert.deepEqual(await jsonAt(kit, ALPHA_FILE), await inboxOf(kit, 'alpha'));
            const revision = (await inboxOf(kit, 'alpha'))['revision'];
            assert.deepEqual(await rowOf(kit, 'alpha'), { session: 'alpha', revision, at: new Date(kit.clock.now() - EVENTS_PASS_MS).toISOString() });
          },
        ]);
        assert.deepEqual(written, ['alpha'], 'a session with no tab gets no file');
      });

      it('writes it again for a new line, and leaves the marks and every line as unread as before', async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        await post(kit, 'First');
        const marks = join(TEAM_HOME, 'state', 'inbox-marks.jsonl');
        const before = await kit.files.read(marks);
        const { written } = await inboxesWritten(kit, [
          () => post(kit, 'Second'),
          async () => {
            const file = await jsonAt(kit, ALPHA_FILE);
            assert.deepEqual(file, await inboxOf(kit, 'alpha'));
            assert.equal(rowsOf(file, 'lines').length, 2);
          },
        ]);
        assert.deepEqual(written, ['alpha', 'alpha']);
        assert.equal(await kit.files.read(marks), before);
      });

      it('builds only the inbox of the session that read its own', async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        await openTab(kit, 'bravo');
        await post(kit, 'First');
        const { written } = await inboxesWritten(kit, [
          async () => {
            assert.equal((await kit.run(['inbox', 'read', '--session', 'alpha'])).code, EXIT.ok);
          },
          async () => assert.deepEqual(await jsonAt(kit, ALPHA_FILE), await inboxOf(kit, 'alpha')),
        ]);
        assert.deepEqual(written, ['alpha', 'bravo', 'alpha']);
      });

      for (const [how, close] of [
        ['its tab file goes', async (kit: CliHarness) => void (await tabsOf(kit).remove('alpha', () => true))],
        ['its process ends, the tab file left behind', async (kit: CliHarness) => void kit.sessionProcesses.exit(OTHER_PID)],
      ] as const) {
        it(`removes the file and builds no more once ${how}, the index naming the revision with no time`, async () => {
          const kit = new CliHarness();
          withOther(kit);
          await openTab(kit, 'alpha', OTHER_PID);
          const { written } = await inboxesWritten(kit, [
            async () => {
              assert.deepEqual(await publishedNames(kit), ['alpha.json']);
              await close(kit);
              await post(kit, 'After the tab');
            },
            async () => {
              assert.deepEqual(await publishedNames(kit), []);
              assert.deepEqual(await rowOf(kit, 'alpha'), { session: 'alpha', revision: (await inboxOf(kit, 'alpha'))['revision'], at: null });
            },
          ]);
          assert.deepEqual(written, ['alpha']);
        });
      }

      it('removes the file of a session that left the roster', async () => {
        const kit = new CliHarness(TEAM);
        await openTab(kit, 'bravo');
        await inboxesWritten(kit, [
          async () => {
            assert.deepEqual(await publishedNames(kit), ['bravo.json']);
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, sessions: ['lead', 'alpha'] })}\n`);
          },
          () => undefined,
          async () => {
            assert.deepEqual(await publishedNames(kit), []);
            assert.equal(await rowOf(kit, 'bravo'), undefined);
          },
        ]);
      });

      it('publishes the rest when one inbox cannot be written, and tries that one again at the heartbeat', async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        await openTab(kit, 'bravo');
        const files = new FaultyFiles(kit.files).fail('write', ALPHA_FILE, systemError('EACCES'));
        const { frames } = await inboxesWritten(
          kit,
          [
            async () => {
              assert.deepEqual(await publishedNames(kit), ['bravo.json']);
              assert.deepEqual(await rowOf(kit, 'alpha'), { session: 'alpha', revision: (await inboxOf(kit, 'alpha'))['revision'], at: null });
              assert.ok((await kit.files.read(join(PUBLISHED, 'plan.json'))) !== undefined);
              files.mend('write', ALPHA_FILE);
            },
            async () => {
              assert.deepEqual(await publishedNames(kit), ['bravo.json'], 'the same revision is not tried every pass');
              kit.clock.advance(PUBLISH_HEARTBEAT_MS);
            },
            async () => assert.deepEqual(await jsonAt(kit, ALPHA_FILE), await inboxOf(kit, 'alpha')),
          ],
          { files },
        );
        assert.equal(frames.length, 1, 'no frame names an inbox to a run that follows none');
      });

      it("tells of the asking session's inbox once its file and the index hold the revision", async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        const heard: string[] = [];
        const starters = new FakeStarterWatch();
        const files = new ToldFiles(kit.files, (path) => void heard.push(basename(path)));
        const { sleep } = timedWaits(kit, starters, [
          () => {
            heard.length = 0;
            return post(kit, 'hello');
          },
        ]);
        const frames: JsonRecord[] = [];
        const stdout = (line: string): void => {
          const frame: unknown = JSON.parse(line);
          assert.ok(isRecord(frame));
          frames.push(frame);
          heard.push(`frame ${namedIn(frame).join(',')}`);
        };
        assert.equal(await runCli([...PUBLISH, '--session', 'alpha'], kit.runtime({ starters, sleep, files }, { stdout, stderr: () => undefined })), EXIT.ok);
        const at = heard.indexOf('frame inbox');
        assert.ok(at > 0 && heard.slice(0, at).includes('alpha.json') && heard[at - 1] === PUBLISHED_INDEX, heard.join(' '));
        assert.equal(revisionIn(frames.at(-1), 'inbox') ?? revisionIn(frames.at(-2), 'inbox'), (await inboxOf(kit, 'alpha'))['revision']);
      });

      it("tells of the asking session's inbox when its file cannot be written, so its reader reads it itself", async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        const files = new FaultyFiles(kit.files).fail('write', ALPHA_FILE, systemError('EACCES'));
        const { frames } = await inboxesWritten(kit, [() => post(kit, 'hello')], { argv: [...PUBLISH, '--session', 'alpha'], files });
        assert.equal(frames.slice(1).filter((frame) => namedIn(frame).includes('inbox')).length, 1);
      });

      it("follows the asking session's inbox when --session gives its name", async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        const { written, frames } = await inboxesWritten(kit, [() => post(kit, 'hello')], { argv: [...PUBLISH, '--session', 'app-alpha'] });
        assert.deepEqual(written, ['alpha', 'alpha']);
        const told = frames.slice(1).filter((frame) => namedIn(frame).includes('inbox'));
        assert.deepEqual(told.map((frame) => revisionIn(frame, 'inbox')), [(await inboxOf(kit, 'alpha'))['revision']]);
      });

      it('gives up an inbox that cannot be marked while the settings cannot be read, marks the rest, and builds it once they can', async () => {
        const kit = new CliHarness(TEAM);
        await openTab(kit, 'alpha');
        await openTab(kit, 'bravo');
        const files = new FaultyFiles(kit.files);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        let checked = 0;
        const { sleep } = waits(starters, [
          () => undefined,
          // The clock stands still, so the look sees the line and the gap holds its build back.
          async () => {
            await post(kit, 'hello');
            signals.change(dirname(ALPHA_INBOX));
          },
          async () => {
            await kit.files.write(CONFIG_PATH, '{"configVersion":');
            files.fail('write', ALPHA_FILE, systemError('EACCES'));
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            assert.deepEqual(await publishedNames(kit), ['bravo.json']);
            assert.equal((await rowOf(kit, 'alpha'))?.['at'], null);
            for (const file of [join(INBOXES, 'bravo.json'), join(PUBLISHED, 'plan.json')]) {
              assert.deepEqual((await jsonAt(kit, file))['problems'], [RELOAD_RETRY_PROBLEM], file);
            }
            checked += 1;
            files.mend('write', ALPHA_FILE);
            await kit.files.write(CONFIG_PATH, `${JSON.stringify(TEAM)}\n`);
            signals.change(dirname(CONFIG_PATH));
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            assert.deepEqual(await jsonAt(kit, ALPHA_FILE), await inboxOf(kit, 'alpha'));
            checked += 1;
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep, files, folderSignals: signals }));
        assert.equal(checked, 2);
      });

      it('removes the files an earlier publisher left at its first pass, and its own once it ends', async () => {
        const kit = new CliHarness();
        await openTab(kit, 'alpha');
        await kit.files.write(join(INBOXES, 'bravo.json'), '{}');
        await inboxesWritten(kit, [async () => assert.deepEqual(await publishedNames(kit), ['alpha.json'])]);
        assert.deepEqual(await publishedNames(kit), []);
      });

      it('leaves the files to the publisher that took its lock and its index over', async () => {
        const kit = new CliHarness();
        withOther(kit);
        await openTab(kit, 'alpha');
        const starters = new FakeStarterWatch();
        const { sleep } = waits(starters, [
          async () => {
            await kit.files.write(LOCK, lockText(OTHER_PID, kit.clock.now(), 'other'));
            await kit.files.write(INDEX, JSON.stringify({ publisher: { pid: OTHER_PID } }));
            await tabsOf(kit).remove('alpha', () => true);
          },
        ]);
        assert.match((await kit.run(PUBLISH, { starters, sleep })).stderr.join('\n'), /^ENDED another events --publish took team app over/u);
        assert.deepEqual(await publishedNames(kit), ['alpha.json']);
      });
    });

    for (const [flag, value] of [
      ['documents', 'tasks'],
      ['team', 'app'],
      ['owner', 'alpha'],
      ['conversation', 'c1'],
      ['task', 'T1'],
      ['range', '30d'],
    ] as const) {
      it(`takes --${flag} as a usage error: a publisher serves its own team's team-wide view`, async () => {
        const kit = new CliHarness();
        const result = await kit.run([...PUBLISH, `--${flag}`, value]);
        assert.equal(result.code, EXIT.usage);
        assert.deepEqual(result.stdout, []);
        assert.match(result.stderr.join('\n'), new RegExp(`--publish publishes its own team's team-wide documents .*: drop --${flag}`, 'u'));
        assert.equal(await kit.files.read(LOCK), undefined);
      });
    }

    describe('reloads settings when config moves (#3647)', () => {
      const NEXT_FORMAT: ConfigFormat = {
        version: CONFIG_VERSION + 1,
        migrations: [...CONFIG_MIGRATIONS, { from: CONFIG_VERSION, firstRelease: '9.0.0', apply: (config) => ({ config, changes: ['adds nothing new'] }) }],
      };

      it('clears the config-format step in published steps.json after migration and matches bare read on every document', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        let beforeSteps: JsonRecord = {};
        const afterDocs = new Map<string, JsonRecord>();
        const { sleep } = waits(starters, [
          async () => {
            beforeSteps = await jsonAt(kit, join(PUBLISHED, 'steps.json'));
            const migrated = await kit.run(['steps', 'run', 'config-format', '--yes'], { configFormat: NEXT_FORMAT });
            assert.equal(migrated.code, EXIT.ok, migrated.stdout.join('\n'));
            kit.clock.advance(PLAN_GAP_MS);
          },
          async () => {
            for (const document of PUBLISHED_DOCUMENTS) {
              afterDocs.set(document, await jsonAt(kit, join(PUBLISHED, `${document}.json`)));
            }
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep, configFormat: NEXT_FORMAT }));
        assert.deepEqual(
          rowsOf(beforeSteps, 'steps').map((row) => row['id']),
          ['config-format'],
        );
        const afterSteps = afterDocs.get('steps');
        assert.ok(afterSteps !== undefined);
        assert.deepEqual(rowsOf(afterSteps, 'steps'), [], 'migrated config-format step must clear from published steps.json');
        for (const document of PUBLISHED_DOCUMENTS) {
          const fresh = served(await kit.run(publishedReadOf(document), { configFormat: NEXT_FORMAT }));
          assert.deepEqual(afterDocs.get(document), fresh, document);
        }
      });

      it('publishes changed settings in config.json without a restart and matches bare read on every document', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        let beforeConfig: JsonRecord = {};
        const afterDocs = new Map<string, JsonRecord>();
        const { sleep } = waits(starters, [
          async () => {
            beforeConfig = await jsonAt(kit, join(PUBLISHED, 'config.json'));
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, timeZone: 'America/New_York' })}\n`);
            kit.clock.advance(PLAN_GAP_MS);
          },
          async () => {
            for (const document of PUBLISHED_DOCUMENTS) {
              afterDocs.set(document, await jsonAt(kit, join(PUBLISHED, `${document}.json`)));
            }
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep }));
        assert.notEqual(beforeConfig['timeZone'], 'America/New_York');
        assert.equal(afterDocs.get('config')?.['timeZone'], 'America/New_York');
        for (const document of PUBLISHED_DOCUMENTS) {
          assert.deepEqual(afterDocs.get(document), await readOf(kit, document), document);
        }
      });

      it('updates the inbox list, sessions, and watched folders when the roster changes in config.json', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        const nextSessions = ['lead', 'alpha', 'charlie'];
        const charlieInbox = teamInboxOf('app', 'charlie');
        let indexAfterRoster: JsonRecord = {};
        let indexAfterPost: JsonRecord = {};
        const { sleep } = timedWaits(kit, starters, [
          () => undefined,
          async () => {
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, sessions: nextSessions })}\n`);
            signals.change(dirname(CONFIG_PATH));
          },
          async () => {
            indexAfterRoster = await jsonAt(kit, INDEX);
            await kit.files.append(charlieInbox, `${inboxLineOf(new Date(kit.clock.now()), GITHUB_ACTOR, 'hello charlie')}\n`);
            signals.change(dirname(charlieInbox));
          },
          async () => {
            indexAfterPost = await jsonAt(kit, INDEX);
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep, folderSignals: signals }));
        const rosterInboxes = indexAfterRoster['inbox'];
        assert.ok(Array.isArray(rosterInboxes));
        assert.deepEqual(
          rosterInboxes.map((entry: unknown) => (isRecord(entry) ? entry['session'] : entry)),
          nextSessions,
        );
        const postInboxes = indexAfterPost['inbox'];
        assert.ok(Array.isArray(postInboxes));
        const beforeCharlie = rosterInboxes.find((entry: unknown) => isRecord(entry) && entry['session'] === 'charlie');
        const afterCharlie = postInboxes.find((entry: unknown) => isRecord(entry) && entry['session'] === 'charlie');
        assert.ok(isRecord(beforeCharlie) && isRecord(afterCharlie));
        assert.notEqual(afterCharlie['revision'], beforeCharlie['revision']);
        assert.equal(afterCharlie['revision'], served(await kit.run(['read', 'inbox', '--json', '--session', 'charlie']))['revision']);
      });

      it('keeps the last good documents while config.json is unreadable mid-write, then recovers once readable', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        let initialSteps: JsonRecord = {};
        let duringMidWrite: JsonRecord = {};
        let afterRecovery: JsonRecord = {};
        const { sleep } = waits(starters, [
          async () => {
            initialSteps = await jsonAt(kit, join(PUBLISHED, 'steps.json'));
            // Truncated JSON simulates a settings file halfway through a write.
            await kit.files.write(CONFIG_PATH, '{"configVersion":');
            signals.change(dirname(CONFIG_PATH));
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            duringMidWrite = await jsonAt(kit, join(PUBLISHED, 'steps.json'));
            // Finish writing the migrated config without needing another folder signal.
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, configVersion: CONFIG_VERSION + 1 })}\n`);
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            afterRecovery = await jsonAt(kit, join(PUBLISHED, 'steps.json'));
          },
        ]);
        const frames = framesOf(await kit.run(PUBLISH, { starters, sleep, folderSignals: signals, configFormat: NEXT_FORMAT }));
        assert.deepEqual(duringMidWrite, initialSteps, 'must keep last good published document and revision during mid-write');
        assert.deepEqual(rowsOf(afterRecovery, 'steps'), [], 'must recover and clear step once config.json is readable again');
        assert.deepEqual(afterRecovery, served(await kit.run(['read', 'steps', '--json'], { configFormat: NEXT_FORMAT })));
        assert.ok(frames.length >= 2);
      });

      it('syncs a moved config before building a gap-delayed document even when no look ran on that pass', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        let publishedConfig: JsonRecord = {};
        const { sleep } = waits(starters, [
          // Pass 1: watch just opened, so pass 1 looks once (sets folders and clears signalled).
          () => undefined,
          // Pass 2: trigger a revision move on config, held back by PUBLISH_GAP_MS as the clock stands still.
          async () => {
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, timeZone: 'Europe/London' })}\n`);
            signals.change(dirname(CONFIG_PATH));
          },
          // Pass 3: update config AGAIN silently (no folder signal!) and advance past PUBLISH_GAP_MS so Publisher.pass builds without looks.due().
          async () => {
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, timeZone: 'Asia/Tokyo' })}\n`);
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            publishedConfig = await jsonAt(kit, join(PUBLISHED, 'config.json'));
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep, folderSignals: signals }));
        assert.equal(publishedConfig['timeZone'], 'Asia/Tokyo');
        assert.deepEqual(publishedConfig, await readOf(kit, 'config'));
      });

      it('skips a gap-delayed build if config.json becomes unreadable right before the gap expires, keeping the last good copy', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        let initialConfig: JsonRecord = {};
        let afterBrokenGap: JsonRecord = {};
        const { sleep } = waits(starters, [
          async () => {
            initialConfig = await jsonAt(kit, join(PUBLISHED, 'config.json'));
          },
          async () => {
            await kit.files.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, timeZone: 'Europe/London' })}\n`);
            signals.change(dirname(CONFIG_PATH));
          },
          async () => {
            // Silently corrupt config right before the gap expires (looks.due() is false).
            await kit.files.write(CONFIG_PATH, '{broken');
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            afterBrokenGap = await jsonAt(kit, join(PUBLISHED, 'config.json'));
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep, folderSignals: signals }));
        const initialProblems = Array.isArray(initialConfig['problems']) ? initialConfig['problems'] : [];
        assert.deepEqual(afterBrokenGap, { ...initialConfig, problems: [...initialProblems, RELOAD_RETRY_PROBLEM] });
      });

      it('ends with REFUSED on stderr when config.json is removed during reload instead of serving stale documents forever', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        const { sleep } = waits(starters, [
          async () => {
            await kit.files.remove(CONFIG_PATH);
            signals.change(dirname(CONFIG_PATH));
            kit.clock.advance(EVENTS_PASS_MS);
          },
        ]);
        const answer = await kit.run(PUBLISH, { starters, sleep, folderSignals: signals });
        assert.equal(answer.code, 2);
        assert.match(answer.stderr.join('\n'), /REFUSED no team config/);
      });

      it('ends cleanly with ENDED when a reload resolves to a different team than the one whose lock it holds', async () => {
        const kit = new CliHarness(TEAM);
        const project = resolve('/work');
        const pointer = join(project, '.teamrig.json');
        await kit.files.write(pointer, `${JSON.stringify({ team: 'app' })}\n`);
        await kit.files.write(join(dirname(TEAM_HOME), 'other', 'config.json'), `${JSON.stringify({ ...TEAM, team: 'other' })}\n`);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        const { sleep } = waits(starters, [
          async () => {
            await kit.files.write(pointer, `${JSON.stringify({ team: 'other' })}\n`);
            signals.change(project);
            kit.clock.advance(EVENTS_PASS_MS);
          },
        ]);
        const answer = await kit.run(PUBLISH, { cwd: project, env: { TEAMRIG_HOME: KIT }, starters, sleep, folderSignals: signals });
        assert.equal(answer.code, 0, `stderr=${JSON.stringify(answer.stderr)}`);
        assert.match(answer.stderr.join('\n'), /ENDED team changed from app to other/);
      });

      it('aborts a build if config.json moves while source.parts() runs, then rebuilds from the reloaded scope', async () => {
        const kit = new CliHarness(TEAM);
        const starters = new FakeStarterWatch();
        const signals = new FakeFolderSignals();
        const base = kit.files;
        // On a pass where looks.due() is false, the 1st stamp of CONFIG_PATH is Publisher's sync() (unchanged),
        // and the 2nd stamp is inside Publisher.build()'s source.parts(): mutate CONFIG_PATH there so build() aborts.
        let armedStamps = 0;
        let armed = false;
        let mutatedDuringBuild = false;
        const racing: Files = {
          read: (path) => base.read(path),
          readTail: (path, maxBytes) => base.readTail(path, maxBytes),
          readHead: (path, maxBytes) => base.readHead(path, maxBytes),
          append: (path, text) => base.append(path, text),
          write: (path, text) => base.write(path, text),
          writeWhile: (path, text, may) => base.writeWhile(path, text, may),
          createExclusive: (path, text) => base.createExclusive(path, text),
          list: (dir) => base.list(dir),
          makeFolder: (path) => base.makeFolder(path),
          remove: (path) => base.remove(path),
          removeWhile: (path, may) => base.removeWhile(path, may),
          removeFolder: (path) => base.removeFolder(path),
          move: (from, to) => base.move(from, to),
          stamp: async (path) => {
            const stamp = await base.stamp(path);
            if (armed && !mutatedDuringBuild && normalisePath(path) === normalisePath(CONFIG_PATH)) {
              armedStamps += 1;
              if (armedStamps === 2) {
                mutatedDuringBuild = true;
                await base.write(CONFIG_PATH, `${JSON.stringify({ ...TEAM, timeZone: 'Asia/Jerusalem' })}\n`);
              }
            }
            return stamp;
          },
          modifiedAt: (path) => base.modifiedAt(path),
          size: (path) => base.size(path),
          realPath: (path) => base.realPath(path),
          isPlainFile: (path) => base.isPlainFile(path),
        };
        let initialTasks: JsonRecord = {};
        let afterAbortedPass: JsonRecord = {};
        let afterNextPass: JsonRecord = {};
        const { sleep } = waits(starters, [
          async () => {
            initialTasks = await jsonAt(kit, join(PUBLISHED, 'tasks.json'));
          },
          async () => {
            // Move tasks only, held back by PUBLISH_GAP_MS.
            await kit.run(['add', '--session', 'lead', '--title', 'Move tasks', '--description', 'test race', '--owner', 'alpha', '--priority', 'p2']);
            signals.change(dirname(join(TEAM_HOME, 'state', 'events.jsonl')));
          },
          async () => {
            // Now looks.due() is false and tasks' gap expires on this pass; arm the mid-parts() race.
            kit.clock.advance(PUBLISH_GAP_MS);
            armed = true;
          },
          async () => {
            afterAbortedPass = await jsonAt(kit, join(PUBLISHED, 'tasks.json'));
            // Next pass: looks.due() is true (because scopeMoved() signalled it!) and config reloads cleanly.
            kit.clock.advance(PUBLISH_GAP_MS);
          },
          async () => {
            afterNextPass = await jsonAt(kit, join(PUBLISHED, 'config.json'));
          },
        ]);
        framesOf(await kit.run(PUBLISH, { starters, sleep, files: racing, folderSignals: signals }));
        assert.equal(mutatedDuringBuild, true);
        assert.deepEqual(afterAbortedPass, initialTasks, 'aborted build must not write tasks.json with a stale scope');
        assert.equal(afterNextPass['timeZone'], 'Asia/Jerusalem');
        assert.deepEqual(afterNextPass, await readOf(kit, 'config'));
      });
    });
  });
});
