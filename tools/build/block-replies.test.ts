import { afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { loadShippedHosts, type ShippedHosts } from '../../src/composition/host-ports.ts';
import { BLOCK_REASON_MARK, blockReply, parseBlockReplies } from '../../src/kit/launcher.ts';
import { portIfSupported, unsupported, type HookBridge } from '../../src/ports/host/index.ts';
import { hostDeps } from '../../src/testing/adapter-deps.ts';
import { TempRepo } from '../lib/temp-repo.ts';
import { EMPTY_REPLIES_LINE, fillLauncher, hostBlockReplies, refuseProgram } from './block-replies.ts';
import { DIST_DIR } from './dist-dir.ts';

const CLI = fileURLToPath(new URL('./block-replies-cli.ts', import.meta.url));
const LAUNCHER = `${DIST_DIR}/kit/launcher.js`;
const shipped = await loadShippedHosts(hostDeps().run);

/** A bridge that blocks `Before` by the text `reply` gives. */
function bridge(reply: string, blocksByReply: HookBridge['blocksByReply'] = { Before: 'tool-start' }): HookBridge {
  return { parse: () => undefined, reply: () => reply, titleSwitch: undefined, blocksByReply };
}

/** One shipped host, `first`, whose hooks port is `hooks`; its other ports are a real host's. */
function hostWith(hooks: ReturnType<ShippedHosts[string]['ports']>['hooks']): ShippedHosts {
  const [real] = Object.values(shipped);
  assert.ok(real !== undefined);
  return { first: { ...real, ports: (seen) => ({ ...real.ports(seen), hooks }) } };
}

/** The kit launcher as the build's compiler options compile it. */
function compiledLauncher(): string {
  const source = readFileSync(new URL('../../src/kit/launcher.ts', import.meta.url), 'utf8');
  const compilerOptions = { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.NodeNext, newLine: ts.NewLineKind.LineFeed };
  return ts.transpileModule(source, { compilerOptions, fileName: 'launcher.mts' }).outputText;
}

describe('the block replies of the shipped hosts', () => {
  it('hold one for each event a host declares, the mark where the reason goes, and no host that declares none', () => {
    const replies = hostBlockReplies(shipped);
    for (const [id, { ports }] of Object.entries(shipped)) {
      const declared = Object.keys(portIfSupported(ports(hostDeps()).hooks)?.blocksByReply ?? {});
      assert.deepEqual(Object.keys(replies[id] ?? {}), declared, id);
    }
    assert.ok(Object.keys(replies).length > 0, 'at least one shipped host declares some');
  });

  it('leave out a host with no hooks port', () => {
    assert.deepEqual(hostBlockReplies(hostWith(unsupported('no hooks'))), {});
  });

  it('are refused when one is no JSON object holding the mark', () => {
    for (const reply of ['', BLOCK_REASON_MARK, `["${BLOCK_REASON_MARK}"]`, '{"reason":"something else"}']) {
      assert.throws(() => hostBlockReplies(hostWith(bridge(reply))), /first: its reply to a blocked Before/, reply);
    }
  });
});

describe('the filled launcher', () => {
  it('holds each reply as the launcher reads it back, quotes and dollar signs kept', () => {
    const reply = `{"say":"it's $& \\"no\\": ${BLOCK_REASON_MARK}"}`;
    const filled = fillLauncher(`a\n${EMPTY_REPLIES_LINE}\nb\n`, { first: { Before: reply } });
    const literal = /^a\nconst BLOCK_REPLIES_JSON = (".*");\nb\n$/.exec(filled)?.[1];
    assert.ok(literal !== undefined, filled);
    const text: unknown = JSON.parse(literal);
    assert.ok(typeof text === 'string');
    assert.equal(parseBlockReplies(text).get('first')?.get('Before'), reply);
  });

  it('is refused when the empty table is not there exactly once', () => {
    for (const script of ['', `${EMPTY_REPLIES_LINE}\n${EMPTY_REPLIES_LINE}\n`]) {
      assert.throws(() => fillLauncher(script, {}), /not once/);
    }
  });
});

describe('the build step', () => {
  let repo: TempRepo;
  beforeEach(() => {
    repo = new TempRepo('block-replies');
  });
  afterEach(() => repo.remove());

  it("fills the compiled launcher with every shipped host's replies", () => {
    repo.write(LAUNCHER, compiledLauncher());
    const result = repo.run(CLI);
    assert.equal(result.status, 0, result.stderr);
    const literal = /^const BLOCK_REPLIES_JSON = (".*");$/m.exec(readFileSync(join(repo.dir, LAUNCHER), 'utf8'))?.[1];
    assert.ok(literal !== undefined, 'the table is filled');
    const text: unknown = JSON.parse(literal);
    assert.ok(typeof text === 'string');
    const read = parseBlockReplies(text);
    for (const [id, events] of Object.entries(hostBlockReplies(shipped))) {
      for (const event of Object.keys(events)) {
        const reply = blockReply(read, ['--host', id], event, 'say "why"');
        assert.ok(reply !== undefined && JSON.stringify(JSON.parse(reply)).includes('say \\"why\\"'), `${id} ${event}: ${reply}`);
      }
    }
  });

  it('refuses to run a program, naming it', async () => {
    await assert.rejects(refuseProgram({ program: 'some-cli', args: [] }), { message: 'the build runs no program: some-cli' });
  });

  it('fails when the compiled launcher has no table to fill, so a build never ships one that is empty unseen', () => {
    repo.write(LAUNCHER, 'export {};\n');
    const result = repo.run(CLI);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not once/);
  });
});
