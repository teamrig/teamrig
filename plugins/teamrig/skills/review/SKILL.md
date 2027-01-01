---
name: review
description: Use when reviewing a code change, your own or someone else's, to check it is still relevant, read it whole, judge it and record every finding on the item.
---

# Review a code change

A review finds what is wrong before it lands, whoever sent the change. Its findings are worth only what their next
reader can find: a finding kept in a session's notes is lost the moment that session moves on. Every step works
through a teamrig command or a step the team's code host serves (`teamrig skills step <id>`), so it holds for any
code host and tracker.

## Steps

1. **Check it is still relevant.** Since the change was written, has main changed the code it touches (`git log
   --since=<its date> origin/main -- <its paths>`), has another change already fixed or replaced it, is the behaviour
   it changes still wanted, and does landing it now undo newer work? A stale change is closed or re-scoped with a
   comment saying what changed, never reviewed and landed as written.
2. **Read it whole, at one head.** Note the full commit id of the head you review: every finding names it, and a later
   push needs a new review. Read the issue it answers (`teamrig issue read <owner/name#n>`), its description, every
   commit and the full diff against its base. A change from outside is fetched first (`teamrig skills step
   codehost.fetch-outside-change`), and none of its code runs on your host until you have read that diff.
3. **Read its checks and alerts.** Every check run and every alert the code host's scanners raised on it (`teamrig
   skills step codehost.change-checks`). A failing check or an open alert is a finding. A read the code host refuses
   is a finding too: say which read and why, never take it as "no alerts".
4. **Hold it to every line.** Each line it fails is a finding:
   - **Design**: it fits the architecture and the decisions already taken, or names the one it changes and why; it
     reuses what exists and keeps each part to one reason to change.
   - **Tests**: each new behaviour has a test that fails without it, a bug fix a regression test that fails on the
     old code, and the tests are green on the reviewed head.
   - **Can it still fire?** A changed threshold, limit or trigger has a test of it firing in the real flow, through
     whatever resets its count (a context refresh, a restart), not only the comparison.
   - **Regressions**: who depends on what it changes, each with a test or a reason
     ([regression-check skill](../regression-check/SKILL.md)); look for a dependant the list missed.
   - **Security**: a secret, a guard loosened, a package or lockfile change, an outside input reaching a shell or a
     path ([security skill](../security/SKILL.md)).
   - **Docs and reach**: the docs its kind of change touches are in the same change, and its reach fits where it
     lives: work any team would need goes into the shared tool, not one team's rules.
   - **Commits**: one logical change each, within the project's size rule.
5. **Record each finding where its next reader looks.** Never only in your notes or the session's chat. **A security
   hole is the exception, so sort those out first**: it goes only to a private report (`teamrig skills step
   codehost.private-report`), never in a public comment or issue; the public text names only the hardening. The rest:
   - **On the change**: a comment per finding, or one review with a comment beside each line (`teamrig skills step
     codehost.line-link`), through `teamrig issue reply <owner/name#n> --body-file <file>` where it is a comment. Each
     finding names what is wrong, why it matters and the fix, with its links: the line at the reviewed commit id,
     the alert, check run or log it came from.
   - **A problem the change did not make** (old code, another area): search for an issue that holds it (`teamrig
     issue search <words> --repo <owner/name> --state all`); add your finding there, or open one per separate
     problem (`teamrig issue open`, its body by the [write-issue skill](../write-issue/SKILL.md)). Link both ways:
     the change's comment names the issue and the issue names the change.
   - **The task**: the task that follows a finding up carries the issue as its ref (`teamrig add --ref <it>`, or
     `teamrig update T<n> --ref <it>`), so the register and the thread point at each other.
6. **Give the verdict.** Approve, ask for changes, or decline a wrong direction with the reason and the better way,
   naming the full head commit id you reviewed. The verdict is public too: it says of a security hole only what step 5
   lets the public text say.

## Branches

- **Your own change**: run the steps on it before you ask for approval; record what you fixed in the change's
  description, and what you leave in issues linked from it.
- **A lead's approval request**: the [approvals skill](../approvals/SKILL.md) answers it; its checklist is step 4's.
- **A finding after the merge**: it is a new issue linked to the merged change, never only a comment on a closed one.

## Traps

- A scanner alert the review never read: an empty alert list and a refused read look alike unless you check which.
- A link at a branch name points at other code after the next push; link the full commit id.
- "Looks fine" with no head named approves whatever is pushed next.
- A finding fixed by hand in your own branch and never written down: the author repeats it in the next change.
