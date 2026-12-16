import { cliLauncherPath } from "../restore/cli-launcher.js";
import { kitMarkedPaths, markedMutex } from "./install-mark.js";
import { checkInstall, LAUNCHER_ENTRIES, textHash } from "./launcher.js";
/**
 * The launcher's speed cache (`<version>/.verified`, C6) written by teamrig itself, inside the install lock while the
 * read-only mark is lifted (T7214). The launcher writes it after a full check, but the mark (design #2617 step A)
 * refuses that write on every call, which the launcher must swallow: so with no cache, every CLI, hook and status line
 * call hashed each listed file again, about a second on Windows. Lifting or setting the mark changes a file's ctime
 * only, never the size, mtime or inode the cache holds, so a cache written here still matches once the mark is back.
 */
/** The entry the seed checks; the cache it writes is the same for every entry, as no entry is part of its keys. */
const SEED_ENTRY = LAUNCHER_ENTRIES.get('main') ?? 'dist/cli/main.js';
/**
 * Runs the launcher's own check of the current install, as `<kit home>/bin/teamrig.mjs` would run it, so the check
 * writes the cache for that launcher's hash. Nothing to seed without a launcher or an intact current: the launcher
 * refuses those calls anyway, and the next locked change seeds again.
 */
export async function seedSpeedCache(files, kitHome) {
    const launcher = await files.read(cliLauncherPath(kitHome));
    if (launcher === undefined)
        return;
    await checkInstall(files, kitHome, SEED_ENTRY, textHash(launcher));
}
/**
 * `marked` with `seed` run after each task, still inside it, so while the mark `marked` lifts is off. A task that
 * throws seeds nothing; a seed that fails goes to `report`, never thrown, as the change it follows did happen.
 */
export function seededMutex(marked, seed, report) {
    return {
        run: (task) => marked.run(async () => {
            const result = await task();
            await seed().catch(report);
            return result;
        }),
    };
}
/**
 * The kit home's install lock as every teamrig writer of the install takes it: the mark over kitMarkedPaths lifted
 * while the holder runs, and the speed cache seeded before the mark is set again. `report` takes a failed set or seed.
 */
export function kitInstallMutex(lock, mark, files, kitHome, report) {
    return seededMutex(markedMutex(lock, mark, kitMarkedPaths(kitHome), report), () => seedSpeedCache(files, kitHome), report);
}
