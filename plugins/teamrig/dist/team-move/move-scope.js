import { projectNames } from "./project-names.js";
/**
 * The starts of the names of the teams' own skills (rule 13): each session's area, and the shared prefix, each
 * followed by the dash a skill's name puts after it.
 */
export function skillPrefixesOf(teams) {
    const prefixes = teams.flatMap(({ config }) => [...config.sessions, config.skills.sharedPrefix]);
    return [...new Set(prefixes)].map((prefix) => `${prefix}-`);
}
/** The scope of the teams' move on this machine: the person's home, the teams' projects and their skills' names. */
export function moveScopeOf(userHome, teams) {
    const projects = projectNames(teams.map(({ team, folder, config }) => ({ team, folder, repos: config.delivery.repos })));
    return { userHome, projects, skillPrefixes: skillPrefixesOf(teams) };
}
