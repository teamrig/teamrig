import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { FakeServe } from '../testing/fake-serve.ts';
import { parseRunnerRecord, removeOwnRecord, runnerRecordText, type RunnerRecord } from './channel-record.ts';

const PATH = 'state/headless/runner.key';
const RECORD: RunnerRecord = { port: 4_100, pid: 77, version: '0.606.0', key: 'k'.repeat(43) };

describe('the headless runner\'s record', () => {
  it('reads back what was written', () => {
    assert.deepEqual(parseRunnerRecord(runnerRecordText(RECORD)), RECORD);
  });

  it('reads as no runner when it is torn or a field is missing or out of range', () => {
    const damaged = [{ port: 0 }, { port: 65_536 }, { port: '4100' }, { pid: 0 }, { version: 6 }, { key: 'short' }, { key: undefined }];
    for (const change of damaged) {
      assert.equal(parseRunnerRecord(JSON.stringify({ ...RECORD, ...change })), undefined, JSON.stringify(change));
    }
    assert.equal(parseRunnerRecord(runnerRecordText(RECORD).slice(0, 20)), undefined);
    assert.equal(parseRunnerRecord('[]'), undefined);
  });

  it("is removed by the runner that wrote it, and never by one whose successor's it is", async () => {
    const serve = new FakeServe();
    const store = serve.ports.recordAt(PATH);
    await store.writePrivate(runnerRecordText(RECORD));
    await removeOwnRecord(store, 'f'.repeat(43));
    assert.equal(serve.records.has(PATH), true);
    await removeOwnRecord(store, RECORD.key);
    assert.equal(serve.records.has(PATH), false);
  });
});
