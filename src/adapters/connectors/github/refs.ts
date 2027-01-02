import { issuePage, parseRef, targetText, type IssueTarget, type PlaceCodec, type RefCodec } from '../../../plugin-api/index.ts';
import { declaration } from './declaration.ts';
import { isRepoName } from './gh.ts';

/** `target` as a ref reads back, its repository in lowercase; undefined when it names no item of a GitHub repository. */
function itemOf(target: IssueTarget): IssueTarget | undefined {
  return isRepoName(target.repo) ? parseRef(`${declaration.refPrefix}${targetText(target)}`) : undefined;
}

/**
 * The refs of GitHub's issues and pull requests, `gh:acme/web#7`, read by the plugin API's `parseRef`, so a ref has one
 * reading. A repository is one place in any case of its letters, so it is written and read in lowercase. The connector
 * holds no list of repositories: whether the team works in one is `github.repos`' to say.
 */
export const githubRefs: RefCodec = {
  refOf: (target: IssueTarget) => {
    const item = itemOf(target);
    return item === undefined ? undefined : `${declaration.refPrefix}${targetText(item)}`;
  },
  parseRef: (ref: string) => parseRef(ref),
  pageOf: (target: IssueTarget) => {
    const item = itemOf(target);
    return item === undefined ? undefined : issuePage(item.repo, item.number);
  },
};

/** The addresses of GitHub's repositories, `gh:acme/web`, in lowercase as a ref's repository is. */
export const githubPlaces: PlaceCodec = {
  addressOf: (repo: string) => (isRepoName(repo) ? `${declaration.refPrefix}${repo.toLowerCase()}` : undefined),
  parseAddress: (address: string) => {
    const repo = address.startsWith(declaration.refPrefix) ? address.slice(declaration.refPrefix.length) : '';
    return isRepoName(repo) ? repo.toLowerCase() : undefined;
  },
};
