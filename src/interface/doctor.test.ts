import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { SecretScanner } from '../core/secrets.ts';
import { DOCTOR_VALID_MS, doctorBody, homeShown, type CheckInput, type DoctorInput } from './doctor.ts';
import { cutText } from './text.ts';

/** A text one of teamrig's own secret shapes matches, built from parts so this file holds none. */
const SECRET = ['pass', 'word', '=', 'hunter2'].join('');
const SHAPE = new SecretScanner().find(SECRET)?.description ?? '';
const NOW = Date.UTC(2026, 11, 9, 0, 0, 0);

const GIT: CheckInput = { id: 'git', title: 'git', state: { kind: 'ok', detail: 'git 2.47.0' } };
const PATH: CheckInput = { id: 'cli-path', title: 'teamrig on PATH', state: { kind: 'missing', detail: 'not on PATH', fix: 'teamrig path add' } };
const HOOKS: CheckInput = { id: 'hooks', title: 'hooks', state: { kind: 'unknown', why: 'the probe ran past 5000 ms' } };

function inputOf(overrides: Partial<DoctorInput>): DoctorInput {
  return { team: 'core', now: NOW, install: [], setup: [], findings: [], userHome: '/srv/ada', shapes: new SecretScanner(), ...overrides };
}

describe('doctorBody', () => {
  it('serves the checks and findings in the order given, with when they ran and when to ask again', () => {
    const findings = [
      { kind: 'inbox-unread', detail: 'alpha has 3 unread line(s)' },
      { kind: 'context-size', detail: 'CLAUDE.md is past its budget' },
    ];
    const body = doctorBody(inputOf({ install: [GIT, PATH, HOOKS], setup: [PATH], findings }));
    assert.deepEqual(body, {
      team: 'core',
      at: new Date(NOW).toISOString(),
      validUntil: new Date(NOW + DOCTOR_VALID_MS).toISOString(),
      install: [GIT, PATH, HOOKS],
      setup: [PATH],
      findings,
      cuts: [],
    });
  });

  it('serves a run with no team: team null, no setup and no findings', () => {
    const body = doctorBody(inputOf({ team: null, install: [GIT] }));
    assert.equal(body.team, null);
    assert.deepEqual([body.install, body.setup, body.findings], [[GIT], [], []]);
  });

  it('cuts a text holding a secret by itself, naming a check by id and a finding by kind and place', () => {
    const leaky: CheckInput = { id: 'cli-path', title: 'teamrig on PATH', state: { kind: 'missing', detail: 'not on PATH', fix: `run ${SECRET}` } };
    const findings = [
      { kind: 'inbox-unread', detail: 'alpha has 3 unread line(s)' },
      { kind: 'inbox-unread', detail: `beta wrote ${SECRET}` },
    ];
    const body = doctorBody(inputOf({ install: [leaky], findings }));
    assert.deepEqual(body.install[0]?.state, { kind: 'missing', detail: 'not on PATH', fix: cutText(SHAPE) });
    assert.equal(body.findings[1]?.detail, cutText(SHAPE));
    assert.deepEqual(body.cuts, [
      { id: 'cli-path', field: 'fix', shape: SHAPE },
      { id: 'inbox-unread#2', field: 'detail', shape: SHAPE },
    ]);
  });

  it('shows the user home as ~ in every text, check and finding alike', () => {
    const missing: CheckInput = { id: 'cli-path', title: 'teamrig on PATH', state: { kind: 'missing', detail: '/srv/ada/.teamrig/bin is not on PATH', fix: 'add /srv/ada/.teamrig/bin' } };
    const body = doctorBody(inputOf({ install: [missing], findings: [{ kind: 'context-size', detail: '/srv/ada/CLAUDE.md is long' }] }));
    assert.deepEqual(body.install[0]?.state, { kind: 'missing', detail: '~/.teamrig/bin is not on PATH', fix: 'add ~/.teamrig/bin' });
    assert.equal(body.findings[0]?.detail, '~/CLAUDE.md is long');
  });
});

describe('homeShown', () => {
  it('shows a Windows home as ~ in either slash and any case', () => {
    const shown = homeShown('C:\\Users\\you');
    assert.equal(shown('open C:\\Users\\you\\.teamrig\\x and c:/users/YOU/y'), 'open ~\\.teamrig\\x and ~/y');
  });

  it('leaves a longer folder beside the home as it is, and the home itself as ~', () => {
    const shown = homeShown('/srv/ada/');
    assert.equal(shown('/srv/adam/x, /srv/ada.old/y, /srv/ada'), '/srv/adam/x, /srv/ada.old/y, ~');
  });

  it('changes nothing for an empty home', () => {
    assert.equal(homeShown('')('/srv/ada/x'), '/srv/ada/x');
  });
});
