import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { referenceTerminal } from '../conformance/index.ts';
import type { PaneAnswer } from '../plugin-api/index.ts';
import { focusHosted, type HostedFocus } from './host-focus.ts';
import type { ReachedHost } from './host-open.ts';
import { NO_HOST_SESSION, type HostSession } from './host-panes.ts';

const PATH = '/opt/tiles/host';
const PANE = { host: 'tiles', path: PATH, pane: 'pane-7', at: 5 } as const;
const HELD: HostSession = { pane: PANE, attempt: undefined };

/** Focuses `held` through a host at `path` that gives `answer`, with every pane id that reached it; no path: not pinned. */
async function focused(answer: () => Promise<PaneAnswer>, held: HostSession = HELD, path: string | undefined = PATH): Promise<{ readonly outcome: HostedFocus; readonly sent: readonly string[] }> {
  const sent: string[] = [];
  const port = {
    ...referenceTerminal().port,
    focus: (pane: string) => {
      sent.push(pane);
      return answer();
    },
  };
  const host: ReachedHost = { path: path ?? PATH, port };
  const outcome = await focusHosted({ hostOf: async () => (path === undefined ? undefined : host), timeText: (at) => `+${at}` }, held);
  return { outcome, sent };
}

const done = async (): Promise<PaneAnswer> => ({ kind: 'done' });

describe('focusHosted', () => {
  it('asks the host that opened the pane for the id it gave', async () => {
    assert.deepEqual(await focused(done), { outcome: { kind: 'focused', label: 'pane pane-7 of the terminal host tiles' }, sent: ['pane-7'] });
  });

  it('says what each other answer means for the person', async () => {
    const label = 'pane pane-7 of the terminal host tiles';
    const rows: readonly (readonly [PaneAnswer, HostedFocus])[] = [
      [{ kind: 'selected' }, { kind: 'behind', label, by: 'the system' }],
      [{ kind: 'gone' }, { kind: 'elsewhere', reasons: [`${label} is no longer there`] }],
      [{ kind: 'unserved' }, { kind: 'none', reasons: ['the terminal host tiles brings no pane to the front; look there for pane pane-7'] }],
      [{ kind: 'failed', why: 'no display' }, { kind: 'none', reasons: [`${label}: no display`] }],
    ];
    for (const [answer, outcome] of rows) {
      assert.deepEqual((await focused(async () => answer)).outcome, outcome, answer.kind);
    }
  });

  it('takes a host that throws for a focus that failed', async () => {
    const { outcome } = await focused(() => Promise.reject(new Error('it could not be started')));
    assert.deepEqual(outcome, { kind: 'none', reasons: ['pane pane-7 of the terminal host tiles: it could not be started'] });
  });

  it('sends nothing to a host pinned at another path', async () => {
    const { outcome, sent } = await focused(done, HELD, '/opt/other/host');
    assert.deepEqual(sent, []);
    assert.match(outcome.kind === 'none' ? outcome.reasons.join() : outcome.kind, /^nothing was sent for pane pane-7 of the terminal host tiles: terminalHosts now pins tiles at another path/);
  });

  it('says that a host is no longer pinned', async () => {
    const outcome = await focusHosted({ hostOf: async () => undefined, timeText: String }, HELD);
    assert.deepEqual(outcome, { kind: 'none', reasons: ['nothing was sent for pane pane-7 of the terminal host tiles: terminalHosts no longer pins tiles'] });
  });

  it('sends nothing for a session whose last open got no answer, not even for the pane it had before', async () => {
    const { outcome, sent } = await focused(done, { pane: PANE, attempt: { id: 'a', host: 'tiles', path: PATH, at: 9 } });
    assert.deepEqual(sent, []);
    assert.deepEqual(outcome, { kind: 'none', reasons: ['which pane of the terminal host tiles it has is not known, as an open of it at +9 got no answer; look for it in tiles'] });
  });

  it('leaves a session with no pane in a host to its tab', async () => {
    assert.deepEqual((await focused(done, NO_HOST_SESSION)).outcome, { kind: 'elsewhere', reasons: [] });
  });
});
