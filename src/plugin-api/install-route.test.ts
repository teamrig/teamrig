import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { yesPlugin } from '../conformance/index.ts';
import { unsupported, type HostPorts, type HostUserHooks } from '../ports/host/index.ts';
import { installRouteProblems } from './install-route.ts';

type InstallPorts = Pick<HostPorts, 'plugin' | 'userHooks'>;

const NO_ROUTE: InstallPorts = { plugin: unsupported('no plugin store'), userHooks: unsupported('no hooks file') };

/** A hooks file port that is built; its calls are never made by the check. */
const USER_HOOKS: HostUserHooks = {
  host: 'fake-host',
  file: (userHome) => `${userHome}/.fake/hooks.json`,
  merge: () => ({ ok: false, problem: 'not called by the install route check' }),
  afterWrite: [],
  configLines: [],
};

describe('installRouteProblems', () => {
  it('names both reasons when the host builds neither a plugin port nor a userHooks port', () => {
    assert.deepEqual(installRouteProblems(NO_ROUTE), [
      'it builds no install route: neither its plugin port (no plugin store) nor its userHooks port (no hooks file), so no user of this host can install teamrig',
    ]);
  });

  it('takes a built plugin port alone as a route', () => {
    assert.deepEqual(installRouteProblems({ ...NO_ROUTE, plugin: yesPlugin().port }), []);
  });

  it('takes a built userHooks port alone as a route', () => {
    assert.deepEqual(installRouteProblems({ ...NO_ROUTE, userHooks: USER_HOOKS }), []);
  });

  it('takes both built as a route', () => {
    assert.deepEqual(installRouteProblems({ plugin: yesPlugin().port, userHooks: USER_HOOKS }), []);
  });
});
