import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { HOOK_EVENTS, HOST_PORT_NAMES, SHELL_DIALECTS, TOOL_KINDS, isHookEventName, isToolKind, isUnsupported, refusalOf, unsupported, type HostPorts } from './index.ts';

describe('the host ports', () => {
  it('name the moments a host may call at, each once', () => {
    assert.equal(HOOK_EVENTS.length, 15);
    assert.equal(new Set<string>(HOOK_EVENTS).size, HOOK_EVENTS.length);
    assert.equal(isHookEventName('tool-start'), true);
    assert.equal(isHookEventName('other'), false);
    assert.equal(isHookEventName(undefined), false);
  });

  it('name the kinds of tool call, with one for every tool the core has no rule for', () => {
    assert.equal(new Set<string>(TOOL_KINDS).size, TOOL_KINDS.length);
    assert.equal(isToolKind('other'), true);
    assert.equal(isToolKind('task-input'), true);
    assert.equal(isToolKind('Bash'), false);
    assert.deepEqual(SHELL_DIALECTS, ['bash', 'powershell']);
  });

  it('list every port an adapter must name', () => {
    assert.deepEqual(HOST_PORT_NAMES, ['hooks', 'toolCall', 'transcripts', 'transcriptFiles', 'usage', 'statusLine', 'paths', 'secrets', 'permissions', 'plugin', 'launcher', 'models', 'steps', 'userHooks', 'pluginSkills', 'moveFiles', 'account']);
  });
});

describe('the refusal in a hook verdict (T6012)', () => {
  it('is the deny or the block itself', () => {
    const deny = { kind: 'deny', reason: 'no' } as const;
    const block = { kind: 'block', reason: 'wait', hidePrompt: true } as const;
    assert.equal(refusalOf(deny), deny);
    assert.equal(refusalOf(block), block);
  });

  it('is none for an allow, a rewrite and no verdict', () => {
    assert.equal(refusalOf({ kind: 'allow', reason: 'fine' }), undefined);
    assert.equal(refusalOf({ kind: 'rewrite', input: { command: 'ls' } }), undefined);
    assert.equal(refusalOf(undefined), undefined);
  });
});

describe('an unsupported port', () => {
  it('carries its reason, and is told from a port that is filled', () => {
    const missing = unsupported('this host calls no hook');
    assert.deepEqual(missing, { kind: 'unsupported', notice: 'this host calls no hook' });
    const ports: HostPorts = {
      hooks: missing,
      toolCall: { normalize: (name, input) => ({ kind: 'other', name, input }) },
      transcripts: missing,
      transcriptFiles: missing,
      usage: missing,
      statusLine: missing,
      paths: missing,
      secrets: missing,
      permissions: missing,
      plugin: missing,
      launcher: missing,
      models: missing,
      steps: missing,
      userHooks: missing,
      pluginSkills: missing,
      moveFiles: missing,
      account: missing,
    };
    assert.equal(isUnsupported(ports.hooks), true);
    assert.equal(isUnsupported(ports.toolCall), false);
  });

  it('is not a port that merely has a kind', () => {
    assert.equal(isUnsupported({ kind: 'unsupported' }), false);
    assert.equal(isUnsupported({ kind: 'other', notice: 'x' }), false);
  });
});
