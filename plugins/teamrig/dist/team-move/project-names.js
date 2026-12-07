import { resolve } from 'node:path';
/**
 * Each project by its name, to its main checkout's folder: the repo's name, or `<team>.<repo>` when an earlier team
 * already named that repo for another folder, so two teams naming one repo name for two folders keep both.
 */
export function projectNames(teams) {
    const projects = new Map();
    for (const { team, folder, repos } of teams) {
        for (const [repo, { mainCheckout }] of Object.entries(repos)) {
            const path = resolve(folder, mainCheckout);
            const held = projects.get(repo);
            const name = held === undefined || held === path ? repo : `${team}.${repo}`;
            projects.set(name, path);
        }
    }
    return projects;
}
