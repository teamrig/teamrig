import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { LaunchRestriction, LaunchSandbox } from '../config/types.ts';
import type { SandboxKind, SessionRestriction } from '../ports/host/index.ts';
import { looserThan as looserUnder, pinnedRestrictionOf as pinnedUnder, type ApprovalOrder } from './restriction-order.ts';

/** A host's approval order as its launcher declares it: four words, the middle two of one tier. */
const ORDER: ApprovalOrder = [['untrusted'], ['on-request', 'on-failure'], ['never']];

function looserThan(target: LaunchRestriction, caller: SessionRestriction): string | undefined {
  return looserUnder(target, caller, ORDER);
}

function pinnedRestrictionOf(caller: SessionRestriction): ReturnType<typeof pinnedUnder> {
  return pinnedUnder(caller, ORDER);
}

function caller(sandbox: SandboxKind, approval: string, network: boolean | undefined): SessionRestriction {
  return { sandbox, approval, network, profile: undefined };
}

function target(sandbox: LaunchSandbox | undefined, approval: string | undefined): LaunchRestriction {
  return { ...(sandbox === undefined ? {} : { sandbox }), ...(approval === undefined ? {} : { approval }) };
}

const TARGET_SANDBOXES = [undefined, 'read-only', 'workspace-write', 'none'] as const;
const CALLER_SANDBOXES = ['read-only', 'workspace-write', 'none', 'external'] as const;
const APPROVALS = ['untrusted', 'on-request', 'on-failure', 'never'] as const;

describe('looserThan', () => {
  // Every target sandbox against every caller sandbox, approvals equal and network on: true = refused.
  const sandboxRefused: Readonly<Record<string, readonly boolean[]>> = {
    'read-only': [true, false, true, true],
    'workspace-write': [true, false, false, true],
    none: [true, false, false, false],
    external: [true, true, true, true],
  };
  for (const callerSandbox of CALLER_SANDBOXES) {
    TARGET_SANDBOXES.forEach((targetSandbox, index) => {
      const refused = sandboxRefused[callerSandbox]?.[index];
      it(`sandbox ${targetSandbox ?? 'unset'} under a ${callerSandbox} caller is ${refused === true ? 'refused' : 'allowed'}`, () => {
        const reason = looserThan(target(targetSandbox, 'never'), caller(callerSandbox, 'never', true));
        assert.equal(reason !== undefined, refused);
      });
    });
  }

  // Every target approval against every caller approval, sandboxes equal: true = refused.
  const approvalRefused: Readonly<Record<string, readonly boolean[]>> = {
    untrusted: [false, true, true, true],
    'on-request': [false, false, true, true],
    'on-failure': [false, true, false, true],
    never: [false, false, false, false],
  };
  for (const callerApproval of APPROVALS) {
    APPROVALS.forEach((targetApproval, index) => {
      const refused = approvalRefused[callerApproval]?.[index];
      it(`approval ${targetApproval} under a ${callerApproval} caller is ${refused === true ? 'refused' : 'allowed'}`, () => {
        const reason = looserThan(target('read-only', targetApproval), caller('read-only', callerApproval, true));
        assert.equal(reason !== undefined, refused);
      });
    });
  }

  it('refuses an approval left to the host, naming the unpinned part', () => {
    assert.match(looserThan(target('read-only', undefined), caller('read-only', 'never', true)) ?? '', /approval is left to the AI CLI's own config/);
  });

  it('refuses an approval word off the table, on either side', () => {
    assert.match(looserThan(target('read-only', 'granular'), caller('read-only', 'never', true)) ?? '', /approval granular is not one teamrig can rank/);
    assert.match(looserThan(target('read-only', 'never'), caller('read-only', 'granular', true)) ?? '', /caller's approval granular/);
  });

  it('never reads the prototype for a word such as constructor', () => {
    assert.match(looserThan(target('read-only', 'constructor'), caller('read-only', 'never', true)) ?? '', /not one teamrig can rank/);
  });

  it('names the pair of equal rank it cannot order', () => {
    assert.match(looserThan(target('read-only', 'on-failure'), caller('read-only', 'on-request', true)) ?? '', /cannot be ranked against each other/);
  });

  it('refuses a writing target whose network is unpinned or on under a caller whose network is off or unsaid', () => {
    for (const network of [false, undefined]) {
      assert.match(looserThan(target('workspace-write', 'never'), caller('workspace-write', 'never', network)) ?? '', /network is left to the AI CLI's own config/);
      assert.match(looserThan({ ...target('workspace-write', 'never'), network: true }, caller('workspace-write', 'never', network)) ?? '', /its network on is looser than the caller's off/);
      assert.match(looserThan(target('workspace-write', 'never'), caller('read-only', 'never', network)) ?? '', /sandbox workspace-write is looser/);
    }
  });

  it('allows a writing target whose pinned network is off under a caller whose network is off', () => {
    assert.equal(looserThan({ ...target('workspace-write', 'never'), network: false }, caller('workspace-write', 'never', false)), undefined);
  });

  it('reads the network a sandbox fixes over the key: read-only reaches none, none reaches it', () => {
    assert.equal(looserThan({ ...target('read-only', 'never'), network: true }, caller('workspace-write', 'never', false)), undefined);
    assert.equal(looserThan({ ...target('workspace-write', 'never'), network: true }, caller('workspace-write', 'never', true)), undefined);
  });

  it('counts a caller with no sandbox as reaching the network, whatever the host says', () => {
    for (const network of [false, undefined]) {
      for (const sandbox of ['workspace-write', 'none'] as const) {
        assert.equal(looserThan(target(sandbox, 'never'), caller('none', 'never', network)), undefined);
      }
    }
  });

  it('allows a read-only target under a caller whose network is off', () => {
    assert.equal(looserThan(target('read-only', 'untrusted'), caller('workspace-write', 'on-request', false)), undefined);
  });

  it('names the sandbox first when more than one part is looser', () => {
    assert.match(looserThan(target('none', 'never'), caller('read-only', 'untrusted', false)) ?? '', /sandbox none is looser than the caller's read-only/);
  });
});

describe("the approval order is the host's", () => {
  // Another host's words, as its launcher would declare them: none of them in the order above.
  const other: ApprovalOrder = [['plan'], ['accept-edits'], ['auto']];

  it("ranks another host's words by that host's order", () => {
    assert.equal(looserUnder(target('read-only', 'plan'), caller('read-only', 'accept-edits', true), other), undefined);
    assert.equal(looserUnder(target('read-only', 'accept-edits'), caller('read-only', 'accept-edits', true), other), undefined);
    assert.match(looserUnder(target('read-only', 'auto'), caller('read-only', 'accept-edits', true), other) ?? '', /its approval auto is looser than the caller's accept-edits/);
    assert.deepEqual(pinnedUnder(caller('read-only', 'plan', true), other), { ok: true, restriction: { sandbox: 'read-only', approval: 'plan' } });
  });

  it("ranks no word of one host by another's order", () => {
    assert.match(looserUnder(target('read-only', 'never'), caller('read-only', 'never', true), other) ?? '', /caller's approval never is not one teamrig can rank/);
    assert.match(looserUnder(target('read-only', 'never'), caller('read-only', 'plan', true), other) ?? '', /its approval never is not one teamrig can rank/);
  });

  it('refuses every approval under a host that declares no order', () => {
    for (const approval of APPROVALS) {
      assert.match(looserUnder(target('read-only', approval), caller('read-only', approval, true), []) ?? '', /caller's approval .* is not one teamrig can rank/);
      assert.deepEqual(pinnedUnder(caller('read-only', approval, true), []), { ok: false, problem: `the caller's approval ${approval} is not one teamrig can rank` });
    }
  });
});

describe('pinnedRestrictionOf', () => {
  it("pins every ranked caller's own sandbox, approval and network, which the order then holds no looser", () => {
    for (const sandbox of ['read-only', 'workspace-write', 'none'] as const) {
      for (const approval of APPROVALS) {
        for (const network of [true, false, undefined]) {
          const pinned = pinnedRestrictionOf(caller(sandbox, approval, network));
          // Only workspace-write reads the network; one the host does not say of is pinned off.
          const pinnedNetwork = sandbox === 'workspace-write' ? { network: network === true } : {};
          assert.deepEqual(pinned, { ok: true, restriction: { sandbox, approval, ...pinnedNetwork } });
          assert.ok(pinned.ok);
          assert.equal(looserThan(pinned.restriction, caller(sandbox, approval, network)), undefined);
        }
      }
    }
  });

  it('refuses a caller in a sandbox outside the AI CLI', () => {
    assert.deepEqual(pinnedRestrictionOf(caller('external', 'never', true)), {
      ok: false,
      problem: 'the caller runs in a sandbox outside the AI CLI, which teamrig cannot rank or pass on',
    });
  });

  it('refuses an approval word off the table, and never reads the prototype', () => {
    for (const approval of ['granular', 'constructor']) {
      assert.deepEqual(pinnedRestrictionOf(caller('workspace-write', approval, true)), { ok: false, problem: `the caller's approval ${approval} is not one teamrig can rank` });
    }
  });
});
