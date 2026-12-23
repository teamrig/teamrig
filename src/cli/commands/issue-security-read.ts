import { advisoriesOf } from '../../composition/advisories.ts';
import { secretAlertsOf } from '../../composition/secret-alerts.ts';
import { securityReadPlanOf } from '../../composition/security-read.ts';
import type { KitConfig } from '../../config/types.ts';
import { SecretScanner } from '../../core/secrets.ts';
import { postLine } from '../../inbox/inbox.ts';
import type { Advisories } from '../../issues/advisories.ts';
import type { SecretAlerts } from '../../issues/secret-alerts.ts';
import {
  formatSecurityReadState,
  parseSecurityReadState,
  quietLine,
  reportsLine,
  reportsOutcome,
  reportsPageText,
  securityReadDue,
  sightProbe,
  type RepoRead,
} from '../../sync/security-reports.ts';
import { connectorState } from '../connector-state.ts';
import { inboxDepsOf } from '../inbox-deps.ts';
import type { Kit } from '../kit.ts';
import type { CliRuntime } from '../runtime.ts';
import { postUrgentLine } from '../urgent-line.ts';
import { securityPage } from './issue-sync-auto.ts';

/** The ports a security read reaches: a repository's private advisories and its secret-scanning alerts. */
export interface SecurityReadPorts {
  readonly advisories: Advisories;
  readonly alerts: SecretAlerts;
}

/** The ports over the runtime's program runner and saved tokens. */
export function securityReadPortsOf(runtime: CliRuntime, config: KitConfig): SecurityReadPorts {
  const scanner = new SecretScanner(config.register.secretPatterns);
  return {
    advisories: advisoriesOf(runtime.run, runtime.credentials, runtime.env, scanner),
    alerts: secretAlertsOf(runtime.run, runtime.credentials, runtime.env, scanner),
  };
}

/**
 * The watch's private security reports read (T7083), each time its plan makes it due: reads each listed
 * repository's open private advisories and secret-scanning alerts, which change no issue or pull request, so the
 * watch's probes never see them. Each report no read told before goes, by id or number alone, as one urgent line to
 * `roles.securityReviewer` (else the lead) and one owner page for the whole run; the receiver tasks each real one. A
 * part that newly reads blind or failed is told to the lead once. The state is written before anything is posted, so a
 * post that fails is reported in the returned lines rather than told again at every run. It gives the lines to print;
 * none when no read is due.
 */
export async function securityRead(runtime: CliRuntime, kit: Kit, config: KitConfig, ports: SecurityReadPorts): Promise<readonly string[]> {
  const { connector, repos, everyMinutes } = securityReadPlanOf(config);
  const path = connectorState(kit.paths, connector).securityReads;
  const before = parseSecurityReadState((await runtime.files.read(path)) ?? '');
  const now = runtime.clock.now();
  if (!securityReadDue(before, now, everyMinutes)) {
    return [];
  }
  const reads: RepoRead[] = [];
  for (const repo of repos) {
    const advisories = await ports.advisories.openAdvisories(repo);
    const probe = sightProbe(before?.repos.get(repo), advisories);
    const sight = probe === undefined ? undefined : await ports.advisories.advisorySight(repo, probe);
    reads.push({ repo, advisories, sight, alerts: await ports.alerts.openSecretAlerts(repo) });
  }
  const { news, quiet, next } = reportsOutcome(before, reads, now);
  await runtime.files.write(path, formatSecurityReadState(next));
  const lines: string[] = [];
  const posts: Array<{ readonly to: string; readonly text: string; readonly wake: boolean }> = [];
  const lead = config.roles.lead;
  if (news.length > 0) {
    const reviewer = config.roles.securityReviewer ?? lead;
    const team = kit.paths.team;
    posts.push({ to: reviewer, text: reportsLine(news), wake: true });
    const page = await securityPage(runtime, team, `${String(news.length)} new private security report(s)`, (clock) => reportsPageText(news, team, reviewer, clock));
    lines.push(page.line);
    if (page.why !== undefined) {
      posts.push({ to: lead, text: `${String(news.length)} new private security report(s) went to ${reviewer}, but the owner was not paged: ${page.why}`, wake: true });
    }
  }
  for (const part of quiet) {
    posts.push({ to: lead, text: quietLine(part), wake: false });
  }
  const inboxes = inboxDepsOf(runtime, kit.paths).inboxes;
  const secrets = new SecretScanner(config.register.secretPatterns);
  for (const { to, text, wake } of posts) {
    const problem =
      wake && config.wake.enabled
        ? await postUrgentLine(runtime, kit, config, { to, from: connector, text })
        : await postLine(inboxes, secrets, { to, from: connector, text, now: new Date(now) });
    lines.push(problem === undefined ? `SECURITY READ told ${to}` : `INBOX ${to}: not posted: ${problem}`);
  }
  return lines;
}
