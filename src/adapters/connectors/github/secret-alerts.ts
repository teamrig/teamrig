import { isRecord, plainLine, exitText, type CredentialStore, type Env, type HostSecretAlerts, type OpenSecretAlert, type ProgramRunner, type SecretAlerts, type SecretScanner } from '../../../plugin-api/index.ts';
import { ghRunnerOver, SECRET_ALERT_PAGE, secretAlertListArgs, type GhRunner } from './gh.ts';
import { ghFailureKind, unreachableText } from './issues.ts';
import { runWithToken } from './token-run.ts';
import { RepoTokens } from './tokens.ts';

/** GitHub's secret-scanning alerts over the program runner, each repository reached with its owner's saved token. */
export function githubSecretAlertsOf(run: ProgramRunner, credentials: CredentialStore, env: Env, scanner: SecretScanner): SecretAlerts {
  return new GitHubSecretAlerts(ghRunnerOver(run), new RepoTokens(credentials, env), scanner);
}

/**
 * A repository's open secret-scanning alerts on GitHub (T7083), one allowlisted page (gh.ts isSecretAlertList) read
 * with the owner's saved token. GitHub refuses the list outright, unlike private advisories: a token without Secret
 * scanning alerts read gets 403, and a repository with scanning off gets 404, so both come back blind with the fix.
 * Only each alert's number and page are kept: GitHub's answer holds the secret itself, which nothing here passes on.
 */
export class GitHubSecretAlerts implements SecretAlerts {
  private readonly gh: GhRunner;
  private readonly tokens: RepoTokens;
  private readonly scanner: SecretScanner;

  constructor(gh: GhRunner, tokens: RepoTokens, scanner: SecretScanner) {
    this.gh = gh;
    this.tokens = tokens;
    this.scanner = scanner;
  }

  async openSecretAlerts(repo: string): Promise<HostSecretAlerts> {
    const shown = `the open secret-scanning alerts of ${repo}`;
    const run = await runWithToken(this.gh, this.tokens, repo, { args: secretAlertListArgs(repo) }, `read ${shown}`);
    if (run.kind === 'failed') {
      return run;
    }
    if (run.kind === 'exited') {
      const token = `the token saved as ${run.access.credential}`;
      switch (ghFailureKind(run.code, run.stderr)) {
        case 'unreachable':
          return { kind: 'failed', reason: unreachableText(token) };
        case 'no-login':
          return { kind: 'failed', reason: `GitHub refused ${token} (expired or revoked?): create a new one and save it again with: ${run.access.save}` };
        case 'no-permission':
          return { kind: 'blind', reason: `${token} may not read ${shown}: on GitHub, edit that token and set Secret scanning alerts to Read; its text stays the same, so nothing needs saving again` };
        case 'not-visible':
          return { kind: 'blind', reason: `${shown} are not there for ${token}: secret scanning is off for ${repo}, or the token does not reach it with Secret scanning alerts read` };
        case undefined:
          return { kind: 'failed', reason: this.scanner.redact(plainLine(`gh api to read ${shown} ${exitText(run.code, run.stderr)}`)) };
      }
    }
    const alerts = alertsIn(run.stdout);
    if (alerts === undefined) {
      return { kind: 'failed', reason: `gh printed no list of alerts for ${shown}` };
    }
    if (alerts.length >= SECRET_ALERT_PAGE) {
      return { kind: 'failed', reason: `${repo} has ${String(SECRET_ALERT_PAGE)} or more open secret-scanning alerts, more than one read takes: resolve some on GitHub first` };
    }
    return { kind: 'read', alerts };
  }
}

/** The alerts in a page GitHub printed, lowest number first, each its number and page alone; undefined when the page is not a list of alerts. */
export function alertsIn(stdout: string): OpenSecretAlert[] | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) {
    return undefined;
  }
  const alerts: OpenSecretAlert[] = [];
  for (const item of parsed) {
    if (!isRecord(item) || !Number.isSafeInteger(item['number']) || typeof item['number'] !== 'number' || item['number'] < 1 || typeof item['html_url'] !== 'string' || !item['html_url'].startsWith('https://')) {
      return undefined;
    }
    alerts.push({ number: item['number'], url: item['html_url'] });
  }
  return alerts.sort((a, b) => a.number - b.number);
}
