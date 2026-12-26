import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadShippedHosts, type HostSource, type ShippedHost, type ShippedHosts } from '../composition/host-ports.ts';
import { hostDeps } from '../testing/adapter-deps.ts';
import { bareHost } from '../testing/bare-host.ts';
import { HOOKS_ONLY_HOST, hostNaming, NO_SESSION_HOST, SHIPPED_HOST, shippedHost } from '../testing/host.ts';
import { quietWorld } from '../testing/quiet-world.ts';
import { marksSet, NO_MARK_NAMED, refuseUnlessPerson, runBy, untoldRefusal, type RunBy } from './agent-run.ts';
import { RefusedError } from './runtime.ts';

const bare: HostSource = () => bareHost();
/** A host of its own, telling an agent's run by a variable no shipped host names. */
const OTHER_HOST = hostNaming({ marks: ['OTHER_AGENT', 'OTHER_TOOL'], identity: ['OTHER_SESSION'] });
/** A host whose launcher names no mark, which no adapter that loaded does. */
const MARKLESS_HOST = hostNaming({ marks: [], identity: [] });
const NO_SESSION = 'no session of the host is told';

function by(host: HostSource, env: Readonly<Record<string, string | undefined>>, shippedHosts: ShippedHosts = quietWorld().shippedHosts): RunBy {
  return runBy({ host, shippedHosts, env, platform: 'linux' });
}

describe('runBy', () => {
  it("takes a run with the shipped host's mark set as an agent's, and names the mark", () => {
    assert.deepEqual(by(SHIPPED_HOST, { CLAUDECODE: '1' }), { kind: 'agent', mark: 'CLAUDECODE' });
    assert.deepEqual(by(SHIPPED_HOST, { CLAUDECODE: ' ' }), { kind: 'agent', mark: 'CLAUDECODE' });
  });

  it("takes a run with no mark set, or an empty one, as the person's own where the running host names a mark", () => {
    assert.deepEqual(by(SHIPPED_HOST, {}), { kind: 'person' });
    assert.deepEqual(by(SHIPPED_HOST, { CLAUDECODE: '' }), { kind: 'person' });
    assert.deepEqual(by(SHIPPED_HOST, { CLAUDE_CODE_SESSION_ID: 's-1', CLAUDE_PROJECT_DIR: '/work' }), { kind: 'person' });
    assert.deepEqual(by(OTHER_HOST, {}), { kind: 'person' });
  });

  it("counts every shipped host's marks whatever host the run works in, the running host adding its own", () => {
    for (const host of [OTHER_HOST, MARKLESS_HOST, NO_SESSION_HOST, HOOKS_ONLY_HOST, bare]) {
      assert.deepEqual(by(host, { CLAUDECODE: '1' }), { kind: 'agent', mark: 'CLAUDECODE' });
    }
    assert.deepEqual(by(OTHER_HOST, { OTHER_AGENT: 'yes' }), { kind: 'agent', mark: 'OTHER_AGENT' });
    assert.deepEqual(by(OTHER_HOST, { OTHER_TOOL: '1' }), { kind: 'agent', mark: 'OTHER_TOOL' });
    assert.deepEqual(by(SHIPPED_HOST, { OTHER_AGENT: '1' }, { 'claude-code': shippedHost(SHIPPED_HOST), other: shippedHost(OTHER_HOST) }), { kind: 'agent', mark: 'OTHER_AGENT' });
  });

  it("counts the marks a shipped host declares while its session launcher is not built yet, so its agent never reads as the person (T5188)", () => {
    const unbuilt: ShippedHost = { name: 'Some CLI', ports: bare, sessionVariables: { marks: ['UNBUILT_AGENT'], identity: [] }, repoGlobs: [] };
    for (const host of [SHIPPED_HOST, bare]) {
      assert.deepEqual(by(host, { UNBUILT_AGENT: '1' }, { 'claude-code': shippedHost(SHIPPED_HOST), unbuilt }), { kind: 'agent', mark: 'UNBUILT_AGENT' });
    }
  });

  it("takes the person's typed /teamrig in Claude Code's mod as theirs, with the AI_AGENT Claude Code exports there, among the real shipped hosts (T7300)", async () => {
    const shipped = await loadShippedHosts(hostDeps().run);
    const claudeCode = shipped['claude-code'];
    assert.ok(claudeCode !== undefined);
    assert.deepEqual(by(claudeCode.ports, { AI_AGENT: 'claude-code_2-1-346_agent', CLAUDE_CODE_ENTRYPOINT: 'cli' }, shipped), { kind: 'person' });
    assert.deepEqual(by(claudeCode.ports, { AI_AGENT: 'claude-code_2-1-346_agent', CLAUDECODE: '1' }, shipped), { kind: 'agent', mark: 'CLAUDECODE' });
    // OpenCode's shell as the live 2.5.1 run saw it: its own mark says so, not the shared AI_AGENT.
    assert.deepEqual(by(claudeCode.ports, { OPENCODE: '1', AI_AGENT: 'opencode', AGENT: '1' }, shipped), { kind: 'agent', mark: 'OPENCODE' });
    for (const [id, host] of Object.entries(shipped)) {
      for (const shared of ['AI_AGENT', 'AGENT']) {
        assert.ok(!host.sessionVariables.marks.includes(shared), `${id} marks an agent's run by ${shared}, which several vendors set`);
      }
    }
  });

  it('takes no variable but a mark as one: an identity variable set alone is no mark', () => {
    assert.deepEqual(by(OTHER_HOST, { OTHER_SESSION: 's-1' }), { kind: 'person' });
    assert.deepEqual(by(SHIPPED_HOST, { OTHER_AGENT: '1' }), { kind: 'person' });
  });

  it("leaves a run untold, with the host's reason, where the running host tells nothing of its sessions and no mark is set", () => {
    for (const host of [NO_SESSION_HOST, HOOKS_ONLY_HOST, bare]) {
      assert.deepEqual(by(host, {}), { kind: 'untold', notice: NO_SESSION });
    }
    assert.deepEqual(by(bare, {}, {}), { kind: 'untold', notice: NO_SESSION });
  });

  it('leaves a run untold where the launcher of the running host names no mark', () => {
    assert.deepEqual(by(MARKLESS_HOST, {}), { kind: 'untold', notice: NO_MARK_NAMED });
    assert.deepEqual(by(MARKLESS_HOST, { CLAUDECODE: '' }), { kind: 'untold', notice: NO_MARK_NAMED });
  });
});

describe('marksSet', () => {
  it("gives each mark set with its value, of the shipped hosts and the running one, and neither an empty one nor another variable", () => {
    const { shippedHosts } = quietWorld();
    const env = { CLAUDECODE: '1', OTHER_AGENT: 'a-1', OTHER_TOOL: '', OTHER_SESSION: 's-1', PATH: '/bin' };
    assert.deepEqual(marksSet({ host: OTHER_HOST, shippedHosts, env, platform: 'linux' }), { CLAUDECODE: '1', OTHER_AGENT: 'a-1' });
    assert.deepEqual(marksSet({ host: SHIPPED_HOST, shippedHosts, env: { PATH: '/bin' }, platform: 'linux' }), {});
  });
});

describe('refuseUnlessPerson', () => {
  const { shippedHosts } = quietWorld();
  const refusal = (mark: string): string => `not where ${mark} is set`;
  const refused = (host: HostSource, env: Readonly<Record<string, string | undefined>>): string | undefined => {
    try {
      refuseUnlessPerson({ host, shippedHosts, env, platform: 'linux' }, 'the act', refusal);
      return undefined;
    } catch (error) {
      assert.ok(error instanceof RefusedError);
      return error.message;
    }
  };

  it("lets the person's own run through", () => {
    assert.equal(refused(SHIPPED_HOST, {}), undefined);
    assert.equal(refused(OTHER_HOST, {}), undefined);
  });

  it("refuses an agent's run in the caller's words, with the mark that is set", () => {
    assert.equal(refused(SHIPPED_HOST, { CLAUDECODE: '1' }), 'not where CLAUDECODE is set');
    assert.equal(refused(OTHER_HOST, { OTHER_AGENT: '1' }), 'not where OTHER_AGENT is set');
    assert.equal(refused(bare, { CLAUDECODE: '1' }), 'not where CLAUDECODE is set');
  });

  it("refuses an untold run with the host's reason and what its adapter must declare", () => {
    assert.equal(refused(NO_SESSION_HOST, {}), untoldRefusal('the act', NO_SESSION));
    assert.equal(refused(MARKLESS_HOST, {}), untoldRefusal('the act', NO_MARK_NAMED));
    assert.equal(
      untoldRefusal('the act', NO_SESSION),
      "the act is for the person alone, so it is refused on a host where an agent's run cannot be told from theirs (no session of the host is told); " +
        "the host's adapter must name a mark of an agent's run in its declaration's sessionVariables.marks and fill its session launcher port",
    );
  });
});
