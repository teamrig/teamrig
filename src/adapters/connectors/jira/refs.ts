import type { IssueTarget, PlaceCodec, RefCodec } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { browseUrl, issueKey, issueNumber, parseProject, projectKey, type JiraProject } from './site.ts';

/** An issue key as a ref holds it, in capitals: the project key, a dash, the issue's number. */
const KEY = /^([A-Z][A-Z0-9_]*)-([1-9][0-9]{0,9})$/;

/** A project's key as an address holds it, in capitals as a ref's key is. */
const PLACE = /^[A-Z][A-Z0-9_]*$/;

/** The project `repo` names, when it is one of `site`'s. */
function projectOn(site: string | undefined, repo: string): JiraProject | undefined {
  const project = parseProject(repo);
  return project === undefined || project.site !== site ? undefined : project;
}

/** The place of the site's project `key`, as the tracker port writes it: `<site>/<project key>` in lowercase. */
function placeOf(site: string, key: string): string {
  return `${site}/${key.toLowerCase()}`;
}

/**
 * The refs of a Jira site's issues: `jira:ENG-12`, the issue key as Jira prints it. The site is not in the ref: a team
 * works on one site (`connectors.jira.site`), so a ref reads as an issue of that site, and an issue of another site
 * has no ref. With no site named, no ref is read or written.
 */
export function jiraRefs(site: string | undefined): RefCodec {
  return {
    refOf: (target: IssueTarget) => {
      const project = projectOn(site, target.repo);
      return project === undefined ? undefined : `${declaration.refPrefix}${issueKey(project, target.number)}`;
    },
    pageOf: (target: IssueTarget) => {
      const project = projectOn(site, target.repo);
      return project === undefined ? undefined : browseUrl(project, target.number);
    },
    parseRef: (ref: string) => {
      const key = ref.startsWith(declaration.refPrefix) ? KEY.exec(ref.slice(declaration.refPrefix.length)) : null;
      const project = key?.[1] === undefined ? undefined : projectKey(key[1]);
      if (site === undefined || key === null || project === undefined) {
        return undefined;
      }
      const number = issueNumber({ site, key: project }, key[0]);
      return number === undefined ? undefined : { repo: placeOf(site, project), number };
    },
  };
}

/**
 * The addresses of a Jira site's projects: `jira:ENG`, the project key as Jira prints it. The site is left out as it is
 * in a ref, so with no site named no address is read or written.
 */
export function jiraPlaces(site: string | undefined): PlaceCodec {
  return {
    addressOf: (repo: string) => {
      const project = projectOn(site, repo);
      return project === undefined ? undefined : `${declaration.refPrefix}${project.key}`;
    },
    parseAddress: (address: string) => {
      const key = address.startsWith(declaration.refPrefix) ? address.slice(declaration.refPrefix.length) : '';
      return site === undefined || !PLACE.test(key) ? undefined : placeOf(site, key);
    },
  };
}
