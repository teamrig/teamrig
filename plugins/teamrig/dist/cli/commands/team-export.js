import { join, resolve } from 'node:path';
import { resolveKitHome } from "../../core/home.js";
import { walkFolder } from "../../core/folder-walk.js";
import { SecretScanner } from "../../core/secrets.js";
import { WRITE_SWITCH } from "../../core/settings-writers.js";
import { deliveryDirOf } from "../../delivery/places.js";
import { taskNumber } from "../../register/fold.js";
import { BUNDLE_FILE_MAX_BYTES } from "../../team-move/bundle-format.js";
import { bundleWrites } from "../../team-move/bundle-write.js";
import { planExport } from "../../team-move/export-plan.js";
import { teamInventory } from "../../team-move/inventory.js";
import { textOfBytes } from "../../team-move/file-text.js";
import { onePositional, requiredFlag } from "../args.js";
import { callerOf, listOf } from "../inputs.js";
import { leadOnly, openTeamKit, requireConfig, rosterOf } from "../kit.js";
import { EXIT, RefusedError } from "../runtime.js";
import { teamRegister } from "../team-register.js";
import { loadTree } from "../tree.js";
/**
 * The teams to export: those named, and with --subtree every team below each, in walk order, each once. The tree holds
 * only teams whose config loaded, so each team it walks is in `loaded.teams`.
 */
function chosenTeams(names, subtree, loaded, own) {
    const reach = new Set(loaded.tree.walk(own).map((step) => step.team));
    const chosen = [];
    for (const name of names) {
        if (!reach.has(name)) {
            throw new RefusedError(`team ${name} is not ${own} or a team below it with a config that loads`);
        }
        const teams = subtree ? loaded.tree.walk(name).map((step) => step.team) : [name];
        for (const team of teams.filter((team) => !chosen.some((held) => held.name === team))) {
            const found = loaded.teams.get(team);
            chosen.push(...(found === undefined ? [] : [{ name: team, found }]));
        }
    }
    return chosen;
}
/** The named roots a path may be tokenized to: the kit home, the user's home, each team's folder, each project folder. */
function rootsOf(runtime, loaded, chosen) {
    const roots = [
        { name: 'kitHome', path: resolveKitHome(runtime.env, runtime.userHome) },
        { name: 'userHome', path: runtime.userHome },
    ];
    for (const [team, { kit }] of loaded.teams) {
        roots.push({ name: `team:${team}`, path: kit.paths.home });
    }
    const projects = new Map();
    for (const { name: team, found } of chosen) {
        for (const [repo, { mainCheckout }] of Object.entries(found.config.delivery.repos)) {
            const path = resolve(found.kit.paths.home, mainCheckout);
            const held = projects.get(repo);
            // Two teams naming one repo name for two folders keep both, the second under its team's name.
            const name = held === undefined || held === path ? repo : `${team}.${repo}`;
            projects.set(name, path);
        }
    }
    for (const [name, path] of projects) {
        roots.push({ name: `project:${name}`, path });
    }
    return roots;
}
/** A file as the plan takes it: its UTF-8 text, its bytes when it is no text, or no text at all when unreadable or too big. */
async function fileOf(runtime, path) {
    const size = await runtime.files.size(path);
    if (size === undefined || size > BUNDLE_FILE_MAX_BYTES) {
        return { path, text: undefined };
    }
    let bytes;
    try {
        bytes = await runtime.fileBytes.read(path);
    }
    catch {
        return { path, text: undefined };
    }
    if (bytes === undefined) {
        return { path, text: undefined };
    }
    const text = textOfBytes(bytes);
    return text === undefined ? { path, bytes } : { path, text };
}
async function readTeam(runtime, name, paths, config, parent) {
    const walked = await walkFolder(runtime.folders, paths.home, join);
    const files = [];
    for (const path of walked.files) {
        files.push(await fileOf(runtime, path));
    }
    for (const path of walked.others) {
        files.push({ path, text: undefined });
    }
    const inventory = teamInventory(paths, { deliveryDir: deliveryDirOf(config.delivery, paths) });
    const snapshot = await teamRegister(runtime, paths, config).snapshot();
    return { team: { name, parent, folder: paths.home, inventory, files }, links: walked.links, highestId: taskNumber(snapshot.state.nextId) - 1 };
}
function planLines(plan, out, reads, highestId, writes) {
    const tokens = [...new Set(plan.files.flatMap((file) => [...file.tokens.keys()]))].sort();
    const bytes = plan.files.reduce((sum, file) => sum + file.size, 0);
    const binary = plan.files.filter((file) => file.text === undefined).length;
    const tree = reads.map(({ team }) => (team.parent === undefined ? `${team.name} (root)` : `${team.name} under ${team.parent}`));
    return [
        ...(writes ? [] : ['DRY RUN nothing is written']),
        `BUNDLE ${out}: ${plan.files.length} file(s)${binary === 0 ? '' : ` (${binary} binary, carried byte for byte)`}, ${bytes} byte(s); teams ${tree.join(', ')}`,
        ...reads.map(({ team }) => {
            const kept = plan.files.filter((file) => file.team === team.name).length;
            const left = plan.leftOut.get(team.name);
            const counts = left === undefined ? '' : `; left out: machine ${left.machine}, private ${left.private}, unknown ${left.unknown}, skipped ${left.skipped}`;
            return `TEAM ${team.name}: ${kept} file(s) in${counts}`;
        }),
        ...reads.flatMap(({ links }) => links.map((link) => `LINK ${link}: a link, never followed or copied`)),
        `TOKENS ${tokens.length === 0 ? 'none' : tokens.join(', ')}`,
        `HIGHEST ID ${highestId === 0 ? 'none' : `T${highestId}`}`,
        'NOTE e-mail addresses, git authors and names in notes go in as written',
        ...looseLines(plan.loosePaths),
        ...plan.skipped.map((file) => `SKIPPED ${file.team}/${file.path}: named in --skip`),
        ...plan.refusals.map((refusal) => `REFUSED ${refusal.team}/${refusal.path}: ${refusal.reason}`),
    ];
}
/**
 * One line per file holding paths under no root, naming the first, then the total: a team's notes and logs hold
 * thousands (other projects, worktrees, test fixtures), each carried as written, so a line per path would bury the
 * refusals that do stop the export.
 */
function looseLines(loosePaths) {
    const byFile = new Map();
    for (const loose of loosePaths) {
        const key = `${loose.team}/${loose.file}`;
        const held = byFile.get(key);
        byFile.set(key, held === undefined ? { first: loose, count: 1 } : { first: held.first, count: held.count + 1 });
    }
    if (byFile.size === 0) {
        return [];
    }
    return [
        ...[...byFile].map(([file, { first, count }]) => `UNRESOLVED ${file}: ${count} path(s) under no root, first on line ${first.line}: ${first.path}`),
        `UNRESOLVED total ${loosePaths.length} path(s) under no root in ${byFile.size} file(s), each carried as written`,
    ];
}
export async function teamExport(args, runtime) {
    const names = listOf('<team>', onePositional(args, 'team'));
    const kit = await openTeamKit(runtime);
    const config = requireConfig(kit, runtime, 'read');
    const roster = await rosterOf(runtime, kit, config);
    leadOnly(roster, callerOf(args.flags, runtime.env), 'exports a team');
    const out = resolve(runtime.cwd, requiredFlag(args.flags, 'out'));
    if ((await runtime.probe.kind(out)) === 'file' || (await runtime.files.list(out)).length > 0) {
        throw new RefusedError(`--out ${out} is not an empty folder; a bundle goes in a new one`);
    }
    const skipFlag = args.flags.get('skip');
    const skip = skipFlag === undefined ? [] : listOf('--skip', skipFlag).map((path) => resolve(runtime.cwd, path));
    const loaded = await loadTree(runtime);
    const chosen = chosenTeams(names, args.switches.has('subtree'), loaded, kit.paths.team);
    const reads = [];
    const patterns = new Set();
    for (const { name, found } of chosen) {
        found.config.register.secretPatterns.forEach((pattern) => patterns.add(pattern));
        reads.push(await readTeam(runtime, name, found.kit.paths, found.config, loaded.tree.parentOf(name)));
    }
    const highestId = Math.max(0, ...reads.map((read) => read.highestId));
    const plan = planExport({
        teams: reads.map((read) => read.team),
        roots: rootsOf(runtime, loaded, chosen),
        platform: runtime.platform,
        includePrivate: args.switches.has('include-private'),
        skip,
        scanner: new SecretScanner([...patterns]),
        highestId,
    });
    const writes = args.switches.has(WRITE_SWITCH);
    planLines(plan, out, reads, highestId, writes).forEach((line) => runtime.out.stdout(line));
    if (plan.unusedSkips.length > 0) {
        throw new RefusedError(`--skip names no file of the teams exported: ${plan.unusedSkips.join(', ')}; check the path`);
    }
    if (plan.refusals.length > 0) {
        throw new RefusedError(`the export stops: ${plan.refusals.length} file(s) refused`);
    }
    if (writes) {
        await writeBundle(runtime, out, bundleWrites(plan));
    }
    return EXIT.ok;
}
/** The writes' bundle path as a path under `out` on this machine. */
function placed(out, path) {
    return join(out, ...path.split('/'));
}
/**
 * Writes each file, then the manifest last, every one only where none is yet: a file another writer put in `out`
 * after the empty-folder check stops the export instead of being overwritten or carried as this export's, and a
 * folder a crash or a second run left without `bundle.json` holds no bundle an import would read. Prints the
 * manifest's sha256 for the import's pin.
 */
async function writeBundle(runtime, out, writes) {
    for (const file of writes.files) {
        await createOrRefuse(runtime, placed(out, file.path), file.bytes, out);
    }
    await createOrRefuse(runtime, placed(out, writes.manifest.path), writes.manifest.bytes, out);
    runtime.out.stdout(`WROTE ${out}: ${writes.files.length} file(s) and ${writes.manifest.path}`);
    runtime.out.stdout(`MANIFEST SHA256 ${writes.manifest.sha256}`);
    runtime.out.stdout(`NEXT on the new machine, after its dry run: teamrig team import <dir> --yes --manifest-sha ${writes.manifest.sha256}`);
}
async function createOrRefuse(runtime, path, bytes, out) {
    if (!(await runtime.fileBytes.createExclusive(path, bytes))) {
        throw new RefusedError(`${path} appeared while the export wrote; the bundle in ${out} is not this export's, so export again into a new folder`);
    }
}
