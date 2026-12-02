# Glossary

Each word for a part of teamrig has one meaning. `npm run check` holds the docs, the skills and the code to them
(`node tools/ci/term-words-cli.ts`): it refuses a phrase that gives a word another part's meaning, and names the word
to use.

| Word | What it is | Say | Never |
| --- | --- | --- | --- |
| **Port** | An interface teamrig defines for one kind of outside tool: what teamrig asks of it, never how one tool does it. | the host port, the tracker port | a port named after one tool |
| **Adapter** | Fits teamrig onto one AI CLI: its hooks, its settings, how it starts and installs. It implements the host port. | the Claude Code adapter, the Codex CLI adapter | a Codex connector |
| **Connector** | Links teamrig to one outside service, such as an issue tracker or a code host. It implements a port. | the GitHub connector, the Jira connector | a Jira adapter, a GitHub plugin, a connector adapter |
| **Plugin** | The AI tools' own word for how teamrig is installed: there is a teamrig plugin for each AI CLI. | install the teamrig plugin | a Jira plugin |
| **Terminal adapter** | Fits teamrig onto one terminal program, which opens and runs each session's window. It implements the terminal port. | the Windows Terminal adapter | |

## In the code

- `src/ports` and `src/plugin-api` hold the ports. The plugin API is the code contract an adapter, connector or
  terminal adapter imports from teamrig, and nothing else; it keeps the name it was published under.
- `src/adapters` is the folder of every port implementation: `hosts` holds the adapters, `connectors` the connectors
  and `terminals` the terminal adapters. Type names in the code, such as `ConnectorAdapter`, name the folder's
  shape, not a kind of part.
- A new AI CLI or connector is held to the words with no change to the check: it reads the names from the
  declarations teamrig ships (`declaration.ts` in each folder).
