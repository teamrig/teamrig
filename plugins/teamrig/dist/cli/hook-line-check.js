import { teamPlace } from "../delivery/places.js";
import { KIT_NAME } from "../core/home.js";
import { hookScriptsDir, missingHookLines } from "../git-hooks/hook-lines.js";
function warning(check, name, text) {
    return { key: `${check.flag.toLowerCase()} ${name}`, source: check.source, text: `${check.flag} ${name} ${text}` };
}
/** Where `teamrig install` adds the missing lines itself: the scripts sit in the repository's own git folder (T7021). */
const INSTALL_FIX = `; ${KIT_NAME} install in the team's project adds them to each sh script as one marked block`;
/**
 * The repository's warning: the hook lines its scripts lack and where to add each, naming the install where it adds
 * them (no core.hooksPath); none when they hold them all.
 */
async function repoWarning(files, git, places, check, name, main) {
    const hooksDir = git.hooksDir(main);
    if (hooksDir === undefined) {
        return check.unreadable === undefined ? undefined : warning(check, name, check.unreadable(main));
    }
    const scripts = hookScriptsDir(hooksDir);
    const missing = await missingHookLines(files, scripts, check.lines);
    if (missing.length === 0) {
        return undefined;
    }
    const adds = missing.map((hook) => `\`${hook.line}\` to ${hook.hook}`).join(', ');
    const place = await places.place(main);
    const installs = place.kind === 'git' && place.dir === scripts;
    return warning(check, name, `${check.missing(scripts, missing, adds)}${installs ? INSTALL_FIX : ''}`);
}
/**
 * The check's warning for each repository in `delivery.repos`, in their order: one git call, then a read of its
 * scripts, and the hooks place only for a repository whose scripts lack a line.
 */
export async function hookLineWarnings(files, git, places, paths, repos, check) {
    const warnings = [];
    for (const [name, repo] of Object.entries(repos)) {
        const found = await repoWarning(files, git, places, check, name, teamPlace(paths, repo.mainCheckout));
        if (found !== undefined) {
            warnings.push(found);
        }
    }
    return warnings;
}
