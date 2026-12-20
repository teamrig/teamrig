import { resolveKitHome } from "../core/home.js";
import { cliLauncherPath } from "../restore/cli-launcher.js";
import { helperScriptOf } from "../worktree/credential-helper.js";
/**
 * What `teamrig git-credential`'s helper line runs in the repository at `mainDir` (worktree/credential-helper.ts): the
 * Node.js program and options running now, and the kit launcher when the kit home has one, else the script running now
 * (`helperScriptOf`, #3693). Shared by `worktree add`, which wires the helper, and `start`, which re-wires an old line.
 */
export async function helperRequestOf(runtime, mainDir) {
    const { node, execArgv, script } = runtime.self;
    const launcher = cliLauncherPath(resolveKitHome(runtime.env, runtime.userHome));
    const present = (await runtime.files.readHead(launcher, 1)) !== undefined;
    return { mainDir, node, execArgv, script: helperScriptOf(script, present ? launcher : undefined), platform: runtime.platform };
}
