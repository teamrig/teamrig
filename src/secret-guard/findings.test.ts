import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reachedOf, type SecretFinding } from './findings.ts';

describe('reachedOf (T7454)', () => {
  it('names the word or path each refusal hinges on', () => {
    const cases: readonly (readonly [SecretFinding, string])[] = [
      [{ kind: 'credential', via: 'gh auth token' }, 'gh auth token'],
      [{ kind: 'store-write', via: 'cmdkey /add' }, 'cmdkey /add'],
      [{ kind: 'file', path: '.env' }, '.env'],
      [{ kind: 'glob', glob: 'config/**' }, 'config/**'],
      [{ kind: 'variable', name: 'NPM_TOKEN' }, '$NPM_TOKEN'],
      [{ kind: 'command', program: 'kubectl' }, 'kubectl'],
    ];
    for (const [finding, word] of cases) {
      assert.equal(reachedOf(finding), word, finding.kind);
    }
  });

  it('names nothing for a shape found in the text, the whole environment or a Kubernetes secret', () => {
    const silent: readonly SecretFinding[] = [
      { kind: 'literal', id: 'github-token', description: 'GitHub token' },
      { kind: 'written', id: 'github-token', description: 'GitHub token' },
      { kind: 'environment' },
      { kind: 'kube-secret' },
    ];
    for (const finding of silent) {
      assert.equal(reachedOf(finding), undefined, finding.kind);
    }
  });
});
