# teamrig

**Prompts make an agent. A rig makes a team.**

This package is teamrig's installer. One command sets teamrig up for every AI CLI on your machine:

```sh
npx teamrig install          # shows what it would do, then asks one yes in your terminal
npx teamrig install --yes    # does it without asking
```

It installs the stable release into `~/.teamrig` (or `TEAMRIG_HOME`), puts `teamrig` on your PATH, and sets up each
AI CLI it finds. `--host <name>` sets up only that one; `--channel preview` installs the preview release instead.
Run it again after a release to move up; it never moves an install down.

The package holds one script and no dependencies, and runs nothing when it is installed. Each version is published
from the release workflow with npm provenance, from files that release's build attested, and the workflow checks
every hour that each listed version is one it published.

The installed `teamrig` runs every other command. Read more at https://github.com/teamrig/teamrig.
