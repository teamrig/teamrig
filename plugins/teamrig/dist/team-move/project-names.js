import { resolve } from 'node:path';
/**
 * Each project by its name, to its main checkout's folder and the team that named it first: the repo's name, or
 * `<team>.<repo>` when an earlier team already named that repo for another folder, so two teams naming one repo name
 * for two folders keep both. Teams come parent first, so a folder of a whole tree is its topmost team's (T6842).
 */
export function namedProjects(teams) {
    const projects = new Map();
    for (const { team, folder, repos } of teams) {
        for (const [repo, { mainCheckout }] of Object.entries(repos)) {
            const path = resolve(folder, mainCheckout);
            const held = projects.get(repo);
            if (held === undefined) {
                projects.set(repo, { folder: path, team });
            }
            else if (held.folder !== path) {
                projects.set(`${team}.${repo}`, { folder: path, team });
            }
        }
    }
    return projects;
}
/** Each project by its name ({@link namedProjects}), to its main checkout's folder. */
export function projectNames(teams) {
    return new Map([...namedProjects(teams)].map(([name, project]) => [name, project.folder]));
}
