---
name: dev-update-docs
description: Find which teamrig docs a change must update in the same pull request, redraw the generated pages and pictures, and run the checks that hold the docs to the code.
---

# Update the docs

Docs land in the same pull request as the change they describe. What each kind of change touches:

| Change | Update | Held by |
| --- | --- | --- |
| A command or a flag | `USAGE` in `src/cli/run.ts`, `docs/commands.md`, its guide section, `docs/features.md` (`dev-add-command`) | `tools/docs/commands-doc.test.ts`, `tools/docs/llm-guide.test.ts`, `tools/docs/features-doc.test.ts`; a renamed or removed command or flag also every skill naming it (`tools/docs/skill-commands.test.ts`) |
| A config key | its `description` in `plugins/teamrig/config.schema.json`, then `npm run docs:config` (`dev-add-config-key`) | `npm run check` |
| What a tool supports (an adapter's `declaration.ts`) or a row of the feature registry (its group's file under `src/features/host`, `src/features/connector` or `src/features/terminal`) | `npm run docs:parity`, which redraws `docs/parity.md` | `npm run check` |
| A live proof of a row | its record under the feature id's heading in `docs/proofs/<adapter>.md` (where it ran, on what, what ran, what was seen; no private data), the row's `proofs` entry in the adapter's `declaration.ts` naming that page and heading, then `npm run docs:parity` | `npm run docs:check` (every proof link names a heading that exists) |
| A feature people see | `README.md`, `docs/features.md`, its user guide in `docs/guides/`, the guide in `plugins/teamrig/skills/teamrig-guide/` and `llms.txt` | `tools/docs/readme.test.ts`, `tools/docs/features-doc.test.ts`, `tools/docs/llm-guide.test.ts` |
| A new user guide | a page in `docs/guides/` with a contents list, linked from `docs/how-it-works.md` and `llms.txt` (the README links only `start-here.md`); a section it takes leaves `how-it-works.md` | `tools/docs/guides.test.ts` |
| A check flag | the guide's flag tables | `tools/docs/check-flags-doc.test.ts` |
| A word for a kind of part (port, adapter, connector, plugin) | `docs/glossary.md`; a new AI CLI or connector needs nothing, as the check reads their names from the declarations | `node tools/ci/term-words-cli.ts` |
| Any page of `docs` or the README that names an AI CLI | the page, saying the step for every AI CLI; what differs per host goes in the adapter's declaration, which draws `docs/parity.md` | `node tools/docs/doc-host-words-cli.ts` |
| Code a page describes (`teamrig docs stale` lists the pages behind their code) | the page under the heading whose `<!-- describes: .. -->` comment names the file, or, when it still holds, a commit line `Docs-unchanged: <why>`; a renamed file also the comment, a new section of behaviour a comment of its own | `tools/docs/doc-links.test.ts` (each comment names files that exist) |
| A picture | its drawing in `tools/docs/`, then `npm run docs:images` | `npm run check` |
| A field in a stored file | its format number (CONTRIBUTING, Stored files) | the store's `fieldPaths` spec |
| How we build or ship | `CONTRIBUTING.md`, `CLAUDE.md` and these skills, then `npm run docs:agents` to redraw the agents file from the rules | `tools/docs/contributor-kit.test.ts`, `tools/docs/agents-file.test.ts`, `tools/docs/skill-commands.test.ts` (each `teamrig` line a skill shows is one the CLI reads) |

Then `npm run docs:check` (relative links, anchors and Mermaid diagram types); the push's gate and CI run the rest.

## Traps

- Docs say what is true now. A feature that does not work yet is never claimed in the README, and `docs/features.md`'s
  Status column marks it built (with its task id) or planned; the change that makes it work updates both.
- Four things are drawn, never edited by hand: `docs/configuration.md`, `docs/parity.md`, the pictures in
  `docs/images/` and the `## Every command` block of `docs/commands.md` (copied from `teamrig help`).
- Write docs for the user: what it does for them and how to fix each refusal, not how it is built.
- A line never starts with a bracketed name and a colon (`[register.goals]: ..`): Markdown reads it as a link
  definition, hides it from the page, and the link checks fail on its target. The guide is a plugin skill, so run
  `tools/docs/plugin-skills.test.ts` with the other docs specs.

Last verified: 2026-10-21
