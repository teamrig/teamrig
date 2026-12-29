import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { TerminalHostPin } from '../config/types.ts';
import { openHostWarnings } from './open-host-check.ts';

const PIN: TerminalHostPin = { path: '/opt/term/host', sha256: 'a'.repeat(64), args: [] };

describe('openHostWarnings', () => {
  it('says nothing for a team that opens its sessions in no host, whatever it pins', () => {
    assert.deepEqual(openHostWarnings(undefined, {}), []);
    assert.deepEqual(openHostWarnings(undefined, { term: PIN, other: { ...PIN, serves: [] } }), []);
  });

  it('says nothing for a host whose pinned version serves open, and nothing of the other pins', () => {
    assert.deepEqual(openHostWarnings('term', { term: { ...PIN, serves: ['open', 'list'] }, other: PIN }), []);
  });

  it('names a host the team pins none of, one named as a part of every object among them', () => {
    for (const name of ['term', 'constructor']) {
      assert.deepEqual(openHostWarnings(name, { other: PIN }), [
        {
          key: `open-host ${name}`,
          source: 'the terminal host check [open.terminalHost]',
          text: `HOST-UNPINNED ${name}: open.terminalHost names it, but terminalHosts pins no host of that name, so no session opens in it: the owner pins it there, or changes open.terminalHost`,
          names: ['open.terminalHost'],
        },
      ]);
    }
  });

  it('names a host whose pinned version does not serve open, one that serves nothing among them', () => {
    for (const serves of [['focus', 'list'], []]) {
      assert.deepEqual(openHostWarnings('term', { term: { ...PIN, serves } }).map((warning) => warning.text), [
        'HOST-NO-OPEN term: open.terminalHost names it, but the version pinned does not serve open, so no session opens in it: the owner pins a version that does (teamrig owner pin term), or changes open.terminalHost',
      ]);
    }
  });

  it('only notes a pin made before teamrig kept what a host serves', () => {
    assert.deepEqual(openHostWarnings('term', { term: PIN }).map((warning) => warning.text), [
      'HOST-SERVES-UNKNOWN term: open.terminalHost names it, and its pin is older than the list of requests a pin keeps, so whether it serves open is not known here; nothing is wrong with the pin: teamrig owner pin term, the owner\'s to run, records the list',
    ]);
  });
});
