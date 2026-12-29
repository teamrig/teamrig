import { RepoTokens } from "../../adapters/connectors/github/tokens.js";
import { outputReadingOf } from "../../composition/outside-reader.js";
import { resolveKitHome } from "../../core/home.js";
import { githubReposOf } from "../../hooks/gh-write-refusals.js";
import { ghChildEnvOf, ghConfigDirOf, inertCommandOf } from "../gh-child.js";
import { ghPass } from "../gh-pass.js";
import { EXIT, RefusedError } from "../runtime.js";
import { guardLoadOf } from "./hook-guard-load.js";
/**
 * `teamrig gh -- <gh args>`: one gh call on the key saved for the owner of the repository it reaches (cli/gh-pass.ts).
 * gh gets an environment built from an allow-list of this process's variables (cli/gh-child.ts), with its browser and
 * editor inert, its config folder teamrig's own `gh-config` in the kit home and `GH_TOKEN` set to that key, so neither
 * the machine's gh login, a token the session holds nor a program it names stands in. The team, and so its
 * `github.repos`, is the folder's; outside a team no repository is the team's, and gh's output is read with no
 * repository known.
 */
export async function gh(args, runtime) {
    const guard = await guardLoadOf(runtime.cwd, runtime);
    const github = guard === undefined ? { kind: 'none' } : githubReposOf(guard.load);
    const configDir = ghConfigDirOf(resolveKitHome(runtime.env, runtime.userHome), runtime.platform);
    const childEnv = ghChildEnvOf(runtime.env, { configDir, inert: inertCommandOf(runtime.self.node) });
    const keys = new RepoTokens(runtime.credentials, childEnv);
    const search = { env: runtime.env, platform: runtime.platform, probe: runtime.probe };
    const outcome = await ghPass(args.rest, { run: runtime.run, keys, childEnv, search, configDir, files: runtime.files, env: runtime.env, cwd: runtime.cwd, github, read: outputReadingOf(github, runtime.shippedHosts), out: runtime.out });
    if (outcome.kind === 'refused') {
        throw new RefusedError(`teamrig gh: ${outcome.why}`);
    }
    return outcome.ok ? EXIT.ok : EXIT.failed;
}
