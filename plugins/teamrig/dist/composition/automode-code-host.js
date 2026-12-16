import { automodeWords } from "../adapters/connectors/github/automode-words.js";
/**
 * The team's code host as the auto-mode lines name it. The pull request, issue and CI commands write only on GitHub
 * today, on the repositories of `github.repos`, so this is the one place that picks GitHub's words and repositories.
 */
export function automodeCodeHostOf(config) {
    return { ...automodeWords, repos: config.github.repos };
}
