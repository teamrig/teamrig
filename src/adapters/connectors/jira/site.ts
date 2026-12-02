/**
 * Where a Jira Cloud project lives. The tracker port names a place by `repo`, which for Jira is `<site>/<project key>`
 * in lowercase (`acme/eng` is project ENG on acme.atlassian.net), so `acme/eng#12` is the issue ENG-12 and one saved
 * credential serves a whole site.
 */

import { isHostLabel } from '../../../plugin-api/index.ts';

/** A project key as `repo` holds it, in lowercase: Jira's own is the same text in capitals. */
const PROJECT = /^[a-z][a-z0-9_]*$/;

/**
 * Whether `name` can be a site's name: the first label of its `atlassian.net` host. No dot and no slash, because it
 * becomes the host of every request's URL: a name that could spell another host would carry the sign-in header there.
 * The credential store holds the same check, so it writes a sign-in only under a site's name.
 */
export function isSite(name: string): boolean {
  return isHostLabel(name);
}

/** The project key `text` spells, in either case, as Jira spells it in capitals; undefined when it spells none. */
export function projectKey(text: string): string | undefined {
  const lower = text.toLowerCase();
  return PROJECT.test(lower) ? lower.toUpperCase() : undefined;
}

/** One project of one site. */
export interface JiraProject {
  readonly site: string;
  /** As Jira spells it, in capitals. */
  readonly key: string;
}

/** The project `repo` names as `<site>/<project key>`, or undefined when it names none. */
export function parseProject(repo: string): JiraProject | undefined {
  const [site, key, ...rest] = repo.split('/');
  if (site === undefined || key === undefined || rest.length > 0 || !isSite(site) || !PROJECT.test(key)) {
    return undefined;
  }
  return { site, key: key.toUpperCase() };
}

/** What a `repo` that names no project is told. */
export function projectProblem(repo: string): string {
  return `${JSON.stringify(repo)} is not a Jira project: write it as <site>/<project key>, the site being the name before .atlassian.net`;
}

/** The site's own address, which a person opens. */
function siteUrl(site: string): string {
  return `https://${site}.atlassian.net`;
}

/** The root of the site's REST API, version 3, on the site's own host: where a classic token and anyone unsigned read. */
export function baseUrl(site: string): string {
  return `${siteUrl(site)}/rest/api/3`;
}

/** Where the site says, with no sign-in, the cloud id that names it on Atlassian's API gateway. */
export function tenantInfoUrl(site: string): string {
  return `${siteUrl(site)}/_edge/tenant_info`;
}

/** A cloud id as Atlassian gives it: a UUID. Held to that shape, it can spell no other host or path in a URL. */
const CLOUD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Whether `text` can be a cloud id. */
export function isCloudId(text: string): boolean {
  return CLOUD_ID.test(text);
}

/** The root of the REST API, version 3, on Atlassian's gateway, the only place a scoped API token signs in. */
export function scopedBaseUrl(cloudId: string): string {
  return `https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3`;
}

/** The name the site's sign-in is saved under in the operating system's store: the account's e-mail, a colon and its API token. */
export function credentialName(site: string): string {
  return `teamrig-jira-${site}`;
}

/** The key of the project's issue `number`, as Jira names it (`ENG-12`). */
export function issueKey(project: JiraProject, number: number): string {
  return `${project.key}-${number}`;
}

/** The number of the project's issue `key`; undefined when the key is another project's, or no issue key. */
export function issueNumber(project: JiraProject, key: string): number | undefined {
  const prefix = `${project.key}-`;
  const digits = key.startsWith(prefix) ? key.slice(prefix.length) : '';
  return /^[1-9][0-9]{0,9}$/.test(digits) ? Number(digits) : undefined;
}

/** The page of the project's issue `number`. */
export function browseUrl(project: JiraProject, number: number): string {
  return `${siteUrl(project.site)}/browse/${issueKey(project, number)}`;
}
