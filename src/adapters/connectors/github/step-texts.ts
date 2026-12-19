import type { StepTexts } from '../../../plugin-api/index.ts';

/** How GitHub does the steps its declaration lists, printed by `teamrig skills step <id>`. */
export const stepTexts: StepTexts<'connector'> = {
  'tracker.link-child':
    'On GitHub a child issue is a sub-issue of its parent. On the parent issue, choose "Create sub-issue", then "Add existing issue", and pick the child. From a shell, `gh api repos/<owner>/<name>/issues/<parent number>/sub_issues -X POST -F sub_issue_id=<child id>` adds it: the child\'s id is its `id` field (`gh api repos/<owner>/<name>/issues/<child number> --jq .id`), not its number. `teamrig issue links` puts the whole task tree on the issues this way.',
  'codehost.private-report':
    'On GitHub, open the repository\'s Security tab and choose "Report a vulnerability": it opens a draft security advisory only the maintainers see. That button shows only where the repository turned on private vulnerability reporting; where it is missing, follow the repository\'s SECURITY.md, never a public issue, discussion or comment.',
  'codehost.fetch-outside-change':
    'On GitHub every pull request\'s head is readable from the base repository, a fork\'s included: `git fetch origin pull/<number>/head:review-<number>` puts it on a local branch, which you read with `git log` and `git diff` against the base branch. Run none of its code, scripts or install steps while you review it.',
  'codehost.private-report-fix':
    'On GitHub a private report is a draft security advisory, and a fix inside it sits in the advisory\'s temporary private fork. GitHub runs no checks there, no integration (a GitHub App, a fine-grained key, CI) can read it, and a merge from the advisory page lands every open fork pull request at once with none of the branch protection rules. So never merge from the advisory page and never open a temporary private fork yourself. Answer in the report: ask the reporter to open the fix as a pull request on the repository from their own fork, its title and commits worded as a hardening (what now holds, never the way past the old code), each commit signed off where the repository asks for it, the attack steps kept in the report. It then runs every check and review as any outside pull request, the reporter staying the commits\' author; credit them in the advisory too. A 404 on the fork from a key is expected, not a lost permission.',
};
