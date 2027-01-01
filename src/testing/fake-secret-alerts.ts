import type { HostSecretAlerts, OpenSecretAlert, SecretAlerts } from '../issues/secret-alerts.ts';

/**
 * Secret-scanning alerts in memory (T7083): a read gives the open alerts a test gave the repository, lowest number
 * first, unless a test made the repository blind or the read fail. Repositories are matched case aside, as GitHub's are.
 */
export class FakeSecretAlerts implements SecretAlerts {
  readonly reads: string[] = [];
  private readonly held = new Map<string, OpenSecretAlert[]>();
  private answer: { readonly kind: 'blind' | 'failed'; readonly reason: string } | undefined;

  openSecretAlerts(repo: string): Promise<HostSecretAlerts> {
    this.reads.push(repo);
    if (this.answer !== undefined) {
      return Promise.resolve(this.answer);
    }
    const alerts = [...(this.held.get(repo.toLowerCase()) ?? [])].sort((a, b) => a.number - b.number);
    return Promise.resolve({ kind: 'read', alerts });
  }

  /** From now on, `repo` holds the open alerts `numbers`, each with its page. */
  holds(repo: string, numbers: readonly number[]): this {
    const key = repo.toLowerCase();
    const alerts = numbers.map((number) => ({ number, url: `https://github.com/${repo}/security/secret-scanning/${String(number)}` }));
    this.held.set(key, [...(this.held.get(key) ?? []), ...alerts]);
    return this;
  }

  /** From now on, every read comes back blind for `reason`. */
  blind(reason: string): this {
    this.answer = { kind: 'blind', reason };
    return this;
  }

  /** From now on, every read fails for `reason`. */
  failsRead(reason: string): this {
    this.answer = { kind: 'failed', reason };
    return this;
  }
}
