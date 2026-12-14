import { resolve } from 'node:path';
import { defaultSnapshotDir, snapshotDirOf } from "../../budget/snapshot.js";
import { resolveKitHome } from "../../core/home.js";
import { madeByTrailer, stampTrailer, withStampTrailers } from "../../core/stamp.js";
import { onePositional } from "../args.js";
import { EXIT } from "../runtime.js";
import { makerOf } from "../session-maker.js";
import { guardLoadOf } from "./hook-guard-load.js";
/** The team's stamp setting and status snapshot folder, as the guards find the team; outside one, on and the kit's folder. */
async function stampSetupOf(runtime) {
    const kit = (await guardLoadOf(undefined, runtime))?.kit;
    if (kit === undefined || kit.load.status !== 'loaded') {
        return { enabled: true, snapshotDir: defaultSnapshotDir(resolveKitHome(runtime.env, runtime.userHome)) };
    }
    const { config } = kit.load;
    return { enabled: config.commits.stamp, snapshotDir: snapshotDirOf(config.budget, kit.paths) };
}
/**
 * `stamp commit <file>`: the commit message file with teamrig's stamp trailers, for a git commit-msg hook (T4869):
 * `Made-with: teamrig <version>`, and `Made-by` naming the program, model and effort of the session making the commit.
 * `commits.stamp: false` leaves the file as written. The hook line ends `|| true`, so a failure here never blocks a
 * commit.
 */
export async function commit(args, runtime) {
    const path = resolve(runtime.cwd, onePositional(args, 'file'));
    const text = await runtime.files.read(path);
    if (text === undefined) {
        throw new Error(`no commit message file at ${path}`);
    }
    const setup = await stampSetupOf(runtime);
    if (!setup.enabled) {
        runtime.out.stdout('SKIPPED commits.stamp is false: the message is left as written');
        return EXIT.ok;
    }
    const maker = await makerOf(runtime, setup.snapshotDir);
    const stamped = withStampTrailers(text, maker);
    if (stamped !== text) {
        await runtime.files.write(path, stamped);
    }
    runtime.out.stdout(`STAMPED ${maker === undefined ? stampTrailer() : `${stampTrailer()}, ${madeByTrailer(maker)}`}`);
    return EXIT.ok;
}
